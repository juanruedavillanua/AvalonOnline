import { randomUUID } from 'node:crypto';
import { PgPoolLike } from '../persistence/postgres-game-command-adapter';
import { RoleId, Side } from '../game/rules';
import {
  AvatarId,
  AuthError,
  DEFAULT_USER_PREFERENCES,
  MatchHistoryEntry,
  MatchHistoryPlayerRecord,
  PasswordResetRecord,
  RecordMatchInput,
  SessionRecord,
  SupportedLocale,
  UserPreferences,
  UserProfile,
  UserStats,
} from './types';

export interface CreateUserInput {
  userId: string;
  email: string;
  displayName: string;
  avatarId: AvatarId;
  passwordHash: string;
  locale?: SupportedLocale;
  preferences?: UserPreferences;
}

export interface UpdateProfilePatch {
  displayName?: string;
  avatarId?: AvatarId;
  locale?: SupportedLocale;
  preferences?: UserPreferences;
}

export interface AuthRepository {
  createUserWithCredentials(input: CreateUserInput): Promise<UserProfile>;
  findUserByEmail(emailNormalized: string): Promise<{ profile: UserProfile; passwordHash: string } | null>;
  findUserById(userId: string): Promise<{ profile: UserProfile; passwordHash: string | null } | null>;
  updateProfile(userId: string, patch: UpdateProfilePatch): Promise<UserProfile>;
  updatePassword(userId: string, newPasswordHash: string): Promise<void>;

  createSession(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<SessionRecord>;
  findActiveSessionByHash(tokenHashHex: string, nowIso: string): Promise<{ session: SessionRecord; profile: UserProfile } | null>;
  touchSession(sessionId: string, nowIso: string): Promise<void>;
  revokeSessionByHash(tokenHashHex: string, nowIso: string): Promise<void>;
  revokeAllUserSessions(userId: string, nowIso: string, exceptSessionId?: string): Promise<void>;

  createPasswordResetToken(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<PasswordResetRecord>;
  consumePasswordResetToken(tokenHashHex: string, nowIso: string): Promise<PasswordResetRecord | null>;

  recordMatch(input: RecordMatchInput): Promise<string>;
  getMatchHistoryForUser(userId: string, limit?: number): Promise<MatchHistoryEntry[]>;
  getStatsForUser(userId: string): Promise<UserStats>;
}

function computeStats(entries: MatchHistoryEntry[]): UserStats {
  const totalGames = entries.length;
  const wins = entries.filter((e) => e.won).length;
  const losses = totalGames - wins;
  const goodEntries = entries.filter((e) => e.mySide === 'GOOD');
  const evilEntries = entries.filter((e) => e.mySide === 'EVIL');
  const roleMap = new Map<RoleId, { played: number; wins: number }>();
  for (const e of entries) {
    const cur = roleMap.get(e.myRole) ?? { played: 0, wins: 0 };
    cur.played += 1;
    if (e.won) cur.wins += 1;
    roleMap.set(e.myRole, cur);
  }
  return {
    totalGames,
    wins,
    losses,
    winRate: totalGames === 0 ? 0 : Math.round((wins / totalGames) * 1000) / 10,
    goodGames: goodEntries.length,
    goodWins: goodEntries.filter((e) => e.won).length,
    evilGames: evilEntries.length,
    evilWins: evilEntries.filter((e) => e.won).length,
    byRole: Array.from(roleMap.entries()).map(([role, v]) => ({ role, played: v.played, wins: v.wins })),
  };
}

/**
 * Fully functional in-memory repository for unit tests and local dev without Docker/PostgreSQL.
 */
export class InMemoryAuthRepository implements AuthRepository {
  private readonly users = new Map<string, UserProfile>();
  private readonly credentials = new Map<string, string>();
  private readonly emailIndex = new Map<string, string>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly sessionHashIndex = new Map<string, string>();
  private readonly resetTokens = new Map<string, PasswordResetRecord>();
  private readonly matches: Array<{
    id: string;
    roomId: string | null;
    roomCode: string | null;
    playerCount: number;
    winner: Side;
    assassinationCorrect: boolean | null;
    endedReason: RecordMatchInput['endedReason'];
    finishedAt: string;
    players: MatchHistoryPlayerRecord[];
  }> = [];

  async createUserWithCredentials(input: CreateUserInput): Promise<UserProfile> {
    if (this.emailIndex.has(input.email)) {
      throw new AuthError('Ya existe una cuenta registrada con ese correo electrónico.', 'EMAIL_TAKEN', 409);
    }
    const now = new Date().toISOString();
    const profile: UserProfile = {
      userId: input.userId,
      email: input.email,
      displayName: input.displayName,
      avatarId: input.avatarId,
      locale: input.locale ?? 'es',
      preferences: { ...(input.preferences ?? DEFAULT_USER_PREFERENCES) },
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(input.userId, profile);
    this.credentials.set(input.userId, input.passwordHash);
    this.emailIndex.set(input.email, input.userId);
    return { ...profile, preferences: { ...profile.preferences } };
  }

  async findUserByEmail(emailNormalized: string): Promise<{ profile: UserProfile; passwordHash: string } | null> {
    const userId = this.emailIndex.get(emailNormalized);
    if (!userId) return null;
    const profile = this.users.get(userId);
    const passwordHash = this.credentials.get(userId);
    if (!profile || !passwordHash) return null;
    return { profile: { ...profile, preferences: { ...profile.preferences } }, passwordHash };
  }

  async findUserById(userId: string): Promise<{ profile: UserProfile; passwordHash: string | null } | null> {
    const profile = this.users.get(userId);
    if (!profile) return null;
    return {
      profile: { ...profile, preferences: { ...profile.preferences } },
      passwordHash: this.credentials.get(userId) ?? null,
    };
  }

  async updateProfile(userId: string, patch: UpdateProfilePatch): Promise<UserProfile> {
    const profile = this.users.get(userId);
    if (!profile) throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
    const updated: UserProfile = {
      ...profile,
      displayName: patch.displayName ?? profile.displayName,
      avatarId: patch.avatarId ?? profile.avatarId,
      locale: patch.locale ?? profile.locale,
      preferences: patch.preferences ? { ...patch.preferences } : { ...profile.preferences },
      updatedAt: new Date().toISOString(),
    };
    this.users.set(userId, updated);
    return { ...updated, preferences: { ...updated.preferences } };
  }

  async updatePassword(userId: string, newPasswordHash: string): Promise<void> {
    if (!this.users.has(userId)) throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
    this.credentials.set(userId, newPasswordHash);
  }

  async createSession(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHashHex: input.tokenHashHex,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: now,
      lastSeenAt: now,
    };
    this.sessions.set(record.id, record);
    this.sessionHashIndex.set(record.tokenHashHex, record.id);
    return { ...record };
  }

  async findActiveSessionByHash(tokenHashHex: string, nowIso: string): Promise<{ session: SessionRecord; profile: UserProfile } | null> {
    const id = this.sessionHashIndex.get(tokenHashHex);
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session || session.revokedAt) return null;
    if (Date.parse(session.expiresAt) <= Date.parse(nowIso)) return null;
    const profile = this.users.get(session.userId);
    if (!profile) return null;
    return { session: { ...session }, profile: { ...profile, preferences: { ...profile.preferences } } };
  }

  async touchSession(sessionId: string, nowIso: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s) s.lastSeenAt = nowIso;
  }

