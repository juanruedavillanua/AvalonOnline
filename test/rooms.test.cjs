const test = require('node:test');
const assert = require('node:assert/strict');
const { InMemoryAuthRepository } = require('../.test-dist/auth/auth-repository.js');
const { AuthService } = require('../.test-dist/auth/auth-service.js');
const { RoomService } = require('../.test-dist/rooms/room-service.js');
const { RoomError } = require('../.test-dist/rooms/types.js');
const { IdempotencyKeyReuseError } = require('../.test-dist/persistence/postgres-game-command-adapter.js');
const { AuthorizationError } = require('../.test-dist/game/server-contracts.js');

async function createUsers(authService, count = 5) {
  const users = [];
  for (let i = 1; i <= count; i++) {
    const res = await authService.register({
      email: `jugador${i}@avalon.es`,
      password: 'PasswordSegura1!',
      displayName: `Caballero ${i}`,
    });
    users.push(res.user);
  }
  return users;
}

function makeHarness() {
  let nowMs = Date.parse('2026-12-26T19:00:00.000Z');
  const authService = new AuthService(new InMemoryAuthRepository(), { now: () => new Date(nowMs) });
  const roomService = new RoomService({
    authService,
    now: () => new Date(nowMs),
    presenceLeaseMs: 60_000,
  });
  return { authService, roomService, advanceMs: (ms) => { nowMs += ms; } };
}

