const test = require('node:test');
const assert = require('node:assert/strict');
const { createAvalonServer } = require('../.test-dist/server/create-app-server.js');
const { InMemoryAuthRepository } = require('../.test-dist/auth/auth-repository.js');
const { AuthService } = require('../.test-dist/auth/auth-service.js');
const { RoomService } = require('../.test-dist/rooms/room-service.js');
const { RevisionConflictError, AuthorizationError } = require('../.test-dist/game/server-contracts.js');

async function startServer() {
  const app = createAvalonServer({ enablePresenceSweeper: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  return { app, baseUrl };
}

async function reqJson(baseUrl, method, path, { body, cookie, rawBody } = {}) {
  const headers = {};
  if (body !== undefined || rawBody !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

function assertNoSecretsInPublicPayload(obj, label) {
  const json = JSON.stringify(obj);
  assert.equal(json.includes('privateMissionVotes'), false, `Fuga de privateMissionVotes en ${label}`);
  assert.equal(json.includes('privateTeamVotes'), false, `Fuga de privateTeamVotes en ${label}`);
  assert.equal(json.includes('pendingVotes'), false, `Fuga de pendingVotes en ${label}`);
  assert.equal(json.includes('passwordHash'), false, `Fuga de passwordHash en ${label}`);
  assert.equal(json.includes('password_hash'), false, `Fuga de password_hash en ${label}`);
  assert.equal(json.includes('tokenHash'), false, `Fuga de tokenHash en ${label}`);
}

test('concurrencia: carreras de revisión y CLAIM_TEMPORARY_ADMIN simultáneos permiten solo un ganador', async () => {
  let nowMs = Date.parse('2026-12-26T20:00:00.000Z');
  const authService = new AuthService(new InMemoryAuthRepository(), { now: () => new Date(nowMs) });
  const roomService = new RoomService({ authService, now: () => new Date(nowMs), presenceLeaseMs: 30_000 });

  const users = [];
  for (let i = 1; i <= 5; i++) {
    users.push((await authService.register({ email: `conc${i}@avalon.es`, password: 'PasswordValida1!', displayName: `C${i}` })).user);
  }

  const created = roomService.createRoom(users[0], { config: { maxPlayers: 5, teamVoteMode: 'ONLINE' } });
  const roomId = created.room.roomId;
  for (let i = 1; i < 5; i++) {
    roomService.joinRoomByCode(users[i], created.room.roomCode);
    roomService.setReady(users[i], roomId, true);
  }
  const started = roomService.startGame(users[0], roomId);
  const adminId = started.game.adminPlayerId;
  const adminIdx = started.room.participants.findIndex((p) => p.playerId === adminId);

  // Desconectar solo al administrador actual
  nowMs += 40_000;
  for (let i = 0; i < 5; i++) {
    if (i !== adminIdx) roomService.heartbeat(users[i], roomId);
  }
  roomService.expireStalePresence();

  // 4 jugadores intentan reclamar la administración a la vez sobre expectedRevision = 0
  const contenders = users.filter((_, i) => i !== adminIdx);
  const results = await Promise.allSettled(
    contenders.map((u, idx) =>
      roomService.executeCommand(u, roomId, {
        commandId: `claim-${idx}`,
        expectedRevision: 0,
        command: { type: 'CLAIM_TEMPORARY_ADMIN' },
      }),
    ),
  );
  const wins = results.filter((r) => r.status === 'fulfilled');
  const conflicts = results.filter((r) => r.status === 'rejected' && r.reason instanceof RevisionConflictError);
  assert.equal(wins.length, 1);
  assert.equal(conflicts.length, 3);
});

test('seguridad: path traversal, JSON inválido y payload excesivo devuelven errores seguros', async () => {
  const { app, baseUrl } = await startServer();
  try {
    const traversal = await fetch(`${baseUrl}/../package.json`);
    assert.equal(traversal.status, 404);

    const badJson = await reqJson(baseUrl, 'POST', '/api/auth/login', { rawBody: '{invalid-json' });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.error.code, 'INVALID_JSON');

    const hugeBody = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(70_000) });
    const tooLarge = await reqJson(baseUrl, 'POST', '/api/auth/login', { rawBody: hugeBody });
    assert.equal(tooLarge.status, 413);
  } finally {
    await app.close();
  }
});

test('partida completa de 10 jugadores con todos los roles especiales, sin fugas de secretos en ninguna fase', async () => {
  const authService = new AuthService(new InMemoryAuthRepository());
  const roomService = new RoomService({ authService });

  const users = [];
  for (let i = 1; i <= 10; i++) {
    users.push((await authService.register({ email: `ten${i}@avalon.es`, password: 'PasswordValida1!', displayName: `K${i}` })).user);
  }
  const created = roomService.createRoom(users[0], {
    config: {
      maxPlayers: 10,
      teamVoteMode: 'ONLINE',
      roles: { usePercival: true, useMorgana: true, useMordred: true, useOberon: true },
    },
  });
  const roomId = created.room.roomId;
  for (let i = 1; i < 10; i++) {
    roomService.joinRoomByCode(users[i], created.room.roomCode);
    roomService.setReady(users[i], roomId, true);
  }
  const started = roomService.startGame(users[0], roomId);
  assertNoSecretsInPublicPayload(started, 'start');

  const userByPid = new Map(started.room.participants.map((p) => [p.playerId, users.find((u) => u.userId === p.userId)]));
  const roles = new Map();
  for (const p of started.room.participants) {
    roles.set(p.playerId, roomService.getPrivateRoleView(userByPid.get(p.playerId), roomId).roleView.role);
  }

  // Verificar reglas exactas de visión secreta para los 10 roles
  const findPid = (role) => [...roles.entries()].find(([, r]) => r === role)[0];
  const merlin = findPid('MERLIN');
  const percival = findPid('PERCIVAL');
  const morgana = findPid('MORGANA');
  const mordred = findPid('MORDRED');
  const oberon = findPid('OBERON');
  const assassin = findPid('ASSASSIN');

  const merlinSees = roomService.getPrivateRoleView(userByPid.get(merlin), roomId).roleView.initialKnowledge.sees;
  assert.equal(merlinSees.includes(mordred), false);
  assert.equal(merlinSees.includes(oberon), false);
  assert.equal(merlinSees.includes(assassin), true);
  assert.equal(merlinSees.includes(morgana), true);

  const percivalSees = roomService.getPrivateRoleView(userByPid.get(percival), roomId).roleView.initialKnowledge.sees;
  assert.deepEqual(new Set(percivalSees), new Set([merlin, morgana]));

  const oberonSees = roomService.getPrivateRoleView(userByPid.get(oberon), roomId).roleView.initialKnowledge.sees;
  assert.deepEqual(oberonSees, []);

  // Jugar 4 misiones verificando que en la misión 4 (10 jugadores) un solo FAIL es SUCCESS
  const goodPids = [...roles.entries()].filter(([, r]) => ['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT'].includes(r)).map(([id]) => id);
  let rev = 0;
  let seq = 0;
  const exec = async (pid, command) => {
    const dto = await roomService.executeCommand(userByPid.get(pid), roomId, {
      commandId: `ten-cmd-${++seq}`,
      expectedRevision: rev,
      command,
    });
    rev = dto.revision;
    assertNoSecretsInPublicPayload(dto, `rev-${rev}-${command.type}`);
    return dto;
  };

  const playMission = async (team, votes) => {
    const g = roomService.getPublicBoard(users[0], roomId).game;
    await exec(g.leaderPlayerId, { type: 'PROPOSE_TEAM', playerIds: team });
    for (const p of started.room.participants) {
      await exec(p.playerId, { type: 'SUBMIT_TEAM_VOTE', approve: true });
    }
    for (const [pid, vote] of Object.entries(votes)) {
      await exec(pid, { type: 'SUBMIT_MISSION_VOTE', vote });
    }
    const adminId = roomService.getPublicBoard(users[0], roomId).game.adminPlayerId;
    await exec(adminId, { type: 'BEGIN_MISSION_REVEAL' });
    for (let i = 0; i < team.length; i++) {
      await exec(adminId, { type: 'REVEAL_NEXT_MISSION_CARD' });
    }
    return exec(adminId, { type: 'RESOLVE_REVEALED_MISSION' });
  };

  // M1 (3): Éxito
  await playMission(goodPids.slice(0, 3), Object.fromEntries(goodPids.slice(0, 3).map((id) => [id, 'SUCCESS'])));
  // M2 (4): Éxito
  await playMission(goodPids.slice(0, 4), Object.fromEntries(goodPids.slice(0, 4).map((id) => [id, 'SUCCESS'])));
  // M3 (4): Fracaso (1 FAIL de Assassin)
  await playMission([...goodPids.slice(0, 3), assassin], {
    ...Object.fromEntries(goodPids.slice(0, 3).map((id) => [id, 'SUCCESS'])),
    [assassin]: 'FAIL',
  });
  // M4 (5): 1 solo FAIL de Assassin -> DEBE SER ÉXITO (regla oficial 7+ jugadores)
  const afterM4 = await playMission([...goodPids.slice(0, 4), assassin], {
    ...Object.fromEntries(goodPids.slice(0, 4).map((id) => [id, 'SUCCESS'])),
    [assassin]: 'FAIL',
  });
  assert.equal(afterM4.missions[3].result, 'SUCCESS');
  assert.equal(afterM4.missions[3].failCount, 1);
  assert.equal(afterM4.phase, 'ASSASSINATION');

  // Solo el Asesino puede disparar; el disparo fallido da victoria al Bien
  await assert.rejects(() => exec(morgana, { type: 'ASSASSINATE', targetPlayerId: merlin }), AuthorizationError);
  const finalDto = await exec(assassin, { type: 'ASSASSINATE', targetPlayerId: percival });
  assert.equal(finalDto.phase, 'FINISHED');
  assert.equal(finalDto.winner, 'GOOD');
  assert.equal(finalDto.assassinationCorrect, false);
  assert.equal(finalDto.finalRoles.length, 10);
});
