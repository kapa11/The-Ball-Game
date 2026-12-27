import type { MatchHistoryItem, MatchHistoryResponse } from "../../../shared/protocol.ts";
import { getMatchHistory, MatchesApiError } from "../api/matches";
import { SESSION_EXPIRED } from "../rooms/roomErrors";
import { TEAM_NAMES } from "../rooms/roomTypes";
import { background } from "../scene/background";
import { bindPointing, escapeHtml, markChosen } from "../ui/list";

export type PlayerMatchOutcome = "WIN" | "LOSS" | "DRAW" | "ABANDONED" | "PLAYING";

export function computeMatchOutcome(
    status: MatchHistoryItem["status"],
    playerTeam: "RED" | "BLUE",
    redScore: number,
    blueScore: number
): PlayerMatchOutcome {
    if (status === "ABANDONED") {
        return "ABANDONED";
    }
    if (status !== "COMPLETED") {
        return "PLAYING";
    }
    if (redScore === blueScore) {
        return "DRAW";
    }
    const playerWon =
        (playerTeam === "RED" && redScore > blueScore) ||
        (playerTeam === "BLUE" && blueScore > redScore);
    return playerWon ? "WIN" : "LOSS";
}

const OUTCOME_WORDS: Record<PlayerMatchOutcome, string> = {
    WIN: "Won",
    LOSS: "Lost",
    DRAW: "Drew",
    ABANDONED: "Abandoned",
    PLAYING: "Playing",
};

function matchDate(item: MatchHistoryItem): Date {
    return new Date(item.endedAt ?? item.startedAt ?? item.createdAt);
}

/** "20 Dec", or "Dec 2025" for another year. */
function shortDate(date: Date): string {
    const thisYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(
        "en-GB",
        thisYear ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }
    );
}

const PAGE_SIZE = 20;
// The most the server sends at once.
const MAX_PAGE_SIZE = 50;
/** Matches showing at a time. The rest are reached by scrolling, swiping or the arrow keys. */
const SEEN = 7;
/** More matches load when this few are left below the ones showing. */
const LOAD_AHEAD = 5;
/** How far a trackpad scrolls for one match. One notch of a mouse wheel is always one. */
const SCROLL_STEP = 40;
const WHEEL_NOTCH = 80;

/** Where the player was in the list, so they can come back to it. */
export interface HistoryPlace {
    matchId: string;
    /** How many matches were loaded. */
    shown: number;
}

type Loading = "all" | "more" | null;

export class MatchHistoryPanel {
    private readonly currentPlayerId: string;
    private readonly onSelectMatch: (place: HistoryPlace) => void;
    private readonly onCreateRoom: () => void;
    private rootEl: HTMLElement | null = null;
    private listEl: HTMLElement | null = null;
    private items: MatchHistoryItem[] = [];
    private total = 0;
    private hasMore = false;
    /** The first match showing, and the one the ball is turned to. */
    private first = 0;
    private chosen = 0;
    private loading: Loading = null;
    private error: { message: string; during: Exclude<Loading, null> } | null = null;
    private scrolled = 0;
    private swipe: { id: number; y: number; first: number } | null = null;
    private destroyed = false;

    constructor(
        currentPlayerId: string,
        onSelectMatch: (place: HistoryPlace) => void,
        onCreateRoom: () => void
    ) {
        this.currentPlayerId = currentPlayerId;
        this.onSelectMatch = onSelectMatch;
        this.onCreateRoom = onCreateRoom;
    }

    public getMarkup(): string {
        return `
            <div class="tbg-page-leave">
                <button type="button" class="tbg-page-quiet" data-back>Back</button>
            </div>
            <div class="tbg-page-top" data-dim><h1>Match history</h1></div>
            <div class="tbg-page-corner">
                <button type="button" class="tbg-page-quiet" id="tbg-history-refresh-btn">Refresh</button>
            </div>
            <div class="tbg-page-ball" data-ball aria-hidden="true"></div>
            <div class="tbg-page-list" id="tbg-history-body" data-dim></div>
        `;
    }

