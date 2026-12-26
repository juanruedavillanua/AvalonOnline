const test = require('node:test');
const assert = require('node:assert/strict');
const { PostgresGameInitializer } = require('../.test-dist/persistence/postgres-game-initializer.js');
const ids = Array.from({length:5},(_,i)=>`10000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const auth = Array.from({length:5},(_,i)=>`20000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const roles = ['MERLIN','PERCIVAL','LOYAL_SERVANT','ASSASSIN','MINION_OF_MORDRED'];
function input() { return { roomId:'30000000-0000-4000-8000-000000000001', roomCode:'ABC234', adminPlayerId:ids[0], leaderIndex:2, players:ids.map((id,i)=>({id,authUserId:auth[i],nickname:`Player ${i+1}`,role:roles[i]})) }; }
function harness(failAt) {
 const calls=[]; const client={async query(sql,values){calls.push({sql,values});if(failAt&&calls.length===failAt)throw Error('simulated database failure');return {rows:[],rowCount:1};},release(){calls.push({sql:'RELEASE'});}};
 return {calls,pool:{async connect(){return client;}}};
}
test('crea sala, jugadores, secretos, presencia y snapshot en una sola transacción',async()=>{
 const h=harness();const result=await new PostgresGameInitializer(h.pool).initialize(input());
 assert.equal(result.game.revision,0);assert.equal(result.game.state.phase,'TEAM_PROPOSAL');assert.equal(result.game.state.players[result.game.state.leaderIndex].id,ids[2]);
 assert.equal(h.calls[0].sql,'BEGIN');assert.equal(h.calls.at(-2).sql,'COMMIT');assert.equal(h.calls.at(-1).sql,'RELEASE');
 assert.equal(h.calls.filter(c=>/insert into app_private\.players/i.test(c.sql)).length,5);
 assert.equal(h.calls.filter(c=>/insert into app_private\.player_secrets/i.test(c.sql)).length,5);
 assert.equal(h.calls.filter(c=>/insert into app_private\.player_presence/i.test(c.sql)).length,5);
 assert.match(h.calls.find(c=>/insert into app_private\.game_states/i.test(c.sql)).sql,/state_payload/i);
});
test('si falla una escritura revierte la transacción y libera conexión',async()=>{const h=harness(4);await assert.rejects(()=>new PostgresGameInitializer(h.pool).initialize(input()),/simulated database failure/);assert.ok(h.calls.some(c=>c.sql==='ROLLBACK'));assert.equal(h.calls.at(-1).sql,'RELEASE');assert.equal(h.calls.some(c=>c.sql==='COMMIT'),false);});
test('rechaza roles inválidos antes de abrir conexión',async()=>{let connected=false;const bad=input();bad.players[4].role='MERLIN';const pool={async connect(){connected=true;throw Error('must not connect');}};await assert.rejects(()=>new PostgresGameInitializer(pool).initialize(bad),/exactamente un Merlín|personajes/);assert.equal(connected,false);});
test('rechaza UUID inválidos, apodos duplicados y códigos incorrectos',async()=>{const pool={async connect(){throw Error('must not connect');}};const init=new PostgresGameInitializer(pool);const badId=input();badId.players[0].id='not-a-uuid';await assert.rejects(()=>init.initialize(badId),/UUID/);const badName=input();badName.players[1].nickname=badName.players[0].nickname;await assert.rejects(()=>init.initialize(badName),/apodos deben ser únicos/);const badCode=input();badCode.roomCode='ABC123';await assert.rejects(()=>init.initialize(badCode),/código de sala/);});
