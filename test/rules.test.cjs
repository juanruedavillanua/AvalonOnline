
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../.test-dist/game/rules.js');

const counts = {
  5: { sides:[3,2], teams:[2,3,2,3,3] },
  6: { sides:[4,2], teams:[2,3,4,3,4] },
  7: { sides:[4,3], teams:[2,3,3,4,4] },
  8: { sides:[5,3], teams:[3,4,4,5,5] },
  9: { sides:[6,3], teams:[3,4,4,5,5] },
  10:{ sides:[6,4], teams:[3,4,4,5,5] },
};
for (const n of Object.keys(counts).map(Number)) {
  test(`tabla oficial ${n} jugadores`, () => {
    assert.deepEqual([1,2,3,4,5].map(m=>r.getTeamSize(n,m)), counts[n].teams);
    assert.deepEqual([r.getSideCounts(n).good,r.getSideCounts(n).evil], counts[n].sides);
  });
}
test('solo misión 4 con 7+ jugadores exige dos fracasos', () => {
  for (let n=5;n<=10;n++) for(let m=1;m<=5;m++)
    assert.equal(r.getMissionFailThreshold(n,m), n>=7&&m===4?2:1);
});
function players(n) { return Array.from({length:n},(_,i)=>({id:`p${i+1}`,name:`P${i+1}`,connected:true,ready:true})); }
function roles(n) {
  const {good,evil}=r.getSideCounts(n);
  return ['MERLIN', ...Array(good-1).fill('LOYAL_SERVANT'), 'ASSASSIN', ...Array(evil-1).fill('MINION_OF_MORDRED')];
}
function state(n=5) {
  const ps=players(n), rs=roles(n);
  return r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
}
test('rechaza asignaciones duplicadas que dejan un jugador sin personaje', () => {
  const ps=players(5), rs=roles(5);
  const a=rs.map((role,i)=>({playerId:ps[i].id,role}));
  a[4].playerId=ps[3].id;
  assert.throws(()=>r.createGameState(ps,a,0));
});
test('rechaza rol desconocido llegado en configuración runtime', () => {
  const ps=players(5), rs=roles(5);
  rs[4]='HACKER';
  const a=rs.map((role,i)=>({playerId:ps[i].id,role}));
  assert.throws(()=>r.createGameState(ps,a,0));
});
test('no resuelve si falta el voto de un miembro aunque exista un voto ajeno', () => {
  let s=state(5);
  s=r.proposeTeam(s,['p1','p2']);
  s=r.resolveTeamVote(s,true);
  s={...s,privateMissionVotes:{p1:'SUCCESS',ghost:'FAIL'}};
  assert.throws(()=>r.beginMissionReveal(s,()=>0.5));
});
test('solo se puede asesinar a un jugador del Bien', () => {
  let s=state(5);
  // Construct a legitimate assassination-phase state with one Good and one Evil target.
  s={...s,phase:'ASSASSINATION'};
  assert.throws(()=>r.resolveAssassination(s,'p4')); // p4 is Evil in this fixture
});
test('Merlin no ve a Mordred ni a Oberon; Percival ve a Merlin y Morgana', () => {
  const ps=players(10);
  const rs=['MERLIN','PERCIVAL','LOYAL_SERVANT','LOYAL_SERVANT','LOYAL_SERVANT','LOYAL_SERVANT',
            'ASSASSIN','MORGANA','MORDRED','OBERON'];
  const s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
  assert.deepEqual(r.getInitialKnowledge(s,'p1').sees,['p7','p8']);
  assert.deepEqual(new Set(r.getInitialKnowledge(s,'p2').sees),new Set(['p1','p8']));
});

