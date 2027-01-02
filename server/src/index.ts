import "dotenv/config";
import { timingSafeEqual } from "node:crypto";
import { Server } from "socket.io";
import { eq } from "drizzle-orm";
import type {
    MatchAbandonedPayload,
    MatchJoinedPayload,
    NetPongPayload,
    RoomActionAck,
    RoomMatchStartingPayload,
    SimpleActionAck,
} from "../../shared/protocol.ts";
import { createServer, type IncomingMessage } from "node:http";
import {
    ALLOWED_ORIGIN,
    handleCors,
    logSafeApiError,
    isAllowedSocketOrigin,
    parseRequestUrl,
    sendJson,
} from "./api/http.ts";
import { createMatchesRequestHandler } from "./api/matches.ts";
import { handleProfileRequest } from "./api/profile.ts";
import {
    assertAuthConfiguration,
    AuthServiceUnavailableError,
    handleAuthRequest,
    validateSession,
} from "./auth/betterAuth.ts";
import { checkEmailDelivery } from "./auth/emailService.ts";
import { db, pool } from "./db/client.ts";
import { DrizzleMatchReadStore } from "./db/matchReadRepository.ts";
import { players as playersTable } from "./db/schema.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./match/MatchManager.ts";
import { registerMatchSocketHandlers } from "./match/matchSocketHandlers.ts";
import { DrizzleMatchPersistenceStore } from "./db/matchRepository.ts";
import { MatchPersistenceService } from "./match/MatchPersistenceService.ts";
import { createMessageLimiter } from "./net/attemptLimiter.ts";
import {
    isTransientNetworkOrDnsError,
    withTransientDbRetry,
} from "./net/dnsResilience.ts";
import { ServerPerfMonitor } from "./metrics/ServerPerfMonitor.ts";
import { RoomManager } from "./room/RoomManager.ts";
import {
    roomChannel,
    RoomSocketCoordinator,
    safeAck,
} from "./room/RoomSocketCoordinator.ts";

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
    try {
        const url = parseRequestUrl(req.url);
        if (!url) {
            sendJson(res, 400, { error: "Bad request" });
            return;
        }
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
    } catch (error) {
        console.error(
            "Unhandled HTTP request error:",
            error instanceof Error ? error.message : String(error)
        );
        if (!res.headersSent) {
            sendJson(res, 500, { error: "Internal server error" });
        } else if (!res.writableEnded) {
            res.end();
        }
    }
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
    },
    // CORS does not apply to WebSocket upgrades, so check the origin here too.
    allowRequest: (req, callback) => {
        callback(null, isAllowedSocketOrigin(req.headers.origin));
    },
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
    if (shuttingDown) {
        next(new Error("Server is restarting"));
        return;
    }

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
void checkEmailDelivery();

const TICK_RATE = 60;
const BROADCAST_RATE_HZ = 30;
const BROADCAST_INTERVAL_MS = 1000 / BROADCAST_RATE_HZ;
const BROADCAST_EVERY_N_TICKS = TICK_RATE / BROADCAST_RATE_HZ;

const STALE_MATCH_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const SHUTDOWN_SAVE_TIMEOUT_MS = 5_000;
const SHUTDOWN_FORCE_EXIT_TIMEOUT_MS = 3_000;

let shuttingDown = false;

const roomManager = new RoomManager({
    hooks: {
        onRoomUpdated: (room) => {
            io.to(roomChannel(room.roomId)).emit("room:state", room);
        },
        onRoomDeleted: (roomId, matchId) => {
            console.log(`Room deleted: ${roomId}`);
            if (matchId) {
                // Nobody is left who could come back to the match.
                matchManager.abandonMatch(matchId, "All players disconnected");
            }
            io.in(roomChannel(roomId)).socketsLeave(roomChannel(roomId));
        },
        onPlayerGraceExpired: (expiredPlayerId, matchId) => {
            matchManager.markPlayerPermanentlyDeparted(
                expiredPlayerId,
                matchId
            );
        },
    },
});

const roomSocketCoordinator = new RoomSocketCoordinator(roomManager);

const matchStore = new DrizzleMatchPersistenceStore();
const matchPersistence = new MatchPersistenceService({
    store: matchStore,
    onArchivePersisted: (matchId) => {
        matchManager.releaseFinishedMatch(matchId);
    },
});
matchPersistence.startBackgroundRetry();

