import type { SocketClient } from "../network/SocketClient";
import { OTHER_TAB, SESSION_EXPIRED } from "../rooms/roomErrors";
import type { RoomSessionState } from "../rooms/roomTypes";

const LOST = "Connection lost. Reconnecting...";
const QUIET = "The game isn’t responding. Waiting for it...";
const MATCH_GONE = "This match is no longer running.";

/** How long the server has to put the player back in the match after the connection comes back. */
const RETURN_MS = 3000;
/** No news of the match for this long means something is wrong, though the connection still looks fine. */
const QUIET_MS = 2500;
/** A server that is just starting can turn the connection down, and then nothing else tries again. */
const RETRY_MS = 2000;

interface MatchConnection {
    socketClient: SocketClient;
    matchId: string;
    /** The match ended while the player was away. */
    onEnded: () => void;
    /** A different match is already running in the same room. */
    onNewMatch?: (room: RoomSessionState, matchId: string) => void;
    /** The player wants to go back to the menu, because the match is gone. */
    onMenu: () => void;
}

/**
 * Says so over the pitch when the match stops because of the connection, and what happens
 * next. It goes away by itself once the match carries on. Returns a way to stop it.
 */
export function watchMatchConnection(
    host: HTMLElement,
    { socketClient, matchId, onEnded, onNewMatch, onMenu }: MatchConnection
): () => void {
    const socket = socketClient.getSocket();
    const box = document.createElement("div");
    box.className = "tbg-match-words tbg-match-connection";
    box.hidden = true;
    box.innerHTML = `
        <p role="status"></p>
        <button type="button" hidden>Back to the menu</button>
    `;
    host.appendChild(box);
    const words = box.querySelector("p")!;
    const menu = box.querySelector("button")!;
    menu.addEventListener("click", onMenu);

    /** The connection was lost, and the player isn't back in the match yet. */
    let away = false;
    let lastNews = performance.now();
    let returnTimer: number | undefined;
    let retryTimer: number | undefined;

    const say = (message: string | null): void => {
        box.hidden = message === null;
        menu.hidden = message !== MATCH_GONE;
        if (message !== null && words.textContent !== message) words.textContent = message;
    };
    const stopTimers = (): void => {
        window.clearTimeout(returnTimer);
        window.clearTimeout(retryTimer);
    };

    const onConnect = (): void => {
        stopTimers();
        if (away) returnTimer = window.setTimeout(() => say(MATCH_GONE), RETURN_MS);
    };
    const onRefused = (error: Error): void => {
        // While it is active it tries again on its own.
        if (socket.active) return;
        if (/session|authentication required/i.test(error.message)) {
            say(SESSION_EXPIRED);
            return;
        }
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(() => socket.connect(), RETRY_MS);
    };
    const quietTimer = window.setInterval(() => {
        if (!away && performance.now() - lastNews > QUIET_MS) say(QUIET);
    }, 500);

    const unsubscribers = [
        socketClient.onDisconnect((reason) => {
            stopTimers();
            away = true;
            // The server only does this when the same player connects from somewhere else.
            say(reason === "io server disconnect" ? OTHER_TAB : LOST);
        }),
        socketClient.onMatchJoined((data) => {
            if (data.matchId !== matchId) return;
            stopTimers();
            away = false;
            lastNews = performance.now();
            say(null);
        }),
        socketClient.onMessage((message) => {
            if (message.type !== "state" || away) return;
            lastNews = performance.now();
            if (!box.hidden) say(null);
        }),
        socketClient.onRoomState((room) => {
            if (!away || room.matchId === matchId) return;
            if (room.status === "IN_MATCH" && room.matchId && onNewMatch) {
                onNewMatch(room, room.matchId);
                return;
            }
            // The room comes back without the match when it ended in the meantime.
            onEnded();
        }),
    ];
    socket.on("connect", onConnect);
    socket.on("connect_error", onRefused);

    return () => {
        stopTimers();
        window.clearInterval(quietTimer);
        for (const unsubscribe of unsubscribers) unsubscribe();
        socket.off("connect", onConnect);
        socket.off("connect_error", onRefused);
        box.remove();
    };
}
