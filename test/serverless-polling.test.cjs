const test = require('node:test');
const assert = require('node:assert/strict');
const { createAvalonServer } = require('../.test-dist/server/create-app-server.js');
const { InMemoryAuthRepository } = require('../.test-dist/auth/auth-repository.js');
const { AuthService } = require('../.test-dist/auth/auth-service.js');
const { RoomService } = require('../.test-dist/rooms/room-service.js');

/**
 * In-memory stand-in for PostgresRoomStore that mirrors its transactional
 * contract (deep-cloned snapshots + per-room serialized lock). Lets tests run
 * two independent server instances sharing one "database" to emulate serverless.
 */
class SharedMemoryRoomStore {
  constructor() {
    this.rooms = new Map();
    this.locks = new Map();
    this.writes = 0;
  }

  clone(value) {
    return value === null || value === undefined ? value : structuredClone(value);
  }

  async listRoomSummariesForUser(userId) {
    return [...this.rooms.values()]
      .filter((s) => s.participants.some((p) => p.userId === userId))
      .map((s) => ({
        roomId: s.roomId,
        roomCode: s.roomCode,
        status: s.status,
        hostPlayerId: s.hostPlayerId,
        adminPlayerId: s.adminPlayerId,
        config: { ...s.config, roles: { ...s.config.roles } },
        participants: s.participants.map((p) => ({
          playerId: p.playerId,
          userId: p.userId,
          nickname: p.nickname,
          avatarId: p.avatarId,
          ready: p.ready,
          connected: p.connected,
          isHost: p.playerId === s.hostPlayerId,
        })),
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        lastActivityAt: s.lastActivityAt,
      }));
  }

  async getRoomIdByCode(roomCode) {
    const code = roomCode.trim().toUpperCase();
    for (const s of this.rooms.values()) {
      if (s.roomCode === code) return s.roomId;
    }
    return null;
  }

  async loadRoom(roomId) {
    return this.clone(this.rooms.get(roomId) ?? null);
  }

  async insertRoom(snapshot) {
    this.rooms.set(snapshot.roomId, this.clone(snapshot));
    this.writes += 1;
  }

  async withLockedRoom(roomId, fn) {
    const previous = this.locks.get(roomId) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.locks.set(roomId, tail);
    await previous;
    try {
      const current = this.clone(this.rooms.get(roomId) ?? null);
      const { next, result } = await fn(current);
      if (next) {
        this.rooms.set(roomId, this.clone(next));
        this.writes += 1;
      }
      return result;
    } finally {
      release();
      if (this.locks.get(roomId) === tail) this.locks.delete(roomId);
    }
  }
}

