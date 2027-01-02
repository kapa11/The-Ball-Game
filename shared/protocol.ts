import { DEFAULT_FIELD_ID } from "./game/objects/createField.ts";
import {
    SUPPORTED_FIELD_IDS,
    type FieldId,
} from "./game/objects/PlayField.ts";

export { DEFAULT_FIELD_ID, SUPPORTED_FIELD_IDS, type FieldId };

export type PlayerInput = {
    up: boolean;
    down: boolean;
    left: boolean;
    right: boolean;
    kick: boolean;
};

export type ClientMessage = {
    type: "input";
    seq?: number;
    controlEpoch?: number;
} & PlayerInput;

export type NetworkPlayer = {
    id: string;
    team: "RED" | "BLUE";
    x: number;
    y: number;
    vx: number;
    vy: number;
    lastProcessedInputSeq?: number;
    lastProcessedInputTicks?: number;
};

export type MatchPhase =
    | "PLAYING"
    | "GOAL_SCORED"
    | "RESETTING"
    | "FINISHED";

export const DEFAULT_MATCH_DURATION_SECONDS = 300;
export const DEFAULT_GOAL_LIMIT = 5;
export const DEFAULT_FILL_WITH_BOTS = false;
export const MIN_MATCH_DURATION_SECONDS = 60;
export const MAX_MATCH_DURATION_SECONDS = 1800;
export const MIN_GOAL_LIMIT = 1;
export const MAX_GOAL_LIMIT = 20;

export type MatchSettings = {
    durationSeconds: number;
    goalLimit: number;
    fillWithBots: boolean;
    fieldId: FieldId;
};

export type GameSnapshot = {
    players: NetworkPlayer[];

    ball: {
        x: number;
        y: number;
        vx: number;
        vy: number;
    };

    score: {
        left: number;
        right: number;
    };

    timer: number;
    durationSeconds: number;
    remainingSeconds: number;
    goalLimit: number;
    tick: number;
    serverTimeMs?: number;
    phase: MatchPhase;
};

export type MatchStatus =
    | "WAITING"
    | "PLAYING"
    | "COMPLETED"
    | "ABANDONED";

export type MatchParticipantPayload = {
    playerId: string;
    username: string;
    displayName: string;
    team: "RED" | "BLUE";
    connected: boolean;
    isBot?: boolean;
};

export type MatchSummaryPayload = {
    matchId: string;
    status: MatchStatus;
    redScore: number;
    blueScore: number;
    settings: MatchSettings;
    createdAt: string;
    startedAt: string | null;
    endedAt: string | null;
    players: MatchParticipantPayload[];
};

export type MatchJoinedPayload = {
    matchId: string;
    status: MatchStatus;
    team: "RED" | "BLUE";
    fieldId: FieldId;
    players: MatchParticipantPayload[];
    controlledEntityId?: string;
    controlEpoch?: number;
};

export type MatchAbandonedPayload = MatchSummaryPayload & {
    reason: string;
};

export type RoomStatus = "LOBBY" | "IN_MATCH";

export type MaxPlayersOption = 2 | 4 | 6;

export type RoomPlayerPayload = {
    playerId: string;
    username: string;
    displayName: string;
    team: "RED" | "BLUE";
    isReady: boolean;
    isHost: boolean;
    connected: boolean;
};

export type RoomStatePayload = {
    roomId: string;
    name: string;
    maxPlayers: MaxPlayersOption;
    hostPlayerId: string;
    status: RoomStatus;
    matchId: string | null;
    settings: MatchSettings;
    players: RoomPlayerPayload[];
};

export type UpdateRoomSettingsRequest = {
    durationSeconds?: number;
    goalLimit?: number;
    fillWithBots?: boolean;
    fieldId?: FieldId;
};

export type CreateRoomRequest = {
    roomName: string;
    password: string;
    maxPlayers: MaxPlayersOption;
    fieldId?: FieldId;
};

export type JoinRoomRequest = {
    roomName: string;
    password: string;
};

export type SetReadyRequest = {
    isReady: boolean;
};

export type SwitchTeamRequest = {
    team: "RED" | "BLUE";
};

export type RoomMatchStartingPayload = {
    room: RoomStatePayload;
    matchId: string;
    fieldId: FieldId;
};

export type RoomActionAck<T = RoomStatePayload> =
    | { ok: true; room: T }
    | { ok: false; error: string };

export type SimpleActionAck =
    | { ok: true }
    | { ok: false; error: string };

export type SwitchControlErrorCode =
    | "STALE_CONNECTION"
    | "NOT_IN_MATCH"
    | "MATCH_NOT_PLAYING"
    | "SWITCH_IN_PROGRESS"
    | "SWITCH_COOLDOWN"
    | "NO_ELIGIBLE_BOT"
    | "BOT_RESERVED";

export type SwitchControlAck =
    | {
          ok: true;
          controlledEntityId: string;
          previousEntityId: string;
          controlEpoch: number;
          controlledDisplayName: string;
          isBotEntity: boolean;
      }
    | {
          ok: false;
          code: SwitchControlErrorCode;
          error: string;
      };

export type NetPingPayload = {
    clientSentAtMs: number;
};

export type NetPongPayload = {
    clientSentAtMs: number;
};

export type MatchHistoryParticipant = {
    playerId: string;
    username: string;
    displayName: string;
    team: "RED" | "BLUE";
};

export type MatchHistoryItem = {
    matchId: string;
    status: MatchStatus;
    fieldId: FieldId;
    redScore: number;
    blueScore: number;
    playerTeam: "RED" | "BLUE";
    createdAt: string;
    startedAt: string | null;
    endedAt: string | null;
    participants: MatchHistoryParticipant[];
};

export type MatchHistoryResponse = {
    matches: MatchHistoryItem[];
    pagination: {
        limit: number;
        offset: number;
        total: number;
        hasMore: boolean;
    };
};

export type MatchDetailParticipant = MatchHistoryParticipant & {
    joinedAt: string;
    leftAt: string | null;
};

export type MatchDetailResponse = {
    match: {
        matchId: string;
        status: MatchStatus;
        fieldId: FieldId;
        redScore: number;
        blueScore: number;
        createdAt: string;
        startedAt: string | null;
        endedAt: string | null;
        participants: MatchDetailParticipant[];
    };
};

export type ServerMessage =
    | {
          type: "welcome";
          playerId: string;
      }
    | {
          type: "state";
          snapshot: GameSnapshot;
      };