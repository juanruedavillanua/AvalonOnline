import {
  GameState, MissionVote, RoleId, RuleError, getInitialKnowledge, getSide,
  proposeTeam, resolveTeamVote, submitMissionVote, beginMissionReveal,
  revealNextMissionCard, resolveRevealedMission, resolveAssassination,
  getMissionRevealView,
} from './rules';

export interface AuthenticatedActor {
  /** Derived from the verified server session; never accepted from request JSON. */
  playerId: string;
}

export type ServerCommand =
  | { type: 'PROPOSE_TEAM'; playerIds: string[] }
  | { type: 'RECORD_TEAM_VOTE'; approved: boolean }
  | { type: 'SUBMIT_MISSION_VOTE'; vote: MissionVote }
  | { type: 'BEGIN_MISSION_REVEAL' }
  | { type: 'REVEAL_NEXT_MISSION_CARD' }
  | { type: 'RESOLVE_REVEALED_MISSION' }
  | { type: 'ASSASSINATE'; targetPlayerId: string }
  | { type: 'CANCEL_GAME' }
  | { type: 'CLAIM_TEMPORARY_ADMIN' };

export interface CommandEnvelope {
  commandId: string;
  expectedRevision: number;
  command: ServerCommand;
}

export interface VersionedGame {
  revision: number;
  state: GameState;
  adminPlayerId: string;
}

export interface PublicMission {
  number: number;
  teamPlayerIds: string[];
  result?: 'SUCCESS' | 'FAIL';
  successCount?: number;
  failCount?: number;
}

export interface PublicGameDTO {
  revision: number;
  phase: GameState['phase'];
  playerCount: number;
  players: Array<{ id: string; name: string; connected: boolean; ready: boolean }>;
  leaderPlayerId: string;
  adminPlayerId: string;
  missionNumber: number;
  failedTeamProposals: number;
  currentProposalNumber: number;
  proposedTeam: string[];
  missions: PublicMission[];
  winner?: 'GOOD' | 'EVIL';
  /** Present only during reveal; contains revealed cards, never pending values. */
  missionReveal?: { revealedCards: MissionVote[]; remainingCards: number };
  /** Roles are disclosed only after the game is over. */
  finalRoles?: Array<{ playerId: string; role: RoleId }>;
}

export interface PrivatePlayerDTO {
  playerId: string;
  role: RoleId;
  side: 'GOOD' | 'EVIL';
  initialKnowledge: { sees: string[]; note?: string };
}

