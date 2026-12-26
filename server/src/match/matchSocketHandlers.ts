import type {
    ClientMessage,
    SwitchControlAck,
} from "../../../shared/protocol.ts";
import type {
    ManagedRoomSocket,
    RoomSocketCoordinator,
} from "../room/RoomSocketCoordinator.ts";
import type { MatchManager } from "./MatchManager.ts";

export interface MatchEventSocket extends ManagedRoomSocket {
    on(event: string, listener: (...args: unknown[]) => void): unknown;
}

function safeAck<T>(ack: unknown, payload: T): void {
    if (typeof ack === "function") {
        (ack as (value: T) => void)(payload);
    }
}

/**
 * Registers the server-authoritative `match:switchPlayer` and `message` (input)
 * Socket.IO handlers for an authenticated player socket.
 */
export function registerMatchSocketHandlers(
    socket: MatchEventSocket,
    deps: {
        playerId: string;
        roomSocketCoordinator: RoomSocketCoordinator;
        matchManager: MatchManager;
    }
): void {
    const { playerId, roomSocketCoordinator, matchManager } = deps;

    socket.on("match:switchPlayer", (payloadOrAck?: unknown, maybeAck?: unknown) => {
        const ack =
            typeof payloadOrAck === "function" ? payloadOrAck : maybeAck;

        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
            safeAck<SwitchControlAck>(ack, {
                ok: false,
                code: "STALE_CONNECTION",
                error: "Stale connection",
            });
            return;
        }

        // Server-authoritative switch: ignore any client-supplied entity IDs or payloads.
        const result = matchManager.switchPlayerControl(playerId);
        safeAck<SwitchControlAck>(ack, result);
    });

    socket.on("message", (rawMessage: unknown) => {
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
            return;
        }

        if (typeof rawMessage !== "object" || rawMessage === null) {
            return;
        }

        const message = rawMessage as Partial<ClientMessage>;
        if (message.type !== "input") {
            return;
        }

        if (message.seq !== undefined && typeof message.seq !== "number") {
            return;
        }

        // Reject malformed non-numeric or non-integer controlEpoch values instead
        // of coercing them to undefined.
        let controlEpoch: number | undefined;
        if (message.controlEpoch !== undefined) {
            if (
                typeof message.controlEpoch !== "number" ||
                !Number.isSafeInteger(message.controlEpoch) ||
                message.controlEpoch < 0
            ) {
                return;
            }
            controlEpoch = message.controlEpoch;
        }

        matchManager.updatePlayerInput(
            playerId,
            {
                up: message.up === true,
                down: message.down === true,
                left: message.left === true,
                right: message.right === true,
                kick: message.kick === true,
            },
            message.seq,
            controlEpoch
        );
    });
}