    public bindAndLoad(root: HTMLElement, place?: HistoryPlace): void {
        this.rootEl = root;
        this.listEl = root.querySelector<HTMLElement>("#tbg-history-body");
        root.querySelector("#tbg-history-refresh-btn")?.addEventListener("click", () => void this.refresh());
        // The page is made new each time it opens, so these go with it.
        this.listEl?.addEventListener("wheel", this.onWheel, { passive: false });
        this.listEl?.addEventListener("pointerdown", this.onPointerDown);
        this.listEl?.addEventListener("pointermove", this.onPointerMove);
        for (const type of ["pointerup", "pointercancel"]) {
            this.listEl?.addEventListener(type, () => (this.swipe = null));
        }
        // Somewhere to be while the list loads. Once it has, the chosen match takes over.
        root.querySelector<HTMLElement>("[data-back]")?.focus({ preventScroll: true });

        background.show("closed", root);
        void this.refresh(place);
        this.render();
    }

    /** Leaves the page without forgetting what was loaded. */
    public unbind(): void {
        this.rootEl = null;
        this.listEl = null;
        this.swipe = null;
    }

    public destroy(): void {
        this.destroyed = true;
        this.unbind();
    }

    /** Moves to the match below or above. At the ends of a list that is all loaded, it goes round. */
    public move(step: 1 | -1): void {
        const count = this.items.length;
        if (count === 0) return;
        let next = this.chosen + step;
        if (this.hasMore) next = Math.max(0, Math.min(count - 1, next));
        this.chosen = (next + count) % count;
        this.first = Math.max(this.chosen - SEEN + 1, Math.min(this.chosen, this.first));
        this.render();
        this.focusChosen();
        this.loadAhead();
    }

    /* ---- Loading ---- */

    private async refresh(place?: HistoryPlace): Promise<void> {
        const keep = place?.matchId ?? this.items[this.chosen]?.matchId;
        const size = Math.max(PAGE_SIZE, place?.shown ?? this.items.length);
        if (!(await this.load("all", size))) return;
        this.chosen = Math.max(0, this.items.findIndex((item) => item.matchId === keep));
        // Keep the match where it was in the list if it was showing, otherwise put it in the middle.
        const showing = !place && this.chosen >= this.first && this.chosen < this.first + SEEN;
        this.scrollTo(showing ? this.first : this.chosen - Math.floor(SEEN / 2));
    }

    /** Fetches the next matches before the player reaches the end of the loaded ones. */
    private loadAhead(): void {
        const left = this.items.length - (this.first + SEEN);
        if (this.hasMore && left < LOAD_AHEAD && !this.error) void this.load("more", PAGE_SIZE);
    }

    /** True when it worked. */
    private async load(kind: Exclude<Loading, null>, size: number): Promise<boolean> {
        if (this.loading) return false;
        this.loading = kind;
        this.error = null;
        this.render();

        try {
            const start = kind === "all" ? 0 : this.items.length;
            const found: MatchHistoryItem[] = [];
            let page: MatchHistoryResponse["pagination"];
            do {
                const ask = Math.min(MAX_PAGE_SIZE, size - found.length);
                const response = await getMatchHistory(ask, start + found.length);
                if (this.destroyed) return false;
                found.push(...response.matches);
                page = response.pagination;
                if (response.matches.length === 0) break;
            } while (page.hasMore && found.length < size);

            // A match that ended meanwhile pushes the others down, so the same one can come twice.
            const known = new Map<string, MatchHistoryItem>();
            for (const item of kind === "all" ? found : [...this.items, ...found]) {
                if (!known.has(item.matchId)) known.set(item.matchId, item);
            }
            this.items = [...known.values()];
            this.total = Math.max(page.total, this.items.length);
            this.hasMore = page.hasMore && found.length > 0;
            return true;
        } catch (err) {
            if (this.destroyed) return false;
            const expired = err instanceof MatchesApiError && err.status === 401;
            this.error = {
                during: kind,
                message: expired
                    ? SESSION_EXPIRED
                    : kind === "more"
                      ? "The older matches couldn’t be loaded."
                      : "Your matches couldn’t be loaded.",
            };
            return false;
        } finally {
            if (!this.destroyed) {
                this.loading = null;
                this.render();
            }
        }
    }

