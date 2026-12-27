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

/** A player's name in the match. The server names bots after its own team names, "Bot Red 1", so those say "Bot 1". */
export function playerLabel({ displayName, isBot }: { displayName: string; isBot?: boolean }): string {
    return isBot ? displayName.replace(/^Bot (?:Red|Blue) (?=\d+$)/, "Bot ") : displayName;
}

export type {
    CreateRoomRequest as CreateRoomInput,
    JoinRoomRequest as JoinRoomInput,
    MaxPlayersOption,
    RoomPlayerPayload as RoomPlayer,
    RoomStatePayload as RoomSessionState,
    RoomStatus,
};