  async revokeSessionByHash(tokenHashHex: string, nowIso: string): Promise<void> {
    const id = this.sessionHashIndex.get(tokenHashHex);
    if (!id) return;
    const s = this.sessions.get(id);
    if (s && !s.revokedAt) s.revokedAt = nowIso;
  }

  async revokeAllUserSessions(userId: string, nowIso: string, exceptSessionId?: string): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.userId === userId && !s.revokedAt && s.id !== exceptSessionId) {
        s.revokedAt = nowIso;
      }
    }
  }

  async createPasswordResetToken(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<PasswordResetRecord> {
    const record: PasswordResetRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHashHex: input.tokenHashHex,
      expiresAt: input.expiresAt,
      usedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.resetTokens.set(record.tokenHashHex, record);
    return { ...record };
  }

  async consumePasswordResetToken(tokenHashHex: string, nowIso: string): Promise<PasswordResetRecord | null> {
    const record = this.resetTokens.get(tokenHashHex);
    if (!record || record.usedAt) return null;
    if (Date.parse(record.expiresAt) <= Date.parse(nowIso)) return null;
    record.usedAt = nowIso;
    return { ...record };
  }

  async recordMatch(input: RecordMatchInput): Promise<string> {
    const id = randomUUID();
    this.matches.unshift({
      id,
      roomId: input.roomId ?? null,
      roomCode: input.roomCode ?? null,
      playerCount: input.playerCount,
      winner: input.winner,
      assassinationCorrect: input.assassinationCorrect ?? null,
      endedReason: input.endedReason,
      finishedAt: input.finishedAt ?? new Date().toISOString(),
      players: input.players.map((p) => ({ ...p })),
    });
    return id;
  }

  async getMatchHistoryForUser(userId: string, limit = 25): Promise<MatchHistoryEntry[]> {
    const out: MatchHistoryEntry[] = [];
    for (const m of this.matches) {
      const me = m.players.find((p) => p.userId === userId);
      if (!me) continue;
      out.push({
        matchId: m.id,
        roomId: m.roomId,
        roomCode: m.roomCode,
        playerCount: m.playerCount,
        winner: m.winner,
        assassinationCorrect: m.assassinationCorrect,
        endedReason: m.endedReason,
        finishedAt: m.finishedAt,
        myRole: me.role,
        mySide: me.side,
        myNickname: me.nickname,
        won: me.won,
        players: m.players.map((p) => ({ ...p })),
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  async getStatsForUser(userId: string): Promise<UserStats> {
    const all = await this.getMatchHistoryForUser(userId, 10000);
    return computeStats(all);
  }
}

interface ProfileRow {
  user_id: string;
  email: string;
  display_name: string;
  avatar_id: AvatarId;
  locale: SupportedLocale;
  preferences: UserPreferences | string;
  created_at: Date | string;
  updated_at: Date | string;
}

function rowToProfile(row: ProfileRow): UserProfile {
  const prefs = typeof row.preferences === 'string'
    ? (JSON.parse(row.preferences) as UserPreferences)
    : row.preferences;
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    avatarId: row.avatar_id,
    locale: row.locale,
    preferences: { ...DEFAULT_USER_PREFERENCES, ...prefs },
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

/**
 * PostgreSQL implementation targeting app_private tables created by migration 004.
 * Must only run server-side with a dedicated least-privilege or backend pool.
 */
export class PostgresAuthRepository implements AuthRepository {
  constructor(private readonly pool: PgPoolLike) {}

  async createUserWithCredentials(input: CreateUserInput): Promise<UserProfile> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ user_id: string }>(
        `select user_id from app_private.user_profiles where email = $1`,
        [input.email],
      );
      if (existing.rows.length > 0) {
        throw new AuthError('Ya existe una cuenta registrada con ese correo electrónico.', 'EMAIL_TAKEN', 409);
      }
      const inserted = await client.query<ProfileRow>(
        `insert into app_private.user_profiles (user_id, email, display_name, avatar_id, locale, preferences)
         values ($1, $2, $3, $4, $5, $6::jsonb)
         returning user_id, email, display_name, avatar_id, locale, preferences, created_at, updated_at`,
        [
          input.userId,
          input.email,
          input.displayName,
          input.avatarId,
          input.locale ?? 'es',
          JSON.stringify(input.preferences ?? DEFAULT_USER_PREFERENCES),
        ],
      );
      await client.query(
        `insert into app_private.user_credentials (user_id, password_hash) values ($1, $2)`,
        [input.userId, input.passwordHash],
      );
      await client.query('COMMIT');
      return rowToProfile(inserted.rows[0]);
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
      throw error;
    } finally {
      client.release();
    }
  }

  async findUserByEmail(emailNormalized: string): Promise<{ profile: UserProfile; passwordHash: string } | null> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<ProfileRow & { password_hash: string }>(
        `select p.user_id, p.email, p.display_name, p.avatar_id, p.locale, p.preferences,
                p.created_at, p.updated_at, c.password_hash
           from app_private.user_profiles p
           join app_private.user_credentials c on c.user_id = p.user_id
          where p.email = $1`,
        [emailNormalized],
      );
      const row = result.rows[0];
      if (!row) return null;
      return { profile: rowToProfile(row), passwordHash: row.password_hash };
    } finally {
      client.release();
    }
  }

  async findUserById(userId: string): Promise<{ profile: UserProfile; passwordHash: string | null } | null> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<ProfileRow & { password_hash: string | null }>(
        `select p.user_id, p.email, p.display_name, p.avatar_id, p.locale, p.preferences,
                p.created_at, p.updated_at, c.password_hash
           from app_private.user_profiles p
           left join app_private.user_credentials c on c.user_id = p.user_id
          where p.user_id = $1`,
        [userId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return { profile: rowToProfile(row), passwordHash: row.password_hash ?? null };
    } finally {
      client.release();
    }
  }

  async updateProfile(userId: string, patch: UpdateProfilePatch): Promise<UserProfile> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<ProfileRow>(
        `update app_private.user_profiles
            set display_name = coalesce($2, display_name),
                avatar_id = coalesce($3, avatar_id),
                locale = coalesce($4, locale),
                preferences = coalesce($5::jsonb, preferences),
                updated_at = now()
          where user_id = $1
          returning user_id, email, display_name, avatar_id, locale, preferences, created_at, updated_at`,
        [
          userId,
          patch.displayName ?? null,
          patch.avatarId ?? null,
          patch.locale ?? null,
          patch.preferences ? JSON.stringify(patch.preferences) : null,
        ],
      );
      const row = result.rows[0];
      if (!row) throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
      return rowToProfile(row);
    } finally {
      client.release();
    }
  }

  async updatePassword(userId: string, newPasswordHash: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      const res = await client.query(
        `update app_private.user_credentials
            set password_hash = $2, password_updated_at = now()
          where user_id = $1`,
        [userId, newPasswordHash],
      );
      if (res.rowCount !== 1) throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
    } finally {
      client.release();
    }
  }

  async createSession(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<SessionRecord> {
    const client = await this.pool.connect();
    try {
      const res = await client.query<{
        id: string; user_id: string; expires_at: Date | string; created_at: Date | string; last_seen_at: Date | string;
      }>(
        `insert into app_private.user_sessions (user_id, token_hash, expires_at)
         values ($1, decode($2, 'hex'), $3::timestamptz)
         returning id, user_id, expires_at, created_at, last_seen_at`,
        [input.userId, input.tokenHashHex, input.expiresAt],
      );
      const row = res.rows[0];
      return {
        id: row.id,
        userId: row.user_id,
        tokenHashHex: input.tokenHashHex,
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
        revokedAt: null,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : String(row.last_seen_at),
      };
    } finally {
      client.release();
    }
  }

  async findActiveSessionByHash(tokenHashHex: string, nowIso: string): Promise<{ session: SessionRecord; profile: UserProfile } | null> {
    const client = await this.pool.connect();
    try {
      const res = await client.query<ProfileRow & {
        session_id: string; expires_at: Date | string; session_created_at: Date | string; last_seen_at: Date | string;
      }>(
        `select s.id as session_id, s.expires_at, s.created_at as session_created_at, s.last_seen_at,
                p.user_id, p.email, p.display_name, p.avatar_id, p.locale, p.preferences,
                p.created_at, p.updated_at
           from app_private.user_sessions s
           join app_private.user_profiles p on p.user_id = s.user_id
          where s.token_hash = decode($1, 'hex')
            and s.revoked_at is null
            and s.expires_at > $2::timestamptz`,
        [tokenHashHex, nowIso],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        session: {
          id: row.session_id,
          userId: row.user_id,
          tokenHashHex,
          expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
          revokedAt: null,
          createdAt: row.session_created_at instanceof Date ? row.session_created_at.toISOString() : String(row.session_created_at),
          lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : String(row.last_seen_at),
        },
        profile: rowToProfile(row),
      };
    } finally {
      client.release();
    }
  }

  async touchSession(sessionId: string, nowIso: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(`update app_private.user_sessions set last_seen_at = $2::timestamptz where id = $1`, [sessionId, nowIso]);
    } finally {
      client.release();
    }
  }

  async revokeSessionByHash(tokenHashHex: string, nowIso: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(
        `update app_private.user_sessions set revoked_at = $2::timestamptz
          where token_hash = decode($1, 'hex') and revoked_at is null`,
        [tokenHashHex, nowIso],
      );
    } finally {
      client.release();
    }
  }

  async revokeAllUserSessions(userId: string, nowIso: string, exceptSessionId?: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      if (exceptSessionId) {
        await client.query(
          `update app_private.user_sessions set revoked_at = $2::timestamptz
            where user_id = $1 and revoked_at is null and id <> $3`,
          [userId, nowIso, exceptSessionId],
        );
      } else {
        await client.query(
          `update app_private.user_sessions set revoked_at = $2::timestamptz
            where user_id = $1 and revoked_at is null`,
          [userId, nowIso],
        );
      }
    } finally {
      client.release();
    }
  }

  async createPasswordResetToken(input: { userId: string; tokenHashHex: string; expiresAt: string }): Promise<PasswordResetRecord> {
    const client = await this.pool.connect();
    try {
      const res = await client.query<{ id: string; created_at: Date | string }>(
        `insert into app_private.password_reset_tokens (user_id, token_hash, expires_at)
         values ($1, decode($2, 'hex'), $3::timestamptz)
         returning id, created_at`,
        [input.userId, input.tokenHashHex, input.expiresAt],
      );
      const row = res.rows[0];
      return {
        id: row.id,
        userId: input.userId,
        tokenHashHex: input.tokenHashHex,
        expiresAt: input.expiresAt,
        usedAt: null,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      };
    } finally {
      client.release();
    }
  }

  async consumePasswordResetToken(tokenHashHex: string, nowIso: string): Promise<PasswordResetRecord | null> {
    const client = await this.pool.connect();
    try {
      const res = await client.query<{
        id: string; user_id: string; expires_at: Date | string; used_at: Date | string; created_at: Date | string;
      }>(
        `update app_private.password_reset_tokens
            set used_at = $2::timestamptz
          where token_hash = decode($1, 'hex')
            and used_at is null
            and expires_at > $2::timestamptz
          returning id, user_id, expires_at, used_at, created_at`,
        [tokenHashHex, nowIso],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        userId: row.user_id,
        tokenHashHex,
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
        usedAt: row.used_at instanceof Date ? row.used_at.toISOString() : String(row.used_at),
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      };
    } finally {
      client.release();
    }
  }

  async recordMatch(input: RecordMatchInput): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ id: string }>(
        `insert into app_private.match_history
          (room_id, room_code, player_count, winner, assassination_correct, ended_reason, started_at, finished_at)
         values ($1, $2, $3, $4, $5, $6, $7::timestamptz, coalesce($8::timestamptz, now()))
         returning id`,
        [
          input.roomId ?? null,
          input.roomCode ?? null,
          input.playerCount,
          input.winner,
          input.assassinationCorrect ?? null,
          input.endedReason,
          input.startedAt ?? null,
          input.finishedAt ?? null,
        ],
      );
      const matchId = res.rows[0].id;
      for (const p of input.players) {
        await client.query(
          `insert into app_private.match_history_players (match_id, user_id, nickname, role, side, won)
           values ($1, $2, $3, $4::app_private.role_id, $5, $6)`,
          [matchId, p.userId, p.nickname, p.role, p.side, p.won],
        );
      }
      await client.query('COMMIT');
      return matchId;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original */ }
      throw error;
    } finally {
      client.release();
    }
  }

  async getMatchHistoryForUser(userId: string, limit = 25): Promise<MatchHistoryEntry[]> {
    const client = await this.pool.connect();
    try {
      const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 100);
      const res = await client.query<{
        id: string; room_id: string | null; room_code: string | null; player_count: number;
        winner: Side; assassination_correct: boolean | null; ended_reason: RecordMatchInput['endedReason'];
        finished_at: Date | string; my_role: RoleId; my_side: Side; my_nickname: string; won: boolean;
      }>(
        `select mh.id, mh.room_id, mh.room_code, mh.player_count, mh.winner,
                mh.assassination_correct, mh.ended_reason, mh.finished_at,
                mp.role as my_role, mp.side as my_side, mp.nickname as my_nickname, mp.won
           from app_private.match_history_players mp
           join app_private.match_history mh on mh.id = mp.match_id
          where mp.user_id = $1
          order by mh.finished_at desc
          limit $2`,
        [userId, safeLimit],
      );
      const entries: MatchHistoryEntry[] = [];
      for (const row of res.rows) {
        const playersRes = await client.query<{
          user_id: string; nickname: string; role: RoleId; side: Side; won: boolean;
        }>(
          `select user_id, nickname, role, side, won
             from app_private.match_history_players
            where match_id = $1`,
          [row.id],
        );
        entries.push({
          matchId: row.id,
          roomId: row.room_id,
          roomCode: row.room_code,
          playerCount: Number(row.player_count),
          winner: row.winner,
          assassinationCorrect: row.assassination_correct,
          endedReason: row.ended_reason,
          finishedAt: row.finished_at instanceof Date ? row.finished_at.toISOString() : String(row.finished_at),
          myRole: row.my_role,
          mySide: row.my_side,
          myNickname: row.my_nickname,
          won: row.won,
          players: playersRes.rows.map((p) => ({
            userId: p.user_id,
            nickname: p.nickname,
            role: p.role,
            side: p.side,
            won: p.won,
          })),
        });
      }
      return entries;
    } finally {
      client.release();
    }
  }

  async getStatsForUser(userId: string): Promise<UserStats> {
    const entries = await this.getMatchHistoryForUser(userId, 500);
    return computeStats(entries);
  }
}
