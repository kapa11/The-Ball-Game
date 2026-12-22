import {
    MAX_GOAL_LIMIT,
    MAX_MATCH_DURATION_SECONDS,
    MIN_GOAL_LIMIT,
    MIN_MATCH_DURATION_SECONDS,
    type MatchSettings,
} from "../../../shared/protocol.ts";
import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import type { SocketClient } from "../network/SocketClient";
import type {
    RoomPlayer,
    RoomSessionState,
    RoomTeam,
} from "../rooms/roomTypes";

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

function formatDurationLabel(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (secs === 0) {
        return `${mins} min`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
}

const DURATION_PRESETS_SECONDS = [120, 180, 300, 600, 900];
const GOAL_LIMIT_PRESETS = [3, 5, 7, 10];

export class RoomLobbyUI {
    private readonly container: HTMLElement;
    private rootEl: HTMLElement | null = null;
    private readonly user: AuthenticatedUser;
    private readonly socketClient: SocketClient;
    private state: RoomSessionState;
    private errorMessage: string | null = null;
    private readonly onMatchStarting: (
        state: RoomSessionState,
        matchId: string
    ) => void;
    private readonly onLeaveMatch: () => void;
    private readonly onSignOut: () => void;
    private isLeaving = false;
    private copyFeedbackTimeout: number | null = null;
    private unsubRoomState: (() => void) | null = null;
    private unsubMatchStarting: (() => void) | null = null;

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        socketClient: SocketClient,
        initialState: RoomSessionState,
        callbacks: {
            onMatchStarting: (state: RoomSessionState, matchId: string) => void;
            onLeaveMatch: () => void;
            onSignOut: () => void;
        }
    ) {
        this.container = container;
        this.user = user;
        this.socketClient = socketClient;
        this.state = initialState;
        this.onMatchStarting = callbacks.onMatchStarting;
        this.onLeaveMatch = callbacks.onLeaveMatch;
        this.onSignOut = callbacks.onSignOut;
    }

    public mount(): void {
        this.unsubRoomState = this.socketClient.onRoomState((nextState) => {
            if (nextState.roomId !== this.state.roomId) {
                return;
            }
            this.state = nextState;
            this.errorMessage = null;
            this.render();
        });

        this.unsubMatchStarting = this.socketClient.onMatchStarting(
            ({ room, matchId }) => {
                if (room.roomId !== this.state.roomId) {
                    return;
                }
                this.state = room;
                this.onMatchStarting(room, matchId);
            }
        );

        this.render();
    }

    public destroy(): void {
        if (this.unsubRoomState) {
            this.unsubRoomState();
            this.unsubRoomState = null;
        }
        if (this.unsubMatchStarting) {
            this.unsubMatchStarting();
            this.unsubMatchStarting = null;
        }
        if (this.copyFeedbackTimeout !== null) {
            window.clearTimeout(this.copyFeedbackTimeout);
            this.copyFeedbackTimeout = null;
        }
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
    }

    private getCurrentPlayerId(): string {
        return this.socketClient.getPlayerId() ?? this.user.playerId;
    }

    private getStartEligibility(
        state: RoomSessionState,
        isHost: boolean
    ): { allowed: boolean; reason?: string } {
        if (!isHost) {
            return {
                allowed: false,
                reason: "Waiting for the room host to start the match.",
            };
        }

        if (state.status !== "LOBBY") {
            return {
                allowed: false,
                reason: "Match is already in progress.",
            };
        }

        if (state.players.length < 2) {
            return {
                allowed: false,
                reason: "At least 2 players are required to start the match.",
            };
        }

        if (state.players.some((p) => !p.connected)) {
            return {
                allowed: false,
                reason: "Waiting for disconnected players to reconnect.",
            };
        }

        if (state.players.some((p) => !p.isReady)) {
            return {
                allowed: false,
                reason: "All players in the lobby must mark themselves Ready before kickoff.",
            };
        }

        const redCount = state.players.filter((p) => p.team === "RED").length;
        const blueCount = state.players.filter((p) => p.team === "BLUE").length;
        if (redCount < 1 || blueCount < 1) {
            return {
                allowed: false,
                reason: "Both Red and Blue squads must have at least one player.",
            };
        }

        return { allowed: true };
    }

    private render(): void {
        if (this.rootEl) {
            this.rootEl.remove();
        }

        const state = this.state;
        const currentPlayerId = this.getCurrentPlayerId();
        const isHost = state.hostPlayerId === currentPlayerId;
        const startCheck = this.getStartEligibility(state, isHost);

        const currentPlayer = state.players.find(
            (p) => p.playerId === currentPlayerId
        );
        const redPlayers = state.players.filter((p) => p.team === "RED");
        const bluePlayers = state.players.filter((p) => p.team === "BLUE");
        const maxPerTeam = state.maxPlayers / 2;
        const readyCount = state.players.filter((p) => p.isReady).length;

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
                <svg class="tbg-pitch-svg" viewBox="0 0 1200 720" xmlns="http://www.w3.org/2000/svg">
                    <rect x="60" y="40" width="1080" height="640" rx="6" />
                    <line x1="600" y1="40" x2="600" y2="680" />
                    <circle cx="600" cy="360" r="92" />
                    <circle cx="600" cy="360" r="4" fill="rgba(34, 197, 94, 0.25)" />
                    <rect x="60" y="180" width="170" height="360" />
                    <rect x="60" y="265" width="64" height="190" />
                    <path d="M 230 290 A 85 85 0 0 1 230 430" />
                    <rect x="970" y="180" width="170" height="360" />
                    <rect x="1076" y="265" width="64" height="190" />
                    <path d="M 970 290 A 85 85 0 0 0 970 430" />
                </svg>
            </div>

            <div class="tbg-shell-layout">
                <!-- Top Navigation Bar -->
                <header class="tbg-topbar">
                    <div class="tbg-topbar-brand">
                        <div class="tbg-logo tbg-logo--sm">
                            TB<span class="tbg-logo-accent">G</span>
                        </div>
                        <span class="tbg-topbar-divider" aria-hidden="true"></span>
                        <span class="tbg-topbar-tag">Match Lobby</span>
                    </div>

                    <div class="tbg-topbar-account">
                        <div class="tbg-account-pill" title="${escapeHtml(this.user.email)}">
                            <span class="tbg-account-avatar" aria-hidden="true">${escapeHtml(getInitials(displayName))}</span>
                            <div class="tbg-account-meta">
                                <span class="tbg-account-name">${escapeHtml(displayName)}</span>
                                <span class="tbg-account-handle">${escapeHtml(handleText)}</span>
                            </div>
                        </div>
                        <button
                            type="button"
                            class="tbg-btn-outline tbg-btn-outline--danger"
                            id="tbg-lobby-signout"
                        >
                            Sign Out
                        </button>
                    </div>
                </header>

                <main class="tbg-lobby-main">
                    <!-- Room Header Banner -->
                    <section class="tbg-lobby-banner">
                        <div class="tbg-lobby-banner-info">
                            <div class="tbg-lobby-badges">
                                <span class="tbg-badge tbg-badge--private">
                                    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                        <path fill-rule="evenodd" d="M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z" clip-rule="evenodd" />
                                    </svg>
                                    Private Room
                                </span>
                                <span class="tbg-badge tbg-badge--capacity">
                                    ${state.players.length} / ${state.maxPlayers} Players (${maxPerTeam}v${maxPerTeam})
                                </span>
                                <span class="tbg-badge tbg-badge--ready">
                                    ${readyCount} / ${state.players.length} Ready
                                </span>
                            </div>
                            <h1 class="tbg-lobby-title">${escapeHtml(state.name)}</h1>
                        </div>

                        <div class="tbg-room-code-box">
                            <div class="tbg-room-code-meta">
                                <span class="tbg-room-code-label">Room Name</span>
                                <strong class="tbg-room-code-value" id="tbg-room-name-value">${escapeHtml(state.name)}</strong>
                            </div>
                            <button
                                type="button"
                                class="tbg-copy-code-btn"
                                id="tbg-copy-name-btn"
                                aria-label="Copy room name"
                            >
                                <svg class="tbg-copy-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                    <path d="M7 3.5A1.5 1.5 0 018.5 2h3.879a1.5 1.5 0 011.06.44l3.122 3.12A1.5 1.5 0 0117 6.622V12.5a1.5 1.5 0 01-1.5 1.5h-1v-3.379a3 3 0 00-.879-2.121L10.5 5.379A3 3 0 008.379 4.5H7v-1z" />
                                    <path d="M4.5 6A1.5 1.5 0 003 7.5v9A1.5 1.5 0 004.5 18h7a1.5 1.5 0 001.5-1.5v-5.879a1.5 1.5 0 00-.44-1.06L9.44 6.439A1.5 1.5 0 008.378 6H4.5z" />
                                </svg>
                                <span id="tbg-copy-name-label">Copy Name</span>
                            </button>
                        </div>
                    </section>

                    <div class="tbg-error-banner" id="tbg-lobby-error" role="alert" ${
                        this.errorMessage ? "" : "hidden"
                    }>
                        <svg class="tbg-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                            <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd" />
                        </svg>
                        <span id="tbg-lobby-error-text">${escapeHtml(this.errorMessage ?? "")}</span>
                    </div>

                    <!-- Match Settings Bar (Host configurable, synced to all players) -->
                    ${this.renderMatchSettingsSection(state, isHost)}

                    <!-- Teams Grid (RED vs BLUE) -->
                    <section class="tbg-teams-grid">
                        ${this.renderTeamColumn("RED", "Red Squad", redPlayers, maxPerTeam, currentPlayerId)}
                        ${this.renderTeamColumn("BLUE", "Blue Squad", bluePlayers, maxPerTeam, currentPlayerId)}
                    </section>

                    <!-- Lobby Controls Footer -->
                    <footer class="tbg-lobby-footer">
                        <div class="tbg-lobby-footer-left">
                            <button
                                type="button"
                                class="tbg-btn-outline tbg-btn-outline--danger"
                                id="tbg-leave-match-btn"
                            >
                                Leave Match
                            </button>
                            <span class="tbg-lobby-status-hint">
                                ${escapeHtml(
                                    startCheck.allowed
                                        ? "All players are ready! Host can start the match."
                                        : startCheck.reason ?? ""
                                )}
                            </span>
                        </div>

                        <div class="tbg-lobby-footer-actions">
                            <button
                                type="button"
                                class="tbg-ready-toggle-btn ${
                                    currentPlayer?.isReady
                                        ? "tbg-ready-toggle-btn--active"
                                        : ""
                                }"
                                id="tbg-toggle-ready-btn"
                            >
                                <span class="tbg-ready-dot"></span>
                                <span>${
                                    currentPlayer?.isReady ? "Ready" : "Mark Ready"
                                }</span>
                            </button>

                            ${
                                isHost
                                    ? `
                                <button
                                    type="button"
                                    class="tbg-submit-btn tbg-start-match-btn"
                                    id="tbg-start-match-btn"
                                    ${startCheck.allowed ? "" : "disabled"}
                                >
                                    <span>Start Match</span>
                                </button>
                            `
                                    : `
                                <div class="tbg-host-wait-pill">
                                    <span class="tbg-btn-spinner tbg-btn-spinner--green" aria-hidden="true"></span>
                                    <span>Waiting for Host</span>
                                </div>
                            `
                            }
                        </div>
                    </footer>
                </main>
            </div>
        `;

        this.container.appendChild(screen);
        this.rootEl = screen;

        this.bindEvents(screen, state, currentPlayer, isHost);
    }

    private renderMatchSettingsSection(
        state: RoomSessionState,
        isHost: boolean
    ): string {
        const { durationSeconds, goalLimit } = state.settings;
        const canEdit = isHost && state.status === "LOBBY";
        const durationMinutes = Math.round(durationSeconds / 60);
        const isCustomDuration = !DURATION_PRESETS_SECONDS.includes(durationSeconds);
        const isCustomGoal = !GOAL_LIMIT_PRESETS.includes(goalLimit);

        if (!canEdit) {
            return `
                <section class="tbg-lobby-settings" aria-label="Match settings">
                    <div class="tbg-lobby-settings-head">
                        <span class="tbg-panel-eyebrow">Match Rules</span>
                        <span class="tbg-badge tbg-badge--capacity">
                            ${state.status === "LOBBY" ? "Host Controlled" : "Locked"}
                        </span>
                    </div>
                    <div class="tbg-lobby-settings-summary">
                        <div class="tbg-setting-readout">
                            <span class="tbg-setting-label">Match Duration</span>
                            <strong class="tbg-setting-value" id="tbg-setting-duration-display">
                                ${escapeHtml(formatDurationLabel(durationSeconds))}
                            </strong>
                        </div>
                        <div class="tbg-setting-readout">
                            <span class="tbg-setting-label">Goal Limit</span>
                            <strong class="tbg-setting-value" id="tbg-setting-goals-display">
                                First to ${goalLimit} Goal${goalLimit === 1 ? "" : "s"}
                            </strong>
                        </div>
                        <p class="tbg-setting-note">
                            Match ends as soon as either team reaches the goal limit or time expires.
                        </p>
                    </div>
                </section>
            `;
        }

        const durationOptions = DURATION_PRESETS_SECONDS.map(
            (sec) => `
                <option value="${sec}" ${durationSeconds === sec ? "selected" : ""}>
                    ${formatDurationLabel(sec)}
                </option>
            `
        ).join("");

        const goalOptions = GOAL_LIMIT_PRESETS.map(
            (goals) => `
                <option value="${goals}" ${goalLimit === goals ? "selected" : ""}>
                    ${goals} Goal${goals === 1 ? "" : "s"}
                </option>
            `
        ).join("");

        return `
            <section class="tbg-lobby-settings" aria-label="Match settings">
                <div class="tbg-lobby-settings-head">
                    <div>
                        <span class="tbg-panel-eyebrow">Match Rules</span>
                        <span class="tbg-setting-note">Ends when either limit is reached</span>
                    </div>
                    <span class="tbg-role-tag tbg-role-tag--host">Host Settings</span>
                </div>

                <div class="tbg-lobby-settings-controls">
                    <div class="tbg-setting-control-group">
                        <label class="tbg-label" for="tbg-setting-duration-select">Match Duration</label>
                        <div class="tbg-setting-input-row">
                            <select class="tbg-input tbg-select" id="tbg-setting-duration-select">
                                ${durationOptions}
                                <option value="custom" ${isCustomDuration ? "selected" : ""}>Custom (min)</option>
                            </select>
                            <input
                                type="number"
                                class="tbg-input tbg-setting-custom-input"
                                id="tbg-setting-duration-custom"
                                min="${Math.ceil(MIN_MATCH_DURATION_SECONDS / 60)}"
                                max="${Math.floor(MAX_MATCH_DURATION_SECONDS / 60)}"
                                step="1"
                                value="${durationMinutes}"
                                aria-label="Custom duration in minutes"
                                ${isCustomDuration ? "" : "hidden"}
                            />
                        </div>
                    </div>

                    <div class="tbg-setting-control-group">
                        <label class="tbg-label" for="tbg-setting-goals-select">Goal Limit</label>
                        <div class="tbg-setting-input-row">
                            <select class="tbg-input tbg-select" id="tbg-setting-goals-select">
                                ${goalOptions}
                                <option value="custom" ${isCustomGoal ? "selected" : ""}>Custom</option>
                            </select>
                            <input
                                type="number"
                                class="tbg-input tbg-setting-custom-input"
                                id="tbg-setting-goals-custom"
                                min="${MIN_GOAL_LIMIT}"
                                max="${MAX_GOAL_LIMIT}"
                                step="1"
                                value="${goalLimit}"
                                aria-label="Custom goal limit"
                                ${isCustomGoal ? "" : "hidden"}
                            />
                        </div>
                    </div>
                </div>
            </section>
        `;
    }

    private renderTeamColumn(
        team: RoomTeam,
        title: string,
        players: RoomPlayer[],
        maxPerTeam: number,
        currentPlayerId: string
    ): string {
        const isCurrentTeam = players.some((p) => p.playerId === currentPlayerId);
        const isFull = players.length >= maxPerTeam;
        const emptySlotsCount = Math.max(0, maxPerTeam - players.length);

        const playerRows = players
            .map((player) => {
                const isMe = player.playerId === currentPlayerId;
                const handle = player.username ? `@${player.username}` : "";
                const statusLabel = !player.connected
                    ? "Reconnecting..."
                    : player.isReady
                      ? "Ready"
                      : "Not Ready";
                const statusClass = !player.connected
                    ? "tbg-ready-pill--unready"
                    : player.isReady
                      ? "tbg-ready-pill--ready"
                      : "tbg-ready-pill--unready";

                return `
                    <li class="tbg-player-slot tbg-player-slot--occupied ${
                        isMe ? "tbg-player-slot--me" : ""
                    }">
                        <div class="tbg-player-identity">
                            <span class="tbg-player-team-dot tbg-player-team-dot--${team.toLowerCase()}"></span>
                            <div class="tbg-player-names">
                                <div class="tbg-player-name-row">
                                    <span class="tbg-player-name">${escapeHtml(player.displayName)}</span>
                                    ${
                                        isMe
                                            ? '<span class="tbg-role-tag tbg-role-tag--you">You</span>'
                                            : ""
                                    }
                                    ${
                                        player.isHost
                                            ? '<span class="tbg-role-tag tbg-role-tag--host">Host</span>'
                                            : ""
                                    }
                                </div>
                                ${
                                    handle
                                        ? `<span class="tbg-player-handle">${escapeHtml(handle)}</span>`
                                        : ""
                                }
                            </div>
                        </div>

                        <span class="tbg-ready-pill ${statusClass}">
                            ${statusLabel}
                        </span>
                    </li>
                `;
            })
            .join("");

        const emptySlots = Array.from({ length: emptySlotsCount })
            .map(
                () => `
                <li class="tbg-player-slot tbg-player-slot--empty">
                    <span class="tbg-empty-slot-text">Open Pitch Slot</span>
                </li>
            `
            )
            .join("");

        return `
            <article class="tbg-team-card tbg-team-card--${team.toLowerCase()}">
                <header class="tbg-team-card-header">
                    <div class="tbg-team-title-group">
                        <span class="tbg-team-Crest tbg-team-crest--${team.toLowerCase()}"></span>
                        <div>
                            <h2 class="tbg-team-title">${escapeHtml(title)}</h2>
                            <span class="tbg-team-count">${players.length} / ${maxPerTeam} Players</span>
                        </div>
                    </div>

                    <button
                        type="button"
                        class="tbg-join-team-btn tbg-join-team-btn--${team.toLowerCase()}"
                        data-switch-team="${team}"
                        ${isCurrentTeam || isFull ? "disabled" : ""}
                    >
                        ${
                            isCurrentTeam
                                ? "Joined"
                                : isFull
                                  ? "Full"
                                  : `Join ${team === "RED" ? "Red" : "Blue"}`
                        }
                    </button>
                </header>

                <ul class="tbg-player-list">
                    ${playerRows}
                    ${emptySlots}
                </ul>
            </article>
        `;
    }

    private showLobbyError(message: string): void {
        this.errorMessage = message;
        if (!this.rootEl) return;
        const banner = this.rootEl.querySelector<HTMLElement>("#tbg-lobby-error");
        const text = this.rootEl.querySelector<HTMLElement>("#tbg-lobby-error-text");
        if (!banner || !text) return;
        text.textContent = message;
        banner.hidden = false;
    }

    private bindEvents(
        screen: HTMLElement,
        state: RoomSessionState,
        currentPlayer: RoomPlayer | undefined,
        isHost: boolean
    ): void {
        const copyBtn = screen.querySelector<HTMLButtonElement>("#tbg-copy-name-btn");
        const copyLabel = screen.querySelector<HTMLElement>("#tbg-copy-name-label");
        const leaveBtn = screen.querySelector<HTMLButtonElement>("#tbg-leave-match-btn");
        const readyBtn = screen.querySelector<HTMLButtonElement>("#tbg-toggle-ready-btn");
        const startBtn = screen.querySelector<HTMLButtonElement>("#tbg-start-match-btn");
        const signOutBtn = screen.querySelector<HTMLButtonElement>("#tbg-lobby-signout");
        const teamSwitchBtns = screen.querySelectorAll<HTMLButtonElement>("[data-switch-team]");

        if (isHost && state.status === "LOBBY") {
            const durationSelect = screen.querySelector<HTMLSelectElement>(
                "#tbg-setting-duration-select"
            );
            const durationCustom = screen.querySelector<HTMLInputElement>(
                "#tbg-setting-duration-custom"
            );
            const goalsSelect = screen.querySelector<HTMLSelectElement>(
                "#tbg-setting-goals-select"
            );
            const goalsCustom = screen.querySelector<HTMLInputElement>(
                "#tbg-setting-goals-custom"
            );

            const pushSettings = async (next: MatchSettings) => {
                try {
                    const updated = await this.socketClient.updateRoomSettings(next);
                    this.state = updated;
                    this.errorMessage = null;
                    this.render();
                } catch (err) {
                    this.showLobbyError(
                        err instanceof Error
                            ? err.message
                            : "Unable to update match settings."
                    );
                }
            };

            durationSelect?.addEventListener("change", () => {
                if (durationSelect.value === "custom") {
                    if (durationCustom) {
                        durationCustom.hidden = false;
                        durationCustom.focus();
                    }
                    return;
                }
                if (durationCustom) {
                    durationCustom.hidden = true;
                }
                const durationSeconds = Number(durationSelect.value);
                if (Number.isInteger(durationSeconds)) {
                    void pushSettings({
                        durationSeconds,
                        goalLimit: this.state.settings.goalLimit,
                    });
                }
            });

            durationCustom?.addEventListener("change", () => {
                const mins = Number(durationCustom.value);
                if (!Number.isInteger(mins)) {
                    this.showLobbyError("Custom duration must be a whole number of minutes.");
                    return;
                }
                void pushSettings({
                    durationSeconds: mins * 60,
                    goalLimit: this.state.settings.goalLimit,
                });
            });

            goalsSelect?.addEventListener("change", () => {
                if (goalsSelect.value === "custom") {
                    if (goalsCustom) {
                        goalsCustom.hidden = false;
                        goalsCustom.focus();
                    }
                    return;
                }
                if (goalsCustom) {
                    goalsCustom.hidden = true;
                }
                const goalLimit = Number(goalsSelect.value);
                if (Number.isInteger(goalLimit)) {
                    void pushSettings({
                        durationSeconds: this.state.settings.durationSeconds,
                        goalLimit,
                    });
                }
            });

            goalsCustom?.addEventListener("change", () => {
                const goalLimit = Number(goalsCustom.value);
                if (!Number.isInteger(goalLimit)) {
                    this.showLobbyError("Goal limit must be a whole number.");
                    return;
                }
                void pushSettings({
                    durationSeconds: this.state.settings.durationSeconds,
                    goalLimit,
                });
            });
        }

        copyBtn?.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(state.name);
                if (copyLabel) {
                    copyLabel.textContent = "Copied!";
                }
                copyBtn.classList.add("tbg-copy-code-btn--copied");

                if (this.copyFeedbackTimeout !== null) {
                    window.clearTimeout(this.copyFeedbackTimeout);
                }
                this.copyFeedbackTimeout = window.setTimeout(() => {
                    if (copyLabel) {
                        copyLabel.textContent = "Copy Name";
                    }
                    copyBtn.classList.remove("tbg-copy-code-btn--copied");
                }, 1800);
            } catch {
                if (copyLabel) {
                    copyLabel.textContent = state.name;
                }
            }
        });

        teamSwitchBtns.forEach((btn) => {
            btn.addEventListener("click", async () => {
                const targetTeam = btn.getAttribute("data-switch-team") as RoomTeam | null;
                if (!targetTeam) return;
                btn.disabled = true;
                try {
                    const updated = await this.socketClient.switchTeam(targetTeam);
                    this.state = updated;
                    this.errorMessage = null;
                    this.render();
                } catch (err) {
                    this.showLobbyError(
                        err instanceof Error ? err.message : "Unable to switch teams."
                    );
                    btn.disabled = false;
                }
            });
        });

        readyBtn?.addEventListener("click", async () => {
            const nextReady = !(currentPlayer?.isReady ?? false);
            readyBtn.disabled = true;
            try {
                const updated = await this.socketClient.setReady(nextReady);
                this.state = updated;
                this.errorMessage = null;
                this.render();
            } catch (err) {
                this.showLobbyError(
                    err instanceof Error ? err.message : "Unable to update ready status."
                );
                readyBtn.disabled = false;
            }
        });

        startBtn?.addEventListener("click", async () => {
            startBtn.disabled = true;
            try {
                await this.socketClient.startMatch();
            } catch (err) {
                this.showLobbyError(
                    err instanceof Error ? err.message : "Unable to start match."
                );
                startBtn.disabled = false;
            }
        });

        leaveBtn?.addEventListener("click", async () => {
            if (this.isLeaving) return;
            this.isLeaving = true;
            leaveBtn.disabled = true;
            leaveBtn.textContent = "Leaving...";

            try {
                await this.socketClient.leaveRoom();
                this.onLeaveMatch();
            } catch (err) {
                this.isLeaving = false;
                leaveBtn.disabled = false;
                leaveBtn.textContent = "Leave Match";
                this.showLobbyError(
                    err instanceof Error
                        ? err.message
                        : "Unable to leave match. Please try again."
                );
            }
        });

        signOutBtn?.addEventListener("click", async () => {
            if (this.isLeaving) return;
            this.isLeaving = true;
            signOutBtn.disabled = true;
            signOutBtn.textContent = "Signing out...";
            try {
                await this.socketClient.leaveRoom(3_000).catch(() => {});
                this.socketClient.disconnect();
                await auth.signOut();
            } finally {
                this.onSignOut();
            }
        });
    }
}