    private retry(): void {
        const during = this.error?.during;
        this.error = null;
        if (during === "more") void this.load("more", PAGE_SIZE);
        else void this.refresh();
    }

    /* ---- Scrolling ---- */

    private scrollTo(first: number): void {
        this.first = Math.max(0, Math.min(this.items.length - SEEN, first));
        // The chosen match stays the same until it would leave the page.
        this.chosen = Math.max(this.first, Math.min(this.first + SEEN - 1, this.chosen));
        this.render();
        this.loadAhead();
    }

    private readonly onWheel = (event: WheelEvent): void => {
        // With Ctrl it is the browser's zoom.
        if (event.ctrlKey || this.items.length <= SEEN) return;
        event.preventDefault();
        const distance = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * 33;
        this.scrolled = Math.abs(distance) >= WHEEL_NOTCH ? 0 : this.scrolled + distance;
        const rows =
            Math.abs(distance) >= WHEEL_NOTCH
                ? Math.sign(distance)
                : Math.trunc(this.scrolled / SCROLL_STEP);
        if (rows === 0) return;
        this.scrolled -= rows * SCROLL_STEP;
        if (Math.abs(distance) >= WHEEL_NOTCH) this.scrolled = 0;
        this.scrollTo(this.first + rows);
    };

    private readonly onPointerDown = (event: PointerEvent): void => {
        if (event.pointerType === "mouse" || this.items.length <= SEEN) return;
        this.swipe = { id: event.pointerId, y: event.clientY, first: this.first };
    };

    private readonly onPointerMove = (event: PointerEvent): void => {
        const { swipe, listEl } = this;
        if (!swipe || !listEl || swipe.id !== event.pointerId) return;
        const height = listEl.querySelector<HTMLElement>("[data-match-id]")?.offsetHeight ?? SCROLL_STEP;
        const rows = Math.round((swipe.y - event.clientY) / height);
        if (rows === 0 && !listEl.hasPointerCapture(event.pointerId)) return;
        // Holding the finger here means letting go doesn't open a match.
        listEl.setPointerCapture(event.pointerId);
        const first = Math.max(0, Math.min(this.items.length - SEEN, swipe.first + rows));
        if (first !== this.first) this.scrollTo(first);
    };

    /* ---- Drawing ---- */

    private render(): void {
        const { rootEl: root, listEl: list } = this;
        if (!root || !list) return;

        const refresh = root.querySelector<HTMLButtonElement>("#tbg-history-refresh-btn");
        if (refresh) {
            refresh.hidden = this.items.length === 0;
            refresh.textContent = this.loading === "all" ? "Loading..." : "Refresh";
        }

        // Drawing the list again would drop the keyboard, so note where it was.
        const active = document.activeElement;
        const inList = active !== null && list.contains(active);
        const waiting = active === document.body || active?.hasAttribute("data-back") === true;

        const { items, first, chosen } = this;
        const rows = items.slice(first, first + SEEN).map((item) => this.getRowMarkup(item));
        // "Dec 2025" needs more room than "20 Dec".
        const older = items.some((item) => shortDate(matchDate(item)).length > 6);
        if (older) list.style.setProperty("--day", "5.2rem");
        else list.style.removeProperty("--day");
        // So does a score of ten or more.
        const high = items.some((item) => Math.max(item.redScore, item.blueScore) > 9);
        if (high) list.style.setProperty("--score", "4.9rem");
        else list.style.removeProperty("--score");
        list.innerHTML =
            (rows.length > 0 ? `<div class="tbg-page-rows" data-bend>${rows.join("")}</div>` : "") +
            this.getSayMarkup();
        list.querySelector("#tbg-history-retry-btn")?.addEventListener("click", () => this.retry());
        list.querySelector("#tbg-history-create-btn")?.addEventListener("click", this.onCreateRoom);

        if (rows.length > 0) {
            this.bindRows(list);
            background.setReach(
                this.total > SEEN ? [first / this.total, (first + SEEN) / this.total] : null
            );
            this.choose(chosen);
        } else {
            background.setReach(null);
            background.set({ view: "closed" });
        }

        if (inList || (waiting && !this.loading)) this.focusChosen();
    }

