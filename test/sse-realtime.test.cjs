const test = require('node:test');
const assert = require('node:assert/strict');
const { createAvalonServer } = require('../.test-dist/server/create-app-server.js');

async function startServer() {
  const app = createAvalonServer({ enablePresenceSweeper: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  return { app, baseUrl };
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
  return { status: res.status, data: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

function openSseReader(baseUrl, roomId, cookie) {
  const controller = new AbortController();
  let buffer = '';
  const events = [];
  const waiters = [];

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i];
      if (w.pred(events)) {
        waiters.splice(i, 1);
        w.resolve(events[events.length - 1]);
      }
    }
  };

  const ready = (async () => {
    const res = await fetch(`${baseUrl}/api/rooms/${roomId}/events`, {
      headers: { cookie, accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok) return { status: res.status };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep;
          while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const raw = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            if (!raw.trim() || raw.startsWith(':')) continue;
            let event = 'message';
            let id = '';
            let dataStr = '';
            for (const line of raw.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('id:')) id = line.slice(3).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              events.push({ id, event, data: JSON.parse(dataStr) });
              notify();
            }
          }
        }
      } catch {
        // aborted on cleanup
      }
    })();
    return { status: res.status };
  })();

  return {
    ready,
    events,
    waitFor(pred, timeoutMs = 4000) {
      if (pred(events)) return Promise.resolve(events[events.length - 1]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout esperando evento SSE')), timeoutMs);
        waiters.push({
          pred,
          resolve: (ev) => {
            clearTimeout(timer);
            resolve(ev);
          },
        });
      });
    },
    close() {
      controller.abort();
    },
  };
}

test('SSE: protege sala privada, envía snapshot sin secretos, difunde comandos y gestiona presencia multi-pestaña', async () => {
  const { app, baseUrl } = await startServer();
  const streams = [];
  try {
    const cookies = [];
    for (let i = 1; i <= 5; i++) {
      const r = await reqJson(baseUrl, 'POST', '/api/auth/register', {
        body: { email: `sse${i}@avalon.es`, password: 'PasswordValida1!', displayName: `SSE${i}` },
      });
      cookies.push(r.cookie);
    }
    const intruder = await reqJson(baseUrl, 'POST', '/api/auth/register', {
      body: { email: 'intruder-sse@avalon.es', password: 'PasswordValida1!', displayName: 'Intruder' },
    });

    const created = await reqJson(baseUrl, 'POST', '/api/rooms', { cookie: cookies[0], body: {} });
    const { roomId, roomCode } = created.data.room;

    // Sin sesión -> 401
    const unauth = await fetch(`${baseUrl}/api/rooms/${roomId}/events`);
    assert.equal(unauth.status, 401);

    // Intruso autenticado -> 403
    const forbidden = await fetch(`${baseUrl}/api/rooms/${roomId}/events`, { headers: { cookie: intruder.cookie } });
    assert.equal(forbidden.status, 403);

    // Host abre DOS pestañas SSE (multi-tab)
    const sHost1 = openSseReader(baseUrl, roomId, cookies[0]);
    const sHost2 = openSseReader(baseUrl, roomId, cookies[0]);
    streams.push(sHost1, sHost2);
    assert.equal((await sHost1.ready).status, 200);
    assert.equal((await sHost2.ready).status, 200);

    const snap = await sHost1.waitFor((evs) => evs.some((e) => e.event === 'snapshot'));
    assert.equal(snap.data.room.roomId, roomId);
    assert.equal(JSON.stringify(snap.data).includes('privateMissionVotes'), false);

    // Otros jugadores se unen -> SSE recibe ROOM_UPDATED
    for (let i = 1; i < 5; i++) {
      await reqJson(baseUrl, 'POST', '/api/rooms/join', { cookie: cookies[i], body: { roomCode } });
      await reqJson(baseUrl, 'POST', `/api/rooms/${roomId}/ready`, { cookie: cookies[i], body: { ready: true } });
    }
    await sHost1.waitFor((evs) => evs.some((e) => e.event === 'ROOM_UPDATED' && e.data.room.participants.length === 5));

    // Inicia la partida -> SSE recibe GAME_STARTED sin roles
    const started = await reqJson(baseUrl, 'POST', `/api/rooms/${roomId}/start`, { cookie: cookies[0] });
    const gsEv = await sHost1.waitFor((evs) => evs.some((e) => e.event === 'GAME_STARTED'));
    assert.equal(gsEv.data.game.phase, 'TEAM_PROPOSAL');
    assert.equal(gsEv.data.game.finalRoles, undefined);

    // Cerrar solo 1 pestaña del host mantiene al host conectado
    sHost2.close();
    await new Promise((r) => setTimeout(r, 80));
    const boardWhileOneTabOpen = await reqJson(baseUrl, 'GET', `/api/rooms/${roomId}/board`, { cookie: cookies[0] });
    assert.equal(boardWhileOneTabOpen.data.room.participants[0].connected, true);

    // Enviar comando HTTP POST difunde ROOM_UPDATED inmediatamente
    const leaderId = started.data.game.leaderPlayerId;
    const leaderIdx = started.data.room.participants.findIndex((p) => p.playerId === leaderId);
    const team = started.data.room.participants.slice(0, 2).map((p) => p.playerId);
    await reqJson(baseUrl, 'POST', `/api/rooms/${roomId}/commands`, {
      cookie: cookies[leaderIdx],
      body: { commandId: 'sse-prop-1', expectedRevision: 0, command: { type: 'PROPOSE_TEAM', playerIds: team } },
    });
    const propEv = await sHost1.waitFor((evs) => evs.some((e) => e.data.game?.revision === 1));
    assert.equal(propEv.data.game.phase, 'TEAM_VOTE_RESULT');
    assert.equal(JSON.stringify(propEv.data).includes('privateTeamVotes'), false);

    // Reconexión: un nuevo stream recibe snapshot con revisión actual (1)
    const sReconnect = openSseReader(baseUrl, roomId, cookies[1]);
    streams.push(sReconnect);
    assert.equal((await sReconnect.ready).status, 200);
    const recSnap = await sReconnect.waitFor((evs) => evs.some((e) => e.event === 'snapshot'));
    assert.equal(recSnap.data.game.revision, 1);
  } finally {
    for (const s of streams) s.close();
    await app.close();
  }
});
