import type {
    MatchJoinedPayload,
    RoomStatePayload,
} from "../../../shared/protocol.ts";

/**
 * Tracks the latest server-sent `RoomStatePayload` and `MatchJoinedPayload`
 * for `SocketClient`, invalidating stale match-join state across room
 * transitions while preserving valid active-match reconnect state.
 */
export class MatchSessionCache {
    private lastMatchJoined: MatchJoinedPayload | null = null;
    private lastRoom: RoomStatePayload | null = null;

    public getRoom(): RoomStatePayload | null {
        return this.lastRoom;
    }

    public getLastMatchJoined(matchId?: string): MatchJoinedPayload | null {
        if (!this.lastMatchJoined) {
            return null;
        }
        if (matchId && this.lastMatchJoined.matchId !== matchId) {
            return null;
        }
        return this.lastMatchJoined;
    }

    public onMatchJoined(data: MatchJoinedPayload): void {
        this.lastMatchJoined = data;
    }

    public onRoomState(room: RoomStatePayload): void {
        const previousRoom = this.lastRoom;
        this.lastRoom = room;

        if (!this.lastMatchJoined) {
            return;
        }

        if (room.status === "LOBBY") {
            // Do not clear a valid active-match cache if an out-of-order LOBBY
            // event arrives for a different room than the active match's room.
            const isUnrelatedOtherRoom =
                previousRoom !== null &&
                previousRoom.status === "IN_MATCH" &&
                previousRoom.roomId !== room.roomId &&
                previousRoom.matchId === this.lastMatchJoined.matchId;

            if (!isUnrelatedOtherRoom) {
                this.lastMatchJoined = null;
            }
            return;
        }

        // In IN_MATCH, preserve the cache for the same active match (e.g. player
        // disconnect/reconnect/host updates), and clear it only when the room has
        // moved on to a different matchId.
        if (
            room.matchId !== null &&
            room.matchId !== this.lastMatchJoined.matchId
        ) {
            this.lastMatchJoined = null;
        }
    }

    public onRoomCreated(room: RoomStatePayload): void {
        this.lastRoom = room;
        this.lastMatchJoined = null;
    }

    public onRoomJoined(room: RoomStatePayload): void {
        this.lastRoom = room;
        if (
            room.status === "LOBBY" ||
            (this.lastMatchJoined !== null &&
                room.matchId !== this.lastMatchJoined.matchId)
        ) {
            this.lastMatchJoined = null;
        }
    }

    public onRoomLeft(): void {
        this.lastRoom = null;
        this.lastMatchJoined = null;
    }

    public onMatchCompleted(matchId?: string): void {
        if (!matchId || this.lastMatchJoined?.matchId === matchId) {
            this.lastMatchJoined = null;
        }
    }

    public onMatchAbandoned(matchId?: string): void {
        if (!matchId || this.lastMatchJoined?.matchId === matchId) {
            this.lastMatchJoined = null;
        }
    }

    public onDisconnect(): void {
        this.lastRoom = null;
        this.lastMatchJoined = null;
    }
}
