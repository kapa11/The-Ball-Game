import type { MatchHistoryItem } from "../../../shared/protocol.ts";
import { getMatchHistory, MatchesApiError } from "../api/matches";

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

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

function formatDate(iso: string | null): string {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
}

const PAGE_SIZE = 10;

export class MatchHistoryPanel {
    private readonly currentPlayerId: string;
    private readonly onSelectMatch: (matchId: string) => void;
    private rootEl: HTMLElement | null = null;
    private items: MatchHistoryItem[] = [];
    private seenIds = new Set<string>();
    private total = 0;
    private hasMore = false;
    private isLoading = false;
    private isLoadingMore = false;
    private errorMessage: string | null = null;
    private destroyed = false;

    constructor(
        currentPlayerId: string,
        onSelectMatch: (matchId: string) => void
    ) {
        this.currentPlayerId = currentPlayerId;
        this.onSelectMatch = onSelectMatch;
    }

    public getMarkup(): string {
        return `
            <section class="tbg-history-section" id="tbg-history-section">
                <div class="tbg-history-header">
                    <div>
                        <span class="tbg-panel-eyebrow">Match Archive</span>
                        <h2 class="tbg-panel-title">Match History</h2>
                    </div>
                    <button
                        type="button"
                        class="tbg-btn-outline"
                        id="tbg-history-refresh-btn"
                    >
                        Refresh
                    </button>
                </div>
                <div class="tbg-history-body" id="tbg-history-body"></div>
            </section>
        `;
    }

    public bindAndLoad(container: HTMLElement): void {
        this.rootEl = container.querySelector<HTMLElement>("#tbg-history-section");
        const refreshBtn = container.querySelector<HTMLButtonElement>(
            "#tbg-history-refresh-btn"
        );
        refreshBtn?.addEventListener("click", () => {
            void this.loadInitial();
        });

        void this.loadInitial();
    }

    public destroy(): void {
        this.destroyed = true;
        this.rootEl = null;
    }

    private async loadInitial(): Promise<void> {
        if (this.isLoading || this.isLoadingMore) return;
        this.isLoading = true;
        this.errorMessage = null;
        this.renderBody();

        try {
            const response = await getMatchHistory(PAGE_SIZE, 0);
            if (this.destroyed) return;

            this.items = [];
            this.seenIds.clear();
            for (const item of response.matches) {
                if (!this.seenIds.has(item.matchId)) {
                    this.seenIds.add(item.matchId);
                    this.items.push(item);
                }
            }
            this.total = response.pagination.total;
            this.hasMore = response.pagination.hasMore;
        } catch (err) {
            if (this.destroyed) return;
            this.errorMessage =
                err instanceof MatchesApiError || err instanceof Error
                    ? err.message
                    : "Unable to load match history.";
        } finally {
            if (!this.destroyed) {
                this.isLoading = false;
                this.renderBody();
            }
        }
    }

    private async loadMore(): Promise<void> {
        if (this.isLoading || this.isLoadingMore || !this.hasMore) return;
        this.isLoadingMore = true;
        this.errorMessage = null;
        this.renderBody();

        try {
            const response = await getMatchHistory(
                PAGE_SIZE,
                this.items.length
            );
            if (this.destroyed) return;

            for (const item of response.matches) {
                if (!this.seenIds.has(item.matchId)) {
                    this.seenIds.add(item.matchId);
                    this.items.push(item);
                }
            }
            this.total = response.pagination.total;
            this.hasMore = response.pagination.hasMore;
        } catch (err) {
            if (this.destroyed) return;
            this.errorMessage =
                err instanceof MatchesApiError || err instanceof Error
                    ? err.message
                    : "Unable to load more matches.";
        } finally {
            if (!this.destroyed) {
                this.isLoadingMore = false;
                this.renderBody();
            }
        }
    }

