import "dotenv/config";
import { timingSafeEqual } from "node:crypto";
import { Server } from "socket.io";
import { eq } from "drizzle-orm";
import type {
    ClientMessage,
    MatchAbandonedPayload,
    MatchJoinedPayload,
    NetPongPayload,
    RoomActionAck,
    RoomMatchStartingPayload,
    SimpleActionAck,
} from "../../shared/protocol.ts";
import { createServer, type IncomingMessage } from "node:http";
import { ALLOWED_ORIGIN, handleCors, sendJson } from "./api/http.ts";
import { createMatchesRequestHandler } from "./api/matches.ts";
import { handleProfileRequest } from "./api/profile.ts";
import {
    assertAuthConfiguration,
    AuthServiceUnavailableError,
    handleAuthRequest,
    validateSession,
} from "./auth/betterAuth.ts";
import { db, pool } from "./db/client.ts";
import { DrizzleMatchReadStore } from "./db/matchReadRepository.ts";
import { players as playersTable } from "./db/schema.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./match/MatchManager.ts";
import { DrizzleMatchPersistenceStore } from "./db/matchRepository.ts";
import { MatchPersistenceService } from "./match/MatchPersistenceService.ts";
import {
    isTransientNetworkOrDnsError,
    withTransientDbRetry,
} from "./net/dnsResilience.ts";
import { ServerPerfMonitor } from "./metrics/ServerPerfMonitor.ts";
import { RoomManager } from "./room/RoomManager.ts";

interface SocketData {
    player?: AuthenticatedPlayerIdentity;
}

const handleMatchesRequest = createMatchesRequestHandler({
    store: new DrizzleMatchReadStore(),
    validateToken: validateSession,
});

const DEBUG_METRICS_ENABLED = process.env.TBG_DEBUG_METRICS === "1";
const PERF_MONITOR_ENABLED =
    DEBUG_METRICS_ENABLED ||
    process.env.TBG_PERF_METRICS === "1" ||
    process.env.TBG_TIMING_TELEMETRY === "1";

function isLoopbackAddress(address: string | undefined): boolean {
    if (!address) return false;
    return (
        address === "127.0.0.1" ||
        address === "::1" ||
        address === "::ffff:127.0.0.1"
    );
}

function isAuthorizedDebugMetricsRequest(req: IncomingMessage): boolean {
    if (!DEBUG_METRICS_ENABLED) {
        return false;
    }

    const configuredToken = process.env.TBG_DEBUG_METRICS_TOKEN?.trim();
    if (configuredToken) {
        const headerValue = req.headers["x-debug-metrics-token"];
        const provided =
            typeof headerValue === "string" ? headerValue.trim() : "";
        if (!provided) return false;
        const expectedBuf = Buffer.from(configuredToken, "utf8");
        const providedBuf = Buffer.from(provided, "utf8");
        if (expectedBuf.length !== providedBuf.length) return false;
        return timingSafeEqual(expectedBuf, providedBuf);
    }

    // Without an explicit debug token, allow loopback inspection only (and never behind a forwarded public proxy).
    const forwardedFor = req.headers["x-forwarded-for"];
    if (forwardedFor) {
        return false;
    }
    return isLoopbackAddress(req.socket.remoteAddress);
}

const httpServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
        void handleAuthRequest(req, res);
        return;
    }

    if (pathname === "/api/me") {
        void handleProfileRequest(req, res);
        return;
    }

    if (pathname === "/api/matches" || pathname.startsWith("/api/matches/")) {
        void handleMatchesRequest(req, res);
        return;
    }

    if (pathname === "/api/debug/metrics") {
        if (!DEBUG_METRICS_ENABLED) {
            sendJson(res, 404, { error: "Not found" });
            return;
        }
        if (req.method !== "GET") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
        }
        if (!isAuthorizedDebugMetricsRequest(req)) {
            sendJson(res, 403, { error: "Forbidden" });
            return;
        }
        sendJson(res, 200, serverPerfMonitor.getSnapshot());
        return;
    }

    if (handleCors(req, res, "GET, POST, OPTIONS")) {
        return;
    }

    sendJson(res, 404, { error: "Not found" });
});

const io = new Server<
    Record<string, (...args: never[]) => void>,
    Record<string, (...args: unknown[]) => void>,
    Record<string, (...args: unknown[]) => void>,
    SocketData