test('rechaza umbrales con jugadores o misión fuera de rango', () => {
  assert.throws(()=>r.getMissionFailThreshold(4,1));
  assert.throws(()=>r.getMissionFailThreshold(10,6));
});
test('rechaza nombres vacíos', () => {
  const ps=players(5); ps[0].name='   ';
  const rs=roles(5);
  assert.throws(()=>r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0));
});
test('el rechazo de cinco equipos consecutivos da la victoria al Mal', () => {
  let s=state(5);
  for(let i=0;i<5;i++) {
    s=r.proposeTeam(s,['p1','p2']);
    s=r.resolveTeamVote(s,false);
  }
  assert.equal(s.phase,'FINISHED');
  assert.equal(s.winner,'EVIL');
  assert.equal(s.failedTeamProposals,5);
});
test('aprobar un equipo reinicia los rechazos consecutivos', () => {
  let s=state(5);
  s=r.proposeTeam(s,['p1','p2']); s=r.resolveTeamVote(s,false);
  s=r.proposeTeam(s,['p2','p3']); s=r.resolveTeamVote(s,false);
  s=r.proposeTeam(s,['p1','p4']); s=r.resolveTeamVote(s,true);
  assert.equal(s.failedTeamProposals,0);
  assert.equal(s.phase,'MISSION_VOTING');
});
test('el Asesino puede señalar a un jugador del Bien y Merlín decide el ganador', () => {
  let s=state(5);
  s={...s,phase:'ASSASSINATION'};
  s=r.resolveAssassination(s,'p1');
  assert.equal(s.assassinationCorrect,true);
  assert.equal(s.winner,'EVIL');
});
test('un objetivo del Bien que no sea Merlín da la victoria al Bien', () => {
  let s=state(5);
  s={...s,phase:'ASSASSINATION'};
  s=r.resolveAssassination(s,'p2');
  assert.equal(s.assassinationCorrect,false);
  assert.equal(s.winner,'GOOD');
});


