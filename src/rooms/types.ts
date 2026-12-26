import { AvatarId } from '../auth/types';
import { RoleSelectionOptions, RoleMetadata } from '../game/role-dealer';
import { TeamVoteMode } from '../game/rules';
import { PrivatePlayerDTO, PublicGameDTO } from '../game/server-contracts';

export type RoomStatus = 'LOBBY' | 'ACTIVE' | 'FINISHED' | 'CANCELLED';

export interface RoomConfig {
  maxPlayers: number;
  roles: RoleSelectionOptions;
  teamVoteMode: TeamVoteMode;
  isPrivate: boolean;
}

export interface RoomParticipant {
  playerId: string;
  userId: string;
  nickname: string;
  avatarId: AvatarId;
  ready: boolean;
  connected: boolean;
  joinedAt: string;
  lastSeenAt: string;
}

export type PublicLogEventType =
  | 'ROOM_CREATED'
  | 'PLAYER_JOINED'
  | 'PLAYER_LEFT'
  | 'HOST_CHANGED'
  | 'CONFIG_UPDATED'
  | 'GAME_STARTED'
  | 'TEAM_PROPOSED'
  | 'TEAM_VOTE_SUBMITTED'
  | 'TEAM_VOTE_RESOLVED'
  | 'MISSION_VOTE_SUBMITTED'
  | 'MISSION_REVEAL_STARTED'
  | 'MISSION_CARD_REVEALED'
  | 'MISSION_RESOLVED'
  | 'ASSASSINATION_ATTEMPT'
  | 'GAME_FINISHED'
  | 'GAME_CANCELLED'
  | 'ADMIN_CLAIMED';

export interface PublicLogEntry {
  id: string;
  timestamp: string;
  type: PublicLogEventType;
  message: string;
  missionNumber?: number;
}

export interface RoomSummaryDTO {
  roomId: string;
  roomCode: string;
  status: RoomStatus;
  hostPlayerId: string;
  adminPlayerId: string;
  config: RoomConfig;
  participants: Array<{
    playerId: string;
    userId: string;
    nickname: string;
    avatarId: AvatarId;
    ready: boolean;
    connected: boolean;
    isHost: boolean;
  }>;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface RoomBoardResponse {
  room: RoomSummaryDTO;
  game: PublicGameDTO | null;
  log: PublicLogEntry[];
  myPlayerId: string;
}

export interface RoomPrivateRoleResponse {
  roleView: PrivatePlayerDTO;
  metadata: RoleMetadata;
  /** Visible names for the IDs inside initialKnowledge.sees. */
  seesPlayers: Array<{ playerId: string; nickname: string; avatarId: AvatarId }>;
}

export type RoomEvent =
  | { type: 'ROOM_UPDATED'; roomId: string; board: Omit<RoomBoardResponse, 'myPlayerId'> }
  | { type: 'GAME_STARTED'; roomId: string; board: Omit<RoomBoardResponse, 'myPlayerId'> }
  | { type: 'PRESENCE_UPDATED'; roomId: string; board: Omit<RoomBoardResponse, 'myPlayerId'> };

export class RoomError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'BAD_REQUEST'
      | 'NOT_FOUND'
      | 'FORBIDDEN'
      | 'CONFLICT'
      | 'ROOM_FULL'
      | 'ALREADY_STARTED'
      | 'GAME_NOT_ACTIVE',
    public readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'RoomError';
  }
}

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  maxPlayers: 5,
  roles: { usePercival: true, useMorgana: true, useMordred: false, useOberon: false },
  teamVoteMode: 'ONLINE',
  isPrivate: true,
};
