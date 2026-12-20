export type PlayerInput = {
    up: boolean;
    down: boolean;
    left: boolean;
    right: boolean;
    kick: boolean;
};

export type ClientMessage = {
    type: "input";
} & PlayerInput;

export type NetworkPlayer = {
    id: string;
    team: "RED" | "BLUE";
    x: number;
    y: number;
    vx: number;
    vy: number;
};

export type MatchPhase =
    | "PLAYING"
    | "GOAL_SCORED"
    | "RESETTING"
    | "FINISHED";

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
};

export type MatchSummaryPayload = {
    matchId: string;
    status: MatchStatus;
    redScore: number;
    blueScore: number;
    createdAt: string;
    startedAt: string | null;
    endedAt: string | null;
    players: MatchParticipantPayload[];
};

export type MatchJoinedPayload = {
    matchId: string;
    status: MatchStatus;
    team: "RED" | "BLUE";
    players: MatchParticipantPayload[];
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
    players: RoomPlayerPayload[];
};

export type CreateRoomRequest = {
    roomName: string;
    password: string;
    maxPlayers: MaxPlayersOption;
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
};

export type RoomActionAck<T = RoomStatePayload> =
    | { ok: true; room: T }
    | { ok: false; error: string };

export type SimpleActionAck =
    | { ok: true }
    | { ok: false; error: string };

export type MatchHistoryParticipant = {
    playerId: string;
    username: string;
    displayName: string;
    team: "RED" | "BLUE";
};

export type MatchHistoryItem = {
    matchId: string;
    status: MatchStatus;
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