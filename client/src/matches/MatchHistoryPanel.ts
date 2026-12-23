import type { MatchHistoryItem, MatchHistoryResponse } from "../../../shared/protocol.ts";
import { getMatchHistory, MatchesApiError } from "../api/matches";
import { background } from "../scene/background";
import { bindArrowKeys, bindPointing, escapeHtml, markChosen } from "../ui/wallList";

export type PlayerMatchOutcome = "WIN" | "LOSS" | "DRAW" | "ABANDONED";

export function computeMatchOutcome(
    status: MatchHistoryItem["status"],
    playerTeam: "RED" | "BLUE",
    redScore: number,
    blueScore: number
): PlayerMatchOutcome {
    if (status === "ABANDONED") {
        return "ABANDONED";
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
};

/** "20 Dec", or "Dec 2025" for another year. */
function shortDate(date: Date): string {
    const thisYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(
        "en-GB",
        thisYear ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }
    );
}

const PAGE_SIZE = 10;
// The most the server sends at once.
const MAX_PAGE_SIZE = 50;

/** Where the player was in the list, so they can come back to it. */
export interface HistoryPlace {
    matchId: string;
    /** How many matches were showing. */
    shown: number;
}

export class MatchHistoryPanel {
    private readonly currentPlayerId: string;
    private readonly onSelectMatch: (place: HistoryPlace) => void;
    private rootEl: HTMLElement | null = null;
    private items: MatchHistoryItem[] = [];
    private seenIds = new Set<string>();
    private total = 0;
    /** The match the ball is turned to. */
    private chosenId: string | null = null;
    private hasMore = false;
    private isLoading = false;
    private isLoadingMore = false;
    private errorMessage: string | null = null;
    private destroyed = false;

    constructor(
        currentPlayerId: string,
        onSelectMatch: (place: HistoryPlace) => void
    ) {
        this.currentPlayerId = currentPlayerId;
        this.onSelectMatch = onSelectMatch;
    }

    public getMarkup(): string {
        return `
            <div class="tbg-wall-column tbg-wall-column--wide tbg-wall-column--history" id="tbg-history-section">
                <h1 class="tbg-wall-title">Match history</h1>
                <div class="tbg-wall-matches" id="tbg-history-body"></div>
                <div class="tbg-wall-row">
                    <button type="button" class="tbg-wall-quiet" data-back>Back</button>
                    <button type="button" class="tbg-wall-quiet" id="tbg-history-refresh-btn">Refresh</button>
                </div>
            </div>
        `;
    }

    public bindAndLoad(container: HTMLElement, place?: HistoryPlace): void {
        this.rootEl = container.querySelector<HTMLElement>("#tbg-history-section");
        this.rootEl
            ?.querySelector("#tbg-history-refresh-btn")
            ?.addEventListener("click", () => void this.loadInitial());
        // Somewhere to be while the list loads. Once it has, the chosen match takes over.
        this.rootEl?.querySelector<HTMLElement>("[data-back]")?.focus({ preventScroll: true });

        if (place) this.chosenId = place.matchId;
        this.renderBody();
        void this.loadInitial(place?.shown);
    }

    /** Leaves the page without forgetting what was loaded. */
    public unbind(): void {
        this.rootEl = null;
    }

    public destroy(): void {
        this.destroyed = true;
        this.rootEl = null;
    }

    private async loadInitial(count = PAGE_SIZE): Promise<void> {
        const size = Math.max(PAGE_SIZE, count);
        await this.load("isLoading", size, "Unable to load match history.");
    }

    private async loadMore(): Promise<void> {
        if (!this.hasMore) return;
        const before = this.items.length;
        await this.load("isLoadingMore", PAGE_SIZE, "Unable to load more matches.");
        // Carry on from the first of the new matches.
        if (this.items.length > before) this.focusRow(before);
    }

    private async load(
        kind: "isLoading" | "isLoadingMore",
        size: number,
        fallback: string
    ): Promise<void> {
        if (this.isLoading || this.isLoadingMore) return;
        const fresh = kind === "isLoading";
        this[kind] = true;
        this.errorMessage = null;
        this.renderBody();

        try {
            const start = fresh ? 0 : this.items.length;
            const found: MatchHistoryItem[] = [];
            let page: MatchHistoryResponse["pagination"];
            do {
                const ask = Math.min(MAX_PAGE_SIZE, size - found.length);
                const response = await getMatchHistory(ask, start + found.length);
                if (this.destroyed) return;
                found.push(...response.matches);
                page = response.pagination;
                if (response.matches.length === 0) break;
            } while (page.hasMore && found.length < size);

            if (fresh) {
                this.items = [];
                this.seenIds.clear();
            }
            for (const item of found) {
                if (!this.seenIds.has(item.matchId)) {
                    this.seenIds.add(item.matchId);
                    this.items.push(item);
                }
            }
            this.total = page.total;
            this.hasMore = page.hasMore;
        } catch (err) {
            if (this.destroyed) return;
            this.errorMessage =
                err instanceof MatchesApiError || err instanceof Error
                    ? err.message
                    : fallback;
        } finally {
            if (!this.destroyed) {
                this[kind] = false;
                this.renderBody();
            }
        }
    }