>(httpServer, {
    cors: {
        origin: ALLOWED_ORIGIN,
        credentials: true,
    }
});

function extractSocketToken(
    auth: Record<string, unknown> | undefined,
    authorizationHeader: string | undefined
): string | null {
    if (typeof auth?.token === "string") {
        const trimmed = auth.token.trim();
        if (trimmed.length > 0) {
            return trimmed;
        }
    }

    if (typeof authorizationHeader === "string" && authorizationHeader.startsWith("Bearer ")) {
        const trimmed = authorizationHeader.slice(7).trim();
        if (trimmed.length > 0) {
            return trimmed;
        }
    }

    return null;
}

io.use(async (socket, next) => {
    try {
        const token = extractSocketToken(
            socket.handshake.auth as Record<string, unknown> | undefined,
            socket.handshake.headers.authorization
        );
        const cookieHeader = socket.handshake.headers.cookie;

        if (!token && !cookieHeader) {
            next(new Error("Authentication required"));
            return;
        }

        const authenticatedUser = await validateSession(
            { token, cookieHeader },
            socket.handshake.headers.origin ?? ""
        );

        if (!authenticatedUser) {
            next(new Error("Invalid or expired session"));
            return;
        }

        const [profile] = await withTransientDbRetry(() =>
            db
                .select({
                    id: playersTable.id,
                    userId: playersTable.userId,
                    username: playersTable.username,
                    displayName: playersTable.displayName,
                })
                .from(playersTable)
                .where(eq(playersTable.userId, authenticatedUser.id))
                .limit(1)
        );

        if (!profile) {
            next(new Error("Player profile not found"));
            return;
        }

        socket.data.player = {
            playerId: profile.id,
            userId: profile.userId,
            username: profile.username,
            displayName: profile.displayName,
        };

        next();
    } catch (error) {
        if (error instanceof AuthServiceUnavailableError) {
            console.error("Socket.IO auth service unavailable:", {
                name: error.name,
                code: error.code,
                reason: error.reason,
                message: error.message,
            });
            next(new Error("Authentication service temporarily unavailable"));
            return;
        }

        if (isTransientNetworkOrDnsError(error)) {
            console.error("Socket.IO database temporarily unavailable:", {
                name: error instanceof Error ? error.name : "UnknownError",
                message: error instanceof Error ? error.message : String(error),
            });
            next(new Error("Service temporarily unavailable"));
            return;
        }

        const err = error as Error & {
            code?: string;
            cause?: Error & {
                code?: string;
                detail?: string;
                syscall?: string;
                errno?: number;
            };
        };

        console.error("Socket.IO authentication error:", {
            name: err?.name ?? "UnknownError",
            code: err?.code ?? null,
            message: err instanceof Error ? err.message : String(error),
            cause: err?.cause
                ? {
                      name: err.cause.name,
                      code: err.cause.code ?? null,
                      message: err.cause.message,
                      detail: err.cause.detail ?? null,
                      syscall: err.cause.syscall ?? null,
                      errno: err.cause.errno ?? null,
                  }
                : null,
            stack: err?.stack ?? null,
        });
        next(new Error("Authentication failed"));
    }
});

const PORT = 3000;

assertAuthConfiguration();

httpServer.listen(PORT, () => {
    console.log(`HTTP and Socket.io server listening on port ${PORT}`);
});

const TICK_RATE = 60;
const BROADCAST_INTERVAL = 50;

const activeSocketsByPlayerId = new Map<string, string>();

function roomChannel(roomId: string): string {
    return `room:${roomId}`;
}

const roomManager = new RoomManager({
    hooks: {
        onRoomUpdated: (room) => {
            io.to(roomChannel(room.roomId)).emit("room:state", room);
        },
        onRoomDeleted: (roomId) => {
            console.log(`Room deleted: ${roomId}`);
            io.in(roomChannel(roomId)).socketsLeave(roomChannel(roomId));
        },
    },
});

const matchPersistence = new MatchPersistenceService({
    store: new DrizzleMatchPersistenceStore(),
    onArchivePersisted: (matchId) => {
        matchManager.releaseFinishedMatch(matchId);
    },
});
matchPersistence.startBackgroundRetry();

