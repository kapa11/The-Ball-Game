import { TEAM_NAMES, type RoomTeam } from "../rooms/roomTypes";

/** Before this many milliseconds nothing skips it, so a late click or key doesn't by accident. */
const SKIP_AFTER = 1000;
/** Space is also the kick. It only skips after this long without it, so kicking on doesn't. */
const KICK_PAUSE = 500;

export interface MatchEnd {
    winner: RoomTeam | null;
    /** The ball is in the top half, so the words go in the bottom half. */
    ballHigh: boolean;
    seconds: number;
    /** Once, when the time is up or the player skips it. */
    onDone: () => void;
}

/**
 * Says who won, over the pitch, for a few seconds before the results. Space, Enter or a
 * click skips it. It runs on its own clock, so the results always come, even if nothing can be drawn. Returns a way to stop it.
 */
export function showMatchEnd(host: HTMLElement, { winner, ballHigh, seconds, onDone }: MatchEnd): () => void {
    const words = document.createElement("div");
    words.className = "tbg-match-words tbg-match-end";
    if (winner) words.dataset.team = winner.toLowerCase();
    if (ballHigh) words.dataset.low = "";
    words.innerHTML = `<strong role="status">${winner ? `${TEAM_NAMES[winner]} wins` : "Draw"}</strong>`;
    host.appendChild(words);

    let stopped = false;
    const started = performance.now();
    let lastKick = started;
    const stop = (): void => {
        stopped = true;
        clearTimeout(timer);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("click", onClick, true);
        words.remove();
    };
    const finish = (): void => {
        if (stopped) return;
        stop();
        onDone();
    };
    const skip = (event: Event): void => {
        // Buttons still do what they say.
        if (event.target instanceof Element && event.target.closest("button")) return;
        if (performance.now() - started < SKIP_AFTER) return;
        // Not also for the results page, which opens right away.
        event.preventDefault();
        event.stopImmediatePropagation();
        finish();
    };
    // Only a new press: a key can still be held down from the match.
    const onKey = (event: KeyboardEvent): void => {
        if (event.key === " ") {
            const pause = performance.now() - lastKick;
            lastKick = performance.now();
            if (!event.repeat && pause > KICK_PAUSE) skip(event);
        } else if (event.key === "Enter" && !event.repeat) {
            skip(event);
        }
    };
    const onClick = (event: MouseEvent): void => skip(event);
    const timer = setTimeout(finish, seconds * 1000);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("click", onClick, true);
    return stop;
}
