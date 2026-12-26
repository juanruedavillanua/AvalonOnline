import { IncomingMessage, ServerResponse } from 'node:http';
import { AuthError } from '../auth/types';
import { RuleError } from '../game/rules';
import { AuthorizationError, RevisionConflictError } from '../game/server-contracts';
import { IdempotencyKeyReuseError, PersistedGameMissingError } from '../persistence/postgres-game-command-adapter';
import { RoomError } from '../rooms/types';

export const SESSION_COOKIE_NAME = 'avalon_session';
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export class HttpError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export function applySecurityHeaders(res: ServerResponse, opts: { corsOrigin?: string } = {}): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'",
  );
  if (opts.corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', opts.corsOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

export async function readJsonBody(req: IncomingMessage, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError('La petición excede el tamaño máximo permitido.', 413, 'PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError('El cuerpo JSON no es válido.', 400, 'INVALID_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError('El cuerpo debe ser un objeto JSON.', 400, 'INVALID_JSON');
  }
  return parsed as Record<string, unknown>;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function extractSessionToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] ?? null;
}

export function buildSessionCookie(token: string, opts: { maxAgeSeconds: number; secure: boolean }): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`,
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function getClientKey(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown';
}

export function mapErrorToHttp(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof HttpError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof AuthError) return { status: error.httpStatus, code: error.code, message: error.message };
  if (error instanceof RoomError) return { status: error.httpStatus, code: error.code, message: error.message };
  if (error instanceof AuthorizationError) return { status: 403, code: 'FORBIDDEN', message: error.message };
  if (error instanceof RevisionConflictError) return { status: 409, code: 'REVISION_CONFLICT', message: error.message };
  if (error instanceof IdempotencyKeyReuseError) return { status: 409, code: 'IDEMPOTENCY_CONFLICT', message: error.message };
  if (error instanceof PersistedGameMissingError) return { status: 404, code: 'NOT_FOUND', message: error.message };
  if (error instanceof RuleError) return { status: 400, code: 'RULE_ERROR', message: error.message };
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Error interno del servidor.' };
}