const matchManager = new MatchManager({
    tickRate: TICK_RATE,
    broadcastIntervalMs: BROADCAST_INTERVAL,
    hooks: {
        onMatchCreated: (summary) => {
            console.log(`Match created: ${summary.matchId} (${summary.status})`);
        },
        onPlayerJoined: (matchId, participant, summary) => {
            console.log(
                `Player ${participant.playerId} (${participant.username}) joined match ${matchId} on team ${participant.team}`
            );
            io.to(matchId).emit("playerJoined", {
                matchId,
                playerId: participant.playerId,
                team: participant.team,
            });
            if (summary.status === "PLAYING") {
                void matchPersistence.recordParticipantRejoined(
                    matchId,
                    participant
                );
            }
        },
        onPlayerLeft: (matchId, participant, summary) => {
            console.log(
                `Player ${participant.playerId} left match ${matchId}`
            );
            io.to(matchId).emit("playerLeft", {
                matchId,
                playerId: participant.playerId,
            });
            if (summary.status === "PLAYING") {
                void matchPersistence.recordParticipantLeft(
                    matchId,
                    participant.playerId,
                    participant.leftAt ?? new Date()
                );
            }
        },
        onMatchStarted: (summary) => {
            console.log(
                `Match started: ${summary.matchId} (${summary.players.length} players)`
            );
            io.to(summary.matchId).emit("matchStarted", summary);
            void matchPersistence.recordMatchStart(summary);
        },
        onMatchSnapshot: (matchId, snapshot) => {
            io.to(matchId).emit("message", {
                type: "state",
                snapshot,
            });
        },
        onMatchCompleted: (summary, archive) => {
            console.log(
                `Match completed: ${summary.matchId} (RED ${summary.redScore} - BLUE ${summary.blueScore})`
            );
            io.to(summary.matchId).emit("matchCompleted", summary);
            io.in(summary.matchId).socketsLeave(summary.matchId);
            roomManager.handleMatchEnded(summary.matchId);
            void matchPersistence.finalizeMatch(archive);
        },
        onMatchAbandoned: (summary, reason, archive) => {
            console.log(
                `Match abandoned: ${summary.matchId} (${reason})`
            );
            const payload: MatchAbandonedPayload = {
                ...summary,
                reason,
            };
            io.to(summary.matchId).emit("matchAbandoned", payload);
            io.in(summary.matchId).socketsLeave(summary.matchId);
            roomManager.handleMatchEnded(summary.matchId);
            if (reason !== "Match initialization failed") {
                void matchPersistence.finalizeMatch(archive);
            }
        },
    },
});

const serverPerfMonitor = new ServerPerfMonitor({
    getMatchesTelemetry: () => matchManager.getAllMatchTimingTelemetry(),
});
if (PERF_MONITOR_ENABLED) {
    serverPerfMonitor.start();
}

function safeAck<T>(ack: unknown, response: T): void {
    if (typeof ack === "function") {
        (ack as (res: T) => void)(response);
    }
}

