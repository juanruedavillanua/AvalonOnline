import { RoleId, Side } from '../game/rules';

export const AVAILABLE_AVATARS = [
  'knight-blue',
  'knight-gold',
  'sorceress',
  'assassin',
  'king',
  'druid',
  'sentinel',
  'raven',
] as const;

export type AvatarId = (typeof AVAILABLE_AVATARS)[number];
export type SupportedLocale = 'es';
export type TeamVoteMode = 'ONLINE' | 'ADMIN';

export interface UserPreferences {
  soundEnabled: boolean;
  animationsEnabled: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  soundEnabled: true,
  animationsEnabled: true,
  reducedMotion: false,
};

export interface UserProfile {
  userId: string;
  email: string;
  displayName: string;
  avatarId: AvatarId;
  locale: SupportedLocale;
  preferences: UserPreferences;
  createdAt: string;
  updatedAt: string;
}

/** Safe representation for other players (no email, no credentials, no private preferences). */
export interface PublicUserDTO {
  userId: string;
  displayName: string;
  avatarId: AvatarId;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHashHex: string;
  expiresAt: string;
  revokedAt?: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface PasswordResetRecord {
  id: string;
  userId: string;
  tokenHashHex: string;
  expiresAt: string;
  usedAt?: string | null;
  createdAt: string;
}

export type MatchEndedReason =
  | 'MISSIONS_EVIL'
  | 'FIVE_REJECTIONS'
  | 'ASSASSINATION_SUCCESS'
  | 'ASSASSINATION_FAILED';

export interface MatchHistoryPlayerRecord {
  userId: string;
  nickname: string;
  role: RoleId;
  side: Side;
  won: boolean;
}

export interface RecordMatchInput {
  roomId?: string | null;
  roomCode?: string | null;
  playerCount: number;
  winner: Side;
  assassinationCorrect?: boolean | null;
  endedReason: MatchEndedReason;
  startedAt?: string | null;
  finishedAt?: string;
  players: MatchHistoryPlayerRecord[];
}

export interface MatchHistoryEntry {
  matchId: string;
  roomId: string | null;
  roomCode: string | null;
  playerCount: number;
  winner: Side;
  assassinationCorrect: boolean | null;
  endedReason: MatchEndedReason;
  finishedAt: string;
  myRole: RoleId;
  mySide: Side;
  myNickname: string;
  won: boolean;
  players: MatchHistoryPlayerRecord[];
}

export interface RoleStat {
  role: RoleId;
  played: number;
  wins: number;
}

export interface UserStats {
  totalGames: number;
  wins: number;
  losses: number;
  winRate: number;
  goodGames: number;
  goodWins: number;
  evilGames: number;
  evilWins: number;
  byRole: RoleStat[];
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'INVALID_INPUT'
      | 'EMAIL_TAKEN'
      | 'INVALID_CREDENTIALS'
      | 'UNAUTHORIZED'
      | 'NOT_FOUND'
      | 'INVALID_RESET_TOKEN'
      | 'RATE_LIMITED',
    public readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function normalizeEmail(email: string): string {
  if (typeof email !== 'string') throw new AuthError('El correo electrónico no es válido.', 'INVALID_INPUT', 400);
  const normalized = email.trim().toLowerCase();
  if (normalized.length < 5 || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new AuthError('Introduce un correo electrónico válido.', 'INVALID_INPUT', 400);
  }
  return normalized;
}

export function validateDisplayName(displayName: string): string {
  if (typeof displayName !== 'string') throw new AuthError('El nombre visible no es válido.', 'INVALID_INPUT', 400);
  const trimmed = displayName.trim();
  if (trimmed.length < 2 || trimmed.length > 24) {
    throw new AuthError('El nombre visible debe tener entre 2 y 24 caracteres.', 'INVALID_INPUT', 400);
  }
  return trimmed;
}

export function validateAvatarId(avatarId: string): AvatarId {
  if (typeof avatarId !== 'string' || !(AVAILABLE_AVATARS as readonly string[]).includes(avatarId)) {
    throw new AuthError('Avatar no válido.', 'INVALID_INPUT', 400);
  }
  return avatarId as AvatarId;
}

export function validatePreferences(input: unknown, base: UserPreferences = DEFAULT_USER_PREFERENCES): UserPreferences {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AuthError('Preferencias no válidas.', 'INVALID_INPUT', 400);
  }
  const obj = input as Record<string, unknown>;
  return {
    soundEnabled: typeof obj.soundEnabled === 'boolean' ? obj.soundEnabled : base.soundEnabled,
    animationsEnabled: typeof obj.animationsEnabled === 'boolean' ? obj.animationsEnabled : base.animationsEnabled,
    reducedMotion: typeof obj.reducedMotion === 'boolean' ? obj.reducedMotion : base.reducedMotion,
  };
}

export function toPublicUserDTO(profile: UserProfile): PublicUserDTO {
  return {
    userId: profile.userId,
    displayName: profile.displayName,
    avatarId: profile.avatarId,
  };
}