    /** What there is to say: in the list's place while it is empty, otherwise just below it. */
    private getSayMarkup(): string {
        if (this.error) {
            const look = this.items.length > 0 ? "quiet" : "main";
            return `
                <div class="tbg-page-say">
                    <p class="tbg-page-note" role="alert">${escapeHtml(this.error.message)}</p>
                    <button type="button" class="tbg-page-${look}" id="tbg-history-retry-btn">Try again</button>
                </div>
            `;
        }
        if (this.items.length > 0) {
            return this.loading === "more"
                ? `<div class="tbg-page-say"><p class="tbg-page-note" role="status">Loading older matches...</p></div>`
                : "";
        }
        return this.loading
            ? `<div class="tbg-page-say"><p class="tbg-page-note" role="status">Loading your matches...</p></div>`
            : `
                <div class="tbg-page-say">
                    <p class="tbg-page-note">No matches yet. Create or join a room to play your first.</p>
                    <button type="button" class="tbg-page-main" id="tbg-history-create-btn">Create a room</button>
                </div>
            `;
    }

    private getRowMarkup(item: MatchHistoryItem): string {
        const outcome = computeMatchOutcome(
            item.status,
            item.playerTeam,
            item.redScore,
            item.blueScore
        );
        const red = item.playerTeam === "RED";
        const own = red ? item.redScore : item.blueScore;
        const other = red ? item.blueScore : item.redScore;

        const others = item.participants.filter((p) => p.playerId !== this.currentPlayerId);
        const names = (team: "RED" | "BLUE") =>
            others.filter((p) => p.team === team).map((p) => p.displayName || p.username).join(", ");
        const against = names(red ? "BLUE" : "RED");
        const beside = names(item.playerTeam);

        const date = matchDate(item);
        const known = !Number.isNaN(date.getTime());
        const details = [
            `You played for ${TEAM_NAMES[item.playerTeam].toLowerCase()}`,
            beside && `with ${beside}`,
            against && `against ${against}`,
            known && date.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" }),
        ].filter(Boolean).join(", ");

        return `
            <button
                type="button"
                class="tbg-page-item tbg-page-match"
                data-match-id="${escapeHtml(item.matchId)}"
                data-line="short"
                title="${escapeHtml(details)}"
            >
                <span data-outcome="${outcome}">${OUTCOME_WORDS[outcome]}</span>
                <span>${own} – ${other}</span>
                <span>${escapeHtml(against)}</span>
                <span>${known ? shortDate(date) : "—"}</span>
            </button>
        `;
    }

    private bindRows(list: HTMLElement): void {
        const rows = this.getRows(list);
        rows.forEach((row, k) => {
            row.addEventListener("focus", () => this.choose(this.first + k));
            row.addEventListener("click", () =>
                this.onSelectMatch({
                    matchId: this.items[this.first + k].matchId,
                    shown: this.items.length,
                })
            );
        });
        bindPointing(rows);
    }

    /** The ball turns to the match, in the colour of the team the player was on. */
    private choose(index: number): void {
        const item = this.items[index];
        if (!item || !this.listEl) return;
        this.chosen = index;
        const rows = this.getRows(this.listEl);
        markChosen(rows, index - this.first);
        // Tab goes to the chosen match, not through every one.
        rows.forEach((row, k) => (row.tabIndex = k === index - this.first ? 0 : -1));
        background.set({
            view: "history",
            match: index,
            team: item.playerTeam === "RED" ? 1 : 2,
        });
    }

    private getRows(list: HTMLElement): HTMLButtonElement[] {
        return [...list.querySelectorAll<HTMLButtonElement>("[data-match-id]")];
    }

    /** Gives the keyboard to the chosen match, or to the button there is instead. */
    private focusChosen(): void {
        const { listEl: list, rootEl: root } = this;
        if (!list || !root) return;
        const next =
            this.getRows(list)[this.chosen - this.first] ??
            list.querySelector<HTMLElement>("button") ??
            root.querySelector<HTMLElement>("[data-back]");
        next?.focus({ preventScroll: true });
    }
}
