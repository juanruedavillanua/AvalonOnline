const test = require('node:test');
const assert = require('node:assert/strict');
const { createAvalonServer } = require('../.test-dist/server/create-app-server.js');
const { computeEnvelopeHashHex } = require('../.test-dist/persistence/postgres-command-service.js');

async function startTestServer() {
  const app = createAvalonServer({ enablePresenceSweeper: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    app,
    baseUrl,
    async request(method, path, { body, cookie } = {}) {
      const headers = {};
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (cookie) headers.cookie = cookie;
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => null);
      const setCookie = res.headers.get('set-cookie');
      return { status: res.status, headers: res.headers, setCookie, data };
    },
  };
}

test('API HTTP: health, registro con cookie HttpOnly, seguridad, salas, bloqueo no autorizado y comandos', async () => {
  const t = await startTestServer();
  try {
    const health = await t.request('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');

    // Sin sesión devuelve 401
    const unauth = await t.request('GET', '/api/me');
    assert.equal(unauth.status, 401);

    // Registrar 5 usuarios y capturar cookies HttpOnly
    const cookies = [];
    for (let i = 1; i <= 5; i++) {
      const reg = await t.request('POST', '/api/auth/register', {
        body: { email: `u${i}@avalon.es`, password: 'PasswordValida1!', displayName: `Heroe${i}` },
      });
      assert.equal(reg.status, 201);
      assert.match(reg.setCookie, /HttpOnly/i);
      assert.match(reg.setCookie, /SameSite=Lax/i);
      cookies.push(reg.setCookie.split(';')[0]);
    }

    // Intruso adicional
    const intruder = await t.request('POST', '/api/auth/register', {
      body: { email: 'intruso@avalon.es', password: 'PasswordValida1!', displayName: 'Intruso' },
    });
    const intruderCookie = intruder.setCookie.split(';')[0];

    // Crear sala y unirse
    const created = await t.request('POST', '/api/rooms', {
      cookie: cookies[0],
      body: { config: { maxPlayers: 5, teamVoteMode: 'ONLINE' } },
    });
    assert.equal(created.status, 201);
    const { roomId, roomCode } = created.data.room;

    // Intruso no puede leer sala privada ni rol privado
    const forbiddenBoard = await t.request('GET', `/api/rooms/${roomId}/board`, { cookie: intruderCookie });
    assert.equal(forbiddenBoard.status, 403);
    const forbiddenRole = await t.request('GET', `/api/rooms/${roomId}/me`, { cookie: intruderCookie });
    assert.equal(forbiddenRole.status, 403);

    for (let i = 1; i < 5; i++) {
      const join = await t.request('POST', '/api/rooms/join', { cookie: cookies[i], body: { roomCode } });
      assert.equal(join.status, 200);
      const ready = await t.request('POST', `/api/rooms/${roomId}/ready`, { cookie: cookies[i], body: { ready: true } });
      assert.equal(ready.status, 200);
    }

    // Iniciar partida
    const started = await t.request('POST', `/api/rooms/${roomId}/start`, { cookie: cookies[0] });
    assert.equal(started.status, 200);
    assert.equal(started.data.game.phase, 'TEAM_PROPOSAL');

    // Cada jugador solo ve su propio rol
    const role0 = await t.request('GET', `/api/rooms/${roomId}/me`, { cookie: cookies[0] });
    assert.equal(role0.status, 200);
    assert.ok(role0.data.roleView.role);
    assert.ok(role0.data.metadata.name);

    // Intruso intentando enviar comando recibe 403
    const intruderCmd = await t.request('POST', `/api/rooms/${roomId}/commands`, {
      cookie: intruderCookie,
      body: { commandId: 'bad-cmd', expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
    });
    assert.equal(intruderCmd.status, 403);

    // Líder propone equipo; actor se resuelve desde cookie, ignorando cualquier playerId malicioso en el body
    const leaderId = started.data.game.leaderPlayerId;
    const leaderIdx = started.data.room.participants.findIndex((p) => p.playerId === leaderId);
    const team = started.data.room.participants.slice(0, 2).map((p) => p.playerId);
    const proposeRes = await t.request('POST', `/api/rooms/${roomId}/commands`, {
      cookie: cookies[leaderIdx],
      body: {
        playerId: 'spoofed-id',
        commandId: 'http-prop-1',
        expectedRevision: 0,
        command: { type: 'PROPOSE_TEAM', playerIds: team },
      },
    });
    assert.equal(proposeRes.status, 200);
    assert.equal(proposeRes.data.game.phase, 'TEAM_VOTE_RESULT');
    assert.equal(proposeRes.data.game.revision, 1);

    // Logout revoca la cookie
    await t.request('POST', '/api/auth/logout', { cookie: cookies[0] });
    const afterLogout = await t.request('GET', '/api/me', { cookie: cookies[0] });
    assert.equal(afterLogout.status, 401);

    // Helper canonical hash devuelve SHA-256 de 64 chars hex
    const h = computeEnvelopeHashHex({ commandId: 'x', expectedRevision: 0, command: { type: 'CANCEL_GAME' } });
    assert.match(h, /^[0-9a-f]{64}$/);
  } finally {
    await t.app.close();
  }
});

test('API HTTP: rate limiting protege /api/auth/login contra fuerza bruta', async () => {
  const t = await startTestServer();
  try {
    let hit429 = false;
    for (let i = 0; i < 20; i++) {
      const r = await t.request('POST', '/api/auth/login', {
        body: { email: 'nadie@avalon.es', password: 'wrong' },
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true);
  } finally {
    await t.app.close();
  }
});
