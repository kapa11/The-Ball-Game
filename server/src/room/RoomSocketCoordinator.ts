import type {
    RoomActionAck,
    RoomStatePayload,
    SimpleActionAck,
} from "../../../shared/protocol.ts";
import type { AuthenticatedPlayerIdentity } from "../match/MatchManager.ts";
import {
    RoomManager,
    type MembershipOwnership,
} from "./RoomManager.ts";

export interface ManagedRoomSocket {
    readonly id: string;
    readonly connected: boolean;
    join(room: string): Promise<void> | void;
    leave(room: string): Promise<void> | void;
    emit(event: string, ...args: unknown[]): unknown;
    disconnect(close?: boolean): unknown;
}

export function roomChannel(roomId: string): string {
    return `room:${roomId}`;
}

export function safeAck<T>(ack: unknown, response: T): void {
    if (typeof ack === "function") {
        (ack as (res: T) => void)(response);
    }
}

type JoinChannelResult =
    | { joined: true }
    | { joined: false; reason: "stale" }
    | { joined: false; reason: "error"; error: unknown };

export interface RestoredRoomConnection {
    room: RoomStatePayload;
    ownership: MembershipOwnership;
}

export interface RoomLeaveMatchHooks {
    getActiveMatchId?: (playerId: string) => string | null;
    onLeaveMatch?: (
        playerId: string,
        matchId: string,
        options: { keepMatchOpen: boolean }
    ) => void;
}

/**
 * Coordinates Socket.IO connection ownership, RoomManager membership
 * transitions, and Socket.IO adapter room membership across asynchronous
 * password hashing and adapter join/leave boundaries.
 *
 * Central invariant:
 * Only the socket holding the current (playerId, roomId, ownerSocketId,
 * ownershipToken) tuple in RoomManager AND matching activeSocketsByPlayerId
 * may mutate, acknowledge, roll back, or finalize room membership for that
 * connection.
 */
export class RoomSocketCoordinator {
    private readonly activeSocketsByPlayerId = new Map<
        string,
        ManagedRoomSocket
    >();
    private readonly roomManager: RoomManager;

    constructor(roomManager: RoomManager) {
        this.roomManager = roomManager;
    }

    public getActiveSocket(playerId: string): ManagedRoomSocket | undefined {
        return this.activeSocketsByPlayerId.get(playerId);
    }

    public isActiveSocket(
        socket: ManagedRoomSocket,
        playerId: string
    ): boolean {
        return (
            socket.connected &&
            this.activeSocketsByPlayerId.get(playerId)?.id === socket.id
        );
    }

    public isCurrentOwner(
        socket: ManagedRoomSocket,
        ownership: MembershipOwnership
    ): boolean {
        return (
            this.isActiveSocket(socket, ownership.playerId) &&
            this.roomManager.isOwnedBy(ownership)
        );
    }

    public async safeLeaveChannel(
        socket: ManagedRoomSocket,
        channel: string
    ): Promise<void> {
        try {
            await socket.leave(channel);
        } catch {
            // Best-effort adapter cleanup for stale or disconnected sockets.
        }
    }

    /**
     * Registers a new authenticated connection for `player`, synchronously
     * supersedes any prior socket, greets the client, and restores any
     * existing room membership under the new socket's ownership.
     *
     * Note: The ownership handover (activeSocketsByPlayerId update, prior
     * socket disconnect, and RoomManager.reconnectPlayer) completes
     * synchronously before the first `await`, providing a strict
     * linearization point against concurrent async operations.
     */
    public async handleConnection(
        socket: ManagedRoomSocket,
        player: AuthenticatedPlayerIdentity
    ): Promise<RestoredRoomConnection | null> {
        if (!socket.connected) {
            return null;
        }

        const playerId = player.playerId;

        const previousSocket = this.activeSocketsByPlayerId.get(playerId);
        this.activeSocketsByPlayerId.set(playerId, socket);

        if (previousSocket && previousSocket.id !== socket.id) {
            previousSocket.disconnect(true);
        }

        // Always greet the authenticated client with their stable database player ID.
        socket.emit("message", {
            type: "welcome",
            playerId,
        });

        // Restore room membership and transfer ownership synchronously before any await.
        const restored = this.roomManager.reconnectPlayer(player, {
            ownerSocketId: socket.id,
        });
        if (!restored) {
            return null;
        }

        const joinResult = await this.joinChannelIfOwned(
            socket,
            restored.ownership
        );
        if (!joinResult.joined) {
            if (joinResult.reason === "error") {
                this.roomManager.handlePlayerDisconnect(
                    playerId,
                    restored.ownership
                );
            }
            return null;
        }

        const latestRoom =
            this.roomManager.getRoomById(restored.room.roomId) ?? restored.room;
        socket.emit("room:state", latestRoom);

        return {
            room: latestRoom,
            ownership: restored.ownership,
        };
    }

