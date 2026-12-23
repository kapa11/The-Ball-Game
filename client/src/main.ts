import "@fontsource/jost/300.css";
import "@fontsource/jost/400.css";
import "./style.css";
import { Application } from "pixi.js";
import { GameClient } from "./GameClient";
import { auth, consumePendingSignupUsername } from "./auth/auth";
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
import {
    MatchResultsUI,
    type MatchResultsFallback,
} from "./matches/MatchResultsUI";
import { SocketClient } from "./network/SocketClient";
import type { HistoryPlace } from "./matches/MatchHistoryPanel";
import type { RoomSessionState } from "./rooms/roomTypes";
import { background } from "./scene/background";

const appContainer = document.getElementById("app") ?? document.body;
const socketClient = new SocketClient();

let gameStarted = false;

/** Closes the screen that is showing. Replies can arrive late, so every new screen calls this first. */
let closeScreen = (): void => {};

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatMatchClock(remainingSeconds: number): string {
    const clamped = Math.max(0, Math.ceil(remainingSeconds));
    const minutes = Math.floor(clamped / 60);
    const seconds = clamped % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

async function startGame(
    user: AuthenticatedUser,
    room: RoomSessionState,
    matchId: string
): Promise<void> {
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

    let tornDown = false;
    let isLeaving = false;
    let app: Application | null = null;
    let gameClient: GameClient | null = null;

    // Unified fixed topbar holding the centered Live Scoreboard and top-right HUD
    // in separate non-overlapping layout tracks across all viewport widths.
    const topBar = document.createElement("div");
    topBar.className = "tbg-game-topbar";

    const scoreboard = document.createElement("div");
    scoreboard.className = "tbg-live-scoreboard";
    scoreboard.setAttribute("aria-live", "polite");
    scoreboard.innerHTML = `
        <div class="tbg-live-team tbg-live-team--red">
            <span class="tbg-live-team-dot"></span>
            <span class="tbg-live-team-label">RED</span>
            <strong class="tbg-live-score" id="tbg-live-red-score">0</strong>
        </div>
        <div class="tbg-live-clock-wrap">
            <strong class="tbg-live-clock" id="tbg-live-clock">${formatMatchClock(room.settings.durationSeconds)}</strong>
            <span class="tbg-live-limit" id="tbg-live-limit">First to ${room.settings.goalLimit}</span>
        </div>
        <div class="tbg-live-team tbg-live-team--blue">
            <strong class="tbg-live-score" id="tbg-live-blue-score">0</strong>
            <span class="tbg-live-team-label">BLUE</span>
            <span class="tbg-live-team-dot"></span>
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

    // Top-right session HUD bar (Room Name + User + Leave Match + Sign Out)
    const hud = document.createElement("div");
    hud.className = "tbg-game-hud";
    const displayLabel = escapeHtml(user.username || user.name || user.email);
    const roomName = escapeHtml(room.name);
    hud.innerHTML = `
        <span class="tbg-hud-room" title="${roomName}">ROOM ${roomName}</span>
        <span class="tbg-hud-user" title="${escapeHtml(user.email)}">${displayLabel}</span>
        <span class="tbg-hud-error" id="tbg-game-hud-error" role="alert" hidden></span>
        <button type="button" class="tbg-signout-btn" id="tbg-game-leave-btn">Leave Match</button>
        <button type="button" class="tbg-signout-btn" id="tbg-signout-btn">Sign Out</button>
    `;

    topBar.appendChild(scoreboard);
    topBar.appendChild(hud);
    document.body.appendChild(topBar);

    const hudErrorEl = hud.querySelector<HTMLElement>("#tbg-game-hud-error");
    const leaveBtn = hud.querySelector<HTMLButtonElement>("#tbg-game-leave-btn");
    const signOutBtn = hud.querySelector<HTMLButtonElement>("#tbg-signout-btn");

    const showHudError = (message: string) => {
        if (!hudErrorEl) return;
        hudErrorEl.textContent = message;
        hudErrorEl.hidden = false;
    };

    const onTick = (ticker: { deltaMS: number }) => {
        gameClient?.update(ticker.deltaMS / 1000);
    };

    const teardownGame = () => {
        if (tornDown) return;
        tornDown = true;

        if (app) {
            app.ticker.remove(onTick);
        }

        if (gameClient) {
            gameClient.destroy();
            gameClient = null;
        }

        if (app) {
            app.destroy(true, { children: true });
            app = null;
        }

        topBar.remove();
        gameViewport.remove();
        gameStarted = false;
    };
    closeScreen = teardownGame;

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
            isLeaving = false;
            leaveBtn.disabled = false;
            leaveBtn.textContent = "Leave Match";
            showHudError(
                err instanceof Error
                    ? err.message
                    : "Unable to leave match. Please try again."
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

    // Initialize PixiJS sized to the full-viewport match container.
    const pixiApp = new Application();

    await pixiApp.init({
        resizeTo: gameViewport,
        backgroundColor: 0x070b09,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    // If the player left or signed out while PixiJS was initializing, clean up immediately.
    if (tornDown) {
        pixiApp.destroy(true, { children: true });
        return;
    }

    app = pixiApp;
    gameViewport.appendChild(app.canvas);

    gameClient = new GameClient(app, socketClient, matchId, {
        onSnapshot: (snapshot) => {
            if (tornDown) return;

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
        onMatchEnded: (info) => {
            if (tornDown) return;
            teardownGame();
            showMatchResults(user, info);
        },
    });

    app.ticker.add(onTick);
}

function showAuthScreen(
    optionsOrError?: string | AuthMountOptions,
    mode: AuthMode = "signin"
): void {
    closeScreen();
    socketClient.disconnect();
    appContainer.innerHTML = "";

    const showBall = (page: AuthMode) =>
        background.show(page === "signup" ? "signup" : "signin", appContainer);

    const authUI = new AuthUI(appContainer, {
        onSuccess: (user) => {
            authUI.destroy();
            showDashboard(user);
        },
        onProfileSetupRequired: (context) => {
            authUI.destroy();
            showProfileSetup(context);
        },
        onModeChange: showBall,
    });

    closeScreen = () => authUI.destroy();
    authUI.mount(mode, optionsOrError);
    showBall(mode);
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
    background.show("signup", appContainer);
}

/** The main menu, or match history when the player is coming back from a match's details. */
function showDashboard(user: AuthenticatedUser, history?: HistoryPlace): void {
    closeScreen();
    appContainer.innerHTML = "";

    // Establish the persistent authenticated Socket.IO connection upon entering Dashboard.
    socketClient.connect();

    let unsubRestoredRoom: (() => void) | null = null;
    let unsubRestoredMatch: (() => void) | null = null;

    const cleanupDashboardListeners = () => {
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
            const roomState = await socketClient.createRoom(input);
            cleanupDashboardListeners();
            dashboardUI.destroy();
            showRoomLobby(user, roomState);
        },
        onJoinRoom: async (input) => {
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
    unsubRestoredRoom = socketClient.onRoomState((roomState) => {
        if (dashboardUI.signingOut) return;
        if (roomState.status === "IN_MATCH" && roomState.matchId) {
            cleanupDashboardListeners();
            dashboardUI.destroy();
            void startGame(user, roomState, roomState.matchId);
            return;
        }

        cleanupDashboardListeners();
        dashboardUI.destroy();
        showRoomLobby(user, roomState);
    });

    unsubRestoredMatch = socketClient.onMatchStarting(({ room, matchId }) => {
        if (dashboardUI.signingOut) return;
        cleanupDashboardListeners();
        dashboardUI.destroy();
        void startGame(user, room, matchId);
    });

    dashboardUI.mount(history);
}

function showRoomLobby(
    user: AuthenticatedUser,
    initialRoomState: RoomSessionState
): void {
    closeScreen();
    background.hide();
    appContainer.innerHTML = "";

    const lobbyUI = new RoomLobbyUI(
        appContainer,
        user,
        socketClient,
        initialRoomState,
        {
            onMatchStarting: (roomState, matchId) => {
                lobbyUI.destroy();
                void startGame(user, roomState, matchId);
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
    info: MatchResultsFallback
): void {
    closeScreen();
    background.hide();
    appContainer.innerHTML = "";

    let isLeaving = false;
    const resultsUI = new MatchResultsUI(appContainer, user, info, {
        onReturnToDashboard: async () => {
            if (isLeaving) return;
            isLeaving = true;
            // If the player is still in the post-match room lobby, leave cleanly so they land on Dashboard.
            await socketClient.leaveRoom(3_000).catch(() => {});
            resultsUI.destroy();
            showDashboard(user);
        },
        onSignOut: async () => {
            await socketClient.leaveRoom(3_000).catch(() => {});
            resultsUI.destroy();
            socketClient.disconnect();
            showAuthScreen();
        },
    });

    closeScreen = () => resultsUI.destroy();
    resultsUI.mount();
}

function showMatchDetail(user: AuthenticatedUser, place: HistoryPlace): void {
    closeScreen();
    background.hide();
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
    loader.className = "tbg-wall";
    loader.innerHTML = `
        <div class="tbg-wall-column tbg-wall-column--low">
            <h1 class="tbg-wall-title tbg-wall-title--big">The Ball Game</h1>
            <p class="tbg-wall-note" role="status">Connecting...</p>
        </div>
    `;
    appContainer.appendChild(loader);
    background.show("signin", appContainer);
    return loader;
}

function clearUrlAuthParams(): void {
    if (window.location.pathname !== "/" || window.location.search.length > 0) {
        window.history.replaceState({}, "", "/");
    }
}

async function bootstrap(): Promise<void> {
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
        const errorMessage =
            urlErrorParam.toUpperCase() === "TOKEN_EXPIRED"
                ? "Your verification link has expired. Enter your email below to request a new one."
                : "That verification link is invalid or has already been used. Enter your email below to request a new one.";
        showAuthScreen({ initialError: errorMessage }, "verify-email");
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
                            displayName: sessionUser.name,
                            username: consumePendingSignupUsername(
                                sessionUser.email
                            ),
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
                "Your email has been verified! Sign in to continue.",
        });
        return;
    }

    showAuthScreen();
}

void bootstrap();