io.on("connection", async (socket) => {
    const authenticatedPlayer = socket.data.player;

    if (!authenticatedPlayer) {
        socket.disconnect(true);
        return;
    }

    const playerId = authenticatedPlayer.playerId;

    console.log("Client connected:", {
        socketId: socket.id,
        playerId,
        username: authenticatedPlayer.username,
    });

    const previousSocketId = activeSocketsByPlayerId.get(playerId);
    activeSocketsByPlayerId.set(playerId, socket.id);

    if (previousSocketId && previousSocketId !== socket.id) {
        io.sockets.sockets.get(previousSocketId)?.disconnect(true);
    }

    socket.on("room:create", async (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        if (typeof payload !== "object" || payload === null) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Invalid room payload" });
            return;
        }

        const data = payload as Record<string, unknown>;

        try {
            const room = roomManager.createRoom(authenticatedPlayer, {
                roomName: typeof data.roomName === "string" ? data.roomName : "",
                password: typeof data.password === "string" ? data.password : "",
                maxPlayers:
                    typeof data.maxPlayers === "number" ? data.maxPlayers : Number(data.maxPlayers),
            });

            await socket.join(roomChannel(room.roomId));

            if (!socket.connected || activeSocketsByPlayerId.get(playerId) !== socket.id) {
                return;
            }

            console.log(
                `Room created: "${room.name}" (${room.roomId}) by ${authenticatedPlayer.username}`
            );

            safeAck<RoomActionAck>(ack, { ok: true, room });
        } catch (error) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error ? error.message : "Unable to create room",
            });
        }
    });

    socket.on("room:join", async (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        if (typeof payload !== "object" || payload === null) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Invalid join payload" });
            return;
        }

        const data = payload as Record<string, unknown>;

        try {
            const room = roomManager.joinRoom(authenticatedPlayer, {
                roomName: typeof data.roomName === "string" ? data.roomName : "",
                password: typeof data.password === "string" ? data.password : "",
            });

            await socket.join(roomChannel(room.roomId));

            if (!socket.connected || activeSocketsByPlayerId.get(playerId) !== socket.id) {
                return;
            }

            console.log(
                `Player ${authenticatedPlayer.username} joined room "${room.name}" (${room.roomId})`
            );

            safeAck<RoomActionAck>(ack, { ok: true, room });
        } catch (error) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error ? error.message : "Unable to join room",
            });
        }
    });

    socket.on("room:leave", async (ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<SimpleActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        const currentRoom = roomManager.getPlayerRoom(playerId);
        const activeMatchId = matchManager.getPlayerMatchId(playerId);

        // Leave Socket.IO rooms BEFORE broadcasting departure updates so only
        // remaining participants receive the updated room/match state.
        if (currentRoom) {
            await socket.leave(roomChannel(currentRoom.roomId));
        }

        if (activeMatchId) {
            await socket.leave(activeMatchId);
        }

        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<SimpleActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        if (currentRoom) {
            roomManager.leaveRoom(playerId);
        }

        if (activeMatchId) {
            matchManager.removePlayer(playerId);
        }

        safeAck<SimpleActionAck>(ack, { ok: true });
    });

    socket.on("room:ready", (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        const isReady =
            typeof payload === "object" && payload !== null && "isReady" in payload
                ? (payload as { isReady: unknown }).isReady === true
                : false;

        try {
            const room = roomManager.setReady(playerId, isReady);
            safeAck<RoomActionAck>(ack, { ok: true, room });
        } catch (error) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to update ready status",
            });
        }
    });

    socket.on("room:switchTeam", (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        const team =
            typeof payload === "object" && payload !== null && "team" in payload
                ? (payload as { team: unknown }).team
                : null;

        if (team !== "RED" && team !== "BLUE") {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Invalid team" });
            return;
        }

        try {
            const room = roomManager.switchTeam(playerId, team);
            safeAck<RoomActionAck>(ack, { ok: true, room });
        } catch (error) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to switch team",
            });
        }
    });

    socket.on("room:updateSettings", (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        const settingsInput =
            typeof payload === "object" && payload !== null
                ? (payload as { durationSeconds?: unknown; goalLimit?: unknown })
                : {};

        try {
            const room = roomManager.updateSettings(playerId, settingsInput);
            safeAck<RoomActionAck>(ack, { ok: true, room });
        } catch (error) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to update match settings",
            });
        }
    });

    socket.on("room:startMatch", async (ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            safeAck<SimpleActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        let createdMatchId: string | null = null;

        try {
            const prepared = roomManager.prepareMatchStart(playerId);
            const createdMatch = matchManager.createMatch(prepared.settings);
            createdMatchId = createdMatch.matchId;

            for (const participant of prepared.participants) {
                matchManager.addPlayer(
                    createdMatch.matchId,
                    participant,
                    participant.team
                );
            }

            const updatedRoom = roomManager.markMatchStarted(
                prepared.roomId,
                createdMatch.matchId
            );

            // Ensure every connected room participant joins the Socket.IO match room
            // before broadcasting room:matchStarting and matchStarted.
            for (const participant of prepared.participants) {
                const memberSocketId = activeSocketsByPlayerId.get(
                    participant.playerId
                );
                if (!memberSocketId) continue;

                const memberSocket = io.sockets.sockets.get(memberSocketId);
                if (!memberSocket) continue;

                await memberSocket.join(createdMatch.matchId);

                const matchSummary = matchManager.getMatchSummary(
                    createdMatch.matchId
                );
                if (matchSummary) {
                    const joinedPayload: MatchJoinedPayload = {
                        matchId: createdMatch.matchId,
                        status: matchSummary.status,
                        team: participant.team,
                        players: matchSummary.players,
                    };
                    memberSocket.emit("matchJoined", joinedPayload);
                }
            }

            const startingPayload: RoomMatchStartingPayload = {
                room: updatedRoom,
                matchId: createdMatch.matchId,
            };
            io.to(roomChannel(prepared.roomId)).emit(
                "room:matchStarting",
                startingPayload
            );

            matchManager.startMatch(createdMatch.matchId);
            safeAck<SimpleActionAck>(ack, { ok: true });
        } catch (error) {
            if (createdMatchId) {
                matchManager.abandonMatch(
                    createdMatchId,
                    "Match initialization failed"
                );
                matchManager.releaseFinishedMatch(createdMatchId);
            }

            safeAck<SimpleActionAck>(ack, {
                ok: false,
                error:
                    error instanceof Error
                        ? error.message
                        : "Unable to start match",
            });
        }
    });

    socket.on("net:ping", (payload: unknown, ack?: unknown) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            return;
        }
        if (typeof payload !== "object" || payload === null) {
            return;
        }
        const clientSentAtMs = (payload as { clientSentAtMs?: unknown })
            .clientSentAtMs;
        if (
            typeof clientSentAtMs !== "number" ||
            !Number.isFinite(clientSentAtMs)
        ) {
            return;
        }
        safeAck<NetPongPayload>(ack, { clientSentAtMs });
    });

    socket.on("message", (message: ClientMessage) => {
        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            return;
        }

        if (
            typeof message !== "object" ||
            message === null ||
            message.type !== "input"
        ) {
            return;
        }

        const seq =
            typeof message.seq === "number" ? message.seq : undefined;

        matchManager.updatePlayerInput(
            playerId,
            {
                up: message.up === true,
                down: message.down === true,
                left: message.left === true,
                right: message.right === true,
                kick: message.kick === true,
            },
            seq
        );
    });

    socket.on("disconnect", (reason) => {
        console.log(`Socket disconnected: ${socket.id} (playerId: ${playerId})`);
        console.log(`Reason: ${reason}`);

        if (activeSocketsByPlayerId.get(playerId) !== socket.id) {
            return;
        }

        activeSocketsByPlayerId.delete(playerId);
        roomManager.handlePlayerDisconnect(playerId);
        matchManager.removePlayer(playerId);
    });

    // Always greet the authenticated client with their stable database player ID.
    socket.emit("message", {
        type: "welcome",
        playerId,
    });

    // Restore room / active match membership if reconnecting within the grace window.
    const restoredRoom = roomManager.handlePlayerReconnect(authenticatedPlayer);
    if (restoredRoom) {
        await socket.join(roomChannel(restoredRoom.roomId));

        if (!socket.connected || activeSocketsByPlayerId.get(playerId) !== socket.id) {
            return;
        }

        socket.emit("room:state", restoredRoom);

        if (restoredRoom.status === "IN_MATCH" && restoredRoom.matchId) {
            try {
                const { match, participant } = matchManager.addPlayer(
                    restoredRoom.matchId,
                    authenticatedPlayer
                );

                await socket.join(match.matchId);

                if (!socket.connected || activeSocketsByPlayerId.get(playerId) !== socket.id) {
                    return;
                }

                const joinedPayload: MatchJoinedPayload = {
                    matchId: match.matchId,
                    status: match.status,
                    team: participant.team,
                    players: match.players,
                };
                socket.emit("matchJoined", joinedPayload);

                const startingPayload: RoomMatchStartingPayload = {
                    room: restoredRoom,
                    matchId: match.matchId,
                };
                socket.emit("room:matchStarting", startingPayload);

                const currentSnapshot = matchManager.getCurrentSnapshot(
                    match.matchId
                );
                if (currentSnapshot) {
                    socket.emit("message", {
                        type: "state",
                        snapshot: currentSnapshot,
                    });
                }
            } catch (error) {
                console.error(
                    "Failed to reattach player to active match:",
                    error instanceof Error ? error.message : String(error)
                );
            }
        }
    }
});

let shuttingDown = false;

function handleShutdown(signal: string): void {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`Received ${signal}; shutting down server cleanly...`);
    serverPerfMonitor.stop();
    matchPersistence.stopBackgroundRetry();
    matchManager.shutdown();
    roomManager.shutdown();

    io.close(() => {
        httpServer.close(() => {
            void pool.end().finally(() => {
                process.exit(0);
            });
        });
    });
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));