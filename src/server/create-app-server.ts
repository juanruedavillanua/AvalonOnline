import { existsSync, readFileSync, statSync } from 'node:fs';
import { IncomingMessage, Server, ServerResponse, createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { AuthRepository, InMemoryAuthRepository } from '../auth/auth-repository';
import { AuthService, PasswordResetNotification } from '../auth/auth-service';
import { AVAILABLE_AVATARS, toPublicUserDTO } from '../auth/types';
import { RECOMMENDED_PRESETS, ROLE_METADATA_ES } from '../game/role-dealer';
import { CommandEnvelope } from '../game/server-contracts';
import { RoomStore } from '../rooms/postgres-room-store';
import { RoomService } from '../rooms/room-service';
import { RoomError } from '../rooms/types';
import {
  HttpError,
  applySecurityHeaders,
  buildSessionCookie,
  extractSessionToken,
  getClientKey,
  mapErrorToHttp,
  readJsonBody,
  sendJson,
} from './http-utils';
import { RateLimiter } from './rate-limiter';
import { RoomEventHub } from './room-event-hub';

export interface AvalonServerOptions {
  authRepository?: AuthRepository;
  authService?: AuthService;
  roomService?: RoomService;
  roomStore?: RoomStore;
  realtimeMode?: 'sse' | 'polling';
  corsOrigin?: string;
  cookieSecure?: boolean;
  publicDir?: string;
  persistenceMode?: 'memory' | 'postgres' | 'postgres-auth-memory-rooms';
  onPasswordResetToken?: (notification: PasswordResetNotification) => void | Promise<void>;
  onError?: (error: unknown, req: IncomingMessage) => void;
  enablePresenceSweeper?: boolean;
  sseKeepAliveMs?: number;
}

export interface AvalonApp {
  server: Server;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  authService: AuthService;
  roomService: RoomService;
  rateLimiter: RateLimiter;
  eventHub: RoomEventHub;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const APP_VERSION = '1.0.0-rc.1';

function serveStaticFile(res: ServerResponse, publicDir: string, pathname: string): boolean {
  const root = resolve(publicDir);
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(root, relative);
  if (!candidate.startsWith(root + '/') && !candidate.startsWith(root + '\\') && candidate !== root) {
    return false;
  }
  const target = existsSync(candidate) && statSync(candidate).isFile()
    ? candidate
    : !extname(pathname) && existsSync(join(root, 'index.html'))
      ? join(root, 'index.html')
      : null;
  if (!target) return false;

  const content = readFileSync(target);
  const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', extname(target) === '.html' ? 'no-cache' : 'public, max-age=300');
  res.end(content);
  return true;
}

export function createAvalonServer(options: AvalonServerOptions = {}): AvalonApp {
  const authRepository = options.authRepository ?? new InMemoryAuthRepository();
  const authService = options.authService ?? new AuthService(authRepository, {
    onPasswordResetToken: options.onPasswordResetToken,
  });
  const roomService = options.roomService ?? new RoomService({ authService });
  const rateLimiter = new RateLimiter();
  const eventHub = new RoomEventHub();
  const unsubscribeEvents = roomService.subscribeAll((event) => {
    eventHub.broadcastRoomEvent(event);
  });
  const cookieSecure = Boolean(options.cookieSecure);
  const persistenceMode = options.persistenceMode ?? 'memory';
  const roomStore = options.roomStore;
  const realtimeMode = options.realtimeMode ?? 'sse';
  const publicDir = options.publicDir;

  // Per-room local mutex: prevents a shared in-memory RoomService instance from
  // being overwritten by a concurrent read hydration while a transactional write
  // is awaiting I/O. Cross-instance concurrency is serialized by the store row lock.
  const localRoomLocks = new Map<string, Promise<void>>();
  const withLocalRoomLock = async <T>(roomId: string, fn: () => Promise<T>): Promise<T> => {
    const previous = localRoomLocks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const tail = previous.then(() => gate);
    localRoomLocks.set(roomId, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (localRoomLocks.get(roomId) === tail) {
        localRoomLocks.delete(roomId);
      }
    }
  };

  const hydrateRoom = async (roomId: string): Promise<void> => {
    if (!roomStore) return;
    await withLocalRoomLock(roomId, async () => {
      const snap = await roomStore.loadRoom(roomId);
      if (snap) {
        roomService.importRoomSnapshot(snap);
        // Lazy presence expiry so serverless/polling deployments (no background
        // sweeper) report abandoned players and host transfers accurately.
        roomService.expireStalePresenceInRoom(roomId);
      }
    });
  };

  const withRoomWrite = async <T>(roomId: string, fn: () => T | Promise<T>): Promise<T> => {
    if (!roomStore) return fn();
    return withLocalRoomLock(roomId, () =>
      roomStore.withLockedRoom(roomId, async (current) => {
        if (!current) {
          throw new RoomError('La sala no existe.', 'NOT_FOUND', 404);
        }
        roomService.importRoomSnapshot(current);
        roomService.expireStalePresenceInRoom(roomId);
        const result = await fn();
        const next = roomService.exportRoomSnapshot(roomId);
        return { next: next ?? undefined, result };
      }),
    );
  };

  const sweeper = options.enablePresenceSweeper === false
    ? null
    : setInterval(() => {
        // With a persistent store, sweeps only touch in-memory state and would
        // be reverted by the next snapshot hydration; expiry is applied lazily
        // on every hydrated read/write instead.
        if (!roomStore) roomService.expireStalePresence();
        rateLimiter.cleanup();
      }, 30_000);
  if (sweeper) sweeper.unref();

  const keepAliveMs = options.sseKeepAliveMs ?? 25_000;
  const sseKeepAlive = options.enablePresenceSweeper === false
    ? null
    : setInterval(() => {
        eventHub.sendKeepAliveAll();
      }, keepAliveMs);
  if (sseKeepAlive) sseKeepAlive.unref();

  const enforceRate = (req: IncomingMessage, bucket: string, maxRequests: number, windowMs: number) => {
    const key = getClientKey(req);
    if (!rateLimiter.allow(bucket, key, { maxRequests, windowMs })) {
      throw new HttpError('Demasiadas solicitudes. Espera un momento antes de volver a intentarlo.', 429, 'RATE_LIMITED');
    }
  };

  const requireAuth = async (req: IncomingMessage) => {
    const token = extractSessionToken(req);
    return authService.requireSession(token);
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    applySecurityHeaders(res, { corsOrigin: options.corsOrigin });
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (!pathname.startsWith('/api/')) {
      if (publicDir && method === 'GET' && serveStaticFile(res, publicDir, pathname)) {
        return;
      }
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.' } });
      return;
    }

    try {
      // --- Health & Public Metadata ---
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          persistence: persistenceMode,
          realtime: realtimeMode,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/meta/roles') {
        sendJson(res, 200, {
          roles: ROLE_METADATA_ES,
          presets: RECOMMENDED_PRESETS,
          avatars: AVAILABLE_AVATARS,
          defaultLocale: 'es',
        });
        return;
      }

      // --- Authentication ---
      if (method === 'POST' && pathname === '/api/auth/register') {
        enforceRate(req, 'auth_register', 10, 60_000);
        const body = await readJsonBody(req);
        const result = await authService.register({
          email: body.email as string,
          password: body.password as string,
          displayName: body.displayName as string,
          avatarId: body.avatarId as string | undefined,
        });
        res.setHeader('Set-Cookie', buildSessionCookie(result.sessionToken, { maxAgeSeconds: 7 * 86400, secure: cookieSecure }));
        sendJson(res, 201, { user: result.user, expiresAt: result.expiresAt });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        enforceRate(req, 'auth_login', 15, 60_000);
        const body = await readJsonBody(req);
        const result = await authService.login({
          email: body.email as string,
          password: body.password as string,
        });
        res.setHeader('Set-Cookie', buildSessionCookie(result.sessionToken, { maxAgeSeconds: 7 * 86400, secure: cookieSecure }));
        sendJson(res, 200, { user: result.user, expiresAt: result.expiresAt });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        await authService.logout(extractSessionToken(req));
        res.setHeader('Set-Cookie', buildSessionCookie('', { maxAgeSeconds: 0, secure: cookieSecure }));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/password-reset/request') {
        enforceRate(req, 'auth_reset_req', 5, 60_000);
        const body = await readJsonBody(req);
        const result = await authService.requestPasswordReset(body.email as string);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/password-reset/confirm') {
        enforceRate(req, 'auth_reset_confirm', 10, 60_000);
        const body = await readJsonBody(req);
        const result = await authService.confirmPasswordReset(body.token as string, body.newPassword as string);
        sendJson(res, 200, result);
        return;
      }

      // --- Profile, History & Stats ---
      if (method === 'GET' && pathname === '/api/me') {
        const auth = await requireAuth(req);
        const stats = await authService.getStats(auth.user.userId);
        sendJson(res, 200, { user: auth.user, publicUser: toPublicUserDTO(auth.user), stats });
        return;
      }

      if (method === 'PATCH' && pathname === '/api/me') {
        const auth = await requireAuth(req);
        const body = await readJsonBody(req);
        const user = await authService.updateProfile(auth.user.userId, {
          displayName: body.displayName,
          avatarId: body.avatarId,
          locale: body.locale,
          preferences: body.preferences,
        });
        sendJson(res, 200, { user });
        return;
      }

      if (method === 'POST' && pathname === '/api/me/password') {
        const auth = await requireAuth(req);
        const body = await readJsonBody(req);
        await authService.changePassword(
          auth.user.userId,
          body.currentPassword as string,
          body.newPassword as string,
          auth.sessionId,
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/api/me/history') {
        const auth = await requireAuth(req);
        const limitParam = Number(url.searchParams.get('limit') ?? 25);
        const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, Math.trunc(limitParam)), 100) : 25;
        const history = await authService.getMatchHistory(auth.user.userId, limit);
        sendJson(res, 200, { history });
        return;
      }

      if (method === 'GET' && pathname === '/api/me/stats') {
        const auth = await requireAuth(req);
        const stats = await authService.getStats(auth.user.userId);
        sendJson(res, 200, { stats });
        return;
      }

      // --- Rooms & Gameplay ---
      if (method === 'GET' && pathname === '/api/rooms') {
        const auth = await requireAuth(req);
        const rooms = roomStore
          ? await roomStore.listRoomSummariesForUser(auth.user.userId)
          : roomService.listRoomsForUser(auth.user.userId);
        sendJson(res, 200, { rooms });
        return;
      }

      if (method === 'POST' && pathname === '/api/rooms') {
        enforceRate(req, 'room_create', 20, 60_000);
        const auth = await requireAuth(req);
        const body = await readJsonBody(req);
        const board = roomService.createRoom(auth.user, {
          config: body.config,
          nickname: typeof body.nickname === 'string' ? body.nickname : undefined,
        });
        if (roomStore) {
          const snap = roomService.exportRoomSnapshot(board.room.roomId);
          if (snap) await roomStore.insertRoom(snap);
        }
        sendJson(res, 201, board);
        return;
      }

      if (method === 'POST' && pathname === '/api/rooms/join') {
        enforceRate(req, 'room_join', 25, 60_000);
        const auth = await requireAuth(req);
        const body = await readJsonBody(req);
        const nickname = typeof body.nickname === 'string' ? body.nickname : undefined;
        let board;
        if (roomStore) {
          const rawCode = typeof body.roomCode === 'string' ? body.roomCode.trim().toUpperCase() : '';
          const targetId = rawCode ? await roomStore.getRoomIdByCode(rawCode) : null;
          if (!targetId) {
            throw new RoomError('No existe ninguna sala con ese código.', 'NOT_FOUND', 404);
          }
          board = await withRoomWrite(targetId, () =>
            roomService.joinRoomByCode(auth.user, rawCode, { nickname }),
          );
        } else {
          board = roomService.joinRoomByCode(auth.user, body.roomCode as string, { nickname });
        }
        sendJson(res, 200, board);
        return;
      }

      const roomMatch = /^\/api\/rooms\/([0-9a-f-]{36})\/(board|me|events|ready|config|leave|transfer-host|claim-host|start|commands|heartbeat)$/i.exec(pathname);
      if (roomMatch) {
        const auth = await requireAuth(req);
        const roomId = roomMatch[1];
        const action = roomMatch[2].toLowerCase();

        if (method === 'GET' && action === 'events') {
          if (realtimeMode === 'polling') {
            sendJson(res, 501, { error: { code: 'SSE_DISABLED', message: 'Este entorno usa sincronización por polling.' } });
            return;
          }
          await hydrateRoom(roomId);
          // Strictly authorizes room membership before opening the SSE stream.
          const snapshot = roomService.getPublicBoard(auth.user, roomId);
          const revision = snapshot.game?.revision ?? 0;
          eventHub.addClient({
            roomId,
            userId: auth.user.userId,
            res,
            initialEvent: {
              id: `${revision}:${Date.now()}`,
              event: 'snapshot',
              data: {
                type: 'SNAPSHOT',
                room: snapshot.room,
                game: snapshot.game,
                log: snapshot.log,
                myPlayerId: snapshot.myPlayerId,
              },
            },
            onFirstConnect: () => {
              roomService.setUserConnection(roomId, auth.user.userId, true);
            },
            onLastDisconnect: () => {
              roomService.setUserConnection(roomId, auth.user.userId, false);
            },
          });
          return;
        }

        if (method === 'GET' && action === 'board') {
          await hydrateRoom(roomId);
          sendJson(res, 200, roomService.getPublicBoard(auth.user, roomId));
          return;
        }
        if (method === 'GET' && action === 'me') {
          await hydrateRoom(roomId);
          sendJson(res, 200, roomService.getPrivateRoleView(auth.user, roomId));
          return;
        }
        if (method === 'POST' && action === 'ready') {
          const body = await readJsonBody(req);
          const result = await withRoomWrite(roomId, () => roomService.setReady(auth.user, roomId, body.ready as boolean));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'PATCH' && action === 'config') {
          const body = await readJsonBody(req);
          const result = await withRoomWrite(roomId, () => roomService.updateConfig(auth.user, roomId, body));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'leave') {
          const result = await withRoomWrite(roomId, () => roomService.leaveRoom(auth.user, roomId));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'transfer-host') {
          const body = await readJsonBody(req);
          const result = await withRoomWrite(roomId, () => roomService.transferHost(auth.user, roomId, body.targetPlayerId as string));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'claim-host') {
          const result = await withRoomWrite(roomId, () => roomService.claimHostWhenDisconnected(auth.user, roomId));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'start') {
          const result = await withRoomWrite(roomId, () => roomService.startGame(auth.user, roomId));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'heartbeat') {
          const result = await withRoomWrite(roomId, () => roomService.heartbeat(auth.user, roomId));
          sendJson(res, 200, result);
          return;
        }
        if (method === 'POST' && action === 'commands') {
          enforceRate(req, 'room_cmd', 60, 10_000);
          const body = await readJsonBody(req);
          const envelope: CommandEnvelope = {
            commandId: body.commandId as string,
            expectedRevision: body.expectedRevision as number,
            command: body.command as CommandEnvelope['command'],
          };
          const game = await withRoomWrite(roomId, () => roomService.executeCommand(auth.user, roomId, envelope));
          sendJson(res, 200, { game });
          return;
        }
      }

      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Endpoint no encontrado.' } });
    } catch (error) {
      const mapped = mapErrorToHttp(error);
      if (mapped.status >= 500 && options.onError) {
        options.onError(error, req);
      }
      sendJson(res, mapped.status, { error: { code: mapped.code, message: mapped.message } });
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  const close = () =>
    new Promise<void>((resolveClose) => {
      unsubscribeEvents();
      if (sweeper) clearInterval(sweeper);
      if (sseKeepAlive) clearInterval(sseKeepAlive);
      eventHub.closeAll();
      server.close(() => resolveClose());
    });

  return { server, handler: handleRequest, authService, roomService, rateLimiter, eventHub, close };
}
