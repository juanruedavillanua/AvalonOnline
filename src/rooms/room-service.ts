import { createHash, randomInt, randomUUID } from 'node:crypto';
import { AuthService } from '../auth/auth-service';
import { MatchEndedReason, UserProfile } from '../auth/types';
import { canonicalJsonStringify } from '../game/canonical-json';
import {
  ROLE_METADATA_ES,
  RoleSelectionOptions,
  buildRoleList,
  dealRoles,
  generateRoomCode,
  pickInitialLeaderIndex,
} from '../game/role-dealer';
import { RuleError, TeamVoteMode, createGameState, getSide } from '../game/rules';
import {
  CommandEnvelope,
  PublicGameDTO,
  RevisionConflictError,
  VersionedGame,
  applyAuthorizedCommand,
  toPrivatePlayerDTO,
  toPublicGameDTO,
} from '../game/server-contracts';
import { IdempotencyKeyReuseError } from '../persistence/postgres-game-command-adapter';
import { RoomSnapshotRecord, SerializedReceiptEntry } from './postgres-room-store';
import {
  DEFAULT_ROOM_CONFIG,
  PublicLogEntry,
  PublicLogEventType,
  RoomBoardResponse,
  RoomConfig,
  RoomError,
  RoomEvent,
  RoomParticipant,
  RoomPrivateRoleResponse,
  RoomStatus,
  RoomSummaryDTO,
} from './types';

interface ReceiptEntry {
  requestHashHex: string;
  response: PublicGameDTO;
}

interface InternalRoom {
  roomId: string;
  roomCode: string;
  status: RoomStatus;
  hostPlayerId: string;
  adminPlayerId: string;
  config: RoomConfig;
  participants: RoomParticipant[];
  game: VersionedGame | null;
  receipts: Map<string, ReceiptEntry>;
  log: PublicLogEntry[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  startedAt: string | null;
  historyRecorded: boolean;
}

export interface RoomServiceOptions {
  authService?: AuthService;
  random?: () => number;
  now?: () => Date;
  presenceLeaseMs?: number;
}

const DEFAULT_PRESENCE_LEASE_MS = 90_000;
const MAX_LOG_ENTRIES = 120;

export function secureRandomUnit(): number {
  return randomInt(0, 0x100000000) / 0x100000000;
}

function sha256Hex(canonical: string): string {
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function normalizeNicknameKey(nickname: string): string {
  return nickname.trim().toLowerCase();
}

function sanitizeNickname(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 24) {
    throw new RoomError('El apodo debe tener entre 1 y 24 caracteres.', 'BAD_REQUEST', 400);
  }
  return trimmed;
}

function normalizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') throw new RoomError('Código de sala no válido.', 'BAD_REQUEST', 400);
  const code = raw.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    throw new RoomError('El código de sala debe tener 6 caracteres válidos.', 'BAD_REQUEST', 400);
  }
  return code;
}

function validateRoleOptions(input: unknown, fallback: RoleSelectionOptions): RoleSelectionOptions {
  if (input === undefined) return { ...fallback };
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RoomError('La configuración de personajes no es válida.', 'BAD_REQUEST', 400);
  }
  const obj = input as Record<string, unknown>;
  return {
    usePercival: typeof obj.usePercival === 'boolean' ? obj.usePercival : Boolean(fallback.usePercival),
    useMorgana: typeof obj.useMorgana === 'boolean' ? obj.useMorgana : Boolean(fallback.useMorgana),
    useMordred: typeof obj.useMordred === 'boolean' ? obj.useMordred : Boolean(fallback.useMordred),
    useOberon: typeof obj.useOberon === 'boolean' ? obj.useOberon : Boolean(fallback.useOberon),
  };
}

