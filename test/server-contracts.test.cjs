const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../.test-dist/game/rules.js');
const c = require('../.test-dist/game/server-contracts.js');

function setup() {
  const players = Array.from({length:5},(_,i)=>({id:`p${i+1}`,name:`P${i+1}`,connected:true,ready:true}));
  const roles = ['MERLIN','PERCIVAL','LOYAL_SERVANT','ASSASSIN','MINION_OF_MORDRED']
    .map((role,i)=>({playerId:`p${i+1}`,role}));
  return { revision:0, adminPlayerId:'p1', state:r.createGameState(players,roles,0) };
}
function cmd(game, actor, command, revision=game.revision) {
  return c.applyAuthorizedCommand(game,{playerId:actor},{commandId:`cmd-${revision}-${command.type}`,
    expectedRevision:revision,command},()=>0.25);
}
test('solo el líder puede proponer equipo',()=>{
  const g=setup();
  assert.throws(()=>cmd(g,'p2',{type:'PROPOSE_TEAM',playerIds:['p1','p2']}),c.AuthorizationError);
  assert.equal(cmd(g,'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']}).state.phase,'TEAM_VOTE_RESULT');
});
test('solo administrador registra resultado de votación física',()=>{
  const g=cmd(setup(),'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  assert.throws(()=>cmd(g,'p2',{type:'RECORD_TEAM_VOTE',approved:true}),c.AuthorizationError);
  assert.equal(cmd(g,'p1',{type:'RECORD_TEAM_VOTE',approved:true}).state.phase,'MISSION_VOTING');
});
test('cada jugador solo puede emitir su propio voto; DTO público no revela votos ni roles',()=>{
  let g=cmd(setup(),'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  g=cmd(g,'p1',{type:'RECORD_TEAM_VOTE',approved:true});
  g=cmd(g,'p1',{type:'SUBMIT_MISSION_VOTE',vote:'SUCCESS'});
  g=cmd(g,'p2',{type:'SUBMIT_MISSION_VOTE',vote:'SUCCESS'});
  const pub=c.toPublicGameDTO(g);
  assert.equal(JSON.stringify(pub).includes('privateMissionVotes'),false);
  assert.equal(pub.finalRoles,undefined);
  assert.throws(()=>c.toPrivatePlayerDTO(g,{playerId:'intruder'}),c.AuthorizationError);
  assert.equal(c.toPrivatePlayerDTO(g,{playerId:'p1'}).role,'MERLIN');
});
test('solo administrador inicia y controla revelación; el DTO solo muestra cartas ya reveladas',()=>{
  let g=cmd(setup(),'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  g=cmd(g,'p1',{type:'RECORD_TEAM_VOTE',approved:true});
  g=cmd(g,'p1',{type:'SUBMIT_MISSION_VOTE',vote:'SUCCESS'});
  g=cmd(g,'p2',{type:'SUBMIT_MISSION_VOTE',vote:'SUCCESS'});
  assert.throws(()=>cmd(g,'p2',{type:'BEGIN_MISSION_REVEAL'}),c.AuthorizationError);
  g=cmd(g,'p1',{type:'BEGIN_MISSION_REVEAL'});
  let pub=c.toPublicGameDTO(g);
  assert.deepEqual(pub.missionReveal,{revealedCards:[],remainingCards:2});
  assert.equal(JSON.stringify(pub).includes('pendingVotes'),false);
  g=cmd(g,'p1',{type:'REVEAL_NEXT_MISSION_CARD'});
  pub=c.toPublicGameDTO(g);
  assert.equal(pub.missionReveal.revealedCards.length,1);
  assert.equal(pub.missionReveal.remainingCards,1);
  assert.throws(()=>cmd(g,'p1',{type:'RESOLVE_REVEALED_MISSION'}),r.RuleError);
});
test('solo Asesino puede ejecutar el intento final',()=>{
  const g=setup();
  const assassinationState={...g.state,phase:'ASSASSINATION'};
  const active={...g,state:assassinationState};
  assert.throws(()=>cmd(active,'p1',{type:'ASSASSINATE',targetPlayerId:'p2'}),c.AuthorizationError);
  assert.equal(cmd(active,'p4',{type:'ASSASSINATE',targetPlayerId:'p1'}).state.winner,'EVIL');
});
test('revision obsoleta se rechaza',()=>{
  const g=setup();
  assert.throws(()=>cmd(g,'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']},4),c.RevisionConflictError);
});
test('cancelación solo por administrador y durante partida activa',()=>{
  const g=setup();
  const active={...g,state:{...g.state,phase:'TEAM_PROPOSAL'}};
  assert.throws(()=>cmd(active,'p2',{type:'CANCEL_GAME'}),c.AuthorizationError);
  assert.equal(cmd(active,'p1',{type:'CANCEL_GAME'}).state.phase,'CANCELLED');
});

test('otro jugador conectado puede asumir administración solo si el administrador está desconectado',()=>{
  const g=setup();
  const disconnected={...g,state:{...g.state,players:g.state.players.map(p=>p.id==='p1'?{...p,connected:false}:p)}};
  assert.throws(()=>cmd(g,'p2',{type:'CLAIM_TEMPORARY_ADMIN'}),c.AuthorizationError);
  const claimed=cmd(disconnected,'p2',{type:'CLAIM_TEMPORARY_ADMIN'});
  assert.equal(claimed.adminPlayerId,'p2');
  assert.equal(claimed.revision,1);
});

test('SUBMIT_TEAM_VOTE oculta votos individuales hasta que voten todos y muestra progreso público',()=>{
  let g=cmd(setup(),'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  g=cmd(g,'p1',{type:'SUBMIT_TEAM_VOTE',approve:true});
  const mid=c.toPublicGameDTO(g);
  assert.deepEqual(mid.teamVoteProgress,{votedPlayerIds:['p1'],totalPlayers:5});
  assert.equal(JSON.stringify(mid).includes('privateTeamVotes'),false);
  assert.equal(mid.lastTeamVote,undefined);
  g=cmd(g,'p2',{type:'SUBMIT_TEAM_VOTE',approve:true});
  g=cmd(g,'p3',{type:'SUBMIT_TEAM_VOTE',approve:true});
  g=cmd(g,'p4',{type:'SUBMIT_TEAM_VOTE',approve:false});
  g=cmd(g,'p5',{type:'SUBMIT_TEAM_VOTE',approve:false});
  const resolved=c.toPublicGameDTO(g);
  assert.equal(resolved.phase,'MISSION_VOTING');
  assert.equal(resolved.lastTeamVote.approved,true);
  assert.deepEqual(resolved.missionVoteProgress,{votedPlayerIds:[],totalMembers:2});
  assert.equal(resolved.finalRoles,undefined);
});

test('PublicGameDTO solo expone assassinationTargetId y finalRoles en FINISHED',()=>{
  const g=setup();
  const active={...g,state:{...g.state,phase:'ASSASSINATION'}};
  const finished=cmd(active,'p4',{type:'ASSASSINATE',targetPlayerId:'p1'});
  const pub=c.toPublicGameDTO(finished);
  assert.equal(pub.phase,'FINISHED');
  assert.equal(pub.assassinationTargetId,'p1');
  assert.equal(pub.assassinationCorrect,true);
  assert.equal(pub.finalRoles.length,5);
});

test('teamVoteMode ONLINE habilita SUBMIT_TEAM_VOTE y bloquea RECORD_TEAM_VOTE; ADMIN hace lo inverso',()=>{
  const players = Array.from({length:5},(_,i)=>({id:`p${i+1}`,name:`P${i+1}`,connected:true,ready:true}));
  const roles = ['MERLIN','PERCIVAL','LOYAL_SERVANT','ASSASSIN','MINION_OF_MORDRED'].map((role,i)=>({playerId:`p${i+1}`,role}));

  const online = { revision:0, adminPlayerId:'p1', state:r.createGameState(players,roles,0,{teamVoteMode:'ONLINE'}) };
  const onlineProp = cmd(online,'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  assert.equal(c.toPublicGameDTO(onlineProp).teamVoteMode,'ONLINE');
  assert.throws(()=>cmd(onlineProp,'p1',{type:'RECORD_TEAM_VOTE',approved:true}),r.RuleError);
  assert.equal(c.toPublicGameDTO(cmd(onlineProp,'p1',{type:'SUBMIT_TEAM_VOTE',approve:true})).teamVoteProgress.votedPlayerIds.length,1);

  const admin = { revision:0, adminPlayerId:'p1', state:r.createGameState(players,roles,0,{teamVoteMode:'ADMIN'}) };
  const adminProp = cmd(admin,'p1',{type:'PROPOSE_TEAM',playerIds:['p1','p2']});
  assert.equal(c.toPublicGameDTO(adminProp).teamVoteMode,'ADMIN');
  assert.equal(c.toPublicGameDTO(adminProp).teamVoteProgress,undefined);
  assert.throws(()=>cmd(adminProp,'p1',{type:'SUBMIT_TEAM_VOTE',approve:true}),r.RuleError);
  assert.equal(cmd(adminProp,'p1',{type:'RECORD_TEAM_VOTE',approved:true}).state.phase,'MISSION_VOTING');
});
