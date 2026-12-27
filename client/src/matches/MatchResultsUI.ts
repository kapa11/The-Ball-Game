import type { MatchDetailResponse } from "../../../shared/protocol.ts";
import { getMatchDetail } from "../api/matches";
import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { TEAM_NAMES, type RoomPlayer, type RoomTeam } from "../rooms/roomTypes";
import { background } from "../scene/background";
import { escapeHtml } from "../ui/list";
import { frame } from "../ui/page";
import { computeMatchOutcome } from "./MatchHistoryPanel";
import { goalPanels, OUTCOME_TITLES } from "./matchSummary";

export interface MatchResultsFallback {
    matchId: string;
    status: "COMPLETED" | "ABANDONED";
    redScore: number;
    blueScore: number;
    reason?: string;
    /** True when the client missed the terminal match event while offline and only has an estimate until the DB loads. */
    uncertainStatus?: boolean;
    /** Whether returning to the existing room lobby for a rematch is possible. */
    canPlayAgain?: boolean;
    /** Who was in the room when the match started, in case the saved match can't be loaded. */
    players?: RoomPlayer[];
}

type Match = MatchDetailResponse["match"];

/** The saved match, or null if it can't be loaded. Never fails. */
export async function loadMatchResult(matchId: string): Promise<Match | null> {
    // The server saves the match as it ends, so its record can come a moment later.
    for (const delay of [0, 350, 750]) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        try {
            const match = await getMatchDetail(matchId);
            if (match.status !== "PLAYING") return match;
        } catch {
            // Try again, then show what the match itself said.
        }
    }
    return null;
}

interface ResultPlayer {
    playerId: string;
    displayName: string;
    team: RoomTeam;
    left: boolean;
}

/** The result after a match: the ball in the middle with a panel for every goal. */
export class MatchResultsUI {
    private readonly container: HTMLElement;
    private readonly user: AuthenticatedUser;
    private readonly fallback: MatchResultsFallback;
    private readonly result: Promise<Match | null>;
    private readonly onPlayAgain: () => void;
    private readonly onReturnToDashboard: () => void;
    private readonly onSignOut: () => void;
    private rootEl: HTMLElement | null = null;
    private destroyed = false;
    private isLeaving = false;

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        fallback: MatchResultsFallback,
        callbacks: {
            onPlayAgain: () => void;
            onReturnToDashboard: () => void;
            onSignOut: () => void;
        },
        result: Promise<Match | null> = loadMatchResult(fallback.matchId)
    ) {
        this.result = result;
        this.container = container;
        this.user = user;
        this.fallback = fallback;
        this.onPlayAgain = callbacks.onPlayAgain;
        this.onReturnToDashboard = callbacks.onReturnToDashboard;
        this.onSignOut = callbacks.onSignOut;
    }

    public mount(): void {
        const screen = document.createElement("main");
        screen.className = "tbg-page tbg-page--results";
        screen.innerHTML = frame({
            low: `<p class="tbg-page-note" role="status">Getting the result...</p>`,
        });
        this.container.appendChild(screen);
        this.rootEl = screen;
        background.show("closed", screen);
        void this.load();
    }

    public destroy(): void {
        this.destroyed = true;
        this.rootEl?.remove();
        this.rootEl = null;
    }

    private async load(): Promise<void> {
        const match = await this.result;
        if (!this.destroyed) this.render(match);
    }

    /** Shows the saved match, or what the match itself said while it isn't saved yet. */
    private render(saved: Match | null): void {
        const root = this.rootEl;
        if (!root) return;
        const { status, redScore, blueScore } = saved ?? this.fallback;
        const players: ResultPlayer[] = saved
            ? saved.participants.map((p) => ({ ...p, left: p.leftAt !== null }))
            : (this.fallback.players ?? []).map((p) => ({ ...p, left: false }));

        const me = players.find((p) => p.playerId === this.user.playerId);
        const statusUncertain = !saved && this.fallback.uncertainStatus === true;
        const outcome =
            !statusUncertain && (me || status === "ABANDONED")
                ? computeMatchOutcome(status, me?.team ?? "RED", redScore, blueScore)
                : null;
        const note = statusUncertain
            ? "The final result is still loading. Check your match history shortly."
            : status === "ABANDONED"
              ? this.fallback.reason === "Match initialization failed"
                  ? "The match couldn’t start."
                  : this.fallback.reason === "Server restarted"
                    ? "The game’s server restarted."
                    : "Everyone left before the end."
              : saved
                ? ""
                : "The result is still being saved. It will show in your match history soon.";

        const showPlayAgain =
            this.fallback.canPlayAgain !== false &&
            this.fallback.reason !== "Server restarted";

        const team = (name: RoomTeam, own: number, other: number) => {
            const list = players.filter((p) => p.team === name);
            return `
                <h2 class="tbg-page-${name.toLowerCase()}">${TEAM_NAMES[name]}</h2>
                <strong class="tbg-page-score" ${own < other ? "data-lost" : ""}>${own}</strong>
                <ul class="tbg-page-seats">${list.map((p) => this.getPlayerMarkup(p)).join("")}</ul>
            `;
        };
        root.innerHTML = frame({
            corner: `<button type="button" class="tbg-page-quiet" id="tbg-results-signout">Sign out</button>`,
            top: `
                <h1 class="tbg-page-title--big" tabindex="-1" ${outcome ? `data-outcome="${outcome}"` : ""}>${outcome ? OUTCOME_TITLES[outcome] : statusUncertain ? "Match ended" : "Full time"}</h1>
                ${note ? `<p class="tbg-page-note">${note}</p>` : ""}
            `,
            left: team("RED", redScore, blueScore),
            right: team("BLUE", blueScore, redScore),
            low: showPlayAgain
                ? `
                <button type="button" class="tbg-page-main" id="tbg-results-again-btn">Play again</button>
                <div class="tbg-page-links">
                    <button type="button" class="tbg-page-quiet" id="tbg-results-dashboard-btn">Back to the menu</button>
                </div>
            `
                : `<button type="button" class="tbg-page-main" id="tbg-results-dashboard-btn">Back to the menu</button>`,
        });
        root.querySelector("#tbg-results-again-btn")?.addEventListener("click", () => {
            if (this.isLeaving) return;
            this.isLeaving = true;
            this.onPlayAgain();
        });
        const back = root.querySelector<HTMLButtonElement>("#tbg-results-dashboard-btn");
        const signOut = root.querySelector<HTMLButtonElement>("#tbg-results-signout");
        back?.addEventListener("click", () => {
            if (this.isLeaving) return;
            this.isLeaving = true;
            this.onReturnToDashboard();
        });
        signOut?.addEventListener("click", async () => {
            if (this.isLeaving) return;
            this.isLeaving = true;
            signOut.textContent = "Signing out...";
            try {
                await auth.signOut();
            } finally {
                this.onSignOut();
            }
        });

        // After the buttons, so they work even if the ball can't be drawn.
        background.show("score", root, { seats: goalPanels(redScore, blueScore) });
        // Not the button: a player may still be pressing Space to kick.
        root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    }

    private getPlayerMarkup(player: ResultPlayer): string {
        const name = escapeHtml(player.displayName);
        const side = player.team === "RED" ? "left" : "right";
        return `
            <li data-line="${side}" data-team="${player.team.toLowerCase()}">
                <span class="tbg-page-name" title="${name}">${name}</span>
                ${player.playerId === this.user.playerId ? "<small>you</small>" : ""}
                ${player.left ? "<small>left</small>" : ""}
            </li>
        `;
    }
}