export class AuthorizationError extends Error {
  constructor(message = 'No tienes permiso para realizar esta operación.') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class RevisionConflictError extends Error {
  constructor() {
    super('El estado de la partida ha cambiado. Actualiza el tablero e inténtalo de nuevo.');
    this.name = 'RevisionConflictError';
  }
}

export function toPublicGameDTO(game: VersionedGame): PublicGameDTO {
  const s = game.state;
  const dto: PublicGameDTO = {
    revision: game.revision,
    phase: s.phase,
    playerCount: s.playerCount,
    players: s.players.map(({ id, name, connected, ready }) => ({ id, name, connected, ready })),
    leaderPlayerId: s.players[s.leaderIndex].id,
    adminPlayerId: game.adminPlayerId,
    missionNumber: s.missionNumber,
    failedTeamProposals: s.failedTeamProposals,
    currentProposalNumber: s.currentProposalNumber,
    proposedTeam: [...s.proposedTeam],
    missions: s.missions.map(({ number, teamPlayerIds, result, successCount, failCount }) =>
      ({ number, teamPlayerIds: [...teamPlayerIds], ...(result ? { result } : {}),
        ...(successCount !== undefined ? { successCount } : {}),
        ...(failCount !== undefined ? { failCount } : {}) })),
    ...(s.winner ? { winner: s.winner } : {}),
  };
  if (s.phase === 'MISSION_REVEAL') dto.missionReveal = getMissionRevealView(s);
  if (s.phase === 'FINISHED') dto.finalRoles = s.roles.map((r) => ({ ...r }));
  return dto;
}

export function toPrivatePlayerDTO(game: VersionedGame, actor: AuthenticatedActor): PrivatePlayerDTO {
  const assignment = game.state.roles.find((r) => r.playerId === actor.playerId);
  if (!assignment) throw new AuthorizationError('La sesión no pertenece a un jugador de esta partida.');
  return {
    playerId: actor.playerId,
    role: assignment.role,
    side: getSide(assignment.role),
    initialKnowledge: getInitialKnowledge(game.state, actor.playerId),
  };
}

function requirePlayer(game: VersionedGame, actor: AuthenticatedActor): number {
  const index = game.state.players.findIndex((p) => p.id === actor.playerId);
  if (index < 0) throw new AuthorizationError('La sesión no pertenece a esta partida.');
  return index;
}
function requireAdmin(game: VersionedGame, actor: AuthenticatedActor): void {
  requirePlayer(game, actor);
  if (actor.playerId !== game.adminPlayerId) throw new AuthorizationError();
}
function requireAssassin(game: VersionedGame, actor: AuthenticatedActor): void {
  requirePlayer(game, actor);
  const role = game.state.roles.find((r) => r.playerId === actor.playerId)?.role;
  if (role !== 'ASSASSIN') throw new AuthorizationError('Solo el Asesino puede realizar esta operación.');
}

/**
 * Pure authorization + domain transition boundary.
 * The caller must execute this inside a database transaction with a revision
 * compare-and-swap and an idempotency receipt (see SERVER_CONTRACTS.md).
 */
export function applyAuthorizedCommand(
  game: VersionedGame,
  actor: AuthenticatedActor,
  envelope: CommandEnvelope,
  random: () => number,
): VersionedGame {
  if (!envelope.commandId.trim()) throw new RuleError('commandId es obligatorio.');
  if (!Number.isSafeInteger(envelope.expectedRevision) || envelope.expectedRevision < 0) {
    throw new RuleError('expectedRevision no es válido.');
  }
  if (envelope.expectedRevision !== game.revision) throw new RevisionConflictError();

  const index = requirePlayer(game, actor);
  const s = game.state;
  let next: GameState;
  switch (envelope.command.type) {
    case 'PROPOSE_TEAM':
      if (index !== s.leaderIndex) throw new AuthorizationError('Solo el líder actual puede proponer el equipo.');
      next = proposeTeam(s, envelope.command.playerIds);
      break;
    case 'RECORD_TEAM_VOTE':
      requireAdmin(game, actor);
      next = resolveTeamVote(s, envelope.command.approved);
      break;
    case 'SUBMIT_MISSION_VOTE':
      next = submitMissionVote(s, actor.playerId, envelope.command.vote);
      break;
    case 'BEGIN_MISSION_REVEAL':
    case 'REVEAL_NEXT_MISSION_CARD':
    case 'RESOLVE_REVEALED_MISSION':
      requireAdmin(game, actor);
      next = envelope.command.type === 'BEGIN_MISSION_REVEAL' ? beginMissionReveal(s, random)
        : envelope.command.type === 'REVEAL_NEXT_MISSION_CARD' ? revealNextMissionCard(s)
        : resolveRevealedMission(s);
      break;
    case 'ASSASSINATE':
      requireAssassin(game, actor);
      next = resolveAssassination(s, envelope.command.targetPlayerId);
      break;
    case 'CLAIM_TEMPORARY_ADMIN': {
      if (s.phase === 'LOBBY' || s.phase === 'READY' || s.phase === 'FINISHED' || s.phase === 'CANCELLED') {
        throw new AuthorizationError('La transferencia temporal solo está disponible durante una partida activa.');
      }
      const currentAdmin = s.players.find((p) => p.id === game.adminPlayerId);
      if (!currentAdmin || currentAdmin.connected) throw new AuthorizationError('La administración actual sigue conectada.');
      if (!s.players[index].connected) throw new AuthorizationError('Solo un jugador conectado puede asumir la administración.');
      return { ...game, revision: game.revision + 1, adminPlayerId: actor.playerId };
    }
    case 'CANCEL_GAME':
      requireAdmin(game, actor);
      if (s.phase === 'FINISHED' || s.phase === 'CANCELLED' || s.phase === 'LOBBY' || s.phase === 'READY') {
        throw new RuleError('No se puede cancelar la partida en esta fase.');
      }
      next = { ...s, phase: 'CANCELLED', missionReveal: undefined, privateMissionVotes: {} };
      break;
    default: {
      const exhaustive: never = envelope.command;
      throw new RuleError(`Operación no soportada: ${String(exhaustive)}`);
    }
  }
  return { ...game, revision: game.revision + 1, state: next };
}

/** Persistence adapter contract: implementations must provide atomic semantics. */
export interface GameCommandStore {
  executeIdempotently<T>(
    roomId: string,
    commandId: string,
    operation: () => Promise<T>,
  ): Promise<T>;
  loadForUpdate(roomId: string): Promise<VersionedGame>;
  saveIfRevisionMatches(roomId: string, expectedRevision: number, next: VersionedGame): Promise<boolean>;
}