    public async handleCreateRoom(
        socket: ManagedRoomSocket,
        player: AuthenticatedPlayerIdentity,
        payload: unknown,
        ack?: unknown
    ): Promise<void> {
        const playerId = player.playerId;

        if (!this.isActiveSocket(socket, playerId)) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Stale connection",
            });
            return;
        }

        if (typeof payload !== "object" || payload === null) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Invalid room payload",
            });
            return;
        }

        const data = payload as Record<string, unknown>;
        let committedOwnership: MembershipOwnership | null = null;

        try {
            const room = await this.roomManager.createRoom(
                player,
                {
                    roomName:
                        typeof data.roomName === "string" ? data.roomName : "",
                    password:
                        typeof data.password === "string" ? data.password : "",
                    maxPlayers:
                        typeof data.maxPlayers === "number"
                            ? data.maxPlayers
                            : Number(data.maxPlayers),
                    fieldId: data.fieldId,
                },
                {
                    ownerSocketId: socket.id,
                    shouldCommit: () => this.isActiveSocket(socket, playerId),
                    onCommitted: (ownership) => {
                        committedOwnership = ownership;
                    },
                }
            );

            const ownership = committedOwnership;
            if (!ownership) {
                safeAck<RoomActionAck>(ack, {
                    ok: false,
                    error: "Unable to create room",
                });
                return;
            }

            const joinResult = await this.joinChannelIfOwned(socket, ownership);
            if (!joinResult.joined) {
                // Ownership-guarded rollback: only removes the unacknowledged room
                // if this exact socket & ownership token still owns it. If a newer
                // socket took over (even if that newer socket later disconnected),
                // ownershipToken/ownerSocketId no longer match and this is a no-op.
                this.roomManager.leaveRoom(playerId, ownership);

                if (joinResult.reason === "error") {
                    safeAck<RoomActionAck>(ack, {
                        ok: false,
                        error:
                            joinResult.error instanceof Error
                                ? joinResult.error.message
                                : "Unable to create room",
                    });
                    return;
                }

                safeAck<RoomActionAck>(ack, {
                    ok: false,
                    error: "Stale connection",
                });
                return;
            }

            const latestRoom =
                this.roomManager.getRoomById(room.roomId) ?? room;
            console.log(
                `Room created: "${latestRoom.name}" (${latestRoom.roomId}) by ${player.username}`
            );

            safeAck<RoomActionAck>(ack, { ok: true, room: latestRoom });
        } catch (error) {
            if (committedOwnership) {
                this.roomManager.leaveRoom(playerId, committedOwnership);
            }
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to create room",
            });
        }
    }

    public async handleJoinRoom(
        socket: ManagedRoomSocket,
        player: AuthenticatedPlayerIdentity,
        payload: unknown,
        ack?: unknown
    ): Promise<void> {
        const playerId = player.playerId;

        if (!this.isActiveSocket(socket, playerId)) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Stale connection",
            });
            return;
        }

        if (typeof payload !== "object" || payload === null) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Invalid join payload",
            });
            return;
        }

        const data = payload as Record<string, unknown>;
        let committedOwnership: MembershipOwnership | null = null;
        let reconnectedExistingMember = false;

        try {
            const room = await this.roomManager.joinRoom(
                player,
                {
                    roomName:
                        typeof data.roomName === "string" ? data.roomName : "",
                    password:
                        typeof data.password === "string" ? data.password : "",
                },
                {
                    ownerSocketId: socket.id,
                    shouldCommit: () => this.isActiveSocket(socket, playerId),
                    onCommitted: (ownership, meta) => {
                        committedOwnership = ownership;
                        reconnectedExistingMember =
                            meta.reconnectedExistingMember;
                    },
                }
            );

            const ownership = committedOwnership;
            if (!ownership) {
                safeAck<RoomActionAck>(ack, {
                    ok: false,
                    error: "Unable to join room",
                });
                return;
            }

            const joinResult = await this.joinChannelIfOwned(socket, ownership);
            if (!joinResult.joined) {
                if (joinResult.reason === "error") {
                    if (reconnectedExistingMember) {
                        this.roomManager.handlePlayerDisconnect(
                            playerId,
                            ownership
                        );
                    } else {
                        this.roomManager.leaveRoom(playerId, ownership);
                    }
                    safeAck<RoomActionAck>(ack, {
                        ok: false,
                        error:
                            joinResult.error instanceof Error
                                ? joinResult.error.message
                                : "Unable to join room",
                    });
                    return;
                }

                // Ownership-guarded and idempotent disconnect transition:
                // - If a newer socket took over (connected or later disconnected),
                //   ownership no longer matches -> strict no-op.
                // - If this socket's disconnect handler already transitioned the
                //   member into the grace period -> idempotent no-op (no timer
                //   reset, no duplicate room update).
                // - If this socket became disconnected before the disconnect event
                //   fired -> transitions cleanly into the grace period once.
                this.roomManager.handlePlayerDisconnect(playerId, ownership);
                safeAck<RoomActionAck>(ack, {
                    ok: false,
                    error: "Stale connection",
                });
                return;
            }

            const latestRoom =
                this.roomManager.getRoomById(room.roomId) ?? room;
            console.log(
                `Player ${player.username} joined room "${latestRoom.name}" (${latestRoom.roomId})`
            );

            safeAck<RoomActionAck>(ack, { ok: true, room: latestRoom });
        } catch (error) {
            if (committedOwnership) {
                if (reconnectedExistingMember) {
                    this.roomManager.handlePlayerDisconnect(
                        playerId,
                        committedOwnership
                    );
                } else {
                    this.roomManager.leaveRoom(playerId, committedOwnership);
                }
            }
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to join room",
            });
        }
    }

    public async handleLeaveRoom(
        socket: ManagedRoomSocket,
        player: AuthenticatedPlayerIdentity,
        ack?: unknown,
        matchHooks?: RoomLeaveMatchHooks
    ): Promise<void> {
        const playerId = player.playerId;

        if (!this.isActiveSocket(socket, playerId)) {
            safeAck<SimpleActionAck>(ack, {
                ok: false,
                error: "Stale connection",
            });
            return;
        }

        const ownership = this.roomManager.getMemberOwnership(playerId);
        if (ownership && ownership.ownerSocketId !== socket.id) {
            safeAck<SimpleActionAck>(ack, {
                ok: false,
                error: "Stale connection",
            });
            return;
        }

        const activeMatchId = matchHooks?.getActiveMatchId?.(playerId) ?? null;

        // Leave Socket.IO rooms BEFORE broadcasting departure updates so only
        // remaining participants receive the updated room/match state.
        if (ownership) {
            await this.safeLeaveChannel(socket, roomChannel(ownership.roomId));
        }

        if (activeMatchId) {
            await this.safeLeaveChannel(socket, activeMatchId);
        }

        if (!this.isActiveSocket(socket, playerId)) {
            safeAck<SimpleActionAck>(ack, {
                ok: false,
                error: "Stale connection",
            });
            return;
        }

        const ownershipStillValid =
            !ownership || this.roomManager.isOwnedBy(ownership);

        // Process voluntary match departure BEFORE deleting an empty room so the
        // player's leftAt timestamp, onPlayerLeft event, and "All players left"
        // abandonment reason are recorded before room cleanup runs.
        if (activeMatchId && ownershipStillValid) {
            const keepMatchOpen = this.roomManager.hasOtherMembersInMatch(
                activeMatchId,
                playerId
            );
            matchHooks?.onLeaveMatch?.(playerId, activeMatchId, {
                keepMatchOpen,
            });
        }

        if (ownership) {
            this.roomManager.leaveRoom(playerId, ownership);
        }

        safeAck<SimpleActionAck>(ack, { ok: true });
    }

    public handleDisconnect(
        socket: ManagedRoomSocket,
        playerId: string,
        onMatchRemove?: (playerId: string) => void
    ): void {
        if (this.activeSocketsByPlayerId.get(playerId)?.id !== socket.id) {
            return;
        }

        this.activeSocketsByPlayerId.delete(playerId);
        this.roomManager.handlePlayerDisconnect(playerId, {
            ownerSocketId: socket.id,
        });
        onMatchRemove?.(playerId);
    }

    private async joinChannelIfOwned(
        socket: ManagedRoomSocket,
        ownership: MembershipOwnership
    ): Promise<JoinChannelResult> {
        const channel = roomChannel(ownership.roomId);

        if (!this.isCurrentOwner(socket, ownership)) {
            return { joined: false, reason: "stale" };
        }

        try {
            await socket.join(channel);
        } catch (error) {
            await this.safeLeaveChannel(socket, channel);
            if (!this.isCurrentOwner(socket, ownership)) {
                return { joined: false, reason: "stale" };
            }
            return { joined: false, reason: "error", error };
        }

        if (!this.isCurrentOwner(socket, ownership)) {
            await this.safeLeaveChannel(socket, channel);
            return { joined: false, reason: "stale" };
        }

        return { joined: true };
    }
}
