import { randomUUID } from 'node:crypto';
import { AuthRepository, UpdateProfilePatch } from './auth-repository';
import {
  generateOpaqueToken,
  hashPassword,
  hashTokenHex,
  validatePasswordStrength,
  verifyPassword,
} from './password';
import {
  AuthError,
  AVAILABLE_AVATARS,
  AvatarId,
  DEFAULT_USER_PREFERENCES,
  MatchHistoryEntry,
  RecordMatchInput,
  UserProfile,
  UserStats,
  normalizeEmail,
  validateAvatarId,
  validateDisplayName,
  validatePreferences,
} from './types';

export interface AuthSessionResult {
  user: UserProfile;
  sessionToken: string;
  expiresAt: string;
}

export interface PasswordResetNotification {
  email: string;
  resetToken: string;
  expiresAt: string;
}

export interface AuthServiceOptions {
  sessionTtlMs?: number;
  resetTtlMs?: number;
  onPasswordResetToken?: (notification: PasswordResetNotification) => void | Promise<void>;
  now?: () => Date;
}

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes
// Precomputed valid scrypt hash used to equalize login timing when email is not found.
const DUMMY_HASH_PROMISE = hashPassword('avalon-timing-equalizer-never-matches-00');

export class AuthService {
  private readonly sessionTtlMs: number;
  private readonly resetTtlMs: number;
  private readonly onPasswordResetToken?: (notification: PasswordResetNotification) => void | Promise<void>;
  private readonly now: () => Date;

