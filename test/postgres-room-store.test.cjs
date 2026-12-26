const test = require('node:test');
const assert = require('node:assert/strict');
const { PostgresRoomStore } = require('../.test-dist/rooms/postgres-room-store.js');

function makeSnapshot(overrides = {}) {
  return {
    roomId: '11111111-1111-4111-8111-111111111111',
    roomCode: 'AB23CD',
    status: 'LOBBY',
    hostPlayerId: '22222222-2222-4222-8222-222222222222',
    adminPlayerId: '22222222-2222-4222-8222-222222222222',
    config: {
      maxPlayers: 5,
      roles: { usePercival: true, useMorgana: true, useMordred: false, useOberon: false },
      teamVoteMode: 'ONLINE',
      isPrivate: true,
    },
    participants: [
      {
        playerId: '22222222-2222-4222-8222-222222222222',
        userId: '33333333-3333-4333-8333-333333333333',
        nickname: 'Arturo',
        avatarId: 'crown',
        ready: true,
        connected: true,
        joinedAt: '2026-12-26T18:00:00.000Z',
        lastSeenAt: '2026-12-26T18:00:00.000Z',
      },
    ],
    game: null,
    receipts: {},
    log: [],
    createdAt: '2026-12-26T18:00:00.000Z',
    updatedAt: '2026-12-26T18:00:00.000Z',
    lastActivityAt: '2026-12-26T18:00:00.000Z',
    startedAt: null,
    historyRecorded: false,
    ...overrides,
  };
}

function createMockPool(handler) {
  const calls = [];
  let released = 0;
  return {
    calls,
    get released() { return released; },
    async connect() {
      return {
        async query(sql, params) {
          calls.push({ sql: sql.trim(), params });
          return handler(sql.trim(), params);
        },
        release() { released += 1; },
      };
    },
  };
}

test('PostgresRoomStore: insertRoom, loadRoom, getRoomIdByCode y listRoomSummariesForUser', async () => {
  const snap = makeSnapshot();
  const pool = createMockPool((sql) => {
    if (sql.startsWith('insert into app_private.room_snapshots')) return { rows: [] };
    if (sql.startsWith('select room_id from app_private.room_snapshots')) return { rows: [{ room_id: snap.roomId }] };
    if (sql.includes('where $1::uuid = any(participant_user_ids)')) return { rows: [{ payload: snap }] };
    if (sql.startsWith('select payload from app_private.room_snapshots')) return { rows: [{ payload: snap }] };
    return { rows: [] };
  });

  const store = new PostgresRoomStore(pool);
  await store.insertRoom(snap);
  assert.equal(await store.getRoomIdByCode('ab23cd'), snap.roomId);
  const loaded = await store.loadRoom(snap.roomId);
  assert.equal(loaded.roomCode, 'AB23CD');
  const summaries = await store.listRoomSummariesForUser(snap.participants[0].userId);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].participants[0].isHost, true);
  assert.equal(pool.released, 4);
});

test('PostgresRoomStore: withLockedRoom bloquea con FOR UPDATE, actualiza version + 1 y hace COMMIT', async () => {
  const snap = makeSnapshot();
  const pool = createMockPool((sql) => {
    if (sql.includes('for update')) return { rows: [{ payload: snap }] };
    return { rows: [] };
  });

  const store = new PostgresRoomStore(pool);
  const result = await store.withLockedRoom(snap.roomId, async (current) => {
    assert.equal(current.roomId, snap.roomId);
    const next = { ...current, status: 'ACTIVE', updatedAt: '2026-12-26T18:05:00.000Z' };
    return { next, result: 'ok' };
  });

  assert.equal(result, 'ok');
  const sqls = pool.calls.map((c) => c.sql);
  assert.equal(sqls[0], 'BEGIN');
  assert.match(sqls[1], /for update/i);
  assert.match(sqls[2], /version = version \+ 1/i);
  assert.equal(sqls[3], 'COMMIT');
  assert.equal(pool.released, 1);
});

test('PostgresRoomStore: withLockedRoom hace ROLLBACK si falla el callback', async () => {
  const snap = makeSnapshot();
  const pool = createMockPool((sql) => {
    if (sql.includes('for update')) return { rows: [{ payload: snap }] };
    return { rows: [] };
  });

  const store = new PostgresRoomStore(pool);
  await assert.rejects(
    () =>
      store.withLockedRoom(snap.roomId, async () => {
        throw new Error('BOOM');
      }),
    /BOOM/,
  );

  const sqls = pool.calls.map((c) => c.sql);
  assert.equal(sqls[0], 'BEGIN');
  assert.equal(sqls[sqls.length - 1], 'ROLLBACK');
  assert.equal(pool.released, 1);
});
