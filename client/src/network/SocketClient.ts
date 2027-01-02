import { io, type Socket } from "socket.io-client";
import type {
    CreateRoomRequest,
    JoinRoomRequest,
    MatchAbandonedPayload,
    MatchJoinedPayload,
    MatchSettings,
    MatchSummaryPayload,
    NetPingPayload,
    NetPongPayload,
    PlayerInput,
    RoomActionAck,
    RoomMatchStartingPayload,
    RoomStatePayload,
    ServerMessage,
    SimpleActionAck,
    SwitchControlAck,
    UpdateRoomSettingsRequest,
} from "../../../shared/protocol.ts";
import { getSessionToken } from "../auth/auth";
import { MatchSessionCache } from "./MatchSessionCache";

const SERVER_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const ACK_TIMEOUT_MS = 10_000;

export class SocketClient {
    private socket: Socket | null = null;
    private playerId: string | null = null;
    private readonly sessionCache = new MatchSessionCache();

    public connect(): Socket {
        if (this.socket) {
            // Not while it is still connecting: that would open a second connection, and the
            // server closes the first one along with anything already asked on it.
            if (!this.socket.connected && !this.socket.active) {
                this.socket.connect();
            }
            return this.socket;
        }

        const socket = io(SERVER_URL, {
            withCredentials: true,
            auth: (cb) => {
                void getSessionToken()
                    .then((token) => cb({ token }))
                    .catch(() => cb({ token: null }));
            },
        });

        socket.on("connect", () => {
            console.log("Connected to server:", socket.id);
        });

        socket.on("disconnect", () => {
            this.sessionCache.onDisconnect();
        });

        socket.on("connect_error", (error) => {
            console.error("Game server connection rejected:", error.message);
        });

        socket.on("message", (message: ServerMessage) => {
            if (message.type === "welcome") {
                this.playerId = message.playerId;
            }
        });

        socket.on("matchJoined", (data: MatchJoinedPayload) => {
            this.sessionCache.onMatchJoined(data);
        });

        socket.on("room:state", (room: RoomStatePayload) => {
            this.sessionCache.onRoomState(room);
        });

        socket.on("matchCompleted", (data?: MatchSummaryPayload) => {
            this.sessionCache.onMatchCompleted(data?.matchId);
        });

        socket.on("matchAbandoned", (data?: MatchAbandonedPayload) => {
            this.sessionCache.onMatchAbandoned(data?.matchId);
        });

        this.socket = socket;
        return socket;
    }

    public disconnect(): void {
        if (this.socket) {
            this.socket.removeAllListeners();
            this.socket.disconnect();
            this.socket = null;
        }
        this.playerId = null;
        this.sessionCache.onDisconnect();
    }

    public getSocket(): Socket {
        return this.connect();
    }

    public isConnected(): boolean {
        return this.socket?.connected === true;
    }

    public getPlayerId(): string | null {
        return this.playerId;
    }

    /** The room as the server last sent it, or null when the player isn't in one or isn't connected. */
    public getRoom(): RoomStatePayload | null {
        return this.sessionCache.getRoom();
    }

    public getLastMatchJoined(matchId?: string): MatchJoinedPayload | null {
        return this.sessionCache.getLastMatchJoined(matchId);
    }

    public async createRoom(input: CreateRoomRequest): Promise<RoomStatePayload> {
        const res = await this.emitWithAck<RoomActionAck>("room:create", input);
        if (!res.ok) {
            throw new Error(res.error);
        }
        this.sessionCache.onRoomCreated(res.room);
        return res.room;
    }

    public async joinRoom(input: JoinRoomRequest): Promise<RoomStatePayload> {
        const res = await this.emitWithAck<RoomActionAck>("room:join", input);
        if (!res.ok) {
            throw new Error(res.error);
        }
        this.sessionCache.onRoomJoined(res.room);
        return res.room;
    }

    public async leaveRoom(timeoutMs = ACK_TIMEOUT_MS): Promise<void> {
        const res = await this.emitWithAck<SimpleActionAck>(
            "room:leave",
            undefined,
            timeoutMs
        );
        if (!res.ok) {
            throw new Error(res.error);
        }
        this.sessionCache.onRoomLeft();
    }

    public async setReady(isReady: boolean): Promise<RoomStatePayload> {
        const res = await this.emitWithAck<RoomActionAck>("room:ready", {
            isReady,
        });
        if (!res.ok) {
            throw new Error(res.error);
        }
        return res.room;
    }

    public async switchTeam(team: "RED" | "BLUE"): Promise<RoomStatePayload> {
        const res = await this.emitWithAck<RoomActionAck>("room:switchTeam", {
            team,
        });
        if (!res.ok) {
            throw new Error(res.error);
        }
        return res.room;
    }

    public async updateRoomSettings(
        settings: MatchSettings | UpdateRoomSettingsRequest
    ): Promise<RoomStatePayload> {
        const res = await this.emitWithAck<RoomActionAck>(
            "room:updateSettings",
            settings
        );
        if (!res.ok) {
            throw new Error(res.error);
        }
        return res.room;
    }

    public async startMatch(): Promise<void> {
        const res = await this.emitWithAck<SimpleActionAck>("room:startMatch");
        if (!res.ok) {
            throw new Error(res.error);
        }
    }

    public async switchPlayer(
        timeoutMs = 5_000
    ): Promise<SwitchControlAck> {
        if (!this.socket?.connected) {
            return {
                ok: false,
                code: "STALE_CONNECTION",
                error: "Not connected to the game server",
            };
        }
        try {
            return await this.emitWithAck<SwitchControlAck>(
                "match:switchPlayer",
                undefined,
                timeoutMs
            );
        } catch (err) {
            return {
                ok: false,
                code: "STALE_CONNECTION",
                error:
                    err instanceof Error
                        ? err.message
                        : "Unable to switch player",
            };
        }
    }

