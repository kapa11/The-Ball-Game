import { TEAM_NAMES, type RoomTeam } from "../rooms/roomTypes";

/** How long it stays, fades included. The game itself pauses for a little longer. */
const SHOWN_MS = 2200;

/** Says who scored, over the pitch, where the end of the match says who won. Returns a way to stop it. */
export function showGoal(host: HTMLElement, team: RoomTeam): () => void {
    const words = document.createElement("div");
    words.className = "tbg-match-words tbg-match-goal";
    words.dataset.team = team.toLowerCase();
    words.style.setProperty("--shown", `${SHOWN_MS}ms`);
    words.innerHTML = `<strong role="status">${TEAM_NAMES[team]} scores</strong>`;
    host.appendChild(words);

    const timer = setTimeout(() => words.remove(), SHOWN_MS);
    return () => {
        clearTimeout(timer);
        words.remove();
    };
}