async function closeStaleMatches(): Promise<void> {
    try {
        const count = await withTransientDbRetry(() => matchStore.abandonStaleMatches());
        if (count > 0) {
            console.log(`Closed ${count} match(es) left unfinished by an earlier stop`);
        }
    } catch (error) {
        logSafeApiError("Unfinished matches could not be closed:", error);
    }
}
void closeStaleMatches();
// Again later, for matches that were too recent to close at startup.
const staleMatchTimer = setInterval(
    () => void closeStaleMatches(),
    STALE_MATCH_CHECK_INTERVAL_MS
);
staleMatchTimer.unref();

const matchManager = new MatchManager({
    tickRate: TICK_RATE,
    broadcastIntervalMs: BROADCAST_INTERVAL_MS,
    broadcastEveryNTicks: BROADCAST_EVERY_N_TICKS,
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
                displayName: participant.displayName,
                isBot: participant.isBot === true,
            });
            if (!participant.isBot && summary.status === "PLAYING") {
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
            if (!participant.isBot && summary.status === "PLAYING") {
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

    // Drop messages from a client that floods the server, answering any ACK so
    // legitimate emitWithAck callers fail fast instead of hanging until timeout.
    const allowMessage = createMessageLimiter();
    socket.use((event, next) => {
        if (allowMessage()) {
            next();
            return;
        }
        const maybeAck = event.length > 1 ? event[event.length - 1] : undefined;
        safeAck<SimpleActionAck>(maybeAck, {
            ok: false,
            error: "Too many requests. Please slow down.",
        });
    });

    // Register socket listeners synchronously before handleConnection() yields
    // on any async adapter join so disconnects/events during reconnect are never missed.
    socket.on("room:create", async (payload: unknown, ack?: unknown) => {
        if (shuttingDown) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Server is restarting",
            });
            return;
        }
        await roomSocketCoordinator.handleCreateRoom(
            socket,
            authenticatedPlayer,
            payload,
            ack
        );
    });

    socket.on("room:join", async (payload: unknown, ack?: unknown) => {
        if (shuttingDown) {
            safeAck<RoomActionAck>(ack, {
                ok: false,
                error: "Server is restarting",
            });
            return;
        }
        await roomSocketCoordinator.handleJoinRoom(
            socket,
            authenticatedPlayer,
            payload,
            ack
        );
    });

    socket.on("room:leave", async (ack?: unknown) => {
        await roomSocketCoordinator.handleLeaveRoom(
            socket,
            authenticatedPlayer,
            ack,
            {
                getActiveMatchId: (id) => matchManager.getPlayerMatchId(id),
                onLeaveMatch: (id, _matchId, { keepMatchOpen }) => {
                    matchManager.removePlayer(id, {
                        keepMatchOpen,
                        voluntary: true,
                    });
                },
            }
        );
    });

    socket.on("room:ready", (payload: unknown, ack?: unknown) => {
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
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
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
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
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
            safeAck<RoomActionAck>(ack, { ok: false, error: "Stale connection" });
            return;
        }

        const settingsInput =
            typeof payload === "object" && payload !== null
                ? (payload as {
                      durationSeconds?: unknown;
                      goalLimit?: unknown;
                      fillWithBots?: unknown;
                      fieldId?: unknown;
                  })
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
        if (shuttingDown) {
            safeAck<SimpleActionAck>(ack, {
                ok: false,
                error: "Server is restarting",
            });
            return;
        }
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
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

            if (prepared.settings.fillWithBots) {
                matchManager.fillRemainingSlotsWithBots(
                    createdMatch.matchId,
                    prepared.maxPlayers
                );
            }

            const updatedRoom = roomManager.markMatchStarted(
                prepared.roomId,
                createdMatch.matchId
            );

            // Ensure every connected room participant joins the Socket.IO match room
            // before broadcasting room:matchStarting and matchStarted.
            for (const participant of prepared.participants) {
                const memberSocket = roomSocketCoordinator.getActiveSocket(
                    participant.playerId
                );
                if (!memberSocket || !memberSocket.connected) continue;

                await memberSocket.join(createdMatch.matchId);

                if (
                    !roomSocketCoordinator.isActiveSocket(
                        memberSocket,
                        participant.playerId
                    )
                ) {
                    await roomSocketCoordinator.safeLeaveChannel(
                        memberSocket,
                        createdMatch.matchId
                    );
                    continue;
                }

                const matchSummary = matchManager.getMatchSummary(
                    createdMatch.matchId
                );
                if (matchSummary) {
                    const controlState = matchManager.getHumanControlState(
                        participant.playerId
                    );
                    const joinedPayload: MatchJoinedPayload = {
                        matchId: createdMatch.matchId,
                        status: matchSummary.status,
                        team: participant.team,
                        fieldId: matchSummary.settings.fieldId,
                        players: matchSummary.players,
                        controlledEntityId:
                            controlState?.controlledEntityId ??
                            participant.playerId,
                        controlEpoch: controlState?.controlEpoch ?? 0,
                    };
                    memberSocket.emit("matchJoined", joinedPayload);
                }
            }

            const startingPayload: RoomMatchStartingPayload = {
                room: updatedRoom,
                matchId: createdMatch.matchId,
                fieldId: createdMatch.settings.fieldId,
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
        if (!roomSocketCoordinator.isActiveSocket(socket, playerId)) {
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

    registerMatchSocketHandlers(socket, {
        playerId,
        roomSocketCoordinator,
        matchManager,
    });

    socket.on("disconnect", (reason) => {
        console.log(`Socket disconnected: ${socket.id} (playerId: ${playerId})`);
        console.log(`Reason: ${reason}`);

        roomSocketCoordinator.handleDisconnect(socket, playerId, (id) => {
            // The room holds this player's place for a while, so the match waits too.
            const matchId = matchManager.getPlayerMatchId(id);
            matchManager.removePlayer(id, {
                keepMatchOpen:
                    matchId !== null && roomManager.hasRoomForMatch(matchId),
            });
        });
    });

    const restored = await roomSocketCoordinator.handleConnection(
        socket,
        authenticatedPlayer
    );
    if (restored) {
        const { room: restoredRoom, ownership } = restored;

        if (restoredRoom.status === "IN_MATCH" && restoredRoom.matchId) {
            try {
                const { match, participant } = matchManager.addPlayer(
                    restoredRoom.matchId,
                    authenticatedPlayer
                );

                await socket.join(match.matchId);

                if (!roomSocketCoordinator.isCurrentOwner(socket, ownership)) {
                    await roomSocketCoordinator.safeLeaveChannel(
                        socket,
                        match.matchId
                    );
                    return;
                }

                const controlState = matchManager.getHumanControlState(playerId);
                const joinedPayload: MatchJoinedPayload = {
                    matchId: match.matchId,
                    status: match.status,
                    team: participant.team,
                    fieldId: match.settings.fieldId,
                    players: match.players,
                    controlledEntityId:
                        controlState?.controlledEntityId ?? playerId,
                    controlEpoch: controlState?.controlEpoch ?? 0,
                };
                socket.emit("matchJoined", joinedPayload);

                const startingPayload: RoomMatchStartingPayload = {
                    room: restoredRoom,
                    matchId: match.matchId,
                    fieldId: match.settings.fieldId,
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

async function handleShutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`Received ${signal}; shutting down server cleanly...`);
    clearInterval(staleMatchTimer);
    serverPerfMonitor.stop();
    matchPersistence.stopBackgroundRetry();
    matchManager.abandonAllMatches("Server restarted");
    if (!(await matchPersistence.waitForWrites(SHUTDOWN_SAVE_TIMEOUT_MS))) {
        console.error("Stopped before every match was saved");
    }
    matchManager.shutdown();
    roomManager.shutdown();

    const forceExitTimer = setTimeout(() => {
        void pool.end().finally(() => {
            process.exit(0);
        });
    }, SHUTDOWN_FORCE_EXIT_TIMEOUT_MS);
    forceExitTimer.unref();

    io.close(() => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => {
            clearTimeout(forceExitTimer);
            void pool.end().finally(() => {
                process.exit(0);
            });
        });
    });
}

process.on("SIGINT", () => void handleShutdown("SIGINT"));
process.on("SIGTERM", () => void handleShutdown("SIGTERM"));