function validateConfigPatch(patch: unknown, current: RoomConfig, currentPlayerCount: number): RoomConfig {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new RoomError('Configuración de sala no válida.', 'BAD_REQUEST', 400);
  }
  const obj = patch as Record<string, unknown>;
  const maxPlayers = obj.maxPlayers !== undefined ? Number(obj.maxPlayers) : current.maxPlayers;
  if (!Number.isInteger(maxPlayers) || maxPlayers < 5 || maxPlayers > 10) {
    throw new RoomError('El número de jugadores debe estar entre 5 y 10.', 'BAD_REQUEST', 400);
  }
  if (maxPlayers < currentPlayerCount) {
    throw new RoomError('No puedes reducir el máximo por debajo de los jugadores ya unidos.', 'CONFLICT', 409);
  }
  const teamVoteMode: TeamVoteMode =
    obj.teamVoteMode === undefined
      ? current.teamVoteMode
      : obj.teamVoteMode === 'ONLINE' || obj.teamVoteMode === 'ADMIN'
        ? obj.teamVoteMode
        : (() => { throw new RoomError('Modo de votación no válido.', 'BAD_REQUEST', 400); })();
  const isPrivate = typeof obj.isPrivate === 'boolean' ? obj.isPrivate : current.isPrivate;
  const roles = validateRoleOptions(obj.roles, current.roles);

  try {
    buildRoleList(maxPlayers, roles);
  } catch (err) {
    throw new RoomError(err instanceof Error ? err.message : 'Configuración de roles no válida.', 'BAD_REQUEST', 400);
  }

  return { maxPlayers, roles, teamVoteMode, isPrivate };
}

export class RoomService {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly codeIndex = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(event: RoomEvent) => void>>();
  private readonly globalListeners = new Set<(event: RoomEvent) => void>();
  private readonly authService?: AuthService;
  private readonly random: () => number;
  private readonly now: () => Date;
  private readonly presenceLeaseMs: number;

  constructor(options: RoomServiceOptions = {}) {
    this.authService = options.authService;
    this.random = options.random ?? secureRandomUnit;
    this.now = options.now ?? (() => new Date());
    this.presenceLeaseMs = options.presenceLeaseMs ?? DEFAULT_PRESENCE_LEASE_MS;
  }