  constructor(private readonly repo: AuthRepository, options: AuthServiceOptions = {}) {
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.resetTtlMs = options.resetTtlMs ?? DEFAULT_RESET_TTL_MS;
    this.onPasswordResetToken = options.onPasswordResetToken;
    this.now = options.now ?? (() => new Date());
  }

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    avatarId?: string;
  }): Promise<AuthSessionResult> {
    const email = normalizeEmail(input.email);
    const displayName = validateDisplayName(input.displayName);
    const pwErr = validatePasswordStrength(input.password);
    if (pwErr) throw new AuthError(pwErr, 'INVALID_INPUT', 400);
    const avatarId: AvatarId = input.avatarId ? validateAvatarId(input.avatarId) : AVAILABLE_AVATARS[0];

    const passwordHash = await hashPassword(input.password);
    const userId = randomUUID();
    const user = await this.repo.createUserWithCredentials({
      userId,
      email,
      displayName,
      avatarId,
      passwordHash,
      locale: 'es',
      preferences: DEFAULT_USER_PREFERENCES,
    });

    const session = await this.issueSession(user.userId);
    return { user, ...session };
  }

  async login(input: { email: string; password: string }): Promise<AuthSessionResult> {
    const email = normalizeEmail(input.email);
    if (typeof input.password !== 'string' || !input.password) {
      throw new AuthError('Credenciales no válidas.', 'INVALID_CREDENTIALS', 401);
    }
    const found = await this.repo.findUserByEmail(email);
    if (!found) {
      const dummyHash = await DUMMY_HASH_PROMISE;
      await verifyPassword(input.password, dummyHash);
      throw new AuthError('Correo o contraseña incorrectos.', 'INVALID_CREDENTIALS', 401);
    }
    const ok = await verifyPassword(input.password, found.passwordHash);
    if (!ok) {
      throw new AuthError('Correo o contraseña incorrectos.', 'INVALID_CREDENTIALS', 401);
    }
    const session = await this.issueSession(found.profile.userId);
    return { user: found.profile, ...session };
  }

  async authenticateSession(sessionToken: string | null | undefined): Promise<{ user: UserProfile; sessionId: string } | null> {
    if (typeof sessionToken !== 'string' || sessionToken.trim().length < 20) return null;
    const tokenHashHex = hashTokenHex(sessionToken.trim());
    const nowIso = this.now().toISOString();
    const active = await this.repo.findActiveSessionByHash(tokenHashHex, nowIso);
    if (!active) return null;
    await this.repo.touchSession(active.session.id, nowIso);
    return { user: active.profile, sessionId: active.session.id };
  }

  async requireSession(sessionToken: string | null | undefined): Promise<{ user: UserProfile; sessionId: string }> {
    const auth = await this.authenticateSession(sessionToken);
    if (!auth) throw new AuthError('Debes iniciar sesión para continuar.', 'UNAUTHORIZED', 401);
    return auth;
  }

  async logout(sessionToken: string | null | undefined): Promise<void> {
    if (typeof sessionToken !== 'string' || !sessionToken.trim()) return;
    await this.repo.revokeSessionByHash(hashTokenHex(sessionToken.trim()), this.now().toISOString());
  }

  async logoutAll(userId: string): Promise<void> {
    await this.repo.revokeAllUserSessions(userId, this.now().toISOString());
  }

  /**
   * Anti-enumeration password reset request: always returns { accepted: true }.
   * Never returns the raw reset token to the caller; delivers it only via onPasswordResetToken.
   */
  async requestPasswordReset(emailInput: string): Promise<{ accepted: true }> {
    const email = normalizeEmail(emailInput);
    const found = await this.repo.findUserByEmail(email);
    if (found) {
      const resetToken = generateOpaqueToken();
      const expiresAt = new Date(this.now().getTime() + this.resetTtlMs).toISOString();
      await this.repo.createPasswordResetToken({
        userId: found.profile.userId,
        tokenHashHex: hashTokenHex(resetToken),
        expiresAt,
      });
      if (this.onPasswordResetToken) {
        await this.onPasswordResetToken({ email, resetToken, expiresAt });
      }
    }
    return { accepted: true };
  }

  async confirmPasswordReset(resetToken: string, newPassword: string): Promise<{ reset: true }> {
    if (typeof resetToken !== 'string' || resetToken.trim().length < 20) {
      throw new AuthError('El enlace o código de recuperación no es válido o ha caducado.', 'INVALID_RESET_TOKEN', 400);
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new AuthError(pwErr, 'INVALID_INPUT', 400);

    const nowIso = this.now().toISOString();
    const consumed = await this.repo.consumePasswordResetToken(hashTokenHex(resetToken.trim()), nowIso);
    if (!consumed) {
      throw new AuthError('El enlace o código de recuperación no es válido o ha caducado.', 'INVALID_RESET_TOKEN', 400);
    }
    const newHash = await hashPassword(newPassword);
    await this.repo.updatePassword(consumed.userId, newHash);
    // Invalidate all existing sessions after password reset.
    await this.repo.revokeAllUserSessions(consumed.userId, nowIso);
    return { reset: true };
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string, keepSessionId?: string): Promise<void> {
    const found = await this.repo.findUserById(userId);
    if (!found || !found.passwordHash) {
      throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
    }
    const ok = await verifyPassword(currentPassword, found.passwordHash);
    if (!ok) throw new AuthError('La contraseña actual es incorrecta.', 'INVALID_CREDENTIALS', 401);
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) throw new AuthError(pwErr, 'INVALID_INPUT', 400);

    const newHash = await hashPassword(newPassword);
    await this.repo.updatePassword(userId, newHash);
    await this.repo.revokeAllUserSessions(userId, this.now().toISOString(), keepSessionId);
  }

  async getProfile(userId: string): Promise<UserProfile> {
    const found = await this.repo.findUserById(userId);
    if (!found) throw new AuthError('Usuario no encontrado.', 'NOT_FOUND', 404);
    return found.profile;
  }

  async updateProfile(userId: string, input: {
    displayName?: unknown;
    avatarId?: unknown;
    locale?: unknown;
    preferences?: unknown;
  }): Promise<UserProfile> {
    const current = await this.getProfile(userId);
    const patch: UpdateProfilePatch = {};
    if (input.displayName !== undefined) patch.displayName = validateDisplayName(input.displayName as string);
    if (input.avatarId !== undefined) patch.avatarId = validateAvatarId(input.avatarId as string);
    if (input.locale !== undefined) {
      if (input.locale !== 'es') throw new AuthError('Idioma no disponible todavía.', 'INVALID_INPUT', 400);
      patch.locale = 'es';
    }
    if (input.preferences !== undefined) {
      patch.preferences = validatePreferences(input.preferences, current.preferences);
    }
    return this.repo.updateProfile(userId, patch);
  }

  async recordFinishedMatch(input: RecordMatchInput): Promise<string> {
    return this.repo.recordMatch(input);
  }

  async getMatchHistory(userId: string, limit = 25): Promise<MatchHistoryEntry[]> {
    return this.repo.getMatchHistoryForUser(userId, limit);
  }

  async getStats(userId: string): Promise<UserStats> {
    return this.repo.getStatsForUser(userId);
  }

  private async issueSession(userId: string): Promise<{ sessionToken: string; expiresAt: string }> {
    const sessionToken = generateOpaqueToken();
    const expiresAt = new Date(this.now().getTime() + this.sessionTtlMs).toISOString();
    await this.repo.createSession({
      userId,
      tokenHashHex: hashTokenHex(sessionToken),
      expiresAt,
    });
    return { sessionToken, expiresAt };
  }
}
