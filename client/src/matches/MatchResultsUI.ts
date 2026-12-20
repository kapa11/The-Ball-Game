import type { MatchDetailResponse } from "../../../shared/protocol.ts";
import { getMatchDetail } from "../api/matches";
import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { computeMatchOutcome } from "./MatchHistoryPanel";

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "TB";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export interface MatchResultsFallback {
    matchId: string;
    status: "COMPLETED" | "ABANDONED";
    redScore: number;
    blueScore: number;
    reason?: string;
}

export class MatchResultsUI {
    private readonly container: HTMLElement;
    private readonly user: AuthenticatedUser;
    private readonly fallback: MatchResultsFallback;
    private readonly onReturnToDashboard: () => void;
    private readonly onSignOut: () => void;
    private rootEl: HTMLElement | null = null;
    private destroyed = false;

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        fallback: MatchResultsFallback,
        callbacks: {
            onReturnToDashboard: () => void;
            onSignOut: () => void;
        }
    ) {
        this.container = container;
        this.user = user;
        this.fallback = fallback;
        this.onReturnToDashboard = callbacks.onReturnToDashboard;
        this.onSignOut = callbacks.onSignOut;
    }

    public mount(): void {
        this.renderShell(`
            <section class="tbg-results-card">
                <div class="tbg-history-state">
                    <span class="tbg-btn-spinner tbg-btn-spinner--green" aria-hidden="true"></span>
                    <span>Loading official match results...</span>
                </div>
            </section>
        `);
        void this.loadAuthoritativeResults();
    }

    public destroy(): void {
        this.destroyed = true;
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private async loadAuthoritativeResults(): Promise<void> {
        // Retry briefly in case async DB finalization is still committing on the server.
        const retryDelays = [0, 350, 750];

        for (let i = 0; i < retryDelays.length; i++) {
            if (retryDelays[i] > 0) {
                await new Promise((r) => setTimeout(r, retryDelays[i]));
            }
            if (this.destroyed) return;

            try {
                const detail = await getMatchDetail(this.fallback.matchId);
                if (this.destroyed) return;
                // Wait one more brief retry if DB still reflects PLAYING
                if (detail.status === "PLAYING" && i < retryDelays.length - 1) {
                    continue;
                }
                this.renderResults(detail, false);
                return;
            } catch {
                if (i === retryDelays.length - 1) {
                    if (this.destroyed) return;
                    this.renderFallbackResults();
                    return;
                }
            }
        }
    }

    private renderResults(
        match: MatchDetailResponse["match"],
        isFallback: boolean
    ): void {
        const me = match.participants.find(
            (p) => p.playerId === this.user.playerId
        );
        const outcome = me
            ? computeMatchOutcome(
                  match.status,
                  me.team,
                  match.redScore,
                  match.blueScore
              )
            : match.status === "ABANDONED"
              ? "ABANDONED"
              : "DRAW";

        const headline =
            outcome === "WIN"
                ? "Victory!"
                : outcome === "LOSS"
                  ? "Defeat"
                  : outcome === "DRAW"
                    ? "Draw"
                    : "Match Abandoned";

        const subtitle =
            outcome === "ABANDONED"
                ? this.fallback.reason ?? "This match ended before full time."
                : isFallback
                  ? "Official record is still syncing; showing final match summary."
                  : "Official match result recorded in your career history.";

        const redPlayers = match.participants.filter((p) => p.team === "RED");
        const bluePlayers = match.participants.filter((p) => p.team === "BLUE");

        const renderSquad = (
            team: "RED" | "BLUE",
            title: string,
            players: MatchDetailResponse["match"]["participants"]
        ) => `
            <article class="tbg-team-card tbg-team-card--${team.toLowerCase()}">
                <header class="tbg-team-card-header">
                    <h3 class="tbg-team-title">${title}</h3>
                    <span class="tbg-team-count">${players.length} Player${players.length === 1 ? "" : "s"}</span>
                </header>
                <ul class="tbg-player-list">
                    ${
                        players
                            .map((p) => {
                                const isMe = p.playerId === this.user.playerId;
                                return `
                                    <li class="tbg-player-slot tbg-player-slot--occupied ${isMe ? "tbg-player-slot--me" : ""}">
                                        <div class="tbg-player-identity">
                                            <span class="tbg-player-team-dot tbg-player-team-dot--${team.toLowerCase()}"></span>
                                            <div class="tbg-player-names">
                                                <div class="tbg-player-name-row">
                                                    <span class="tbg-player-name">${escapeHtml(p.displayName)}</span>
                                                    ${isMe ? '<span class="tbg-role-tag tbg-role-tag--you">You</span>' : ""}
                                                </div>
                                                <span class="tbg-player-handle">@${escapeHtml(p.username)}</span>
                                            </div>
                                        </div>
                                    </li>
                                `;
                            })
                            .join("") ||
                        '<li class="tbg-player-slot tbg-player-slot--empty"><span class="tbg-empty-slot-text">No participants recorded</span></li>'
                    }
                </ul>
            </article>
        `;

        this.renderShell(`
            <section class="tbg-results-card">
                <div class="tbg-results-header">
                    <span class="tbg-outcome-pill tbg-outcome-pill--${outcome.toLowerCase()}">${outcome}</span>
                    <span class="tbg-badge tbg-badge--capacity">${escapeHtml(match.status)}</span>
                </div>

                <h1 class="tbg-results-title">${escapeHtml(headline)}</h1>
                <p class="tbg-results-subtitle">${escapeHtml(subtitle)}</p>

                <div class="tbg-scoreboard">
                    <div class="tbg-scoreboard-side tbg-scoreboard-side--red">
                        <span class="tbg-scoreboard-label">RED SQUAD</span>
                        <strong class="tbg-scoreboard-value">${match.redScore}</strong>
                    </div>
                    <span class="tbg-scoreboard-vs">:</span>
                    <div class="tbg-scoreboard-side tbg-scoreboard-side--blue">
                        <span class="tbg-scoreboard-label">BLUE SQUAD</span>
                        <strong class="tbg-scoreboard-value">${match.blueScore}</strong>
                    </div>
                </div>

                ${
                    match.participants.length > 0
                        ? `
                    <div class="tbg-teams-grid">
                        ${renderSquad("RED", "Red Squad", redPlayers)}
                        ${renderSquad("BLUE", "Blue Squad", bluePlayers)}
                    </div>
                `
                        : ""
                }

                <div class="tbg-results-actions">
                    <button type="button" class="tbg-submit-btn" id="tbg-results-dashboard-btn">
                        Return to Dashboard
                    </button>
                </div>
            </section>
        `);

        this.rootEl
            ?.querySelector<HTMLButtonElement>("#tbg-results-dashboard-btn")
            ?.addEventListener("click", () => this.onReturnToDashboard());
    }

    private renderFallbackResults(): void {
        this.renderResults(
            {
                matchId: this.fallback.matchId,
                status: this.fallback.status,
                redScore: this.fallback.redScore,
                blueScore: this.fallback.blueScore,
                createdAt: new Date().toISOString(),
                startedAt: null,
                endedAt: new Date().toISOString(),
                participants: [],
            },
            true
        );
    }

    private renderShell(mainContent: string): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const displayName =
            this.user.name || this.user.username || this.user.email.split("@")[0];
        const handleText = this.user.username
            ? `@${this.user.username}`
            : this.user.email;

        const screen = document.createElement("div");
        screen.className = "tbg-shell-screen";
        screen.innerHTML = `
            <div class="tbg-pitch-backdrop" aria-hidden="true">
                <div class="tbg-pitch-glow-orb"></div>
            </div>
            <div class="tbg-shell-layout">
                <header class="tbg-topbar">
                    <div class="tbg-topbar-brand">
                        <div class="tbg-logo tbg-logo--sm">TB<span class="tbg-logo-accent">G</span></div>
                        <span class="tbg-topbar-divider" aria-hidden="true"></span>
                        <span class="tbg-topbar-tag">Match Results</span>
                    </div>
                    <div class="tbg-topbar-account">
                        <div class="tbg-account-pill" title="${escapeHtml(this.user.email)}">
                            <span class="tbg-account-avatar" aria-hidden="true">${escapeHtml(getInitials(displayName))}</span>
                            <div class="tbg-account-meta">
                                <span class="tbg-account-name">${escapeHtml(displayName)}</span>
                                <span class="tbg-account-handle">${escapeHtml(handleText)}</span>
                            </div>
                        </div>
                        <button type="button" class="tbg-btn-outline tbg-btn-outline--danger" id="tbg-results-signout">
                            Sign Out
                        </button>
                    </div>
                </header>
                <main class="tbg-dashboard-main">
                    ${mainContent}
                </main>
            </div>
        `;

        this.container.appendChild(screen);
        this.rootEl = screen;

        screen
            .querySelector<HTMLButtonElement>("#tbg-results-signout")
            ?.addEventListener("click", async (e) => {
                const btn = e.currentTarget as HTMLButtonElement;
                btn.disabled = true;
                btn.textContent = "Signing out...";
                try {
                    await auth.signOut();
                } finally {
                    this.onSignOut();
                }
            });
    }
}
