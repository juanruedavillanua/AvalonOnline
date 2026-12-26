const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PostgresGameCommandAdapter,
  IdempotencyKeyReuseError,
  PersistedGameMissingError,
} = require('../.test-dist/persistence/postgres-game-command-adapter.js');
const {
  RevisionConflictError,
  applyAuthorizedCommand,
  toPublicGameDTO,
} = require('../.test-dist/game/server-contracts.js');
const { createGameState } = require('../.test-dist/game/rules.js');

const ROOM_ID = '30000000-0000-4000-8000-000000000001';
const CMD_ID = '40000000-0000-4000-8000-000000000001';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const PIDS = Array.from({ length: 5 }, (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);

function initialGame() {
  const players = PIDS.map((id, i) => ({ id, name: `Jugador${i + 1}`, connected: true, ready: true }));
  const roles = ['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT', 'ASSASSIN', 'MINION_OF_MORDRED']
    .map((role, i) => ({ playerId: PIDS[i], role }));
  return { revision: 0, adminPlayerId: PIDS[0], state: createGameState(players, roles, 0) };
}

function makePool(handlers) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return handlers(sql, values, calls);
    },
    release() {
      calls.push({ sql: 'RELEASE' });
    },
  };
  return { calls, pool: { async connect() { return client; } } };
}

test('ejecuta comando autorizado, persiste snapshot, actualiza rooms.status y guarda recibo', async () => {
  const game = initialGame();
  const h = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) {
      return { rows: [{ revision: 0, admin_player_id: PIDS[0] }], rowCount: 1 };
    }
    if (/from app_private\.command_receipts/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }
    if (/from app_private\.game_states/i.test(sql)) {
      return { rows: [{ state_payload: game }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  const adapter = new PostgresGameCommandAdapter(h.pool);
  const envelope = {
    commandId: CMD_ID,
    expectedRevision: 0,
    command: { type: 'PROPOSE_TEAM', playerIds: [PIDS[0], PIDS[1]] },
  };
  const dto = await adapter.execute({
    roomId: ROOM_ID,
    actor: { playerId: PIDS[0] },
    envelope,
    requestHashHex: HASH_A,
    transition: (current, actor, env) => {
      const next = applyAuthorizedCommand(current, actor, env, () => 0.25);
      return { next, response: toPublicGameDTO(next) };
    },
  });

  assert.equal(dto.revision, 1);
  assert.equal(dto.phase, 'TEAM_VOTE_RESULT');
  assert.equal(h.calls[0].sql, 'BEGIN');
  assert.equal(h.calls.at(-2).sql, 'COMMIT');
  assert.equal(h.calls.at(-1).sql, 'RELEASE');
  const roomUpdate = h.calls.find((c) => /update app_private\.rooms/i.test(c.sql));
  assert.equal(roomUpdate.values[4], 'ACTIVE');
});

test('sincroniza rooms.status a CANCELLED y FINISHED', async () => {
  const finishedGame = initialGame();
  finishedGame.state = { ...finishedGame.state, phase: 'ASSASSINATION' };
  for (const [game, actor, cmd, expectedStatus] of [
    [initialGame(), PIDS[0], { type: 'CANCEL_GAME' }, 'CANCELLED'],
    [finishedGame, PIDS[3], { type: 'ASSASSINATE', targetPlayerId: PIDS[0] }, 'FINISHED'],
  ]) {
    const h = makePool((sql) => {
      if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 0, admin_player_id: PIDS[0] }], rowCount: 1 };
      if (/from app_private\.command_receipts/i.test(sql)) return { rows: [], rowCount: 0 };
      if (/from app_private\.game_states/i.test(sql)) return { rows: [{ state_payload: game }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    const adapter = new PostgresGameCommandAdapter(h.pool);
    await adapter.execute({
      roomId: ROOM_ID,
      actor: { playerId: actor },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: cmd },
      requestHashHex: HASH_A,
      transition: (current, act, env) => {
        const next = applyAuthorizedCommand(current, act, env, () => 0.25);
        return { next, response: toPublicGameDTO(next) };
      },
    });
    const roomUpdate = h.calls.find((c) => /update app_private\.rooms/i.test(c.sql));
    assert.equal(roomUpdate.values[4], expectedStatus);
  }
});

test('reproduce respuesta idempotente cuando commandId y hash coinciden', async () => {
  const cached = { revision: 1, phase: 'TEAM_VOTE_RESULT' };
  const h = makePool((sql) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 1, admin_player_id: PIDS[0] }], rowCount: 1 };
    if (/from app_private\.command_receipts/i.test(sql)) {
      return { rows: [{ request_hash_hex: HASH_A, response_payload: cached }], rowCount: 1 };
    }
    throw new Error(`No debe ejecutar: ${sql}`);
  });
  let transitionCalled = false;
  const result = await new PostgresGameCommandAdapter(h.pool).execute({
    roomId: ROOM_ID,
    actor: { playerId: PIDS[0] },
    envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'PROPOSE_TEAM', playerIds: [PIDS[0], PIDS[1]] } },
    requestHashHex: HASH_A.toUpperCase(),
    transition: () => { transitionCalled = true; throw new Error('must not run'); },
  });
  assert.deepEqual(result, cached);
  assert.equal(transitionCalled, false);
  assert.equal(h.calls.at(-2).sql, 'COMMIT');
  assert.equal(h.calls.at(-1).sql, 'RELEASE');
});

