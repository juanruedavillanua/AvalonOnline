/**
 * Avalon Online — pure game rules engine (v0.3.0)
 * No database, browser, or framework dependencies.
 * Server code must be the only caller of state-changing functions.
 */

export type Side = 'GOOD' | 'EVIL';
export type TeamVoteMode = 'ONLINE' | 'ADMIN';
export type MissionVote = 'SUCCESS' | 'FAIL';
export type MissionResult = 'SUCCESS' | 'FAIL';
export type Phase =
  | 'LOBBY'
  | 'READY'
  | 'TEAM_PROPOSAL'
  | 'TEAM_VOTE_RESULT'
  | 'MISSION_VOTING'
  | 'MISSION_REVEAL'
  | 'ASSASSINATION'
  | 'FINISHED'
  | 'CANCELLED';

export type RoleId =
  | 'MERLIN'
  | 'PERCIVAL'
  | 'LOYAL_SERVANT'
  | 'ASSASSIN'
  | 'MORGANA'
  | 'MORDRED'
  | 'OBERON'
  | 'MINION_OF_MORDRED';

export interface Player {
  id: string;
  name: string;
  connected: boolean;
  ready: boolean;
}

export interface RoleAssignment {
  playerId: string;
  role: RoleId;
}

export interface MissionRecord {
  number: 1 | 2 | 3 | 4 | 5;
  teamPlayerIds: string[];
  result?: MissionResult;
  successCount?: number;
  failCount?: number;
}

export interface MissionRevealState {
  /** Anonymous shuffled votes; server-private until each card is revealed. */
  pendingVotes: MissionVote[];
  revealedVotes: MissionVote[];
}

export interface MissionRevealView {
  /** Only cards already revealed, in their reveal order. */
  revealedCards: MissionVote[];
  remainingCards: number;
}

export interface TeamVoteRecord {
  missionNumber: 1 | 2 | 3 | 4 | 5;
  proposalNumber: number;
  teamPlayerIds: string[];
  approved: boolean;
  approvedCount: number;
  rejectedCount: number;
  /** Individual approve/reject decisions, disclosed only after all players voted. */
  votes: Record<string, boolean>;
}

export interface GameState {
  playerCount: number;
  players: Player[];
  roles: RoleAssignment[];
  phase: Phase;
  leaderIndex: number;
  missionNumber: 1 | 2 | 3 | 4 | 5;
  failedTeamProposals: number;
  currentProposalNumber: number;
  proposedTeam: string[];
  missions: MissionRecord[];
  /** Optional explicit mode: 'ONLINE' (individual votes) or 'ADMIN' (tabletop summary). */
  teamVoteMode?: TeamVoteMode;
  /** Private in-flight online team votes. Never expose values before resolution. */
  privateTeamVotes?: Record<string, boolean>;
  /** Public record of the last resolved online team vote. */
  lastTeamVote?: TeamVoteRecord;
  /** Private server-side submissions. Never expose this object to clients. */
  privateMissionVotes: Record<string, MissionVote>;
  /** Server-private reveal deck. Never serialize this field to clients. */
  missionReveal?: MissionRevealState;
  winner?: Side;
  assassinationTargetId?: string;
  assassinationCorrect?: boolean;
}

export class RuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleError';
  }
}

