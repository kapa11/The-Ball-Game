import "./style.css";
import { Application } from "pixi.js";
import { GameClient } from "./GameClient";
import { auth } from "./auth/auth";
import { AuthUI, type AuthenticatedUser } from "./auth/AuthUI";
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
import type { RoomSessionState } from "./rooms/roomTypes";

const appContainer = document.getElementById("app") ?? document.body;
const socketClient = new SocketClient();

let gameStarted = false;

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function startGame(
    user: AuthenticatedUser,
    room: RoomSessionState,
    matchId: string
): Promise<void> {
    if (gameStarted) return;
    gameStarted = true;

    appContainer.innerHTML = "";

    let tornDown = false;
    let isLeaving = false;
    let app: Application | null = null;
    let gameClient: GameClient | null = null;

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
    document.body.appendChild(hud);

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

        hud.remove();
        gameStarted = false;
    };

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

    // Existing PixiJS game initialization logic
    const pixiApp = new Application();

    await pixiApp.init({
        width: 1400,
        height: 800,
        backgroundColor: 0x111111,
    });

    // If the player left or signed out while PixiJS was initializing, clean up immediately.
    if (tornDown) {
        pixiApp.destroy(true, { children: true });
        return;
    }

    app = pixiApp;
    document.body.appendChild(app.canvas);

    gameClient = new GameClient(app, socketClient, matchId, {
        onMatchEnded: (info) => {
            if (tornDown) return;
            teardownGame();
            showMatchResults(user, info);
        },
    });

    app.ticker.add(onTick);
}

function showAuthScreen(initialError?: string): void {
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

    authUI.mount("signin", initialError);
}

function showProfileSetup(context: ProfileSetupContext): void {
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

    profileSetupUI.mount();
}

function showDashboard(user: AuthenticatedUser): void {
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
        onSelectMatch: (matchId) => {
            cleanupDashboardListeners();
            dashboardUI.destroy();
            showMatchDetail(user, matchId);
        },
        onSignOut: () => {
            cleanupDashboardListeners();
            socketClient.disconnect();
            dashboardUI.destroy();
            showAuthScreen();
        },
    });

    // Restore lobby or active match automatically if reconnecting within the grace window.
    unsubRestoredRoom = socketClient.onRoomState((roomState) => {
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
        cleanupDashboardListeners();
        dashboardUI.destroy();
        void startGame(user, room, matchId);
    });

    dashboardUI.mount();
}

function showRoomLobby(
    user: AuthenticatedUser,
    initialRoomState: RoomSessionState
): void {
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

    lobbyUI.mount();
}

function showMatchResults(
    user: AuthenticatedUser,
    info: MatchResultsFallback
): void {
    appContainer.innerHTML = "";

    const resultsUI = new MatchResultsUI(appContainer, user, info, {
        onReturnToDashboard: async () => {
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

    resultsUI.mount();
}

function showMatchDetail(user: AuthenticatedUser, matchId: string): void {
    appContainer.innerHTML = "";

    const detailUI = new MatchDetailUI(appContainer, user, matchId, {
        onBack: () => {
            detailUI.destroy();
            showDashboard(user);
        },
        onSignOut: () => {
            detailUI.destroy();
            socketClient.disconnect();
            showAuthScreen();
        },
    });

    detailUI.mount();
}

function showBootLoader(): HTMLElement {
    const loader = document.createElement("div");
    loader.className = "tbg-boot-loader";
    loader.innerHTML = `
        <div class="tbg-boot-spinner" aria-hidden="true"></div>
        <div class="tbg-boot-text">Connecting to TBG...</div>
    `;
    appContainer.appendChild(loader);
    return loader;
}

async function bootstrap(): Promise<void> {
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
    showAuthScreen();
}

void bootstrap();
