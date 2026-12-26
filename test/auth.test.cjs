const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, generateOpaqueToken, hashTokenHex, validatePasswordStrength } = require('../.test-dist/auth/password.js');
const { InMemoryAuthRepository, PostgresAuthRepository } = require('../.test-dist/auth/auth-repository.js');
const { AuthService } = require('../.test-dist/auth/auth-service.js');
const { AuthError, toPublicUserDTO } = require('../.test-dist/auth/types.js');

function createHarness() {
  let nowMs = Date.parse('2026-12-26T18:00:00.000Z');
  const sentResets = [];
  const repo = new InMemoryAuthRepository();
  const service = new AuthService(repo, {
    now: () => new Date(nowMs),
    onPasswordResetToken: (n) => { sentResets.push(n); },
  });
  return {
    repo,
    service,
    sentResets,
    advanceMs: (ms) => { nowMs += ms; },
  };
}

test('hashPassword usa scrypt con salt aleatorio y verifyPassword valida en tiempo constante', async () => {
  const h1 = await hashPassword('CaballeroSeguro1!');
  const h2 = await hashPassword('CaballeroSeguro1!');
  assert.notEqual(h1, h2);
  assert.match(h1, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('CaballeroSeguro1!', h1), true);
  assert.equal(await verifyPassword('OtraPassword1!', h1), false);
  assert.equal(await verifyPassword('CaballeroSeguro1!', 'formato-invalido'), false);
  assert.ok(validatePasswordStrength('corta'));
  assert.equal(validatePasswordStrength('ContrasenaValida123'), null);
});

test('registro, login, sesión autenticada y cierre de sesión', async () => {
  const { service, repo } = createHarness();
  const reg = await service.register({
    email: '  Arturo@Camelot.ES  ',
    password: 'EspadaExcalibur1!',
    displayName: 'Rey Arturo',
    avatarId: 'king',
  });
  assert.equal(reg.user.email, 'arturo@camelot.es');
  assert.equal(reg.user.avatarId, 'king');
  assert.equal(reg.user.locale, 'es');

  // El repositorio almacena solo el hash SHA-256, nunca el token en claro.
  const active = await repo.findActiveSessionByHash(hashTokenHex(reg.sessionToken), new Date('2026-12-26T18:01:00.000Z').toISOString());
  assert.ok(active);
  assert.equal(await repo.findActiveSessionByHash(reg.sessionToken, new Date('2026-12-26T18:01:00.000Z').toISOString()), null);

  // Email duplicado rechazado.
  await assert.rejects(
    () => service.register({ email: 'arturo@camelot.es', password: 'OtraPassword123', displayName: 'Otro' }),
    (err) => err instanceof AuthError && err.code === 'EMAIL_TAKEN',
  );

  // PublicUserDTO no filtra email ni preferencias privadas.
  const pub = toPublicUserDTO(reg.user);
  assert.deepEqual(Object.keys(pub).sort(), ['avatarId', 'displayName', 'userId']);

  // Login correcto e incorrecto (mismo mensaje para usuario inexistente).
  const loginOk = await service.login({ email: 'arturo@camelot.es', password: 'EspadaExcalibur1!' });
  assert.equal(loginOk.user.userId, reg.user.userId);
  await assert.rejects(
    () => service.login({ email: 'arturo@camelot.es', password: 'mal' }),
    (err) => err instanceof AuthError && err.code === 'INVALID_CREDENTIALS',
  );
  await assert.rejects(
    () => service.login({ email: 'nadie@camelot.es', password: 'mal' }),
    (err) => err instanceof AuthError && err.code === 'INVALID_CREDENTIALS',
  );

  // Sesión válida y logout.
  const auth = await service.authenticateSession(loginOk.sessionToken);
  assert.equal(auth.user.userId, reg.user.userId);
  await service.logout(loginOk.sessionToken);
  assert.equal(await service.authenticateSession(loginOk.sessionToken), null);
  await assert.rejects(() => service.requireSession(loginOk.sessionToken), AuthError);
});

test('sesión caducada se rechaza automáticamente', async () => {
  const { service, advanceMs } = createHarness();
  const reg = await service.register({ email: 'merlin@camelot.es', password: 'MagiaBlanca123!', displayName: 'Merlín' });
  assert.ok(await service.authenticateSession(reg.sessionToken));
  advanceMs(8 * 24 * 60 * 60 * 1000);
  assert.equal(await service.authenticateSession(reg.sessionToken), null);
});

test('recuperación de contraseña anti-enumeración, un solo uso y revocación de sesiones previas', async () => {
  const { service, sentResets, advanceMs } = createHarness();
  const reg = await service.register({ email: 'lancelot@camelot.es', password: 'PasswordVieja1!', displayName: 'Lancelot' });

  // Email inexistente responde igual y no emite token.
  const unknownRes = await service.requestPasswordReset('fantasma@camelot.es');
  assert.deepEqual(unknownRes, { accepted: true });
  assert.equal(sentResets.length, 0);

  // Email existente no devuelve el token en la respuesta pública.
  const knownRes = await service.requestPasswordReset('lancelot@camelot.es');
  assert.deepEqual(knownRes, { accepted: true });
  assert.equal(sentResets.length, 1);

  const token = sentResets[0].resetToken;
  await service.confirmPasswordReset(token, 'PasswordNueva2!');

  // Token no reutilizable.
  await assert.rejects(
    () => service.confirmPasswordReset(token, 'PasswordTercera3!'),
    (err) => err instanceof AuthError && err.code === 'INVALID_RESET_TOKEN',
  );
  // Sesión anterior revocada.
  assert.equal(await service.authenticateSession(reg.sessionToken), null);
  // Contraseña vieja ya no funciona; la nueva sí.
  await assert.rejects(() => service.login({ email: 'lancelot@camelot.es', password: 'PasswordVieja1!' }), AuthError);
  const newLogin = await service.login({ email: 'lancelot@camelot.es', password: 'PasswordNueva2!' });
  assert.ok(newLogin.sessionToken);

  // Token caducado rechazado.
  await service.requestPasswordReset('lancelot@camelot.es');
  const expiredToken = sentResets[1].resetToken;
  advanceMs(31 * 60 * 1000);
  await assert.rejects(
    () => service.confirmPasswordReset(expiredToken, 'OtraValida99!'),
    (err) => err instanceof AuthError && err.code === 'INVALID_RESET_TOKEN',
  );
});