test('la revelación solo comienza cuando todos los integrantes han votado', () => {
  let s=r.proposeTeam(state(5),['p1','p2']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  assert.throws(()=>r.beginMissionReveal(s,()=>0.5));
});

test('MISSION_REVEAL anonimiza los votos y elimina la relación con los jugadores', () => {
  let s=r.proposeTeam(state(5),['p1','p4']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  s=r.submitMissionVote(s,'p4','FAIL');
  s=r.beginMissionReveal(s,()=>0.5);
  assert.equal(s.phase,'MISSION_REVEAL');
  assert.deepEqual(s.privateMissionVotes,{});
  assert.equal(s.missionReveal.pendingVotes.length,2);
  assert.deepEqual(s.missionReveal.revealedVotes,[]);
  assert.deepEqual(r.getMissionRevealView(s),{revealedCards:[],remainingCards:2});
});

test('cada acción revela exactamente una carta y la vista no filtra las pendientes', () => {
  let s=r.proposeTeam(state(5),['p1','p4']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  s=r.submitMissionVote(s,'p4','FAIL');
  s=r.beginMissionReveal(s,()=>0.5);
  const first=r.revealNextMissionCard(s);
  assert.equal(r.getMissionRevealView(first).revealedCards.length,1);
  assert.equal(r.getMissionRevealView(first).remainingCards,1);
  assert.equal(Object.hasOwn(r.getMissionRevealView(first),'pendingVotes'),false);
  const second=r.revealNextMissionCard(first);
  assert.equal(r.getMissionRevealView(second).revealedCards.length,2);
  assert.equal(r.getMissionRevealView(second).remainingCards,0);
});

test('no se puede resolver ni revelar más cartas antes/después del momento permitido', () => {
  let s=r.proposeTeam(state(5),['p1','p4']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  s=r.submitMissionVote(s,'p4','FAIL');
  s=r.beginMissionReveal(s,()=>0.5);
  assert.throws(()=>r.resolveRevealedMission(s));
  s=r.revealNextMissionCard(s);
  s=r.revealNextMissionCard(s);
  assert.throws(()=>r.revealNextMissionCard(s));
  const resolved=r.resolveRevealedMission(s);
  assert.equal(resolved.phase,'TEAM_PROPOSAL');
  assert.equal(resolved.missions[0].failCount,1);
  assert.equal(resolved.missions[0].result,'FAIL');
  assert.equal(resolved.missionReveal,undefined);
});

test('las cartas se revelan en el orden mezclado y no en el orden de envío', () => {
  let s=r.proposeTeam(state(5),['p1','p4']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  s=r.submitMissionVote(s,'p4','FAIL');
  const randomValues=[0,0];
  s=r.beginMissionReveal(s,()=>randomValues.shift() ?? 0);
  s=r.revealNextMissionCard(s);
  assert.deepEqual(r.getMissionRevealView(s).revealedCards,['FAIL']);
});

test('la fuente aleatoria inválida se rechaza', () => {
  assert.throws(()=>r.shuffle([1,2,3],()=>1));
  assert.throws(()=>r.shuffle([1,2,3],()=>Number.NaN));
});

test('no se puede consultar la proyección de revelación fuera de esa fase', () => {
  assert.throws(()=>r.getMissionRevealView(state(5)));
});


function playMission(s, team, votes) {
  s = r.proposeTeam(s, team);
  s = r.resolveTeamVote(s, true);
  for (const [id, vote] of Object.entries(votes)) s = r.submitMissionVote(s, id, vote);
  s = r.beginMissionReveal(s, () => 0.5);
  while (r.getMissionRevealView(s).remainingCards > 0) s = r.revealNextMissionCard(s);
  return r.resolveRevealedMission(s);
}
function goodVotes(team) { return Object.fromEntries(team.map(id=>[id,'SUCCESS'])); }

test('rechaza equipos con tamaño incorrecto, duplicados o jugadores desconocidos', () => {
  const s=state(5);
  assert.throws(()=>r.proposeTeam(s,['p1']));
  assert.throws(()=>r.proposeTeam(s,['p1','p1']));
  assert.throws(()=>r.proposeTeam(s,['p1','ghost']));
});
test('un jugador ajeno al equipo no puede votar y un jugador no puede votar dos veces', () => {
  let s=r.proposeTeam(state(5),['p1','p2']);
  s=r.resolveTeamVote(s,true);
  assert.throws(()=>r.submitMissionVote(s,'p3','SUCCESS'));
  s=r.submitMissionVote(s,'p1','SUCCESS');
  assert.throws(()=>r.submitMissionVote(s,'p1','SUCCESS'));
});
test('un jugador del Bien no puede emitir fracaso', () => {
  let s=r.proposeTeam(state(5),['p1','p2']);
  s=r.resolveTeamVote(s,true);
  assert.throws(()=>r.submitMissionVote(s,'p1','FAIL'));
});
test('una misión no se resuelve mientras falte un voto real', () => {
  let s=r.proposeTeam(state(5),['p1','p2']);
  s=r.resolveTeamVote(s,true);
  s=r.submitMissionVote(s,'p1','SUCCESS');
  assert.throws(()=>r.beginMissionReveal(s,()=>0.5));
});
test('un fracaso de misión con un voto FAIL la hace fracasar en condiciones normales', () => {
  let s=state(5);
  s=playMission(s,['p1','p4'],{p1:'SUCCESS',p4:'FAIL'});
  assert.equal(s.missions[0].result,'FAIL');
  assert.equal(s.missions[0].failCount,1);
  assert.equal(s.missionNumber,2);
});
test('tres misiones fallidas dan la victoria al Mal', () => {
  let s=state(5);
  s=playMission(s,['p1','p4'],{p1:'SUCCESS',p4:'FAIL'});
  s=playMission(s,['p1','p2','p4'],{p1:'SUCCESS',p2:'SUCCESS',p4:'FAIL'});
  s=playMission(s,['p1','p4'],{p1:'SUCCESS',p4:'FAIL'});
  assert.equal(s.phase,'FINISHED');
  assert.equal(s.winner,'EVIL');
});
test('tres misiones exitosas activan Asesinato y no declaran aún ganador al Bien', () => {
  let s=state(5);
  s=playMission(s,['p1','p2'],goodVotes(['p1','p2']));
  s=playMission(s,['p1','p2','p3'],goodVotes(['p1','p2','p3']));
  s=playMission(s,['p1','p2'],goodVotes(['p1','p2']));
  assert.equal(s.phase,'ASSASSINATION');
  assert.equal(s.winner,undefined);
});
test('en la cuarta misión de 7 jugadores, un fracaso no basta', () => {
  const ps=players(7);
  const rs=roles(7);
  let s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
  s=playMission(s,['p1','p2'],goodVotes(['p1','p2']));
  s=playMission(s,['p1','p2','p3'],goodVotes(['p1','p2','p3']));
  s=playMission(s,['p1','p2','p5'],{p1:'SUCCESS',p2:'SUCCESS',p5:'FAIL'});
  s=playMission(s,['p1','p2','p5','p6'],{p1:'SUCCESS',p2:'SUCCESS',p5:'FAIL',p6:'SUCCESS'});
  assert.equal(s.missions[3].result,'SUCCESS');
  assert.equal(s.missions[3].failCount,1);
});
test('en la cuarta misión de 7 jugadores, dos fracasos sí la hacen fracasar', () => {
  const ps=players(7);
  const rs=roles(7);
  let s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
  s=playMission(s,['p1','p2'],goodVotes(['p1','p2']));
  s=playMission(s,['p1','p2','p3'],goodVotes(['p1','p2','p3']));
  s=playMission(s,['p1','p2','p5'],{p1:'SUCCESS',p2:'SUCCESS',p5:'FAIL'});
  s=playMission(s,['p1','p2','p5','p6'],{p1:'SUCCESS',p2:'SUCCESS',p5:'FAIL',p6:'FAIL'});
  assert.equal(s.missions[3].result,'FAIL');
  assert.equal(s.missions[3].failCount,2);
});
test('Oberón no ve a otros malvados y los demás malvados no ven a Oberón', () => {
  const ps=players(10);
  const rs=['MERLIN','PERCIVAL','LOYAL_SERVANT','LOYAL_SERVANT','LOYAL_SERVANT','LOYAL_SERVANT',
            'ASSASSIN','MORGANA','MORDRED','OBERON'];
  const s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
  assert.deepEqual(r.getInitialKnowledge(s,'p10').sees,[]);
  assert.deepEqual(r.getInitialKnowledge(s,'p7').sees,['p8','p9']);
});


test('configuración y reglas de la cuarta misión cubren 7, 8, 9 y 10 jugadores', () => {
  for (const n of [7,8,9,10]) {
    const ps=players(n), rs=roles(n);
    let s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
    const firstEvil = r.getSideCounts(n).good + 1;
    const firstTeam=Array.from({length:r.getTeamSize(n,1)},(_,i)=>`p${i+1}`);
    s=playMission(s,firstTeam,goodVotes(firstTeam));
    const secondTeam=Array.from({length:r.getTeamSize(n,2)},(_,i)=>`p${i+1}`);
    s=playMission(s,secondTeam,goodVotes(secondTeam));
    const thirdSize=r.getTeamSize(n,3);
    const thirdTeam=Array.from({length:thirdSize-1},(_,i)=>`p${i+1}`).concat(`p${firstEvil}`);
    const thirdVotes=goodVotes(thirdTeam);
    thirdVotes[`p${firstEvil}`]='FAIL';
    s=playMission(s,thirdTeam,thirdVotes);
    const teamSize=r.getTeamSize(n,4);
    const team=[...Array(teamSize-2)].map((_,i)=>`p${i+1}`).concat([`p${firstEvil}`,`p${firstEvil+1}`]);
    const oneFail={};
    team.forEach((id,i)=>oneFail[id]=i===team.length-1?'FAIL':'SUCCESS');
    s=playMission(s,team,oneFail);
    assert.equal(s.missions[3].result,'SUCCESS',`un FAIL no debe bastar con ${n} jugadores`);
  }
});
test('configuración de roles y bandos se valida para todos los tamaños de partida', () => {
  for (let n=5;n<=10;n++) {
    const ps=players(n), rs=roles(n);
    const s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
    assert.equal(s.roles.length,n);
    assert.equal(s.roles.filter(x=>r.getSide(x.role)==='GOOD').length,r.getSideCounts(n).good);
    assert.equal(s.roles.filter(x=>r.getSide(x.role)==='EVIL').length,r.getSideCounts(n).evil);
  }
});


test('dos fracasos en la cuarta misión sí la hacen fracasar con 7, 8, 9 y 10 jugadores', () => {
  for (const n of [7,8,9,10]) {
    const ps=players(n), rs=roles(n);
    let s=r.createGameState(ps,rs.map((role,i)=>({playerId:ps[i].id,role})),0);
    const firstEvil = r.getSideCounts(n).good + 1;
    const firstTeam=Array.from({length:r.getTeamSize(n,1)},(_,i)=>`p${i+1}`);
    s=playMission(s,firstTeam,goodVotes(firstTeam));
    const secondTeam=Array.from({length:r.getTeamSize(n,2)},(_,i)=>`p${i+1}`);
    s=playMission(s,secondTeam,goodVotes(secondTeam));
    const thirdSize=r.getTeamSize(n,3);
    const thirdTeam=Array.from({length:thirdSize-1},(_,i)=>`p${i+1}`).concat(`p${firstEvil}`);
    const thirdVotes=goodVotes(thirdTeam);
    thirdVotes[`p${firstEvil}`]='FAIL';
    s=playMission(s,thirdTeam,thirdVotes);
    const fourthSize=r.getTeamSize(n,4);
    const fourthTeam=Array.from({length:fourthSize-2},(_,i)=>`p${i+1}`).concat([`p${firstEvil}`,`p${firstEvil+1}`]);
    const fourthVotes=goodVotes(fourthTeam);
    fourthVotes[`p${firstEvil}`]='FAIL';
    fourthVotes[`p${firstEvil+1}`]='FAIL';
    s=playMission(s,fourthTeam,fourthVotes);
    assert.equal(s.missions[3].result,'FAIL',`dos FAIL deben hacer fracasar la misión con ${n} jugadores`);
  }
});

test('Percival recibe el orden de mesa sin filtrar quién es Merlín y quién Morgana', () => {
  const ps = players(5);
  const assignA = [
    { playerId: 'p1', role: 'MERLIN' },
    { playerId: 'p2', role: 'PERCIVAL' },
    { playerId: 'p3', role: 'LOYAL_SERVANT' },
    { playerId: 'p4', role: 'ASSASSIN' },
    { playerId: 'p5', role: 'MORGANA' },
  ];
  const assignB = [
    { playerId: 'p5', role: 'MORGANA' },
    { playerId: 'p1', role: 'MERLIN' },
    { playerId: 'p2', role: 'PERCIVAL' },
    { playerId: 'p3', role: 'LOYAL_SERVANT' },
    { playerId: 'p4', role: 'ASSASSIN' },
  ];
  const sA = r.createGameState(ps, assignA, 0);
  const sB = r.createGameState(ps, assignB, 0);
  assert.deepEqual(r.getInitialKnowledge(sA, 'p2').sees, ['p1', 'p5']);
  assert.deepEqual(r.getInitialKnowledge(sB, 'p2').sees, ['p1', 'p5']);
});

test('votación de equipo online simultánea resuelve por mayoría estricta y guarda lastTeamVote', () => {
  let s = r.proposeTeam(state(5), ['p1', 'p2']);
  s = r.submitTeamVote(s, 'p1', true);
  s = r.submitTeamVote(s, 'p2', true);
  assert.equal(s.phase, 'TEAM_VOTE_RESULT');
  assert.throws(() => r.submitTeamVote(s, 'p1', false));
  assert.throws(() => r.submitTeamVote(s, 'ghost', true));
  s = r.submitTeamVote(s, 'p3', true);
  s = r.submitTeamVote(s, 'p4', false);
  s = r.submitTeamVote(s, 'p5', false);
  assert.equal(s.phase, 'MISSION_VOTING');
  assert.equal(s.lastTeamVote.approved, true);
  assert.equal(s.lastTeamVote.approvedCount, 3);
  assert.equal(s.lastTeamVote.rejectedCount, 2);
  assert.deepEqual(s.privateTeamVotes, {});
});

test('empate en votación online rechaza el equipo', () => {
  let s = r.proposeTeam(state(6), ['p1', 'p2']);
  s = r.submitTeamVote(s, 'p1', true);
  s = r.submitTeamVote(s, 'p2', true);
  s = r.submitTeamVote(s, 'p3', true);
  s = r.submitTeamVote(s, 'p4', false);
  s = r.submitTeamVote(s, 'p5', false);
  s = r.submitTeamVote(s, 'p6', false);
  assert.equal(s.phase, 'TEAM_PROPOSAL');
  assert.equal(s.lastTeamVote.approved, false);
  assert.equal(s.failedTeamProposals, 1);
  assert.equal(s.leaderIndex, 1);
});

test('createGameState rechaza tipos inválidos en runtime con RuleError', () => {
  assert.throws(() => r.createGameState([{ id: 123, name: 'A', connected: true, ready: true }], [], 0), r.RuleError);
  assert.throws(() => r.validateRoleSetup(5, 'invalid'), r.RuleError);
});