    private renderBody(): void {
        if (!this.rootEl) return;
        const body = this.rootEl.querySelector<HTMLElement>("#tbg-history-body");
        if (!body) return;

        if (this.isLoading && this.items.length === 0) {
            body.innerHTML = `
                <div class="tbg-history-state">
                    <span class="tbg-btn-spinner tbg-btn-spinner--green" aria-hidden="true"></span>
                    <span>Loading match history...</span>
                </div>
            `;
            return;
        }

        if (this.errorMessage && this.items.length === 0) {
            body.innerHTML = `
                <div class="tbg-history-state tbg-history-state--error">
                    <p>${escapeHtml(this.errorMessage)}</p>
                    <button type="button" class="tbg-btn-outline" id="tbg-history-retry-btn">
                        Retry
                    </button>
                </div>
            `;
            body.querySelector<HTMLButtonElement>("#tbg-history-retry-btn")?.addEventListener(
                "click",
                () => void this.loadInitial()
            );
            return;
        }

        if (this.items.length === 0) {
            body.innerHTML = `
                <div class="tbg-history-state">
                    <p>No matches played yet. Create or join a private room to kick off your first match.</p>
                </div>
            `;
            return;
        }

        const rows = this.items
            .map((item) => {
                const outcome = computeMatchOutcome(
                    item.status,
                    item.playerTeam,
                    item.redScore,
                    item.blueScore
                );
                const opponents = item.participants
                    .filter((p) => p.playerId !== this.currentPlayerId)
                    .map((p) => p.displayName || p.username);
                const opponentLabel =
                    opponents.length > 0
                        ? `vs ${opponents.join(", ")}`
                        : `${item.participants.length} participant(s)`;

                return `
                    <button
                        type="button"
                        class="tbg-history-row"
                        data-match-id="${escapeHtml(item.matchId)}"
                    >
                        <span class="tbg-outcome-pill tbg-outcome-pill--${outcome.toLowerCase()}">
                            ${outcome}
                        </span>
                        <div class="tbg-history-score">
                            <span class="tbg-score-red">${item.redScore}</span>
                            <span class="tbg-score-sep">-</span>
                            <span class="tbg-score-blue">${item.blueScore}</span>
                        </div>
                        <div class="tbg-history-meta">
                            <span class="tbg-history-opponents">${escapeHtml(opponentLabel)}</span>
                            <span class="tbg-history-sub">
                                Team ${item.playerTeam} · ${item.status} · ${escapeHtml(formatDate(item.endedAt ?? item.startedAt ?? item.createdAt))}
                            </span>
                        </div>
                        <span class="tbg-history-chevron" aria-hidden="true">→</span>
                    </button>
                `;
            })
            .join("");

        const inlineError = this.errorMessage
            ? `<div class="tbg-error-banner" role="alert"><span>${escapeHtml(this.errorMessage)}</span></div>`
            : "";

        const loadMoreMarkup = this.hasMore
            ? `
                <div class="tbg-history-footer">
                    <span class="tbg-history-count">Showing ${this.items.length} of ${this.total} matches</span>
                    <button
                        type="button"
                        class="tbg-btn-outline"
                        id="tbg-history-load-more"
                        ${this.isLoadingMore ? "disabled" : ""}
                    >
                        ${this.isLoadingMore ? "Loading..." : "Load More"}
                    </button>
                </div>
            `
            : `
                <div class="tbg-history-footer">
                    <span class="tbg-history-count">Showing all ${this.total} match${this.total === 1 ? "" : "es"}</span>
                </div>
            `;

        body.innerHTML = `
            ${inlineError}
            <div class="tbg-history-list">${rows}</div>
            ${loadMoreMarkup}
        `;

        body.querySelectorAll<HTMLButtonElement>("[data-match-id]").forEach(
            (btn) => {
                btn.addEventListener("click", () => {
                    const id = btn.getAttribute("data-match-id");
                    if (id) {
                        this.onSelectMatch(id);
                    }
                });
            }
        );

        body.querySelector<HTMLButtonElement>("#tbg-history-load-more")?.addEventListener(
            "click",
            () => void this.loadMore()
        );
    }
}
