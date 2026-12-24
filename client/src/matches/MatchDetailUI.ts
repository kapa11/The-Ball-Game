import type {
    MatchDetailParticipant,
    MatchDetailResponse,
} from "../../../shared/protocol.ts";
import { getMatchDetail, MatchesApiError } from "../api/matches";
import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { SESSION_EXPIRED } from "../rooms/roomErrors";
import { TEAM_NAMES } from "../rooms/roomTypes";
import { background } from "../scene/background";
import { escapeHtml } from "../ui/list";
import { beside } from "../ui/page";
import { computeMatchOutcome } from "./MatchHistoryPanel";
import { goalPanels, OUTCOME_TITLES } from "./matchSummary";

type Match = MatchDetailResponse["match"];

/** Someone leaving, and how far through the match that was, from 0 to 1. */
interface Leaver {
    name: string;
    time: Date;
    at: number;
}

const showTime = (date: Date): string =>
    date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "23 December", with the year when it's another one. */
function showDay(date: Date): string {
    const thisYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        ...(thisYear ? {} : { year: "numeric" }),
    });
}

/** One match from the history: the ball stays where it was, with a panel for every goal. */
export class MatchDetailUI {
    private readonly container: HTMLElement;
    private readonly user: AuthenticatedUser;
    private readonly matchId: string;
    private readonly onBack: () => void;
    private readonly onSignOut: () => void;
    private rootEl: HTMLElement | null = null;
    private leavers: Leaver[] = [];
    private destroyed = false;
    private isLeaving = false;
    /** The labels on the timeline depend on how much room there is. */
    private readonly sizes = new ResizeObserver(() => this.labelLeavers());

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        matchId: string,
        callbacks: {
            onBack: () => void;
            onSignOut: () => void;
        }
    ) {
        this.container = container;
        this.user = user;
        this.matchId = matchId;
        this.onBack = callbacks.onBack;
        this.onSignOut = callbacks.onSignOut;
    }

    public mount(): void {
        const screen = document.createElement("main");
        screen.className = "tbg-page tbg-page--details";
        screen.innerHTML = `
            <div class="tbg-page-leave">
                <button type="button" class="tbg-page-quiet" id="tbg-detail-back-btn">Back</button>
            </div>
            <div class="tbg-page-corner">
                <button type="button" class="tbg-page-quiet" id="tbg-detail-signout">Sign out</button>
            </div>
            ${beside("left", "")}
        `;
        this.container.appendChild(screen);
        this.rootEl = screen;

        // On the document, so Escape also works after a click on the wall.
        document.addEventListener("keydown", this.onKeyDown);
        const back = screen.querySelector<HTMLButtonElement>("#tbg-detail-back-btn");
        back?.addEventListener("click", () => this.goBack());
        const signOut = screen.querySelector<HTMLButtonElement>("#tbg-detail-signout");
        signOut?.addEventListener("click", () => void this.signOut(signOut));

        background.show("closed", screen);
        void this.load();
        back?.focus({ preventScroll: true });
    }

    public destroy(): void {
        this.destroyed = true;
        this.sizes.disconnect();
        document.removeEventListener("keydown", this.onKeyDown);
        this.rootEl?.remove();
        this.rootEl = null;
    }

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") this.goBack();
    };

    private goBack(): void {
        if (!this.isLeaving) this.onBack();
    }

    private async signOut(button: HTMLButtonElement): Promise<void> {
        if (this.isLeaving) return;
        this.isLeaving = true;
        button.textContent = "Signing out...";
        try {
            await auth.signOut();
        } finally {
            this.onSignOut();
        }
    }

    private async load(): Promise<void> {
        this.setWords(`<h1>Match details</h1><p class="tbg-page-note" role="status">Loading the match...</p>`);
        try {
            const match = await getMatchDetail(this.matchId);
            if (!this.destroyed) this.render(match);
        } catch (err) {
            if (this.destroyed) return;
            const expired = err instanceof MatchesApiError && err.status === 401;
            this.setWords(`
                <h1>Match details</h1>
                <p class="tbg-page-note" role="alert">${expired ? SESSION_EXPIRED : "This match couldn’t be loaded."}</p>
                <button type="button" class="tbg-page-main" id="tbg-detail-retry">Try again</button>
            `);
            this.rootEl
                ?.querySelector<HTMLButtonElement>("#tbg-detail-retry")
                ?.addEventListener("click", () => {
                    void this.load();
                    this.rootEl
                        ?.querySelector<HTMLElement>("#tbg-detail-back-btn")
                        ?.focus({ preventScroll: true });
                });
        }
    }

    private setWords(markup: string): void {
        const words = this.rootEl?.querySelector(".tbg-page-text");
        if (words) words.innerHTML = markup;
    }

    private render(match: Match): void {
        const root = this.rootEl;
        if (!root) return;
        const { redScore, blueScore, status, participants } = match;
        const me = participants.find((p) => p.playerId === this.user.playerId);
        const outcome =
            status === "PLAYING" || status === "WAITING"
                ? null
                : computeMatchOutcome(status, me?.team ?? "RED", redScore, blueScore);

        const start = new Date(match.startedAt ?? match.createdAt);
        const end = match.endedAt ? new Date(match.endedAt) : null;
        this.leavers = end ? getLeavers(participants, start, end) : [];
        // The same words for everyone, whatever there is room for on the line.
        const story = this.leavers.map((p) => `${p.name} left at ${showTime(p.time)}`).join(", ");

        const half = (team: "RED" | "BLUE", own: number, other: number) => {
            const players = participants.filter((p) => p.team === team);
            return `
                <div class="tbg-page-half">
                    <strong class="tbg-page-score" ${own < other ? "data-lost" : ""} ${own > 9 ? "data-long" : ""}>${own}</strong>
                    <h2 class="tbg-page-${team.toLowerCase()}">${TEAM_NAMES[team]}</h2>
                    <ul>${players.map((p) => this.getPlayerMarkup(p)).join("")}</ul>
                </div>
            `;
        };
        this.setWords(`
            <h1 ${outcome ? `data-outcome="${outcome}"` : ""}>${outcome ? OUTCOME_TITLES[outcome] : "Still being played"}</h1>
            <p class="tbg-page-note">${showDay(start)}</p>
            <div class="tbg-page-halves">
                ${half("RED", redScore, blueScore)}
                ${half("BLUE", blueScore, redScore)}
            </div>
            <div class="tbg-page-time" data-line="level" data-lit>
                <span>${showTime(start)}</span>
                <div class="tbg-page-times" data-level role="img" aria-label="${escapeHtml(story || "Nobody left early")}"></div>
                <span>${end ? showTime(end) : "now"}</span>
            </div>
            <p class="tbg-page-note tbg-page-id">Match ID ${escapeHtml(match.matchId)}</p>
        `);
        background.show("score", root, { seats: goalPanels(redScore, blueScore) });
        this.sizes.disconnect();
        const line = root.querySelector(".tbg-page-times");
        if (line && this.leavers.length > 0) this.sizes.observe(line);
    }

    private getPlayerMarkup(player: MatchDetailParticipant): string {
        const name = escapeHtml(player.displayName);
        return `
            <li>
                <span class="tbg-page-name" title="${name}">${name}</span>
                ${player.playerId === this.user.playerId ? "<small>you</small>" : ""}
                ${player.leftAt ? "<small>left</small>" : ""}
            </li>
        `;
    }

    /** Marks when each player left. Labels that would run into each other become one. */
    private labelLeavers(): void {
        const line = this.rootEl?.querySelector<HTMLElement>(".tbg-page-times");
        if (!line) return;
        const width = line.clientWidth;
        line.innerHTML = this.leavers
            .map((p) => `<i style="left: ${(p.at * 100).toFixed(2)}%"></i>`)
            .join("");

        interface Label {
            element: HTMLElement;
            people: Leaver[];
            left: number;
            right: number;
        }
        const write = (people: Leaver[]): Label => {
            const element = document.createElement("span");
            const names = people.map((p) => p.name);
            element.textContent =
                people.length === 1
                    ? `${names[0]} left at ${showTime(people[0].time)}`
                    : people.length === 2
                      ? `${names.join(" and ")} left`
                      : `${names.length} players left`;
            line.append(element);
            // Over the middle of its marks, but never past either end of the line.
            const middle = (people[0].at + people[people.length - 1].at) / 2;
            const size = element.offsetWidth;
            const left = Math.max(0, Math.min(width - size, middle * width - size / 2));
            element.style.left = `${left}px`;
            return { element, people, left, right: left + size };
        };
        const labels: Label[] = [];
        for (const leaver of this.leavers) {
            let label = write([leaver]);
            for (let last = labels.at(-1); last && last.right + 12 > label.left; last = labels.at(-1)) {
                labels.pop();
                last.element.remove();
                label.element.remove();
                label = write([...last.people, ...label.people]);
            }
            labels.push(label);
        }
    }
}

function getLeavers(players: MatchDetailParticipant[], start: Date, end: Date): Leaver[] {
    const length = Math.max(1, end.getTime() - start.getTime());
    return players
        .flatMap((p) => {
            if (!p.leftAt) return [];
            const time = new Date(p.leftAt);
            const at = Math.max(0, Math.min(1, (time.getTime() - start.getTime()) / length));
            return { name: p.displayName, time, at };
        })
        .sort((a, b) => a.at - b.at);
}