test('rechaza reutilización de commandId con hash distinto y revierte', async () => {
  const h = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 1, admin_player_id: PIDS[0] }], rowCount: 1 };
    if (/from app_private\.command_receipts/i.test(sql)) {
      return { rows: [{ request_hash_hex: HASH_A, response_payload: {} }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(
    () => new PostgresGameCommandAdapter(h.pool).execute({
      roomId: ROOM_ID,
      actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_B,
      transition: () => { throw new Error('must not run'); },
    }),
    IdempotencyKeyReuseError,
  );
  assert.ok(h.calls.some((c) => c.sql === 'ROLLBACK'));
  assert.equal(h.calls.at(-1).sql, 'RELEASE');
});

test('rechaza revisión obsoleta, sala inexistente, snapshot faltante e inconsistencia de metadatos', async () => {
  const stale = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 3, admin_player_id: PIDS[0] }], rowCount: 1 };
    if (/from app_private\.command_receipts/i.test(sql)) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(
    () => new PostgresGameCommandAdapter(stale.pool).execute({
      roomId: ROOM_ID, actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_A, transition: () => { throw new Error('no'); },
    }),
    RevisionConflictError,
  );

  const missingRoom = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  });
  await assert.rejects(
    () => new PostgresGameCommandAdapter(missingRoom.pool).execute({
      roomId: ROOM_ID, actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_A, transition: () => { throw new Error('no'); },
    }),
    PersistedGameMissingError,
  );

  const mismatch = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 0, admin_player_id: PIDS[1] }], rowCount: 1 };
    if (/from app_private\.command_receipts/i.test(sql)) return { rows: [], rowCount: 0 };
    if (/from app_private\.game_states/i.test(sql)) return { rows: [{ state_payload: initialGame() }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(
    () => new PostgresGameCommandAdapter(mismatch.pool).execute({
      roomId: ROOM_ID, actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_A, transition: () => { throw new Error('no'); },
    }),
    /Inconsistencia/,
  );
});

test('rechaza response_payload que no sea objeto plano y UUID o hash inválidos', async () => {
  const game = initialGame();
  const h = makePool((sql) => {
    if (/from app_private\.rooms/i.test(sql)) return { rows: [{ revision: 0, admin_player_id: PIDS[0] }], rowCount: 1 };
    if (/from app_private\.command_receipts/i.test(sql)) return { rows: [], rowCount: 0 };
    if (/from app_private\.game_states/i.test(sql)) return { rows: [{ state_payload: game }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(
    () => new PostgresGameCommandAdapter(h.pool).execute({
      roomId: ROOM_ID, actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_A,
      transition: (current, actor, env) => ({
        next: applyAuthorizedCommand(current, actor, env, () => 0.25),
        response: ['not-an-object'],
      }),
    }),
    /objeto JSON/,
  );

  const neverConnect = { async connect() { throw new Error('must not connect'); } };
  await assert.rejects(
    () => new PostgresGameCommandAdapter(neverConnect).execute({
      roomId: 'bad', actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: HASH_A, transition: () => ({ next: game, response: {} }),
    }),
    /UUID/,
  );
  await assert.rejects(
    () => new PostgresGameCommandAdapter(neverConnect).execute({
      roomId: ROOM_ID, actor: { playerId: PIDS[0] },
      envelope: { commandId: CMD_ID, expectedRevision: 0, command: { type: 'CANCEL_GAME' } },
      requestHashHex: 'not-a-hash', transition: () => ({ next: game, response: {} }),
    }),
    /SHA-256/,
  );
});