async function startInstance(shared) {
  const app = createAvalonServer({
    authService: shared.authService,
    roomStore: shared.store,
    roomService: new RoomService({
      authService: shared.authService,
      now: shared.now,
      presenceLeaseMs: 60_000,
    }),
    realtimeMode: 'polling',
    persistenceMode: 'postgres',
    enablePresenceSweeper: false,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return {
    app,
    baseUrl: `http://127.0.0.1:${app.server.address().port}`,
  };
}

async function reqJson(baseUrl, method, path, { body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return {
    status: res.status,
    data: await res.json().catch(() => null),
    cookie: res.headers.get('set-cookie')?.split(';')[0],
  };
}

test('serverless/polling: dos instancias comparten salas, comandos, historial y presencia con expiración lazy', async () => {
  let nowMs = Date.parse('2026-12-26T20:00:00.000Z');
  const authService = new AuthService(new InMemoryAuthRepository(), { now: () => new Date(nowMs) });
  const shared = {
    authService,
    store: new SharedMemoryRoomStore(),
    now: () => new Date(nowMs),
  };

  const instanceA = await startInstance(shared);
  const instanceB = await startInstance(shared);

  try {
    // Health anuncia polling y SSE queda deshabilitado en modo serverless.
    const healthA = await reqJson(instanceA.baseUrl, 'GET', '/api/health');
    const healthB = await reqJson(instanceB.baseUrl, 'GET', '/api/health');
    assert.equal(healthA.data.realtime, 'polling');
    assert.equal(healthB.data.persistence, 'postgres');

    const cookies = [];
    for (let i = 1; i <= 5; i++) {
      const reg = await reqJson(instanceA.baseUrl, 'POST', '/api/auth/register', {
        body: { email: `sl${i}@avalon.es`, password: 'PasswordValida1!', displayName: `SL${i}` },
      });
      assert.equal(reg.status, 201);
      cookies.push(reg.cookie);
    }

    // Crear sala en A; el resto de operaciones alternan entre A y B.
    const created = await reqJson(instanceA.baseUrl, 'POST', '/api/rooms', {
      cookie: cookies[0],
      body: { config: { maxPlayers: 5, teamVoteMode: 'ADMIN' } },
    });
    assert.equal(created.status, 201);
    const { roomId, roomCode } = created.data.room;

    const sseAttempt = await reqJson(instanceA.baseUrl, 'GET', `/api/rooms/${roomId}/events`, { cookie: cookies[0] });
    assert.equal(sseAttempt.status, 501);
    assert.equal(sseAttempt.data.error.code, 'SSE_DISABLED');

    for (let i = 1; i < 5; i++) {
      const target = i % 2 === 0 ? instanceB : instanceA;
      const join = await reqJson(target.baseUrl, 'POST', '/api/rooms/join', {
        cookie: cookies[i],
        body: { roomCode },
      });
      assert.equal(join.status, 200);
      const ready = await reqJson(
        (i % 2 === 0 ? instanceA : instanceB).baseUrl,
        'POST',
        `/api/rooms/${roomId}/ready`,
        { cookie: cookies[i], body: { ready: true } },
      );
      assert.equal(ready.status, 200);
    }

    // Listado de salas desde el store, no desde la memoria de la instancia.
    const listedOnB = await reqJson(instanceB.baseUrl, 'GET', '/api/rooms', { cookie: cookies[0] });
    assert.equal(listedOnB.status, 200);
    assert.equal(listedOnB.data.rooms.length, 1);
    assert.equal(listedOnB.data.rooms[0].participants.length, 5);

    const started = await reqJson(instanceB.baseUrl, 'POST', `/api/rooms/${roomId}/start`, { cookie: cookies[0] });
    assert.equal(started.status, 200);
    assert.equal(started.data.game.phase, 'TEAM_PROPOSAL');

    const boardOnA = await reqJson(instanceA.baseUrl, 'GET', `/api/rooms/${roomId}/board`, { cookie: cookies[1] });
    assert.equal(boardOnA.status, 200);
    assert.equal(boardOnA.data.game.revision, 0);

    // Cada usuario lee su rol privado desde una instancia distinta.
    const roles = new Map();
    for (let i = 0; i < 5; i++) {
      const target = i % 2 === 0 ? instanceA : instanceB;
      const roleRes = await reqJson(target.baseUrl, 'GET', `/api/rooms/${roomId}/me`, { cookie: cookies[i] });
      assert.equal(roleRes.status, 200);
      roles.set(roleRes.data.roleView.playerId, roleRes.data.roleView.role);
    }
    const goodPlayers = [...roles.entries()]
      .filter(([, r]) => ['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT'].includes(r))
      .map(([id]) => id);
    const merlinId = [...roles.entries()].find(([, r]) => r === 'MERLIN')[0];
    const assassinId = [...roles.entries()].find(([, r]) => r === 'ASSASSIN')[0];

    const playerIdToCookie = new Map();
    // Relacionar playerId con cookie usando el tablero tras el reparto.
    const boardStarted = await reqJson(instanceA.baseUrl, 'GET', `/api/rooms/${roomId}/board`, { cookie: cookies[0] });
    assert.equal(boardStarted.status, 200);
    const userIdByPlayerId = new Map(boardStarted.data.room.participants.map((p) => [p.playerId, p.userId]));
    const userIndexByUserId = new Map();
    for (let i = 0; i < 5; i++) {
      const me = await reqJson(instanceA.baseUrl, 'GET', '/api/me', { cookie: cookies[i] });
      userIndexByUserId.set(me.data.user.userId, i);
    }
    for (const [pid, uid] of userIdByPlayerId.entries()) {
      playerIdToCookie.set(pid, cookies[userIndexByUserId.get(uid)]);
    }

    let rev = 0;
    let seq = 0;
    const exec = async (playerId, command) => {
      const target = seq % 2 === 0 ? instanceA : instanceB;
      const res = await reqJson(target.baseUrl, 'POST', `/api/rooms/${roomId}/commands`, {
        cookie: playerIdToCookie.get(playerId),
        body: { commandId: `sl-cmd-${++seq}`, expectedRevision: rev, command },
      });
      assert.equal(res.status, 200, `Fallo comando ${command.type}: ${JSON.stringify(res.data)}`);
      rev = res.data.game.revision;
      return res.data.game;
    };

    const sizes = [2, 3, 2];
    for (let m = 0; m < 3; m++) {
      const current = (await reqJson(
        (m % 2 === 0 ? instanceA : instanceB).baseUrl,
        'GET',
        `/api/rooms/${roomId}/board`,
        { cookie: cookies[0] },
      )).data.game;
      const adminId = current.adminPlayerId;
      const team = goodPlayers.slice(0, sizes[m]);
      const proposed = await exec(current.leaderPlayerId, { type: 'PROPOSE_TEAM', playerIds: team });
      assert.equal(proposed.phase, 'TEAM_VOTE_RESULT');
      await exec(adminId, { type: 'RECORD_TEAM_VOTE', approved: true });
      for (const pid of team) {
        await exec(pid, { type: 'SUBMIT_MISSION_VOTE', vote: 'SUCCESS' });
      }
      await exec(adminId, { type: 'BEGIN_MISSION_REVEAL' });
      for (let k = 0; k < team.length; k++) {
        await exec(adminId, { type: 'REVEAL_NEXT_MISSION_CARD' });
      }
      await exec(adminId, { type: 'RESOLVE_REVEALED_MISSION' });
    }

    const beforeShot = await reqJson(instanceB.baseUrl, 'GET', `/api/rooms/${roomId}/board`, { cookie: cookies[0] });
    assert.equal(beforeShot.data.game.phase, 'ASSASSINATION');
    assert.equal(beforeShot.data.game.assassinationTargetId, undefined);

    const target = goodPlayers.find((id) => id !== merlinId);
    const finished = await exec(assassinId, { type: 'ASSASSINATE', targetPlayerId: target });
    assert.equal(finished.phase, 'FINISHED');
    assert.equal(finished.winner, 'GOOD');
    assert.equal(finished.finalRoles.length, 5);

    // El historial y las estadísticas quedan persistidos y visibles desde la otra instancia.
    const merlinCookie = playerIdToCookie.get(merlinId);
    const history = await reqJson(instanceB.baseUrl, 'GET', '/api/me/history', { cookie: merlinCookie });
    assert.equal(history.status, 200);
    assert.equal(history.data.history.length, 1);
    assert.equal(history.data.history[0].won, true);
    const stats = await reqJson(instanceA.baseUrl, 'GET', '/api/me/stats', { cookie: merlinCookie });
    assert.equal(stats.data.stats.totalGames, 1);
    assert.equal(stats.data.stats.wins, 1);

    // La partida terminada permanece en el store aunque ambas instancias se reinicien.
    const boardAfterRestart = await reqJson(instanceB.baseUrl, 'GET', `/api/rooms/${roomId}/board`, { cookie: cookies[0] });
    assert.equal(boardAfterRestart.data.room.status, 'FINISHED');

    // --- Presencia lazy en una sala nueva (sin sweeper en segundo plano) ---
    const lobby = await reqJson(instanceA.baseUrl, 'POST', '/api/rooms', {
      cookie: cookies[0],
      body: { config: { maxPlayers: 5 } },
    });
    assert.equal(lobby.status, 201);
    const lobbyId = lobby.data.room.roomId;
    const lobbyCode = lobby.data.room.roomCode;
    const joined = await reqJson(instanceB.baseUrl, 'POST', '/api/rooms/join', {
      cookie: cookies[1],
      body: { roomCode: lobbyCode },
    });
    assert.equal(joined.status, 200);

    // Caduca el lease de ambos; solo el jugador 1 envía heartbeat desde A.
    nowMs += 65_000;
    const hb = await reqJson(instanceA.baseUrl, 'POST', `/api/rooms/${lobbyId}/heartbeat`, { cookie: cookies[1] });
    assert.equal(hb.status, 200);

    // La lectura hidratada en B (sin sweeper) refleja la desconexión del anfitrión.
    const lobbyBoard = await reqJson(instanceB.baseUrl, 'GET', `/api/rooms/${lobbyId}/board`, { cookie: cookies[1] });
    assert.equal(lobbyBoard.status, 200);
    const hostParticipant = lobbyBoard.data.room.participants.find((p) => p.isHost);
    const otherParticipant = lobbyBoard.data.room.participants.find((p) => p.userId !== hostParticipant.userId);
    assert.equal(hostParticipant.connected, false);
    assert.equal(otherParticipant.connected, true);

    const claimed = await reqJson(instanceB.baseUrl, 'POST', `/api/rooms/${lobbyId}/claim-host`, { cookie: cookies[1] });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.data.room.hostPlayerId, claimed.data.myPlayerId);
    assert.ok(shared.store.writes > 0);
  } finally {
    await instanceA.app.close();
    await instanceB.app.close();
  }
});