const TEAM_SIZES: Record<number, readonly number[]> = {
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
  9: [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
};

const SIDE_COUNTS: Record<number, { good: number; evil: number }> = {
  5: { good: 3, evil: 2 },
  6: { good: 4, evil: 2 },
  7: { good: 4, evil: 3 },
  8: { good: 5, evil: 3 },
  9: { good: 6, evil: 3 },
  10: { good: 6, evil: 4 },
};

export const ROLE_SIDE: Record<RoleId, Side> = {
  MERLIN: 'GOOD',
  PERCIVAL: 'GOOD',
  LOYAL_SERVANT: 'GOOD',
  ASSASSIN: 'EVIL',
  MORGANA: 'EVIL',
  MORDRED: 'EVIL',
  OBERON: 'EVIL',
  MINION_OF_MORDRED: 'EVIL',
};

export function getTeamSize(playerCount: number, missionNumber: number): number {
  const row = TEAM_SIZES[playerCount];
  if (!row || !Number.isInteger(missionNumber) || missionNumber < 1 || missionNumber > 5) {
    throw new RuleError('Número de jugadores o misión no válido.');
  }
  return row[missionNumber - 1];
}

export function getSideCounts(playerCount: number) {
  const counts = SIDE_COUNTS[playerCount];
  if (!counts) throw new RuleError('La partida necesita entre 5 y 10 jugadores.');
  return { ...counts };
}

export function getMissionFailThreshold(playerCount: number, missionNumber: number): number {
  if (!SIDE_COUNTS[playerCount] || !Number.isInteger(missionNumber) || missionNumber < 1 || missionNumber > 5) {
    throw new RuleError('Número de jugadores o misión no válido.');
  }
  return playerCount >= 7 && missionNumber === 4 ? 2 : 1;
}

export function getSide(role: RoleId): Side {
  if (!Object.prototype.hasOwnProperty.call(ROLE_SIDE, role)) {
    throw new RuleError('Personaje no válido.');
  }
  return ROLE_SIDE[role];
}

/** Validate an explicitly configured set of roles before dealing them. */
export function validateRoleSetup(playerCount: number, roles: RoleId[]): void {
  const expected = getSideCounts(playerCount);
  if (!Array.isArray(roles) || roles.length !== playerCount) {
    throw new RuleError('Debe asignarse exactamente un personaje a cada jugador.');
  }
  for (const role of roles) {
    if (typeof role !== 'string') throw new RuleError('Personaje no válido.');
    getSide(role); // Runtime validation for data received from persistence/API.
  }
  const good = roles.filter((r) => getSide(r) === 'GOOD').length;
  const evil = roles.length - good;
  if (good !== expected.good || evil !== expected.evil) {
    throw new RuleError(`Para ${playerCount} jugadores se necesitan ${expected.good} personajes del Bien y ${expected.evil} del Mal.`);
  }
  if (roles.filter((r) => r === 'MERLIN').length !== 1) throw new RuleError('Debe haber exactamente un Merlín.');
  if (roles.filter((r) => r === 'ASSASSIN').length !== 1) throw new RuleError('Debe haber exactamente un Asesino.');
  for (const role of ['PERCIVAL', 'MORGANA', 'MORDRED', 'OBERON'] as const) {
    if (roles.filter((r) => r === role).length > 1) throw new RuleError(`No puede haber más de un ${role}.`);
  }
}

export function createGameState(
  players: Player[],
  roleAssignments: RoleAssignment[],
  randomLeaderIndex: number,
  options?: { teamVoteMode?: TeamVoteMode },
): GameState {
  if (!Array.isArray(players) || !Array.isArray(roleAssignments)) {
    throw new RuleError('Los jugadores y asignaciones de personaje deben ser listas válidas.');
  }
  const count = players.length;
  if (count < 5 || count > 10) throw new RuleError('La partida necesita entre 5 y 10 jugadores.');
  if (players.some((p) => !p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.id.trim() || !p.name.trim())) {
    throw new RuleError('Todos los jugadores deben tener identificador y nombre.');
  }
  if (new Set(players.map((p) => p.id)).size !== count) throw new RuleError('Hay identificadores de jugador duplicados.');
  if (new Set(players.map((p) => p.name.trim().toLocaleLowerCase('es'))).size !== count) {
    throw new RuleError('Los nombres de los jugadores deben ser únicos.');
  }
  if (
    roleAssignments.length !== count ||
    roleAssignments.some((r) => !r || typeof r.playerId !== 'string' || !players.some((p) => p.id === r.playerId)) ||
    new Set(roleAssignments.map((r) => r.playerId)).size !== count
  ) {
    throw new RuleError('Debe existir exactamente una asignación de personaje por jugador.');
  }
  validateRoleSetup(count, roleAssignments.map((r) => r.role));
  if (!Number.isInteger(randomLeaderIndex) || randomLeaderIndex < 0 || randomLeaderIndex >= count) {
    throw new RuleError('Líder inicial no válido.');
  }
  return {
    playerCount: count,
    players: players.map((p) => ({ ...p, ready: true })),
    roles: roleAssignments.map((r) => ({ ...r })),
    phase: 'TEAM_PROPOSAL',
    leaderIndex: randomLeaderIndex,
    missionNumber: 1,
    failedTeamProposals: 0,
    currentProposalNumber: 1,
    proposedTeam: [],
    missions: [],
    ...(options?.teamVoteMode ? { teamVoteMode: options.teamVoteMode } : {}),
    privateTeamVotes: {},
    privateMissionVotes: {},
  };
}

export function proposeTeam(state: GameState, playerIds: string[]): GameState {
  if (state.phase !== 'TEAM_PROPOSAL') throw new RuleError('Ahora no se puede proponer un equipo.');
  if (!Array.isArray(playerIds) || playerIds.some((id) => typeof id !== 'string')) {
    throw new RuleError('La propuesta de equipo debe contener identificadores válidos.');
  }
  const required = getTeamSize(state.playerCount, state.missionNumber);
  if (playerIds.length !== required || new Set(playerIds).size !== required) {
    throw new RuleError(`El equipo debe tener exactamente ${required} jugadores distintos.`);
  }
  if (playerIds.some((id) => !state.players.some((p) => p.id === id))) throw new RuleError('El equipo contiene jugadores desconocidos.');
  return { ...state, proposedTeam: [...playerIds], privateTeamVotes: {}, phase: 'TEAM_VOTE_RESULT' };
}

/**
 * Online simultaneous team voting. Votes remain hidden in privateTeamVotes until
 * every player has voted, then the vote resolves automatically and is disclosed
 * publicly via lastTeamVote. Ties reject (strict majority required).
 */
export function submitTeamVote(state: GameState, playerId: string, approve: boolean): GameState {
  if (state.phase !== 'TEAM_VOTE_RESULT' || state.proposedTeam.length === 0) {
    throw new RuleError('No hay una propuesta pendiente de votación.');
  }
  if (typeof playerId !== 'string' || !state.players.some((p) => p.id === playerId)) {
    throw new RuleError('Este jugador no pertenece a la partida.');
  }
  if (typeof approve !== 'boolean') {
    throw new RuleError('El voto de equipo debe ser aprobar o rechazar.');
  }
  const currentVotes = state.privateTeamVotes ?? {};
  if (Object.prototype.hasOwnProperty.call(currentVotes, playerId)) {
    throw new RuleError('Este jugador ya ha votado en esta propuesta.');
  }
  const updatedVotes: Record<string, boolean> = { ...currentVotes, [playerId]: approve };
  const voteIds = Object.keys(updatedVotes);
  if (voteIds.length < state.playerCount) {
    return { ...state, privateTeamVotes: updatedVotes };
  }
  const approvedCount = state.players.filter((p) => updatedVotes[p.id] === true).length;
  const rejectedCount = state.playerCount - approvedCount;
  const approved = approvedCount > state.playerCount / 2;
  const record: TeamVoteRecord = {
    missionNumber: state.missionNumber,
    proposalNumber: state.currentProposalNumber,
    teamPlayerIds: [...state.proposedTeam],
    approved,
    approvedCount,
    rejectedCount,
    votes: Object.fromEntries(state.players.map((p) => [p.id, Boolean(updatedVotes[p.id])])),
  };
  const resolved = resolveTeamVote({ ...state, privateTeamVotes: {} }, approved);
  return { ...resolved, lastTeamVote: record };
}

/** The physical vote is summarized by the administrator; individual votes are not stored. */
export function resolveTeamVote(state: GameState, approved: boolean): GameState {
  if (state.phase !== 'TEAM_VOTE_RESULT' || state.proposedTeam.length === 0) {
    throw new RuleError('No hay una propuesta pendiente de votación.');
  }
  if (typeof approved !== 'boolean') {
    throw new RuleError('El resultado de la votación debe ser un valor booleano.');
  }
  if (!approved) {
    const failed = state.failedTeamProposals + 1;
    if (failed >= 5) {
      return { ...state, failedTeamProposals: failed, privateTeamVotes: {}, phase: 'FINISHED', winner: 'EVIL' };
    }
    return {
      ...state,
      failedTeamProposals: failed,
      currentProposalNumber: state.currentProposalNumber + 1,
      leaderIndex: (state.leaderIndex + 1) % state.playerCount,
      proposedTeam: [],
      privateTeamVotes: {},
      phase: 'TEAM_PROPOSAL',
    };
  }
  return {
    ...state,
    failedTeamProposals: 0,
    privateTeamVotes: {},
    privateMissionVotes: {},
    missions: [...state.missions, { number: state.missionNumber, teamPlayerIds: [...state.proposedTeam] }],
    phase: 'MISSION_VOTING',
  };
}

export function submitMissionVote(state: GameState, playerId: string, vote: MissionVote): GameState {
  if (state.phase !== 'MISSION_VOTING') throw new RuleError('La misión no está aceptando votos.');
  if (typeof playerId !== 'string' || !state.proposedTeam.includes(playerId)) {
    throw new RuleError('Este jugador no participa en la misión.');
  }
  if (Object.prototype.hasOwnProperty.call(state.privateMissionVotes, playerId)) {
    throw new RuleError('Este jugador ya ha votado.');
  }
  if (vote !== 'SUCCESS' && vote !== 'FAIL') throw new RuleError('Voto no válido.');
  const role = state.roles.find((r) => r.playerId === playerId)?.role;
  if (!role) throw new RuleError('No se encuentra el personaje del jugador.');
  if (getSide(role) === 'GOOD' && vote !== 'SUCCESS') throw new RuleError('Los jugadores del Bien solo pueden votar Éxito.');
  return { ...state, privateMissionVotes: { ...state.privateMissionVotes, [playerId]: vote } };
}

/**
 * Starts the anonymous, sequential reveal after every mission member has voted.
 * The caller must supply a cryptographically secure random source on the server
 * (for Node.js, for example, () => crypto.randomInt(0, 2**32) / 2**32).
 */
export function beginMissionReveal(
  state: GameState,
  random: () => number,
): GameState {
  if (state.phase !== 'MISSION_VOTING') throw new RuleError('La misión no está aceptando votos.');
  const voteIds = Object.keys(state.privateMissionVotes);
  const teamIds = state.proposedTeam;
  if (
    voteIds.length !== teamIds.length ||
    teamIds.some((id) => !Object.prototype.hasOwnProperty.call(state.privateMissionVotes, id)) ||
    voteIds.some((id) => !teamIds.includes(id)) ||
    Object.values(state.privateMissionVotes).some((vote) => vote !== 'SUCCESS' && vote !== 'FAIL')
  ) {
    throw new RuleError('Los votos no corresponden exactamente con los participantes de la misión.');
  }
  const missionRecords = state.missions.filter((m) => m.number === state.missionNumber);
  if (missionRecords.length !== 1 || missionRecords[0].teamPlayerIds.length !== teamIds.length ||
      missionRecords[0].teamPlayerIds.some((id) => !teamIds.includes(id))) {
    throw new RuleError('No existe un registro válido para la misión actual.');
  }
  const anonymousVotes = teamIds.map((id) => state.privateMissionVotes[id]);
  return {
    ...state,
    phase: 'MISSION_REVEAL',
    privateMissionVotes: {},
    missionReveal: { pendingVotes: shuffle(anonymousVotes, random), revealedVotes: [] },
  };
}

/** Returns a safe client projection; unrevealed card values are never included. */
export function getMissionRevealView(state: GameState): MissionRevealView {
  if (state.phase !== 'MISSION_REVEAL' || !state.missionReveal) {
    throw new RuleError('No hay una revelación de misión activa.');
  }
  return {
    revealedCards: [...state.missionReveal.revealedVotes],
    remainingCards: state.missionReveal.pendingVotes.length,
  };
}

/** Reveals exactly one anonymous card. Call from an authorized server operation. */
export function revealNextMissionCard(state: GameState): GameState {
  if (state.phase !== 'MISSION_REVEAL' || !state.missionReveal) {
    throw new RuleError('No hay una revelación de misión activa.');
  }
  if (state.missionReveal.pendingVotes.length === 0) {
    throw new RuleError('Todas las cartas de misión ya se han revelado.');
  }
  const [nextCard, ...pendingVotes] = state.missionReveal.pendingVotes;
  return {
    ...state,
    missionReveal: {
      pendingVotes,
      revealedVotes: [...state.missionReveal.revealedVotes, nextCard],
    },
  };
}

/** Resolves the mission only after every anonymous card has been revealed. */
export function resolveRevealedMission(state: GameState): GameState {
  if (state.phase !== 'MISSION_REVEAL' || !state.missionReveal) {
    throw new RuleError('No hay una misión pendiente de resolución.');
  }
  if (state.missionReveal.pendingVotes.length !== 0 ||
      state.missionReveal.revealedVotes.length !== state.proposedTeam.length) {
    throw new RuleError('No se puede resolver la misión antes de revelar todas las cartas.');
  }
  const revealedVotes = state.missionReveal.revealedVotes;
  if (revealedVotes.some((vote) => vote !== 'SUCCESS' && vote !== 'FAIL')) {
    throw new RuleError('La revelación contiene una carta no válida.');
  }
  const successCount = revealedVotes.filter((v) => v === 'SUCCESS').length;
  const failCount = revealedVotes.filter((v) => v === 'FAIL').length;
  const threshold = getMissionFailThreshold(state.playerCount, state.missionNumber);
  const result: MissionResult = failCount >= threshold ? 'FAIL' : 'SUCCESS';
  const missionRecords = state.missions.filter((m) => m.number === state.missionNumber);
  if (missionRecords.length !== 1) throw new RuleError('No existe un registro válido para la misión actual.');
  const missions = state.missions.map((m) => m.number === state.missionNumber
    ? { ...m, result, successCount, failCount }
    : m);
  const goodWins = missions.filter((m) => m.result === 'SUCCESS').length >= 3;
  const evilWins = missions.filter((m) => m.result === 'FAIL').length >= 3;
  const base: GameState = {
    ...state,
    missions,
    privateMissionVotes: {},
    missionReveal: undefined,
    proposedTeam: [],
    failedTeamProposals: 0,
    currentProposalNumber: 1,
    leaderIndex: (state.leaderIndex + 1) % state.playerCount,
  };
  if (evilWins) return { ...base, phase: 'FINISHED', winner: 'EVIL' };
  if (goodWins) return { ...base, phase: 'ASSASSINATION' };
  if (state.missionNumber === 5) throw new RuleError('La partida alcanzó una quinta misión sin que se haya determinado un ganador.');
  return { ...base, missionNumber: (state.missionNumber + 1) as GameState['missionNumber'], phase: 'TEAM_PROPOSAL' };
}

export function resolveAssassination(state: GameState, targetPlayerId: string): GameState {
  if (state.phase !== 'ASSASSINATION') throw new RuleError('No está activa la fase del Asesino.');
  if (typeof targetPlayerId !== 'string' || !state.players.some((p) => p.id === targetPlayerId)) {
    throw new RuleError('El objetivo no existe.');
  }
  const targetRole = state.roles.find((r) => r.playerId === targetPlayerId)?.role;
  if (!targetRole || getSide(targetRole) !== 'GOOD') {
    throw new RuleError('El Asesino debe señalar a un jugador del Bien.');
  }
  const correct = targetRole === 'MERLIN';
  return {
    ...state,
    assassinationTargetId: targetPlayerId,
    assassinationCorrect: correct,
    phase: 'FINISHED',
    winner: correct ? 'EVIL' : 'GOOD',
  };
}

/** Initial knowledge, to be delivered privately to the relevant player only. */
export function getInitialKnowledge(state: GameState, playerId: string): { sees: string[]; note?: string } {
  const ownRole = state.roles.find((r) => r.playerId === playerId)?.role;
  if (!ownRole) throw new RuleError('Jugador desconocido.');
  const seatIndex = new Map(state.players.map((p, idx) => [p.id, idx]));
  // Sort by public table seat order so array order never leaks role identity
  // (critical for Percival seeing Merlin and Morgana).
  const sees = (ids: string[]) =>
    ids
      .filter((id) => id !== playerId)
      .sort((a, b) => (seatIndex.get(a) ?? 0) - (seatIndex.get(b) ?? 0));

  if (ownRole === 'MERLIN') {
    return {
      sees: sees(
        state.roles
          .filter((r) => getSide(r.role) === 'EVIL' && r.role !== 'MORDRED' && r.role !== 'OBERON')
          .map((r) => r.playerId),
      ),
    };
  }
  if (ownRole === 'PERCIVAL') {
    return {
      sees: sees(
        state.roles
          .filter((r) => r.role === 'MERLIN' || r.role === 'MORGANA')
          .map((r) => r.playerId),
      ),
      note: 'Entre las personas indicadas están Merlín y, si está presente, Morgana; no se distingue cuál es cuál.',
    };
  }
  if (getSide(ownRole) === 'EVIL' && ownRole !== 'OBERON') {
    return {
      sees: sees(
        state.roles
          .filter((r) => getSide(r.role) === 'EVIL' && r.role !== 'OBERON')
          .map((r) => r.playerId),
      ),
    };
  }
  return { sees: [] };
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RuleError('La fuente aleatoria debe devolver valores entre 0 (incluido) y 1 (excluido).');
    }
    const j = Math.floor(value * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
