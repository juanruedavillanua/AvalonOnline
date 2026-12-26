import { PublicGameDTO, VersionedGame } from '../game/server-contracts';
import { PgPoolLike } from '../persistence/postgres-game-command-adapter';
import { PublicLogEntry, RoomConfig, RoomParticipant, RoomStatus, RoomSummaryDTO } from './types';

export interface SerializedReceiptEntry {
  requestHashHex: string;
  response: PublicGameDTO;
}

export interface RoomSnapshotRecord {
  roomId: string;
  roomCode: string;
  status: RoomStatus;
  hostPlayerId: string;
  adminPlayerId: string;
  config: RoomConfig;
  participants: RoomParticipant[];
  game: VersionedGame | null;
  receipts: Record<string, SerializedReceiptEntry>;
  log: PublicLogEntry[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  startedAt: string | null;
  historyRecorded: boolean;
}

export interface RoomStore {
  listRoomSummariesForUser(userId: string): Promise<RoomSummaryDTO[]>;
  getRoomIdByCode(roomCode: string): Promise<string | null>;
  loadRoom(roomId: string): Promise<RoomSnapshotRecord | null>;
  insertRoom(snapshot: RoomSnapshotRecord): Promise<void>;
  withLockedRoom<T>(
    roomId: string,
    fn: (current: RoomSnapshotRecord | null) => Promise<{ next?: RoomSnapshotRecord; result: T }>,
  ): Promise<T>;
}

function toSummary(snapshot: RoomSnapshotRecord): RoomSummaryDTO {
  return {
    roomId: snapshot.roomId,
    roomCode: snapshot.roomCode,
    status: snapshot.status,
    hostPlayerId: snapshot.hostPlayerId,
    adminPlayerId: snapshot.adminPlayerId,
    config: {
      ...snapshot.config,
      roles: { ...snapshot.config.roles },
    },
    participants: snapshot.participants.map((p) => ({
      playerId: p.playerId,
      userId: p.userId,
      nickname: p.nickname,
      avatarId: p.avatarId,
      ready: p.ready,
      connected: p.connected,
      isHost: p.playerId === snapshot.hostPlayerId,
    })),
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    lastActivityAt: snapshot.lastActivityAt,
  };
}

interface SnapshotRow {
  payload: RoomSnapshotRecord;
}

/**
 * PostgreSQL-backed transactional room store for stateless serverless deployments (Vercel).
 * Stores private room state in app_private.room_snapshots with FOR UPDATE row locking
 * so concurrent commands across serverless instances are strictly serialized.
 */
export class PostgresRoomStore implements RoomStore {
  constructor(private readonly pool: PgPoolLike) {}

  async listRoomSummariesForUser(userId: string): Promise<RoomSummaryDTO[]> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<SnapshotRow>(
        `select payload
           from app_private.room_snapshots
          where $1::uuid = any(participant_user_ids)
          order by last_activity_at desc
          limit 50`,
        [userId],
      );
      return result.rows.map((r) => toSummary(r.payload));
    } finally {
      client.release();
    }
  }

  async getRoomIdByCode(roomCode: string): Promise<string | null> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ room_id: string }>(
        `select room_id from app_private.room_snapshots where room_code = $1`,
        [roomCode.trim().toUpperCase()],
      );
      return result.rows[0]?.room_id ?? null;
    } finally {
      client.release();
    }
  }

  async loadRoom(roomId: string): Promise<RoomSnapshotRecord | null> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<SnapshotRow>(
        `select payload from app_private.room_snapshots where room_id = $1::uuid`,
        [roomId],
      );
      return result.rows[0]?.payload ?? null;
    } finally {
      client.release();
    }
  }

  async insertRoom(snapshot: RoomSnapshotRecord): Promise<void> {
    const userIds = Array.from(new Set(snapshot.participants.map((p) => p.userId)));
    const client = await this.pool.connect();
    try {
      await client.query(
        `insert into app_private.room_snapshots
           (room_id, room_code, status, participant_user_ids, payload, version, created_at, updated_at, last_activity_at)
         values ($1::uuid, $2, $3, $4::uuid[], $5::jsonb, 0, $6::timestamptz, $7::timestamptz, $8::timestamptz)`,
        [
          snapshot.roomId,
          snapshot.roomCode,
          snapshot.status,
          userIds,
          JSON.stringify(snapshot),
          snapshot.createdAt,
          snapshot.updatedAt,
          snapshot.lastActivityAt,
        ],
      );
    } finally {
      client.release();
    }
  }

  async withLockedRoom<T>(
    roomId: string,
    fn: (current: RoomSnapshotRecord | null) => Promise<{ next?: RoomSnapshotRecord; result: T }>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<SnapshotRow>(
        `select payload
           from app_private.room_snapshots
          where room_id = $1::uuid
          for update`,
        [roomId],
      );
      const current = existing.rows[0]?.payload ?? null;
      const { next, result } = await fn(current);
      if (next) {
        const userIds = Array.from(new Set(next.participants.map((p) => p.userId)));
        await client.query(
          `update app_private.room_snapshots
              set room_code = $2,
                  status = $3,
                  participant_user_ids = $4::uuid[],
                  payload = $5::jsonb,
                  version = version + 1,
                  updated_at = $6::timestamptz,
                  last_activity_at = $7::timestamptz
            where room_id = $1::uuid`,
          [
            next.roomId,
            next.roomCode,
            next.status,
            userIds,
            JSON.stringify(next),
            next.updatedAt,
            next.lastActivityAt,
          ],
        );
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve original error.
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