  subscribe(roomId: string, listener: (event: RoomEvent) => void): () => void {
    let set = this.listeners.get(roomId);
    if (!set) {
      set = new Set();
      this.listeners.set(roomId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(roomId);
    };
  }

  subscribeAll(listener: (event: RoomEvent) => void): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  listRoomsForUser(userId: string): RoomSummaryDTO[] {
    const out: RoomSummaryDTO[] = [];
    for (const room of this.rooms.values()) {
      if (room.participants.some((p) => p.userId === userId)) {
        out.push(this.toRoomSummary(room));
      }
    }
    return out.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  }

  createRoom(user: UserProfile, input: { config?: unknown; nickname?: string } = {}): RoomBoardResponse {
    const nickname = sanitizeNickname(input.nickname ?? user.displayName);
    const config = input.config !== undefined
      ? validateConfigPatch(input.config, DEFAULT_ROOM_CONFIG, 1)
      : { ...DEFAULT_ROOM_CONFIG, roles: { ...DEFAULT_ROOM_CONFIG.roles } };

    const roomId = randomUUID();
    const roomCode = this.allocateUniqueRoomCode();
    const playerId = randomUUID();
    const nowIso = this.now().toISOString();

    const host: RoomParticipant = {
      playerId,
      userId: user.userId,
      nickname,
      avatarId: user.avatarId,
      ready: true,
      connected: true,
      joinedAt: nowIso,
      lastSeenAt: nowIso,
    };

    const room: InternalRoom = {
      roomId,
      roomCode,
      status: 'LOBBY',
      hostPlayerId: playerId,
      adminPlayerId: playerId,
      config,
      participants: [host],
      game: null,
      receipts: new Map(),
      log: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      lastActivityAt: nowIso,
      startedAt: null,
      historyRecorded: false,
    };

    this.appendLog(room, 'ROOM_CREATED', `${nickname} ha creado la sala ${roomCode}.`);
    this.rooms.set(roomId, room);
    this.codeIndex.set(roomCode, roomId);
    return this.buildBoardResponse(room, playerId);
  }

  joinRoomByCode(user: UserProfile, rawCode: string, input: { nickname?: string } = {}): RoomBoardResponse {
    const code = normalizeRoomCode(rawCode);
    const roomId = this.codeIndex.get(code);
    if (!roomId) throw new RoomError('No existe ninguna sala con ese código.', 'NOT_FOUND', 404);
    const room = this.rooms.get(roomId);
    if (!room) throw new RoomError('No existe ninguna sala con ese código.', 'NOT_FOUND', 404);

    const nowIso = this.now().toISOString();
    const existing = room.participants.find((p) => p.userId === user.userId);
    if (existing) {
      existing.connected = true;
      existing.lastSeenAt = nowIso;
      existing.avatarId = user.avatarId;
      this.syncPlayerConnectionInGame(room, existing.playerId, true);
      room.updatedAt = nowIso;
      room.lastActivityAt = nowIso;
      this.emit(room, 'PRESENCE_UPDATED');
      return this.buildBoardResponse(room, existing.playerId);
    }

    if (room.status !== 'LOBBY') {
      throw new RoomError('La partida ya ha comenzado o ha finalizado.', 'ALREADY_STARTED', 409);
    }
    if (room.participants.length >= room.config.maxPlayers) {
      throw new RoomError('La sala está completa.', 'ROOM_FULL', 409);
    }

    let nickname = sanitizeNickname(input.nickname ?? user.displayName);
    if (room.participants.some((p) => normalizeNicknameKey(p.nickname) === normalizeNicknameKey(nickname))) {
      // Disambiguate automatically only when user didn't pass a custom nickname collision
      if (input.nickname) {
        throw new RoomError('Ese apodo ya está en uso en la sala.', 'CONFLICT', 409);
      }
      let suffix = 2;
      while (room.participants.some((p) => normalizeNicknameKey(p.nickname) === normalizeNicknameKey(`${nickname.slice(0, 21)} ${suffix}`))) {
        suffix += 1;
      }
      nickname = `${nickname.slice(0, 21)} ${suffix}`;
    }

    const playerId = randomUUID();
    room.participants.push({
      playerId,
      userId: user.userId,
      nickname,
      avatarId: user.avatarId,
      ready: false,
      connected: true,
      joinedAt: nowIso,
      lastSeenAt: nowIso,
    });
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    this.appendLog(room, 'PLAYER_JOINED', `${nickname} se ha unido a la sala.`);
    this.emit(room, 'ROOM_UPDATED');
    return this.buildBoardResponse(room, playerId);
  }

  leaveRoom(user: UserProfile, roomId: string): { left: true; roomStatus: RoomStatus } {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    const nowIso = this.now().toISOString();

    if (room.status === 'LOBBY') {
      room.participants = room.participants.filter((p) => p.playerId !== participant.playerId);
      this.appendLog(room, 'PLAYER_LEFT', `${participant.nickname} ha abandonado la sala.`);
      if (room.participants.length === 0) {
        room.status = 'CANCELLED';
        this.codeIndex.delete(room.roomCode);
      } else if (room.hostPlayerId === participant.playerId) {
        const nextHost = room.participants.find((p) => p.connected) ?? room.participants[0];
        room.hostPlayerId = nextHost.playerId;
        room.adminPlayerId = nextHost.playerId;
        this.appendLog(room, 'HOST_CHANGED', `${nextHost.nickname} es ahora el anfitrión de la sala.`);
      }
    } else {
      participant.connected = false;
      this.syncPlayerConnectionInGame(room, participant.playerId, false);
    }

    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    this.emit(room, 'ROOM_UPDATED');
    return { left: true, roomStatus: room.status };
  }

  setReady(user: UserProfile, roomId: string, ready: boolean): RoomBoardResponse {
    if (typeof ready !== 'boolean') {
      throw new RoomError('El estado de preparación debe ser booleano.', 'BAD_REQUEST', 400);
    }
    const room = this.requireRoom(roomId);
    if (room.status !== 'LOBBY') {
      throw new RoomError('Solo se puede cambiar la preparación en la sala de espera.', 'ALREADY_STARTED', 409);
    }
    const participant = this.requireParticipant(room, user.userId);
    participant.ready = ready;
    participant.connected = true;
    participant.lastSeenAt = this.now().toISOString();
    room.updatedAt = participant.lastSeenAt;
    room.lastActivityAt = participant.lastSeenAt;
    this.emit(room, 'ROOM_UPDATED');
    return this.buildBoardResponse(room, participant.playerId);
  }

  updateConfig(user: UserProfile, roomId: string, patch: unknown): RoomBoardResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (room.status !== 'LOBBY') {
      throw new RoomError('La configuración no puede cambiarse con la partida iniciada.', 'ALREADY_STARTED', 409);
    }
    if (participant.playerId !== room.hostPlayerId) {
      throw new RoomError('Solo el anfitrión puede configurar la partida.', 'FORBIDDEN', 403);
    }
    room.config = validateConfigPatch(patch, room.config, room.participants.length);
    const nowIso = this.now().toISOString();
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    const modeLabel = room.config.teamVoteMode === 'ONLINE' ? 'votación online' : 'votación por administrador';
    this.appendLog(room, 'CONFIG_UPDATED', `Configuración actualizada (${room.config.maxPlayers} jugadores, ${modeLabel}).`);
    this.emit(room, 'ROOM_UPDATED');
    return this.buildBoardResponse(room, participant.playerId);
  }