    public sendInput(
        input: PlayerInput,
        seq?: number,
        options?: { isHeartbeat?: boolean; controlEpoch?: number }
    ): boolean {
        if (!this.socket?.connected) {
            return false;
        }

        // Skip redundant heartbeats if the underlying WebSocket send buffer
        // already has queued backpressure to avoid FIFO packet pileups.
        if (options?.isHeartbeat) {
            const engine = this.socket.io.engine as
                | { transport?: { ws?: { bufferedAmount?: number } } }
                | undefined;
            const bufferedAmount = engine?.transport?.ws?.bufferedAmount ?? 0;
            if (bufferedAmount > 4096) {
                return false;
            }
        }

        this.socket.emit("message", {
            type: "input",
            ...(seq !== undefined ? { seq } : {}),
            ...(options?.controlEpoch !== undefined
                ? { controlEpoch: options.controlEpoch }
                : {}),
            ...input,
        });
        return true;
    }

    /**
     * Measures round-trip time using strictly browser-local monotonic timestamps
     * (`performance.now() - echoedClientSentAtMs`), independent of server clock epoch.
     */
    public measurePing(timeoutMs = 5_000): Promise<number | null> {
        const socket = this.socket;
        if (!socket?.connected) {
            return Promise.resolve(null);
        }

        const clientSentAtMs = performance.now();
        const payload: NetPingPayload = { clientSentAtMs };

        return new Promise<number | null>((resolve) => {
            let settled = false;
            const timer = window.setTimeout(() => {
                if (settled) return;
                settled = true;
                resolve(null);
            }, timeoutMs);

            socket.emit("net:ping", payload, (res: NetPongPayload) => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timer);
                if (
                    typeof res?.clientSentAtMs !== "number" ||
                    !Number.isFinite(res.clientSentAtMs)
                ) {
                    resolve(null);
                    return;
                }
                resolve(Math.max(0, performance.now() - res.clientSentAtMs));
            });
        });
    }

    public onRoomState(listener: (room: RoomStatePayload) => void): () => void {
        const socket = this.connect();
        socket.on("room:state", listener);
        return () => socket.off("room:state", listener);
    }

    public onMatchStarting(
        listener: (payload: RoomMatchStartingPayload) => void
    ): () => void {
        const socket = this.connect();
        socket.on("room:matchStarting", listener);
        return () => socket.off("room:matchStarting", listener);
    }

    public onMessage(listener: (message: ServerMessage) => void): () => void {
        const socket = this.connect();
        socket.on("message", listener);
        return () => socket.off("message", listener);
    }

    public onMatchJoined(listener: (data: MatchJoinedPayload) => void): () => void {
        const socket = this.connect();
        socket.on("matchJoined", listener);
        return () => socket.off("matchJoined", listener);
    }

    public onMatchStarted(listener: (data: MatchSummaryPayload) => void): () => void {
        const socket = this.connect();
        socket.on("matchStarted", listener);
        return () => socket.off("matchStarted", listener);
    }

    public onMatchCompleted(
        listener: (data: MatchSummaryPayload) => void
    ): () => void {
        const socket = this.connect();
        socket.on("matchCompleted", listener);
        return () => socket.off("matchCompleted", listener);
    }

    public onMatchAbandoned(
        listener: (data: MatchAbandonedPayload) => void
    ): () => void {
        const socket = this.connect();
        socket.on("matchAbandoned", listener);
        return () => socket.off("matchAbandoned", listener);
    }

    public onPlayerJoined(
        listener: (data: {
            matchId?: string;
            playerId: string;
            team?: string;
            displayName?: string;
            isBot?: boolean;
        }) => void
    ): () => void {
        const socket = this.connect();
        socket.on("playerJoined", listener);
        return () => socket.off("playerJoined", listener);
    }

    public onPlayerLeft(
        listener: (data: { matchId?: string; playerId: string }) => void
    ): () => void {
        const socket = this.connect();
        socket.on("playerLeft", listener);
        return () => socket.off("playerLeft", listener);
    }

    public onDisconnect(listener: (reason: string) => void): () => void {
        const socket = this.connect();
        socket.on("disconnect", listener);
        return () => socket.off("disconnect", listener);
    }

    private async emitWithAck<T>(
        event: string,
        payload?: unknown,
        timeoutMs = ACK_TIMEOUT_MS
    ): Promise<T> {
        const socket = this.connect();

        if (!socket.connected) {
            await this.waitForConnection(socket, timeoutMs);
        }

        return new Promise<T>((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                reject(new Error("Server request timed out. Please try again."));
            }, timeoutMs);

            const handleAck = (response: T) => {
                window.clearTimeout(timeout);
                resolve(response);
            };

            if (payload === undefined) {
                socket.emit(event, handleAck);
            } else {
                socket.emit(event, payload, handleAck);
            }
        });
    }

    private waitForConnection(
        socket: Socket,
        timeoutMs = ACK_TIMEOUT_MS
    ): Promise<void> {
        if (socket.connected) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                cleanup();
                reject(new Error("Could not connect to the game server."));
            }, timeoutMs);

            const onConnect = () => {
                cleanup();
                resolve();
            };

            const onConnectError = (err: Error) => {
                cleanup();
                reject(new Error(err.message || "Failed to connect to the game server."));
            };

            const cleanup = () => {
                window.clearTimeout(timeout);
                socket.off("connect", onConnect);
                socket.off("connect_error", onConnectError);
            };

            socket.once("connect", onConnect);
            socket.once("connect_error", onConnectError);
        });
    }
}
