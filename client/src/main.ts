import "@fontsource/chakra-petch/400.css";
import "@fontsource/chakra-petch/500.css";
import "@fontsource/chakra-petch/700.css";
import "@fontsource/orbitron/400.css";
import "./style.css";
import { pickFirstValidFieldId } from "./network/clientFieldContext";
import type { FieldId } from "../../shared/protocol.ts";
import { GameClient } from "./GameClient";
import { runEveryFrame } from "./frameLoop";
import { auth } from "./auth/auth";
import {
    AuthUI,
    type AuthMode,
    type AuthMountOptions,
    type AuthenticatedUser,
} from "./auth/AuthUI";
import {
    buildAuthenticatedUser,
    ProfileSetupUI,
    type ProfileSetupContext,
} from "./auth/ProfileSetupUI";
import { getMyProfile, ProfileApiError } from "./api/profile";
import { DashboardUI } from "./dashboard/DashboardUI";
import { RoomLobbyUI } from "./lobby/RoomLobbyUI";
import { MatchDetailUI } from "./matches/MatchDetailUI";
import { showGoal } from "./matches/goalMessage";
import { watchMatchConnection } from "./matches/matchConnection";
import { showMatchEnd } from "./matches/matchEnd";
import {
    loadMatchResult,
    MatchResultsUI,
    type MatchResultsFallback,
} from "./matches/MatchResultsUI";
import { DRAW_SECONDS, WIN_SECONDS } from "./render/match/crowdSettings";
import { SocketClient } from "./network/SocketClient";
import type { HistoryPlace } from "./matches/MatchHistoryPanel";
import { describeRoomError } from "./rooms/roomErrors";
import { playerLabel, TEAM_NAMES, type RoomSessionState } from "./rooms/roomTypes";
import { background } from "./scene/background";
import { PerfHud } from "./ui/PerfHud";
import { watchKeyboard } from "./ui/focus";
import { frame } from "./ui/page";

const appContainer = document.getElementById("app") ?? document.body;
const socketClient = new SocketClient();

let gameStarted = false;

/** Closes the screen that is showing. Replies can arrive late, so every new screen calls this first. */
let closeScreen = (): void => {};