  transferHost(user: UserProfile, roomId: string, targetPlayerId: string): RoomBoardResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (room.status !== 'LOBBY') {
      throw new RoomError('La transferencia manual de anfitrión solo está disponible en el lobby.', 'CONFLICT', 409);
    }
    if (participant.playerId !== room.hostPlayerId) {
      throw new RoomError('Solo el anfitrión actual puede transferir el control.', 'FORBIDDEN', 403);
    }
    const target = room.participants.find((p) => p.playerId === targetPlayerId);
    if (!target) throw new RoomError('El jugador destino no está en la sala.', 'NOT_FOUND', 404);
    room.hostPlayerId = target.playerId;
    room.adminPlayerId = target.playerId;
    const nowIso = this.now().toISOString();
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    this.appendLog(room, 'HOST_CHANGED', `${target.nickname} es ahora el anfitrión de la sala.`);
    this.emit(room, 'ROOM_UPDATED');
    return this.buildBoardResponse(room, participant.playerId);
  }

  claimHostWhenDisconnected(user: UserProfile, roomId: string): RoomBoardResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (!participant.connected) {
      throw new RoomError('Debes estar conectado para asumir el control.', 'FORBIDDEN', 403);
    }
    const currentHost = room.participants.find((p) => p.playerId === room.hostPlayerId);
    if (currentHost && currentHost.connected) {
      throw new RoomError('El anfitrión actual sigue conectado.', 'CONFLICT', 409);
    }
    if (room.status === 'ACTIVE' && room.game) {
      throw new RoomError('En partida activa utiliza el comando CLAIM_TEMPORARY_ADMIN.', 'CONFLICT', 409);
    }
    if (room.status !== 'LOBBY') {
      throw new RoomError('No se puede reclamar el control en este estado.', 'CONFLICT', 409);
    }
    room.hostPlayerId = participant.playerId;
    room.adminPlayerId = participant.playerId;
    const nowIso = this.now().toISOString();
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    this.appendLog(room, 'HOST_CHANGED', `${participant.nickname} ha asumido el control tras la desconexión del anfitrión.`);
    this.emit(room, 'ROOM_UPDATED');
    return this.buildBoardResponse(room, participant.playerId);
  }

  heartbeat(user: UserProfile, roomId: string): { connected: true; lastSeenAt: string } {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    const nowIso = this.now().toISOString();
    const wasDisconnected = !participant.connected;
    participant.connected = true;
    participant.lastSeenAt = nowIso;
    this.syncPlayerConnectionInGame(room, participant.playerId, true);
    if (wasDisconnected) {
      this.emit(room, 'PRESENCE_UPDATED');
    }
    return { connected: true, lastSeenAt: nowIso };
  }

  setUserConnection(roomId: string, userId: string, connected: boolean): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const participant = room.participants.find((p) => p.userId === userId);
    if (!participant || participant.connected === connected) return;
    participant.connected = connected;
    if (connected) participant.lastSeenAt = this.now().toISOString();
    this.syncPlayerConnectionInGame(room, participant.playerId, connected);
    this.emit(room, 'PRESENCE_UPDATED');
  }

  /**
   * Marks players whose presence lease expired as disconnected inside one
   * already-hydrated room without emitting events or touching persistence.
   * Used by stateless/serverless deployments to apply lazy presence expiry
   * when a snapshot is loaded from the database. Returns count updated.
   */
  expireStalePresenceInRoom(roomId: string): number {
    const room = this.rooms.get(roomId);
    if (!room) return 0;
    return this.expireRoomPresence(room);
  }

  /** Marks players whose presence lease expired as disconnected. Returns count updated. */
  expireStalePresence(): number {
    let changed = 0;
    for (const room of this.rooms.values()) {
      const roomChanged = this.expireRoomPresence(room);
      if (roomChanged > 0) {
        changed += roomChanged;
        this.emit(room, 'PRESENCE_UPDATED');
      }
    }
    return changed;
  }

  private expireRoomPresence(room: InternalRoom): number {
    const cutoff = this.now().getTime() - this.presenceLeaseMs;
    let changed = 0;
    for (const p of room.participants) {
      if (p.connected && Date.parse(p.lastSeenAt) < cutoff) {
        p.connected = false;
        this.syncPlayerConnectionInGame(room, p.playerId, false);
        changed += 1;
      }
    }
    return changed;
  }

  startGame(user: UserProfile, roomId: string): RoomBoardResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (room.status !== 'LOBBY') {
      throw new RoomError('La partida ya ha comenzado.', 'ALREADY_STARTED', 409);
    }
    if (participant.playerId !== room.hostPlayerId) {
      throw new RoomError('Solo el anfitrión puede iniciar la partida.', 'FORBIDDEN', 403);
    }
    const count = room.participants.length;
    if (count < 5 || count > 10) {
      throw new RoomError('Se necesitan entre 5 y 10 jugadores para iniciar la partida.', 'BAD_REQUEST', 400);
    }
    const unready = room.participants.filter((p) => p.playerId !== room.hostPlayerId && !p.ready);
    if (unready.length > 0) {
      throw new RoomError('Todos los jugadores deben estar preparados antes de empezar.', 'CONFLICT', 409);
    }

    let roleList;
    try {
      roleList = buildRoleList(count, room.config.roles);
    } catch (err) {
      throw new RoomError(
        err instanceof Error ? err.message : 'La configuración de roles no es compatible con este número de jugadores.',
        'BAD_REQUEST',
        400,
      );
    }

    const playerIds = room.participants.map((p) => p.playerId);
    const assignments = dealRoles(playerIds, roleList, this.random);
    const leaderIndex = pickInitialLeaderIndex(count, this.random);
    const gameState = createGameState(
      room.participants.map((p) => ({
        id: p.playerId,
        name: p.nickname,
        connected: p.connected,
        ready: true,
      })),
      assignments,
      leaderIndex,
      { teamVoteMode: room.config.teamVoteMode },
    );

    const nowIso = this.now().toISOString();
    room.game = {
      revision: 0,
      adminPlayerId: room.adminPlayerId,
      state: gameState,
    };
    room.status = 'ACTIVE';
    room.startedAt = nowIso;
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    const leaderName = room.participants[leaderIndex].nickname;
    this.appendLog(
      room,
      'GAME_STARTED',
      `La partida ha comenzado con ${count} jugadores. ${leaderName} es el primer líder.`,
      1,
    );
    this.emit(room, 'GAME_STARTED');
    return this.buildBoardResponse(room, participant.playerId);
  }

  getPublicBoard(user: UserProfile, roomId: string): RoomBoardResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    return this.buildBoardResponse(room, participant.playerId);
  }

  getPrivateRoleView(user: UserProfile, roomId: string): RoomPrivateRoleResponse {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (!room.game) {
      throw new RoomError('La partida aún no ha comenzado.', 'GAME_NOT_ACTIVE', 409);
    }
    const roleView = toPrivatePlayerDTO(room.game, { playerId: participant.playerId });
    const seesPlayers = roleView.initialKnowledge.sees
      .map((id) => room.participants.find((p) => p.playerId === id))
      .filter((p): p is RoomParticipant => Boolean(p))
      .map((p) => ({ playerId: p.playerId, nickname: p.nickname, avatarId: p.avatarId }));
    return {
      roleView,
      metadata: ROLE_METADATA_ES[roleView.role],
      seesPlayers,
    };
  }

  async executeCommand(user: UserProfile, roomId: string, envelope: CommandEnvelope): Promise<PublicGameDTO> {
    const room = this.requireRoom(roomId);
    const participant = this.requireParticipant(room, user.userId);
    if (!room.game) {
      throw new RoomError('La partida aún no ha comenzado.', 'GAME_NOT_ACTIVE', 409);
    }
    if (!envelope || typeof envelope !== 'object' || typeof envelope.commandId !== 'string' || !envelope.commandId.trim()) {
      throw new RuleError('commandId es obligatorio.');
    }

    const requestHashHex = sha256Hex(canonicalJsonStringify(envelope));
    const receiptKey = `${participant.playerId}:${envelope.commandId}`;
    const existingReceipt = room.receipts.get(receiptKey);
    if (existingReceipt) {
      if (existingReceipt.requestHashHex !== requestHashHex) {
        throw new IdempotencyKeyReuseError();
      }
      return existingReceipt.response;
    }

    const prevGame = room.game;
    const nextGame = applyAuthorizedCommand(prevGame, { playerId: participant.playerId }, envelope, this.random);
    const dto = toPublicGameDTO(nextGame);

    room.game = nextGame;
    room.adminPlayerId = nextGame.adminPlayerId;
    if (nextGame.state.phase === 'FINISHED') {
      room.status = 'FINISHED';
    } else if (nextGame.state.phase === 'CANCELLED') {
      room.status = 'CANCELLED';
    }
    room.receipts.set(receiptKey, { requestHashHex, response: dto });

    const nowIso = this.now().toISOString();
    room.updatedAt = nowIso;
    room.lastActivityAt = nowIso;
    participant.lastSeenAt = nowIso;

    this.logTransition(room, prevGame, nextGame, participant, envelope);
    if (nextGame.state.phase === 'FINISHED' && !room.historyRecorded) {
      room.historyRecorded = true;
      await this.persistFinishedMatch(room);
    }

    this.emit(room, 'ROOM_UPDATED');
    return dto;
  }

  private async persistFinishedMatch(room: InternalRoom): Promise<void> {
    if (!this.authService || !room.game || !room.game.state.winner) return;
    const s = room.game.state;
    const winner = s.winner;
    if (!winner) return;
    let endedReason: MatchEndedReason = 'MISSIONS_EVIL';
    if (s.failedTeamProposals >= 5) endedReason = 'FIVE_REJECTIONS';
    else if (s.assassinationCorrect === true) endedReason = 'ASSASSINATION_SUCCESS';
    else if (s.assassinationCorrect === false) endedReason = 'ASSASSINATION_FAILED';

    const players = s.roles.map((r) => {
      const part = room.participants.find((p) => p.playerId === r.playerId);
      const side = getSide(r.role);
      return {
        userId: part?.userId ?? r.playerId,
        nickname: part?.nickname ?? r.playerId,
        role: r.role,
        side,
        won: side === winner,
      };
    });

    await this.authService.recordFinishedMatch({
      roomId: room.roomId,
      roomCode: room.roomCode,
      playerCount: s.playerCount,
      winner,
      assassinationCorrect: s.assassinationCorrect ?? null,
      endedReason,
      startedAt: room.startedAt,
      finishedAt: this.now().toISOString(),
      players,
    });
  }

  private logTransition(
    room: InternalRoom,
    prev: VersionedGame,
    next: VersionedGame,
    actor: RoomParticipant,
    envelope: CommandEnvelope,
  ): void {
    const nameOf = (id: string) => room.participants.find((p) => p.playerId === id)?.nickname ?? 'Jugador';
    const m = prev.state.missionNumber;
    switch (envelope.command.type) {
      case 'PROPOSE_TEAM': {
        const names = envelope.command.playerIds.map(nameOf).join(', ');
        this.appendLog(room, 'TEAM_PROPOSED', `${actor.nickname} propone para la misión ${m}: ${names}.`, m);
        break;
      }
      case 'SUBMIT_TEAM_VOTE': {
        if (next.state.phase === 'TEAM_VOTE_RESULT') {
          const count = Object.keys(next.state.privateTeamVotes ?? {}).length;
          this.appendLog(room, 'TEAM_VOTE_SUBMITTED', `${actor.nickname} ha votado la propuesta (${count}/${next.state.playerCount}).`, m);
        } else if (next.state.lastTeamVote) {
          const v = next.state.lastTeamVote;
          const verb = v.approved ? 'aprobado' : 'rechazado';
          this.appendLog(room, 'TEAM_VOTE_RESOLVED', `Equipo ${verb} (${v.approvedCount} a favor, ${v.rejectedCount} en contra).`, m);
        }
        break;
      }
      case 'RECORD_TEAM_VOTE': {
        const verb = envelope.command.approved ? 'aprobado' : 'rechazado';
        this.appendLog(room, 'TEAM_VOTE_RESOLVED', `Resultado registrado: equipo ${verb}.`, m);
        break;
      }
      case 'SUBMIT_MISSION_VOTE': {
        const count = Object.keys(next.state.privateMissionVotes).length;
        const total = next.state.proposedTeam.length;
        this.appendLog(room, 'MISSION_VOTE_SUBMITTED', `Voto secreto registrado en la misión ${m} (${count}/${total}).`, m);
        break;
      }
      case 'BEGIN_MISSION_REVEAL':
        this.appendLog(room, 'MISSION_REVEAL_STARTED', `Comienza la revelación anónima de la misión ${m}.`, m);
        break;
      case 'REVEAL_NEXT_MISSION_CARD': {
        const rev = next.state.missionReveal;
        const last = rev?.revealedVotes[rev.revealedVotes.length - 1];
        const cardLabel = last === 'SUCCESS' ? 'ÉXITO' : 'FRACASO';
        this.appendLog(room, 'MISSION_CARD_REVEALED', `Carta revelada: ${cardLabel}.`, m);
        break;
      }
      case 'RESOLVE_REVEALED_MISSION': {
        const rec = next.state.missions.find((x) => x.number === m);
        const resLabel = rec?.result === 'SUCCESS' ? 'EXITOSA' : 'FALLIDA';
        this.appendLog(room, 'MISSION_RESOLVED', `Misión ${m} ${resLabel} (${rec?.successCount ?? 0} éxitos, ${rec?.failCount ?? 0} fracasos).`, m);
        break;
      }
      case 'ASSASSINATE': {
        const target = nameOf(envelope.command.targetPlayerId);
        const outcome = next.state.assassinationCorrect ? '¡Era Merlín!' : 'No era Merlín.';
        this.appendLog(room, 'ASSASSINATION_ATTEMPT', `El Asesino señala a ${target}. ${outcome}`, m);
        break;
      }
      case 'CLAIM_TEMPORARY_ADMIN':
        this.appendLog(room, 'ADMIN_CLAIMED', `${actor.nickname} ha asumido la administración temporal.`);
        break;
      case 'CANCEL_GAME':
        this.appendLog(room, 'GAME_CANCELLED', `La partida ha sido cancelada por ${actor.nickname}.`);
        break;
    }
    if (next.state.phase === 'FINISHED' && prev.state.phase !== 'FINISHED') {
      const winnerLabel = next.state.winner === 'GOOD' ? 'el Bien' : 'el Mal';
      this.appendLog(room, 'GAME_FINISHED', `Partida finalizada. Gana ${winnerLabel}.`);
    }
  }

  private appendLog(room: InternalRoom, type: PublicLogEventType, message: string, missionNumber?: number): void {
    room.log.push({
      id: randomUUID(),
      timestamp: this.now().toISOString(),
      type,
      message,
      ...(missionNumber !== undefined ? { missionNumber } : {}),
    });
    if (room.log.length > MAX_LOG_ENTRIES) {
      room.log.splice(0, room.log.length - MAX_LOG_ENTRIES);
    }
  }

  private syncPlayerConnectionInGame(room: InternalRoom, playerId: string, connected: boolean): void {
    if (!room.game) return;
    room.game = {
      ...room.game,
      state: {
        ...room.game.state,
        players: room.game.state.players.map((p) => (p.id === playerId ? { ...p, connected } : p)),
      },
    };
  }

  private allocateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      const code = generateRoomCode(this.random);
      if (!this.codeIndex.has(code)) return code;
    }
    throw new RoomError('No se pudo generar un código de sala único.', 'CONFLICT', 409);
  }

  private requireRoom(roomId: string): InternalRoom {
    const room = this.rooms.get(roomId);
    if (!room) throw new RoomError('La sala no existe.', 'NOT_FOUND', 404);
    return room;
  }

  private requireParticipant(room: InternalRoom, userId: string): RoomParticipant {
    const p = room.participants.find((x) => x.userId === userId);
    if (!p) throw new RoomError('No tienes acceso a esta sala.', 'FORBIDDEN', 403);
    return p;
  }

  private toRoomSummary(room: InternalRoom): RoomSummaryDTO {
    return {
      roomId: room.roomId,
      roomCode: room.roomCode,
      status: room.status,
      hostPlayerId: room.hostPlayerId,
      adminPlayerId: room.adminPlayerId,
      config: { ...room.config, roles: { ...room.config.roles } },
      participants: room.participants.map((p) => ({
        playerId: p.playerId,
        userId: p.userId,
        nickname: p.nickname,
        avatarId: p.avatarId,
        ready: p.ready,
        connected: p.connected,
        isHost: p.playerId === room.hostPlayerId,
      })),
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      lastActivityAt: room.lastActivityAt,
    };
  }

  private buildBoardResponse(room: InternalRoom, myPlayerId: string): RoomBoardResponse {
    return {
      room: this.toRoomSummary(room),
      game: room.game ? toPublicGameDTO(room.game) : null,
      log: room.log.map((entry) => ({ ...entry })),
      myPlayerId,
    };
  }

  exportRoomSnapshot(roomId: string): RoomSnapshotRecord | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const receipts: Record<string, SerializedReceiptEntry> = {};
    for (const [k, v] of room.receipts.entries()) {
      receipts[k] = { requestHashHex: v.requestHashHex, response: v.response };
    }
    return {
      roomId: room.roomId,
      roomCode: room.roomCode,
      status: room.status,
      hostPlayerId: room.hostPlayerId,
      adminPlayerId: room.adminPlayerId,
      config: { ...room.config, roles: { ...room.config.roles } },
      participants: room.participants.map((p) => ({ ...p })),
      game: room.game ? structuredClone(room.game) : null,
      receipts,
      log: room.log.map((entry) => ({ ...entry })),
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      lastActivityAt: room.lastActivityAt,
      startedAt: room.startedAt,
      historyRecorded: room.historyRecorded,
    };
  }

  importRoomSnapshot(snapshot: RoomSnapshotRecord): void {
    const receipts = new Map<string, ReceiptEntry>();
    for (const [k, v] of Object.entries(snapshot.receipts ?? {})) {
      receipts.set(k, { requestHashHex: v.requestHashHex, response: v.response });
    }
    const existing = this.rooms.get(snapshot.roomId);
    if (existing && existing.roomCode !== snapshot.roomCode) {
      this.codeIndex.delete(existing.roomCode);
    }
    const internal: InternalRoom = {
      roomId: snapshot.roomId,
      roomCode: snapshot.roomCode,
      status: snapshot.status,
      hostPlayerId: snapshot.hostPlayerId,
      adminPlayerId: snapshot.adminPlayerId,
      config: { ...snapshot.config, roles: { ...snapshot.config.roles } },
      participants: snapshot.participants.map((p) => ({ ...p })),
      game: snapshot.game ? structuredClone(snapshot.game) : null,
      receipts,
      log: (snapshot.log ?? []).map((entry) => ({ ...entry })),
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
      lastActivityAt: snapshot.lastActivityAt,
      startedAt: snapshot.startedAt ?? null,
      historyRecorded: Boolean(snapshot.historyRecorded),
    };
    this.rooms.set(internal.roomId, internal);
    this.codeIndex.set(internal.roomCode, internal.roomId);
  }

  private emit(room: InternalRoom, type: RoomEvent['type']): void {
    const set = this.listeners.get(room.roomId);
    if ((!set || set.size === 0) && this.globalListeners.size === 0) return;
    const payload = {
      type,
      roomId: room.roomId,
      board: {
        room: this.toRoomSummary(room),
        game: room.game ? toPublicGameDTO(room.game) : null,
        log: room.log.map((entry) => ({ ...entry })),
      },
    };
    if (set) {
      for (const listener of set) {
        try {
          listener(payload);
        } catch {
          // Never allow listener errors to break domain transitions.
        }
      }
    }
    for (const listener of this.globalListeners) {
      try {
        listener(payload);
      } catch {
        // Never allow listener errors to break domain transitions.
      }
    }
  }
}

export { RevisionConflictError };
