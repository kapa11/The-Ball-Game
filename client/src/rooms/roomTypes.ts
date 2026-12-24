import type {
    CreateRoomRequest,
    JoinRoomRequest,
    MaxPlayersOption,
    RoomPlayerPayload,
    RoomStatePayload,
    RoomStatus,
} from "../../../shared/protocol.ts";

export type RoomTeam = "RED" | "BLUE";

/** What players see. The server's RED team is orange in the game. */
export const TEAM_NAMES: Record<RoomTeam, string> = { RED: "Orange", BLUE: "Blue" };

export type {
    CreateRoomRequest as CreateRoomInput,
    JoinRoomRequest as JoinRoomInput,
    MaxPlayersOption,
    RoomPlayerPayload as RoomPlayer,
    RoomStatePayload as RoomSessionState,
    RoomStatus,
};