function formatMatchClock(remainingSeconds: number): string {
    const clamped = Math.max(0, Math.ceil(remainingSeconds));
    const minutes = Math.floor(clamped / 60);
    const seconds = clamped % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function startGame(
    user: AuthenticatedUser,
    room: RoomSessionState,
    matchId: string,
    explicitFieldId?: FieldId
): void {
    if (gameStarted) return;
    closeScreen();
    gameStarted = true;
    background.hide();

    appContainer.innerHTML = "";

    // Full-viewport container mounted inside #app so the match canvas fills the
    // visible screen without being pushed below #app's 100vh block.
    const gameViewport = document.createElement("div");
    gameViewport.className = "tbg-game-viewport";
    appContainer.appendChild(gameViewport);

    const perfHud = new PerfHud(gameViewport);

    let tornDown = false;
    let isLeaving = false;
    let gameClient: GameClient | null = null;
    let stopFrames: (() => void) | null = null;
    /** Between the end of the match and the results. */
    let stopEnding: (() => void) | null = null;
    let ballHigh = false;
    let stopGoal: (() => void) | null = null;
    let stopWatching: (() => void) | null = null;
    let stopSupersededWatch: (() => void) | null = null;

    // Plain text over the crowd, above the pitch: the room, the score and clock, and the ways out.
    const topBar = document.createElement("div");
    topBar.className = "tbg-game-topbar";

    const roomLabel = document.createElement("div");
    roomLabel.className = "tbg-hud-room";
    roomLabel.textContent = roomLabel.title = room.name;

    const scoreboard = document.createElement("div");
    scoreboard.className = "tbg-live-scoreboard";
    scoreboard.setAttribute("aria-live", "polite");
    scoreboard.innerHTML = `
        <div class="tbg-live-team tbg-live-team--red">
            <span>${TEAM_NAMES.RED}</span>
            <strong class="tbg-live-score" id="tbg-live-red-score">0</strong>
        </div>
        <div class="tbg-live-clock-wrap" aria-live="off">
            <span class="tbg-live-clock" id="tbg-live-clock">${formatMatchClock(room.settings.durationSeconds)}</span>
            <span class="tbg-live-limit" id="tbg-live-limit">First to ${room.settings.goalLimit}</span>
        </div>
        <div class="tbg-live-team tbg-live-team--blue">
            <strong class="tbg-live-score" id="tbg-live-blue-score">0</strong>
            <span>${TEAM_NAMES.BLUE}</span>
        </div>
    `;

    const redScoreEl = scoreboard.querySelector<HTMLElement>("#tbg-live-red-score");
    const blueScoreEl = scoreboard.querySelector<HTMLElement>("#tbg-live-blue-score");
    const clockEl = scoreboard.querySelector<HTMLElement>("#tbg-live-clock");
    const limitEl = scoreboard.querySelector<HTMLElement>("#tbg-live-limit");

    let lastRenderedRed = 0;
    let lastRenderedBlue = 0;
    let lastRenderedClock = formatMatchClock(room.settings.durationSeconds);
    let lastRenderedLimit = room.settings.goalLimit;

    const hud = document.createElement("div");
    hud.className = "tbg-game-hud";
    const myRoomPlayer = room.players.find(
        (p) => p.playerId === user.playerId
    );
    const teamCapacity = room.maxPlayers / 2;
    const myTeamHumanCount = myRoomPlayer
        ? room.players.filter((p) => p.team === myRoomPlayer.team).length
        : teamCapacity;
    const showBotSwitchHint =
        room.settings.fillWithBots === true &&
        myRoomPlayer !== undefined &&
        myTeamHumanCount < teamCapacity;
    hud.innerHTML = `
        <span class="tbg-hud-control" id="tbg-game-control-label" ${showBotSwitchHint ? "" : "hidden"}>${showBotSwitchHint ? "You · [Q / Shift] Switch" : ""}</span>
        <button type="button" id="tbg-game-leave-btn">Leave match</button>
        <button type="button" id="tbg-signout-btn">Sign out</button>
        <span class="tbg-hud-error" id="tbg-game-hud-error" role="alert" hidden></span>
    `;

    topBar.append(roomLabel, scoreboard, hud);
    document.body.appendChild(topBar);

    const controlLabelEl = hud.querySelector<HTMLElement>("#tbg-game-control-label");
    const hudErrorEl = hud.querySelector<HTMLElement>("#tbg-game-hud-error");
    const leaveBtn = hud.querySelector<HTMLButtonElement>("#tbg-game-leave-btn");
    const signOutBtn = hud.querySelector<HTMLButtonElement>("#tbg-signout-btn");
    let hudNoticeTimer: number | null = null;

    const showHudError = (message: string, autoHideMs?: number) => {
        if (!hudErrorEl) return;
        if (hudNoticeTimer !== null) {
            window.clearTimeout(hudNoticeTimer);
            hudNoticeTimer = null;
        }
        hudErrorEl.textContent = message;
        hudErrorEl.hidden = false;
        if (autoHideMs !== undefined) {
            hudNoticeTimer = window.setTimeout(() => {
                hudNoticeTimer = null;
                if (!tornDown && hudErrorEl) {
                    hudErrorEl.hidden = true;
                }
            }, autoHideMs);
        }
    };

    const teardownGame = () => {
        if (tornDown) return;
        tornDown = true;
        if (hudNoticeTimer !== null) {
            window.clearTimeout(hudNoticeTimer);
            hudNoticeTimer = null;
        }
        stopEnding?.();
        stopGoal?.();
        stopWatching?.();
        stopSupersededWatch?.();

        stopFrames?.();

        if (gameClient) {
            gameClient.destroy();
            gameClient = null;
        }

        perfHud.destroy();
        topBar.remove();
        gameViewport.remove();
        gameStarted = false;
    };
    closeScreen = teardownGame;

    // Stop rendering on a tab that has been permanently superseded by another tab
    // for the same account so it does not keep burning CPU/GPU behind the notice.
    stopSupersededWatch = socketClient.onDisconnect((reason) => {
        if (reason === "io server disconnect") {
            stopFrames?.();
            stopFrames = null;
        }
    });

    stopWatching = watchMatchConnection(gameViewport, {
        socketClient,
        matchId,
        onEnded: () => {
            if (isLeaving) return;
            // The saved result has the authoritative outcome and score; mark status
            // uncertain so an offline abandonment isn't mislabeled if DB loading lags.
            const last = {
                matchId,
                status: "COMPLETED" as const,
                uncertainStatus: true,
                redScore: lastRenderedRed,
                blueScore: lastRenderedBlue,
                players: room.players,
            };
            teardownGame();
            showMatchResults(user, last);
        },
        onNewMatch: (nextRoom, nextMatchId) => {
            if (isLeaving) return;
            teardownGame();
            startGame(
                user,
                nextRoom,
                nextMatchId,
                nextRoom.settings?.fieldId
            );
        },
        onMenu: () => {
            if (isLeaving) return;
            teardownGame();
            showDashboard(user, undefined, socketClient.leaveRoom().catch(() => {}));
        },
    });

    leaveBtn?.addEventListener("click", async () => {
        if (isLeaving || tornDown) return;
        isLeaving = true;
        leaveBtn.disabled = true;
        leaveBtn.textContent = "Leaving...";
        if (hudErrorEl) {
            hudErrorEl.hidden = true;
            hudErrorEl.textContent = "";
        }

        try {
            await socketClient.leaveRoom();
            teardownGame();
            showDashboard(user);
        } catch (err) {
            if (stopEnding) {
                // The match is already over and saved, so there is nothing left to leave.
                teardownGame();
                showDashboard(user);
                return;
            }
            isLeaving = false;
            leaveBtn.disabled = false;
            leaveBtn.textContent = "Leave match";
            showHudError(
                describeRoomError(err, {}, "You couldn’t leave the match. Please try again.")
            );
        }
    });

    signOutBtn?.addEventListener("click", async () => {
        if (isLeaving || tornDown) return;
        isLeaving = true;
        signOutBtn.disabled = true;
        signOutBtn.textContent = "Signing out...";
        if (leaveBtn) {
            leaveBtn.disabled = true;
        }

        try {
            await socketClient.leaveRoom(3_000).catch(() => {});
            teardownGame();
            socketClient.disconnect();
            await auth.signOut();
        } finally {
            teardownGame();
            showAuthScreen();
        }
    });

    const explicitCandidateFieldId = pickFirstValidFieldId([
        explicitFieldId,
        room.settings?.fieldId,
    ]);
    gameClient = new GameClient(
        gameViewport,
        socketClient,
        matchId,
        {
        onControlChanged: (info) => {
            if (tornDown || !controlLabelEl) return;
            if (!showBotSwitchHint && !info.isBotEntity) {
                controlLabelEl.hidden = true;
                return;
            }
            const who = info.isBotEntity
                ? playerLabel({ displayName: info.controlledDisplayName, isBot: true })
                : "You";
            controlLabelEl.textContent = `${who} · [Q / Shift] Switch`;
            controlLabelEl.hidden = false;
            if (hudErrorEl) {
                hudErrorEl.hidden = true;
            }
        },
        onSwitchRejected: (info) => {
            if (tornDown) return;
            if (info.code === "SWITCH_COOLDOWN" || info.code === "SWITCH_IN_PROGRESS") {
                return;
            }
            showHudError(info.error, 2_000);
        },
        onDrawingFailed: () => {
            if (tornDown) return;
            // Longer than the wait before it tries again, so it stays until that works.
            showHudError("The match can't be drawn. Trying again...", 5_000);
        },
        onSnapshot: (snapshot) => {
            if (tornDown) return;
            ballHigh =
                snapshot.ball.y <
                (gameClient?.fieldVisual.pitch.centerY ?? 0);

            if (snapshot.score.left !== lastRenderedRed) {
                lastRenderedRed = snapshot.score.left;
                if (redScoreEl) {
                    redScoreEl.textContent = String(lastRenderedRed);
                }
            }

            if (snapshot.score.right !== lastRenderedBlue) {
                lastRenderedBlue = snapshot.score.right;
                if (blueScoreEl) {
                    blueScoreEl.textContent = String(lastRenderedBlue);
                }
            }

            const nextClock = formatMatchClock(snapshot.remainingSeconds);
            if (nextClock !== lastRenderedClock) {
                lastRenderedClock = nextClock;
                if (clockEl) {
                    clockEl.textContent = nextClock;
                    clockEl.classList.toggle(
                        "tbg-live-clock--urgent",
                        snapshot.remainingSeconds <= 30 &&
                            snapshot.remainingSeconds > 0
                    );
                }
            }

            if (snapshot.goalLimit !== lastRenderedLimit) {
                lastRenderedLimit = snapshot.goalLimit;
                if (limitEl) {
                    limitEl.textContent = `First to ${lastRenderedLimit}`;
                }
            }
        },
        onGoal: (team) => {
            stopGoal?.();
            stopGoal = showGoal(gameViewport, team);
        },
        onMatchEnded: (info) => {
            if (tornDown) return;
            stopGoal?.();
            // From here on nothing needs the connection.
            stopWatching?.();
            const openResults = (result?: ReturnType<typeof loadMatchResult>) => {
                teardownGame();
                showMatchResults(user, { ...info, players: room.players }, result);
            };
            if (info.status !== "COMPLETED") {
                openResults();
                return;
            }
            // The result loads while the crowd celebrates.
            const result = loadMatchResult(info.matchId);
            const { redScore, blueScore } = info;
            const winner = redScore === blueScore ? null : redScore > blueScore ? "RED" : "BLUE";
            const stopWords = showMatchEnd(gameViewport, {
                winner,
                ballHigh,
                seconds: winner ? WIN_SECONDS : DRAW_SECONDS,
                onDone: () => {
                    if (!isLeaving) openResults(result);
                },
            });
            const stopListening = socketClient.onMatchStarting((next) => {
                if (next.matchId === info.matchId || isLeaving) return;
                teardownGame();
                startGame(
                    user,
                    next.room,
                    next.matchId,
                    pickFirstValidFieldId([
                        next.fieldId,
                        next.room.settings?.fieldId,
                    ])
                );
            });
            stopEnding = () => {
                stopWords();
                stopListening();
            };
            gameClient?.celebrate(winner, Math.max(redScore, blueScore) >= lastRenderedLimit);
        },
    }, explicitCandidateFieldId);

    stopFrames = runEveryFrame((dt) => {
        if (!gameClient) return;
        gameClient.update(dt);
        perfHud.update((nowMs) => gameClient!.getHudPerfMetrics(nowMs));
    });
}

function showAuthScreen(
    optionsOrError?: string | AuthMountOptions,
    mode: AuthMode = "signin"
): void {
    closeScreen();
    socketClient.disconnect();
    appContainer.innerHTML = "";

    const authUI = new AuthUI(appContainer, {
        onSuccess: (user) => {
            authUI.destroy();
            showDashboard(user);
        },
        onProfileSetupRequired: (context) => {
            authUI.destroy();
            showProfileSetup(context);
        },
    });

    closeScreen = () => authUI.destroy();
    authUI.mount(mode, optionsOrError);
}

function showProfileSetup(context: ProfileSetupContext): void {
    closeScreen();
    socketClient.disconnect();
    appContainer.innerHTML = "";

    const profileSetupUI = new ProfileSetupUI(appContainer, context, {
        onSuccess: (user) => {
            profileSetupUI.destroy();
            showDashboard(user);
        },
        onAuthExpired: (message) => {
            profileSetupUI.destroy();
            showAuthScreen(message);
        },
        onSignOut: () => {
            profileSetupUI.destroy();
            showAuthScreen();
        },
    });

    closeScreen = () => profileSetupUI.destroy();
    profileSetupUI.mount();
}

/**
 * The main menu, or match history when the player is coming back from a match's details.
 * `leaving` is a room that the player is still leaving, which must not open again meanwhile.
 */
function showDashboard(
    user: AuthenticatedUser,
    history?: HistoryPlace,
    leaving?: Promise<void>
): void {
    closeScreen();
    appContainer.innerHTML = "";

    // Establish the persistent authenticated Socket.IO connection upon entering Dashboard.
    socketClient.connect();

    let unsubRestoredRoom: (() => void) | null = null;
    let unsubRestoredMatch: (() => void) | null = null;
    let closed = false;

    const cleanupDashboardListeners = () => {
        closed = true;
        if (unsubRestoredRoom) {
            unsubRestoredRoom();
            unsubRestoredRoom = null;
        }
        if (unsubRestoredMatch) {
            unsubRestoredMatch();
            unsubRestoredMatch = null;
        }
    };

    const dashboardUI = new DashboardUI(appContainer, user, {
        onCreateRoom: async (input) => {
            if (leaving) await leaving;
            const roomState = await socketClient.createRoom(input);
            cleanupDashboardListeners();
            dashboardUI.destroy();
            showRoomLobby(user, roomState);
        },
        onJoinRoom: async (input) => {
            if (leaving) await leaving;
            const roomState = await socketClient.joinRoom(input);
            cleanupDashboardListeners();
            dashboardUI.destroy();
            showRoomLobby(user, roomState);
        },
        onSelectMatch: (place) => {
            cleanupDashboardListeners();
            dashboardUI.destroy();
            showMatchDetail(user, place);
        },
        onSignOut: () => {
            cleanupDashboardListeners();
            socketClient.disconnect();
            dashboardUI.destroy();
            showAuthScreen();
        },
    });

    closeScreen = () => {
        cleanupDashboardListeners();
        dashboardUI.destroy();
    };

    // Restore lobby or active match automatically if reconnecting within the grace window.
    const watchForRoom = () => {
        if (closed) return;
        unsubRestoredRoom = socketClient.onRoomState((roomState) => {
            if (dashboardUI.signingOut) return;
            if (roomState.status === "IN_MATCH" && roomState.matchId) {
                cleanupDashboardListeners();
                dashboardUI.destroy();
                startGame(
                    user,
                    roomState,
                    roomState.matchId,
                    roomState.settings.fieldId
                );
                return;
            }

            cleanupDashboardListeners();
            dashboardUI.destroy();
            showRoomLobby(user, roomState);
        });

        unsubRestoredMatch = socketClient.onMatchStarting(
            ({ room, matchId, fieldId }) => {
                if (dashboardUI.signingOut) return;
                cleanupDashboardListeners();
                dashboardUI.destroy();
                startGame(
                    user,
                    room,
                    matchId,
                    pickFirstValidFieldId([fieldId, room.settings?.fieldId])
                );
            }
        );
    };
    if (leaving) void leaving.then(watchForRoom);
    else watchForRoom();

    dashboardUI.mount(history);
}

function showRoomLobby(
    user: AuthenticatedUser,
    initialRoomState: RoomSessionState
): void {
    closeScreen();
    appContainer.innerHTML = "";

    const lobbyUI = new RoomLobbyUI(
        appContainer,
        user,
        socketClient,
        initialRoomState,
        {
            onMatchStarting: (roomState, matchId, fieldId) => {
                lobbyUI.destroy();
                startGame(user, roomState, matchId, fieldId);
            },
            onLeaveMatch: () => {
                lobbyUI.destroy();
                showDashboard(user);
            },
            onSignOut: () => {
                lobbyUI.destroy();
                showAuthScreen();
            },
        }
    );

    closeScreen = () => lobbyUI.destroy();
    lobbyUI.mount();
}

function showMatchResults(
    user: AuthenticatedUser,
    info: MatchResultsFallback,
    result?: ReturnType<typeof loadMatchResult>
): void {
    closeScreen();
    appContainer.innerHTML = "";

    const fallbackWithRoom: MatchResultsFallback = {
        ...info,
        canPlayAgain:
            info.canPlayAgain ??
            (info.reason !== "Server restarted" &&
                socketClient.getRoom() !== null),
    };

    const resultsUI = new MatchResultsUI(appContainer, user, fallbackWithRoom, {
        onPlayAgain: () => {
            const room = socketClient.getRoom();
            if (!room) {
                // The menu opens the room by itself if the connection comes back with it.
                showDashboard(user);
                return;
            }
            // The same room and teams, and ready, so the host can start as soon as everyone is back.
            showRoomLobby(user, room);
            if (room.status === "LOBBY") {
                void socketClient.setReady(true).catch(() => {});
            } else {
                // If matchCompleted arrived slightly before room:state returned the room to LOBBY,
                // wait for that transition before marking ready.
                const prevClose = closeScreen;
                let unsubReadyWait: (() => void) | null = null;
                unsubReadyWait = socketClient.onRoomState((nextRoom) => {
                    if (nextRoom.roomId !== room.roomId || nextRoom.status !== "LOBBY") {
                        return;
                    }
                    unsubReadyWait?.();
                    unsubReadyWait = null;
                    void socketClient.setReady(true).catch(() => {});
                });
                closeScreen = () => {
                    unsubReadyWait?.();
                    unsubReadyWait = null;
                    prevClose();
                };
            }
        },
        onReturnToDashboard: () => {
            // The match is over, so the menu opens at once. The room is left behind it, however
            // long the server takes to answer.
            showDashboard(user, undefined, socketClient.leaveRoom().catch(() => {}));
        },
        onSignOut: async () => {
            await socketClient.leaveRoom(3_000).catch(() => {});
            resultsUI.destroy();
            socketClient.disconnect();
            showAuthScreen();
        },
    }, result);

    closeScreen = () => resultsUI.destroy();
    resultsUI.mount();
}

function showMatchDetail(user: AuthenticatedUser, place: HistoryPlace): void {
    closeScreen();
    appContainer.innerHTML = "";

    const detailUI = new MatchDetailUI(appContainer, user, place.matchId, {
        onBack: () => {
            detailUI.destroy();
            showDashboard(user, place);
        },
        onSignOut: () => {
            detailUI.destroy();
            socketClient.disconnect();
            showAuthScreen();
        },
    });

    closeScreen = () => detailUI.destroy();
    detailUI.mount();
}

function showBootLoader(): HTMLElement {
    const loader = document.createElement("main");
    loader.className = "tbg-page";
    loader.innerHTML = frame({ low: `<p class="tbg-page-note" role="status">Connecting...</p>` });
    appContainer.appendChild(loader);
    background.show("closed", loader);
    return loader;
}

function clearUrlAuthParams(): void {
    if (window.location.pathname !== "/" || window.location.search.length > 0) {
        window.history.replaceState({}, "", "/");
    }
}

/** Has the fonts ready before the first page, so its words don't change width. A slow one isn't waited for. */
function loadFont(): Promise<unknown> {
    const files = [400, 500, 700].map((weight) => document.fonts.load(`${weight} 1em "Chakra Petch"`));
    files.push(document.fonts.load('400 1em "Orbitron"'));
    return Promise.race([
        Promise.allSettled(files),
        new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
}

async function bootstrap(): Promise<void> {
    await loadFont();
    const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
    const searchParams = new URLSearchParams(window.location.search);

    const isPasswordResetRoute =
        pathname === "/reset-password" ||
        searchParams.get("view") === "reset-password";

    if (isPasswordResetRoute) {
        const resetToken = searchParams.get("token");
        const resetError = searchParams.get("error");
        clearUrlAuthParams();
        showAuthScreen(
            {
                resetToken,
                resetError:
                    resetError || (!resetToken ? "INVALID_TOKEN" : null),
            },
            "reset-password"
        );
        return;
    }

    const verifiedParam = searchParams.get("verified");
    const urlErrorParam = searchParams.get("error");
    if (verifiedParam !== null || urlErrorParam !== null) {
        clearUrlAuthParams();
    }

    if (urlErrorParam) {
        // With no address, this says the link failed and asks for the email to send a new one.
        showAuthScreen({}, "verify-email");
        return;
    }

    const loader = showBootLoader();

    try {
        const sessionRes = await auth.getSession();
        const sessionUser = sessionRes.data?.user;

        if (!sessionRes.error && sessionUser) {
            try {
                const profile = await getMyProfile();
                loader.remove();
                showDashboard(buildAuthenticatedUser(profile, sessionUser.email));
                return;
            } catch (profileErr) {
                loader.remove();

                if (profileErr instanceof ProfileApiError) {
                    if (profileErr.status === 404) {
                        showProfileSetup({
                            email: sessionUser.email,
                            displayName: sessionUser.name || undefined,
                        });
                        return;
                    }

                    if (profileErr.status === 401) {
                        showAuthScreen("Your session has expired. Please sign in again.");
                        return;
                    }

                    showAuthScreen(
                        profileErr.message ||
                            "Could not load your player profile. Please sign in again."
                    );
                    return;
                }

                showAuthScreen(
                    "Unable to load your player profile. Please sign in again."
                );
                return;
            }
        }
    } catch {
        // If session check fails (e.g. unauthenticated or offline), fall through to Auth UI
    }

    loader.remove();

    if (verifiedParam === "1") {
        showAuthScreen({
            initialSuccess:
                "Your email is verified. Sign in to play.",
        });
        return;
    }

    showAuthScreen();
}

watchKeyboard();
void bootstrap();
