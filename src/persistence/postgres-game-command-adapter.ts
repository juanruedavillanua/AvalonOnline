import { AuthenticatedActor, CommandEnvelope, RevisionConflictError, VersionedGame } from '../game/server-contracts';

/** Minimal structural subset of node-postgres; avoids coupling the domain to pg. */
export interface PgQueryResult<Row = Record<string, unknown>> { rows: Row[]; rowCount: number | null }
export interface PgClientLike {
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<PgQueryResult<Row>>;
  release(): void;
}
export interface PgPoolLike { connect(): Promise<PgClientLike> }

export class IdempotencyKeyReuseError extends Error {
  constructor() { super('commandId ya fue utilizado con un contenido diferente.'); this.name = 'IdempotencyKeyReuseError'; }
}
export class PersistedGameMissingError extends Error {
  constructor(message = 'No existe un estado de partida persistido para esta sala.') { super(message); this.name = 'PersistedGameMissingError'; }
}

export interface CommandExecution<T> {
  next: VersionedGame;
  response: T;
}

/**
 * PostgreSQL transaction boundary for one already-authenticated actor.
 * requestHashHex must be SHA-256 of a canonical serialization of the complete
 * envelope. Authentication/session-to-player resolution happens before here.
 */
export class PostgresGameCommandAdapter {
  constructor(private readonly pool: PgPoolLike) {}

  async execute<T>(args: {
    roomId: string;
    actor: AuthenticatedActor;
    envelope: CommandEnvelope;
    requestHashHex: string;
    transition: (current: VersionedGame, actor: AuthenticatedActor, envelope: CommandEnvelope) => CommandExecution<T>;
  }): Promise<T> {
    const { roomId, actor, envelope, requestHashHex, transition } = args;
    if (!isUuid(roomId) || !isUuid(actor.playerId) || !isUuid(envelope.commandId)) throw new Error('Identificadores UUID no válidos.');
    if (!/^[0-9a-f]{64}$/i.test(requestHashHex)) throw new Error('requestHashHex debe ser SHA-256 hexadecimal.');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const roomResult = await client.query<{
        revision: string | number; admin_player_id: string | null;
      }>(`select revision, admin_player_id from app_private.rooms where id = $1 for update`, [roomId]);
      const room = roomResult.rows[0];
      if (!room) throw new PersistedGameMissingError('La sala no existe.');

      // The room lock serializes receipt lookup and command execution for this room.
      const receiptResult = await client.query<{ request_hash_hex: string; response_payload: T }>(
        `select encode(request_hash, 'hex') as request_hash_hex, response_payload
           from app_private.command_receipts
          where room_id = $1 and actor_player_id = $2 and command_id = $3`,
        [roomId, actor.playerId, envelope.commandId],
      );
      const receipt = receiptResult.rows[0];
      if (receipt) {
        if (receipt.request_hash_hex.toLowerCase() !== requestHashHex.toLowerCase()) throw new IdempotencyKeyReuseError();
        await client.query('COMMIT');
        return receipt.response_payload;
      }

      const revision = Number(room.revision);
      if (!Number.isSafeInteger(revision)) throw new Error('La revisión persistida excede el rango seguro de JavaScript.');
      if (revision !== envelope.expectedRevision) throw new RevisionConflictError();

      const stateResult = await client.query<{ state_payload: VersionedGame | string }>(
        `select state_payload from app_private.game_states where room_id = $1`, [roomId]);
      const stored = stateResult.rows[0]?.state_payload;
      if (!stored) throw new PersistedGameMissingError('La sala aún no tiene state_payload inicializado.');
      const current = typeof stored === 'string' ? JSON.parse(stored) as VersionedGame : stored;
      if (current.revision !== revision || current.adminPlayerId !== room.admin_player_id) {
        throw new Error('Inconsistencia entre el snapshot y los metadatos de la sala.');
      }

      const { next, response } = transition(current, actor, envelope);
      if (next.revision !== revision + 1) throw new Error('La transición debe incrementar la revisión exactamente en uno.');
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        throw new Error('La respuesta idempotente debe ser un objeto JSON.');
      }
      const leader = next.state.players[next.state.leaderIndex]?.id;
      if (!leader) throw new Error('El nuevo estado no contiene un líder válido.');
      if (!next.state.players.some((p) => p.id === next.adminPlayerId)) {
        throw new Error('El administrador del nuevo estado no pertenece a la partida.');
      }
      const roomStatus = next.state.phase === 'FINISHED'
        ? 'FINISHED'
        : next.state.phase === 'CANCELLED'
          ? 'CANCELLED'
          : 'ACTIVE';

      const stateUpdate = await client.query(
        `update app_private.game_states
            set phase = $2::app_private.game_phase,
                leader_player_id = $3,
                mission_number = $4,
                failed_team_proposals = $5,
                current_proposal_number = $6,
                winner = $7,
                state_payload = $8::jsonb,
                updated_at = now()
          where room_id = $1`,
        [roomId, next.state.phase, leader, next.state.missionNumber,
         next.state.failedTeamProposals, next.state.currentProposalNumber,
         next.state.winner ?? null, JSON.stringify(next)],
      );
      if (stateUpdate.rowCount !== 1) throw new PersistedGameMissingError();

      const roomUpdate = await client.query(
        `update app_private.rooms
            set revision = $2, admin_player_id = $3, status = $5::app_private.room_status,
                updated_at = now(), last_activity_at = now()
          where id = $1 and revision = $4`,
        [roomId, next.revision, next.adminPlayerId, revision, roomStatus],
      );
      if (roomUpdate.rowCount !== 1) throw new RevisionConflictError();

      await client.query(
        `insert into app_private.command_receipts
          (room_id, actor_player_id, command_id, request_hash, result_revision, response_payload)
         values ($1, $2, $3, decode($4, 'hex'), $5, $6::jsonb)`,
        [roomId, actor.playerId, envelope.commandId, requestHashHex, next.revision, JSON.stringify(response)],
      );
      await client.query('COMMIT');
      return response;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
      throw error;
    } finally {
      client.release();
    }
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
