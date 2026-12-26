import { createGameState, RoleId, validateRoleSetup } from '../game/rules';
import { VersionedGame } from '../game/server-contracts';
import { PgPoolLike } from './postgres-game-command-adapter';

export interface InitialPlayerInput {
  id: string;
  authUserId: string;
  nickname: string;
  role: RoleId;
}

export interface InitializeGameInput {
  roomId: string;
  roomCode: string;
  adminPlayerId: string;
  players: InitialPlayerInput[];
  /** Chosen server-side using a cryptographically secure RNG. */
  leaderIndex: number;
  config?: Record<string, unknown>;
}

export interface InitializedGame {
  roomId: string;
  roomCode: string;
  game: VersionedGame;
}

/**
 * Creates a complete first game snapshot atomically. The caller must authenticate
 * every authUserId and authorize room creation before calling this initializer.
 * Roles and leaderIndex must be generated on the trusted server, never by clients.
 */
export class PostgresGameInitializer {
  constructor(private readonly pool: PgPoolLike) {}

  async initialize(input: InitializeGameInput): Promise<InitializedGame> {
    validateInput(input);
    validateRoleSetup(input.players.length, input.players.map((p) => p.role));
    const admin = input.players.find((p) => p.id === input.adminPlayerId);
    if (!admin) throw new Error('El administrador debe pertenecer a la partida.');

    const players = input.players.map((p) => ({
      id: p.id,
      name: p.nickname.trim(),
      connected: true,
      ready: true,
    }));
    const state = createGameState(
      players,
      input.players.map((p) => ({ playerId: p.id, role: p.role })),
      input.leaderIndex,
    );
    const game: VersionedGame = { revision: 0, state, adminPlayerId: input.adminPlayerId };
    const leaderId = state.players[state.leaderIndex].id;
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query(
        `insert into app_private.rooms (id, room_code, status, admin_player_id, config, revision)
         values ($1, $2, 'ACTIVE', $3, $4::jsonb, 0)`,
        [input.roomId, input.roomCode, input.adminPlayerId, JSON.stringify(input.config ?? {})],
      );

      for (const player of input.players) {
        await client.query(
          `insert into app_private.players (id, room_id, auth_user_id, nickname, nickname_key, is_ready)
           values ($1, $2, $3, $4, lower(btrim($4)), true)`,
          [player.id, input.roomId, player.authUserId, player.nickname.trim()],
        );
      }

      await client.query(
        `insert into app_private.game_states
          (room_id, phase, leader_player_id, mission_number, failed_team_proposals,
           current_proposal_number, winner, state_payload)
         values ($1, $2::app_private.game_phase, $3, 1, 0, 1, null, $4::jsonb)`,
        [input.roomId, state.phase, leaderId, JSON.stringify(game)],
      );

      for (const player of input.players) {
        await client.query(
          `insert into app_private.player_secrets (room_id, player_id, role)
           values ($1, $2, $3::app_private.role_id)`,
          [input.roomId, player.id, player.role],
        );
        await client.query(
          `insert into app_private.player_presence (room_id, player_id, lease_expires_at)
           values ($1, $2, now() + interval '90 seconds')`,
          [input.roomId, player.id],
        );
      }

      await client.query('COMMIT');
      return { roomId: input.roomId, roomCode: input.roomCode, game };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
      throw error;
    } finally {
      client.release();
    }
  }
}

function validateInput(input: InitializeGameInput): void {
  if (!isUuid(input.roomId) || !isUuid(input.adminPlayerId)) throw new Error('UUID de sala o administrador no válido.');
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(input.roomCode)) throw new Error('El código de sala debe tener seis caracteres válidos.');
  if (!Array.isArray(input.players) || input.players.length < 5 || input.players.length > 10) {
    throw new Error('La partida necesita entre 5 y 10 jugadores.');
  }
  const ids = new Set<string>();
  const authIds = new Set<string>();
  const nicknames = new Set<string>();
  for (const player of input.players) {
    if (!isUuid(player.id) || !isUuid(player.authUserId)) throw new Error('UUID de jugador o usuario no válido.');
    if (ids.has(player.id) || authIds.has(player.authUserId)) throw new Error('Jugador o usuario duplicado.');
    ids.add(player.id);
    authIds.add(player.authUserId);
    const nickname = player.nickname.trim();
    if (nickname.length < 1 || nickname.length > 24) throw new Error('El apodo debe tener entre 1 y 24 caracteres.');
    const key = nickname.toLocaleLowerCase('es');
    if (nicknames.has(key)) throw new Error('Los apodos deben ser únicos en la sala.');
    nicknames.add(key);
  }
  if (!Number.isInteger(input.leaderIndex) || input.leaderIndex < 0 || input.leaderIndex >= input.players.length) {
    throw new Error('Líder inicial no válido.');
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