    private renderBody(): void {
        const root = this.rootEl;
        const body = root?.querySelector<HTMLElement>("#tbg-history-body");
        if (!root || !body) return;

        const refresh = root.querySelector<HTMLButtonElement>("#tbg-history-refresh-btn");
        if (refresh) refresh.textContent = this.isLoading ? "Loading..." : "Refresh";

        // Drawing the list again would drop the keyboard, so note where it was.
        const active = document.activeElement;
        const inList = active !== null && body.contains(active);
        const waiting = inList || active === document.body || active?.hasAttribute("data-back") === true;
        const scrolled = body.querySelector(".tbg-wall-list")?.scrollTop ?? 0;

        body.innerHTML = this.getBodyMarkup();
        this.bindRows(body);
        body.querySelector("#tbg-history-retry-btn")?.addEventListener(
            "click",
            () => void this.loadInitial(this.items.length)
        );
        body.querySelector("#tbg-history-load-more")?.addEventListener(
            "click",
            () => void this.loadMore()
        );

        const list = body.querySelector<HTMLElement>(".tbg-wall-list");
        if (list) list.scrollTop = scrolled;
        if (this.isLoading || this.isLoadingMore || !waiting) return;
        if (this.items.length > 0) {
            this.focusRow(Math.max(0, this.items.findIndex((item) => item.matchId === this.chosenId)));
        } else {
            const next = body.querySelector<HTMLElement>("button") ?? root.querySelector<HTMLElement>("[data-back]");
            next?.focus({ preventScroll: true });
        }
    }

    private getBodyMarkup(): string {
        const error = this.errorMessage
            ? `
                <p class="tbg-wall-error" role="alert">${escapeHtml(this.errorMessage)}</p>
                <button type="button" class="tbg-wall-quiet" id="tbg-history-retry-btn">Retry</button>
            `
            : "";
        if (this.items.length === 0) {
            if (error) return error;
            return this.isLoading
                ? `<p class="tbg-wall-note" role="status">Loading your matches...</p>`
                : `<p class="tbg-wall-note">No matches yet. Create or join a room to play your first.</p>`;
        }

        const more = this.hasMore
            ? `
                <button type="button" class="tbg-wall-quiet" id="tbg-history-load-more" ${this.isLoadingMore ? "disabled" : ""}>
                    ${this.isLoadingMore ? "Loading..." : `Load more (${this.items.length} of ${this.total})`}
                </button>
            `
            : "";
        const rows = this.items.map((item) => this.getRowMarkup(item)).join("");
        return `${error}<div class="tbg-wall-list">${rows}${more}</div>`;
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

        const iso = item.endedAt ?? item.startedAt ?? item.createdAt;
        const date = new Date(iso);
        const known = !Number.isNaN(date.getTime());
        const details = [
            `You played for ${red ? "red" : "blue"}`,
            beside && `with ${beside}`,
            against && `against ${against}`,
            known && date.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" }),
        ].filter(Boolean).join(", ");

        return `
            <button
                type="button"
                class="tbg-wall-item tbg-wall-match"
                data-match-id="${escapeHtml(item.matchId)}"
                title="${escapeHtml(details)}"
            >
                <span>${OUTCOME_WORDS[outcome]}</span>
                <span>${own} – ${other}</span>
                <span>${known ? shortDate(date) : "—"}</span>
                <span class="tbg-wall-against">${against ? `v ${escapeHtml(against)}` : ""}</span>
            </button>
        `;
    }

    private bindRows(body: HTMLElement): void {
        const rows = [...body.querySelectorAll<HTMLButtonElement>("[data-match-id]")];
        if (rows.length === 0) return;

        // The ball turns to the match, in the colour of the team the player was on.
        const choose = (index: number) => {
            const item = this.items[index];
            this.chosenId = item.matchId;
            markChosen(rows, index);
            // Tab goes to the chosen match, not through every one.
            rows.forEach((row, i) => (row.tabIndex = i === index ? 0 : -1));
            background.set({ match: index, team: item.playerTeam === "RED" ? 1 : 2 });
        };
        rows.forEach((row, index) => {
            row.addEventListener("focus", () => choose(index));
            row.addEventListener("click", () =>
                this.onSelectMatch({
                    matchId: this.items[index].matchId,
                    shown: this.items.length,
                })
            );
        });
        bindPointing(rows);
        bindArrowKeys(body.querySelector<HTMLElement>(".tbg-wall-list"), rows);
        choose(Math.max(0, this.items.findIndex((item) => item.matchId === this.chosenId)));
    }

    private focusRow(index: number): void {
        const row = this.rootEl?.querySelectorAll<HTMLElement>("[data-match-id]")[index];
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest" });
    }
}