test('changePassword mantiene la sesión actual y revoca el resto', async () => {
  const { service } = createHarness();
  const s1 = await service.register({ email: 'percival@camelot.es', password: 'PasswordInicial1!', displayName: 'Percival' });
  const s2 = await service.login({ email: 'percival@camelot.es', password: 'PasswordInicial1!' });
  const auth1 = await service.requireSession(s1.sessionToken);
  await service.changePassword(auth1.user.userId, 'PasswordInicial1!', 'PasswordCambiada2!', auth1.sessionId);
  assert.ok(await service.authenticateSession(s1.sessionToken));
  assert.equal(await service.authenticateSession(s2.sessionToken), null);
});

test('perfil, preferencias, historial de partidas y estadísticas', async () => {
  const { service } = createHarness();
  const p1 = await service.register({ email: 'galahad@camelot.es', password: 'PasswordValida1!', displayName: 'Galahad' });
  const p2 = await service.register({ email: 'morgana@camelot.es', password: 'PasswordValida1!', displayName: 'Morgana' });

  const updated = await service.updateProfile(p1.user.userId, {
    displayName: 'Sir Galahad',
    avatarId: 'knight-gold',
    preferences: { soundEnabled: false, reducedMotion: true },
  });
  assert.equal(updated.displayName, 'Sir Galahad');
  assert.equal(updated.avatarId, 'knight-gold');
  assert.deepEqual(updated.preferences, { soundEnabled: false, animationsEnabled: true, reducedMotion: true });
  await assert.rejects(() => service.updateProfile(p1.user.userId, { avatarId: 'invalid' }), AuthError);
  await assert.rejects(() => service.updateProfile(p1.user.userId, { locale: 'fr' }), AuthError);

  await service.recordFinishedMatch({
    roomCode: 'ABC234',
    playerCount: 5,
    winner: 'GOOD',
    assassinationCorrect: false,
    endedReason: 'ASSASSINATION_FAILED',
    players: [
      { userId: p1.user.userId, nickname: 'Sir Galahad', role: 'MERLIN', side: 'GOOD', won: true },
      { userId: p2.user.userId, nickname: 'Morgana', role: 'ASSASSIN', side: 'EVIL', won: false },
    ],
  });
  await service.recordFinishedMatch({
    roomCode: 'DEF567',
    playerCount: 5,
    winner: 'EVIL',
    assassinationCorrect: null,
    endedReason: 'MISSIONS_EVIL',
    players: [
      { userId: p1.user.userId, nickname: 'Sir Galahad', role: 'MINION_OF_MORDRED', side: 'EVIL', won: true },
      { userId: p2.user.userId, nickname: 'Morgana', role: 'LOYAL_SERVANT', side: 'GOOD', won: false },
    ],
  });

  const hist = await service.getMatchHistory(p1.user.userId);
  assert.equal(hist.length, 2);
  const stats1 = await service.getStats(p1.user.userId);
  assert.equal(stats1.totalGames, 2);
  assert.equal(stats1.wins, 2);
  assert.equal(stats1.winRate, 100);
  assert.equal(stats1.goodWins, 1);
  assert.equal(stats1.evilWins, 1);
  assert.equal(stats1.byRole.length, 2);
});

test('PostgresAuthRepository usa transacciones, parámetros y hashes SHA-256', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (/select user_id from app_private\.user_profiles/i.test(sql)) return { rows: [], rowCount: 0 };
      if (/returning user_id/i.test(sql)) {
        return {
          rows: [{
            user_id: values[0], email: values[1], display_name: values[2], avatar_id: values[3],
            locale: values[4], preferences: values[5], created_at: new Date(), updated_at: new Date(),
          }],
          rowCount: 1,
        };
      }
      if (/returning id, user_id/i.test(sql)) {
        return {
          rows: [{ id: 's1', user_id: values[0], expires_at: values[2], created_at: new Date(), last_seen_at: new Date() }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ sql: 'RELEASE' }); },
  };
  const pgRepo = new PostgresAuthRepository({ async connect() { return client; } });
  const profile = await pgRepo.createUserWithCredentials({
    userId: '10000000-0000-4000-8000-000000000001',
    email: 'test@avalon.es',
    displayName: 'TestUser',
    avatarId: 'knight-blue',
    passwordHash: await hashPassword('PasswordSegura1!'),
  });
  assert.equal(profile.email, 'test@avalon.es');
  assert.equal(calls[0].sql, 'BEGIN');
  assert.ok(calls.some((c) => /insert into app_private\.user_credentials/i.test(c.sql)));
  assert.ok(calls.some((c) => c.sql === 'COMMIT'));

  const tok = generateOpaqueToken();
  await pgRepo.createSession({
    userId: profile.userId,
    tokenHashHex: hashTokenHex(tok),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  assert.ok(calls.some((c) => /decode\(\$2, 'hex'\)/i.test(c.sql)));
});