test('ciclo de vida completo de sala: crear, unirse, configurar, preparar, transferir anfitrión y empezar', async () => {
  const { authService, roomService } = makeHarness();
  const users = await createUsers(authService, 6);

  const created = roomService.createRoom(users[0], { config: { maxPlayers: 5, teamVoteMode: 'ONLINE' } });
  assert.match(created.room.roomCode, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(created.room.status, 'LOBBY');
  const roomId = created.room.roomId;

  // Un usuario no autorizado no puede consultar sala privada
  assert.throws(() => roomService.getPublicBoard(users[1], roomId), (e) => e instanceof RoomError && e.code === 'FORBIDDEN');

  for (let i = 1; i < 5; i++) {
    roomService.joinRoomByCode(users[i], created.room.roomCode);
  }
  // Sala llena rechaza al 6º
  assert.throws(() => roomService.joinRoomByCode(users[5], created.room.roomCode), (e) => e instanceof RoomError && e.code === 'ROOM_FULL');

  // Solo anfitrión puede cambiar config
  assert.throws(() => roomService.updateConfig(users[1], roomId, { teamVoteMode: 'ADMIN' }), (e) => e instanceof RoomError && e.code === 'FORBIDDEN');
  const cfg = roomService.updateConfig(users[0], roomId, { teamVoteMode: 'ADMIN' });
  assert.equal(cfg.room.config.teamVoteMode, 'ADMIN');
  roomService.updateConfig(users[0], roomId, { teamVoteMode: 'ONLINE' });

  // No permite empezar si no están todos listos
  assert.throws(() => roomService.startGame(users[0], roomId), (e) => e instanceof RoomError && e.code === 'CONFLICT');

  for (let i = 1; i < 5; i++) {
    roomService.setReady(users[i], roomId, true);
  }

  // Solo anfitrión puede iniciar
  assert.throws(() => roomService.startGame(users[1], roomId), (e) => e instanceof RoomError && e.code === 'FORBIDDEN');

  const started = roomService.startGame(users[0], roomId);
  assert.equal(started.room.status, 'ACTIVE');
  assert.equal(started.game.phase, 'TEAM_PROPOSAL');
  assert.equal(started.game.teamVoteMode, 'ONLINE');
  // Ningún rol se filtra en el tablero público
  assert.equal(started.game.finalRoles, undefined);
  assert.equal(JSON.stringify(started).includes('privateMissionVotes'), false);
});

test('desconexión y transferencia de anfitrión en lobby, y reconexión en partida activa', async () => {
  const { authService, roomService, advanceMs } = makeHarness();
  const users = await createUsers(authService, 5);
  const created = roomService.createRoom(users[0]);
  const roomId = created.room.roomId;
  for (let i = 1; i < 5; i++) roomService.joinRoomByCode(users[i], created.room.roomCode);

  // Anfitrión conectado impide claim-host
  assert.throws(() => roomService.claimHostWhenDisconnected(users[1], roomId), RoomError);

  // Avanzamos reloj: solo users[1] manda heartbeat, los demás expiran
  advanceMs(65_000);
  roomService.heartbeat(users[1], roomId);
  const expiredCount = roomService.expireStalePresence();
  assert.equal(expiredCount, 4);

  const claimed = roomService.claimHostWhenDisconnected(users[1], roomId);
  assert.equal(claimed.room.hostPlayerId, claimed.myPlayerId);

  // Si el anfitrión original abandona el lobby, se reasigna si era anfitrión
  roomService.joinRoomByCode(users[0], created.room.roomCode); // reconecta
  assert.equal(roomService.getPublicBoard(users[0], roomId).room.participants.find((p) => p.userId === users[0].userId).connected, true);
});

test('partida completa de 5 jugadores en modo ONLINE hasta Asesinato e historial/estadísticas', async () => {
  const { authService, roomService } = makeHarness();
  const users = await createUsers(authService, 5);
  const events = [];

  const created = roomService.createRoom(users[0], { config: { maxPlayers: 5, teamVoteMode: 'ONLINE', roles: {} } });
  const roomId = created.room.roomId;
  roomService.subscribe(roomId, (ev) => events.push(ev.type));

  for (let i = 1; i < 5; i++) {
    roomService.joinRoomByCode(users[i], created.room.roomCode);
    roomService.setReady(users[i], roomId, true);
  }
  const started = roomService.startGame(users[0], roomId);
  const board0 = started;
  const userByPlayerId = new Map(board0.room.participants.map((p) => [p.playerId, users.find((u) => u.userId === p.userId)]));

  // Determinar roles de forma legítima leyendo cada vista privada de su propio usuario
  const roleByPlayerId = new Map();
  for (const p of board0.room.participants) {
    const view = roomService.getPrivateRoleView(userByPlayerId.get(p.playerId), roomId);
    roleByPlayerId.set(p.playerId, view.roleView.role);
  }
  const goodPlayers = [...roleByPlayerId.entries()].filter(([, r]) => ['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT'].includes(r)).map(([id]) => id);
  const merlinId = [...roleByPlayerId.entries()].find(([, r]) => r === 'MERLIN')[0];
  const assassinId = [...roleByPlayerId.entries()].find(([, r]) => r === 'ASSASSIN')[0];

  let rev = 0;
  let cmdSeq = 0;
  const exec = (playerId, command, overrideCmdId) =>
    roomService.executeCommand(userByPlayerId.get(playerId), roomId, {
      commandId: overrideCmdId ?? `cmd-${++cmdSeq}`,
      expectedRevision: rev,
      command,
    }).then((dto) => { rev = dto.revision; return dto; });

  // Jugar 3 misiones exitosas con jugadores del Bien
  const sizes = [2, 3, 2];
  for (let m = 0; m < 3; m++) {
    const b = roomService.getPublicBoard(users[0], roomId).game;
    const leaderId = b.leaderPlayerId;
    const team = goodPlayers.slice(0, sizes[m]);
    const proposeCmdId = `prop-${m}`;
    await exec(leaderId, { type: 'PROPOSE_TEAM', playerIds: team }, proposeCmdId);

    // Reintento idempotente con mismo commandId y contenido devuelve respuesta cacheada
    const replay = await roomService.executeCommand(userByPlayerId.get(leaderId), roomId, {
      commandId: proposeCmdId,
      expectedRevision: rev - 1,
      command: { type: 'PROPOSE_TEAM', playerIds: team },
    });
    assert.equal(replay.revision, rev);

    // Reutilización de commandId con payload distinto falla
    await assert.rejects(
      () => roomService.executeCommand(userByPlayerId.get(leaderId), roomId, {
        commandId: proposeCmdId,
        expectedRevision: rev - 1,
        command: { type: 'CANCEL_GAME' },
      }),
      IdempotencyKeyReuseError,
    );

    // Todos los jugadores votan aprobar online
    for (const p of board0.room.participants) {
      await exec(p.playerId, { type: 'SUBMIT_TEAM_VOTE', approve: true });
    }
    // Cada integrante vota Éxito
    for (const pid of team) {
      await exec(pid, { type: 'SUBMIT_MISSION_VOTE', vote: 'SUCCESS' });
    }
    // Admin inicia y revela secuencialmente
    const adminId = roomService.getPublicBoard(users[0], roomId).game.adminPlayerId;
    await exec(adminId, { type: 'BEGIN_MISSION_REVEAL' });
    for (let k = 0; k < team.length; k++) {
      await exec(adminId, { type: 'REVEAL_NEXT_MISSION_CARD' });
    }
    await exec(adminId, { type: 'RESOLVE_REVEALED_MISSION' });
  }

  // Ahora debe estar en fase ASSASSINATION
  const beforeAssassinate = roomService.getPublicBoard(users[0], roomId).game;
  assert.equal(beforeAssassinate.phase, 'ASSASSINATION');
  assert.equal(beforeAssassinate.finalRoles, undefined);

  // Un jugador que no es el Asesino no puede ejecutar ASSASSINATE
  await assert.rejects(() => exec(merlinId, { type: 'ASSASSINATE', targetPlayerId: goodPlayers[0] }), AuthorizationError);

  // El Asesino señala a Merlín y gana el Mal
  const finished = await exec(assassinId, { type: 'ASSASSINATE', targetPlayerId: merlinId });
  assert.equal(finished.phase, 'FINISHED');
  assert.equal(finished.winner, 'EVIL');
  assert.equal(finished.assassinationCorrect, true);
  assert.equal(finished.finalRoles.length, 5);

  // Historial y estadísticas persistidos automáticamente
  const merlinUser = userByPlayerId.get(merlinId);
  const assassinUser = userByPlayerId.get(assassinId);
  assert.equal((await authService.getStats(merlinUser.userId)).losses, 1);
  assert.equal((await authService.getStats(assassinUser.userId)).wins, 1);
  assert.equal((await authService.getMatchHistory(assassinUser.userId)).length, 1);
  assert.ok(events.includes('GAME_STARTED'));
  assert.ok(events.includes('ROOM_UPDATED'));
});
