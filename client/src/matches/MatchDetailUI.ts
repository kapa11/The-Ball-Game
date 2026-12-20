import type {
    MatchDetailParticipant,
    MatchDetailResponse,
} from "../../../shared/protocol.ts";
import { getMatchDetail, MatchesApiError } from "../api/matches";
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

function formatTimestamp(iso: string | null): string {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    });
}

export class MatchDetailUI {
    private readonly container: HTMLElement;
    private readonly user: AuthenticatedUser;
    private readonly matchId: string;
    private readonly onBack: () => void;
    private readonly onSignOut: () => void;
    private rootEl: HTMLElement | null = null;
    private destroyed = false;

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
        this.renderShell(`<div class="tbg-history-state"><span class="tbg-btn-spinner tbg-btn-spinner--green"></span><span>Loading match details...</span></div>`);
        void this.loadDetail();
    }

    public destroy(): void {
        this.destroyed = true;
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private async loadDetail(): Promise<void> {
        try {
            const match = await getMatchDetail(this.matchId);
            if (this.destroyed) return;
            this.renderMatch(match);
        } catch (err) {
            if (this.destroyed) return;
            const message =
                err instanceof MatchesApiError || err instanceof Error
                    ? err.message
                    : "Unable to load match details.";
            this.renderShell(`
                <div class="tbg-history-state tbg-history-state--error">
                    <p>${escapeHtml(message)}</p>
                    <div class="tbg-results-actions">
                        <button type="button" class="tbg-btn-outline" id="tbg-detail-retry">Retry</button>
                        <button type="button" class="tbg-submit-btn" id="tbg-detail-back-err">Back to Dashboard</button>
                    </div>
                </div>
            `);
            this.rootEl
                ?.querySelector<HTMLButtonElement>("#tbg-detail-retry")
                ?.addEventListener("click", () => {
                    this.mount();
                });
            this.rootEl
                ?.querySelector<HTMLButtonElement>("#tbg-detail-back-err")
                ?.addEventListener("click", () => this.onBack());
        }
    }

    private renderMatch(match: MatchDetailResponse["match"]): void {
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

        const redPlayers = match.participants.filter((p) => p.team === "RED");
        const bluePlayers = match.participants.filter((p) => p.team === "BLUE");

        const content = `
            <section class="tbg-results-card">
                <div class="tbg-results-header">
                    <span class="tbg-outcome-pill tbg-outcome-pill--${outcome.toLowerCase()}">${outcome}</span>
                    <span class="tbg-badge tbg-badge--capacity">${escapeHtml(match.status)}</span>
                </div>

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

                <div class="tbg-match-timestamps">
                    <div><span>Started</span><strong>${escapeHtml(formatTimestamp(match.startedAt))}</strong></div>
                    <div><span>Ended</span><strong>${escapeHtml(formatTimestamp(match.endedAt))}</strong></div>
                    <div><span>Match ID</span><strong class="tbg-mono">${escapeHtml(match.matchId)}</strong></div>
                </div>

                <div class="tbg-teams-grid">
                    ${this.renderTeamList("RED", "Red Squad", redPlayers)}
                    ${this.renderTeamList("BLUE", "Blue Squad", bluePlayers)}
                </div>

                <div class="tbg-results-actions">
                    <button type="button" class="tbg-submit-btn" id="tbg-detail-back-btn">
                        Back to Dashboard
                    </button>
                </div>
            </section>
        `;

        this.renderShell(content);

        this.rootEl
            ?.querySelector<HTMLButtonElement>("#tbg-detail-back-btn")
            ?.addEventListener("click", () => this.onBack());
    }

    private renderTeamList(
        team: "RED" | "BLUE",
        title: string,
        participants: MatchDetailParticipant[]
    ): string {
        const rows = participants
            .map((p) => {
                const isMe = p.playerId === this.user.playerId;
                return `
                    <li class="tbg-player-slot tbg-player-slot--occupied ${
                        isMe ? "tbg-player-slot--me" : ""
                    }">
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
                        <div class="tbg-participant-times">
                            <span>Joined: ${escapeHtml(formatTimestamp(p.joinedAt))}</span>
                            <span>${p.leftAt ? `Left: ${escapeHtml(formatTimestamp(p.leftAt))}` : "Full match"}</span>
                        </div>
                    </li>
                `;
            })
            .join("");

        return `
            <article class="tbg-team-card tbg-team-card--${team.toLowerCase()}">
                <header class="tbg-team-card-header">
                    <h3 class="tbg-team-title">${escapeHtml(title)}</h3>
                    <span class="tbg-team-count">${participants.length} Player${participants.length === 1 ? "" : "s"}</span>
                </header>
                <ul class="tbg-player-list">
                    ${rows || '<li class="tbg-player-slot tbg-player-slot--empty"><span class="tbg-empty-slot-text">No participants</span></li>'}
                </ul>
            </article>
        `;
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
                        <span class="tbg-topbar-tag">Match Details</span>
                    </div>
                    <div class="tbg-topbar-account">
                        <div class="tbg-account-pill" title="${escapeHtml(this.user.email)}">
                            <span class="tbg-account-avatar" aria-hidden="true">${escapeHtml(getInitials(displayName))}</span>
                            <div class="tbg-account-meta">
                                <span class="tbg-account-name">${escapeHtml(displayName)}</span>
                                <span class="tbg-account-handle">${escapeHtml(handleText)}</span>
                            </div>
                        </div>
                        <button type="button" class="tbg-btn-outline tbg-btn-outline--danger" id="tbg-detail-signout">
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
            .querySelector<HTMLButtonElement>("#tbg-detail-signout")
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
