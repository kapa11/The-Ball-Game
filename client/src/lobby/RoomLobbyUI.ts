import { isValidFieldId } from "../../../shared/game/objects/createField.ts";
import {
    MAX_GOAL_LIMIT,
    MAX_MATCH_DURATION_SECONDS,
    MIN_GOAL_LIMIT,
    MIN_MATCH_DURATION_SECONDS,
    SUPPORTED_FIELD_IDS,
    type FieldId,
    type MatchSettings,
} from "../../../shared/protocol.ts";
import { auth } from "../auth/auth";
import type { AuthenticatedUser } from "../auth/AuthUI";
import { pickFirstValidFieldId } from "../network/clientFieldContext";
import type { SocketClient } from "../network/SocketClient";
import { LobbyFieldSelectionController } from "./LobbyFieldSelectionController";
import {
    TEAM_NAMES,
    type RoomPlayer,
    type RoomSessionState,
    type RoomTeam,
} from "../rooms/roomTypes";
import { describeRoomError, OTHER_TAB } from "../rooms/roomErrors";
import type { Seat } from "../scene/BallScene";
import { background } from "../scene/background";
import { escapeHtml } from "../ui/list";
import { frame } from "../ui/page";

const TEAMS: readonly RoomTeam[] = ["RED", "BLUE"];

const FIELD_LABELS: Record<FieldId, string> = {
    regular: "Regular",
    elliptical: "Elliptical",
};

const FIELD_TITLES: Record<FieldId, string> = {
    regular: "Classic rounded-rectangle football pitch",
    elliptical: "Futuristic enclosed elliptical arena",
};

const FIELD_ICONS: Record<FieldId, string> = {
    regular:
        '<svg class="tbg-field-icon" viewBox="0 0 24 16" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="12" y1="1.5" x2="12" y2="14.5" stroke="currentColor" stroke-width="1.1"/><circle cx="12" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
    elliptical:
        '<svg class="tbg-field-icon" viewBox="0 0 24 16" aria-hidden="true"><ellipse cx="12" cy="8" rx="10.5" ry="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="12" y1="1.5" x2="12" y2="14.5" stroke="currentColor" stroke-width="1.1"/><circle cx="12" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
};

type RuleName = "length" | "goals";

/** The two things a host can change. Each has a few usual values, and Other for the rest. */
interface Rule {
    label: string;
    usual: readonly number[];
    min: number;
    max: number;
    read: (settings: MatchSettings) => number;
    write: (settings: MatchSettings, value: number) => MatchSettings;
    /** How guests see it. */
    show: (value: number) => string;
}

const RULES: Record<RuleName, Rule> = {
    length: {
        label: "Match length",
        usual: [2, 3, 5, 10, 15],
        min: Math.ceil(MIN_MATCH_DURATION_SECONDS / 60),
        max: Math.floor(MAX_MATCH_DURATION_SECONDS / 60),
        read: (settings) => settings.durationSeconds / 60,
        write: (settings, value) => ({ ...settings, durationSeconds: value * 60 }),
        show: (value) => (value === 1 ? "1 minute" : `${value} minutes`),
    },
    goals: {
        label: "Goals to win",
        usual: [3, 5, 7, 10],
        min: MIN_GOAL_LIMIT,
        max: MAX_GOAL_LIMIT,
        read: (settings) => settings.goalLimit,
        write: (settings, value) => ({ ...settings, goalLimit: value }),
        show: String,
    },
};
const RULE_NAMES = Object.keys(RULES) as RuleName[];

const ROOM_GONE = "You’re no longer in this room. Leave it and join again.";
/** The server's words for things that can go wrong here, and ours. */
const LOBBY_ERRORS: Record<string, string> = {
    "RED team is full": "The orange team is full.",
    "BLUE team is full": "The blue team is full.",
    "Player is not a member of this room": ROOM_GONE,
    "You are not in a room": ROOM_GONE,
    "Room not found": ROOM_GONE,
};
/** How long an error stays when nothing else is done. */
const ERROR_MS = 8000;
/** How long the server has to send the room after the connection comes back. */
const RETURN_MS = 3000;

/** The room before a match: a team on each side of the ball, and a panel on it for every place. */
export class RoomLobbyUI {
    private readonly container: HTMLElement;
    private rootEl: HTMLElement | null = null;
    private readonly user: AuthenticatedUser;
    private readonly socketClient: SocketClient;
    private state: RoomSessionState;
    private error: string | null = null;
    private errorTimeout: number | null = null;
    /** What to say while this page isn't connected to the room. */
    private offline: string | null = null;
    private returnTimeout: number | null = null;
    private readonly onMatchStarting: (
        state: RoomSessionState,
        matchId: string,
        fieldId?: FieldId
    ) => void;
    private readonly onLeaveMatch: () => void;
    private readonly onSignOut: () => void;
    private isLeaving = false;
    /** Something was sent to the server and it hasn't answered yet. */
    private waiting = false;
    /** The rules whose Other field is open. */
    private readonly other = new Set<RuleName>();
    private readonly fieldSelection: LobbyFieldSelectionController;
    private copyTimeout: number | null = null;
    private unsubRoomState: (() => void) | null = null;
    private unsubMatchStarting: (() => void) | null = null;
    private unsubConnection: (() => void) | null = null;

    constructor(
        container: HTMLElement,
        user: AuthenticatedUser,
        socketClient: SocketClient,
        initialState: RoomSessionState,
        callbacks: {
            onMatchStarting: (
                state: RoomSessionState,
                matchId: string,
                fieldId?: FieldId
            ) => void;
            onLeaveMatch: () => void;
            onSignOut: () => void;
        }
    ) {
        this.container = container;
        this.user = user;
        this.socketClient = socketClient;
        this.state = initialState;
        this.fieldSelection = new LobbyFieldSelectionController(
            initialState.settings?.fieldId
        );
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
            this.offline = null;
            this.fieldSelection.syncFromAuthoritativeRoom(
                nextState.settings?.fieldId,
                this.fieldEditContext()
            );
            this.update();
        });
        this.unsubConnection = this.watchConnection();

        this.unsubMatchStarting = this.socketClient.onMatchStarting(
            ({ room, matchId, fieldId }) => {
                if (room.roomId !== this.state.roomId) {
                    return;
                }
                this.state = room;
                this.fieldSelection.syncFromAuthoritativeRoom(
                    room.settings?.fieldId,
                    this.fieldEditContext()
                );
                this.onMatchStarting(
                    room,
                    matchId,
                    pickFirstValidFieldId([fieldId, room.settings?.fieldId])
                );
            }
        );

        const screen = document.createElement("main");
        screen.className = "tbg-page tbg-page--lobby";
        screen.innerHTML = this.getMarkup();
        this.container.appendChild(screen);
        this.rootEl = screen;
        this.bindEvents(screen);
        background.show("lobby", screen, { seats: this.getSeats() });
        this.update();
        this.find("#tbg-toggle-ready-btn")?.focus({ preventScroll: true });
    }

    public destroy(): void {
        this.unsubRoomState?.();
        this.unsubRoomState = null;
        this.unsubMatchStarting?.();
        this.unsubMatchStarting = null;
        this.unsubConnection?.();
        this.unsubConnection = null;
        if (this.copyTimeout !== null) window.clearTimeout(this.copyTimeout);
        if (this.errorTimeout !== null) window.clearTimeout(this.errorTimeout);
        this.rootEl?.remove();
        this.rootEl = null;
    }

    /** Says so when the connection is lost. The server sends the room again once it is back. */
    private watchConnection(): () => void {
        const socket = this.socketClient.getSocket();
        const stopWaiting = () => {
            if (this.returnTimeout !== null) window.clearTimeout(this.returnTimeout);
            this.returnTimeout = null;
        };
        const say = (words: string) => {
            stopWaiting();
            this.offline = words;
            this.update();
        };
        const onConnect = () => {
            stopWaiting();
            this.returnTimeout = window.setTimeout(() => {
                if (this.offline !== null) say(ROOM_GONE);
            }, RETURN_MS);
        };
        const unsubDisconnect = this.socketClient.onDisconnect((reason) =>
            // The server only does this when the same player connects from somewhere else.
            say(reason === "io server disconnect" ? OTHER_TAB : "Connection lost. Reconnecting...")
        );
        socket.on("connect", onConnect);
        return () => {
            stopWaiting();
            unsubDisconnect();
            socket.off("connect", onConnect);
        };
    }

    /* ---- What the room is like now ---- */

    private get myId(): string {
        return this.socketClient.getPlayerId() ?? this.user.playerId;
    }

    private get me(): RoomPlayer | undefined {
        return this.state.players.find((p) => p.playerId === this.myId);
    }

    private get isHost(): boolean {
        return this.state.hostPlayerId === this.myId;
    }

    private getTeam(team: RoomTeam): RoomPlayer[] {
        return this.state.players.filter((p) => p.team === team);
    }

    private get teamSize(): number {
        return this.state.maxPlayers / 2;
    }

    /** What the match is waiting for, or nothing when the host can start it. */
    private getWaitingFor(): string {
        const { players, status, settings } = this.state;
        const fillWithBots = settings.fillWithBots === true;
        if (status !== "LOBBY") return "The match is starting...";
        if (fillWithBots) {
            if (players.length < 1) return "You need at least 1 player to start.";
        } else {
            if (players.length < 2) return "You need at least 2 players to start.";
            if (TEAMS.some((team) => this.getTeam(team).length === 0)) {
                return "Both teams need at least one player.";
            }
        }
        const away = players.filter((p) => !p.connected).map((p) => p.displayName);
        if (away.length > 0) return `Waiting for ${listNames(away)} to reconnect.`;
        const unready = players
            .filter((p) => !p.isReady)
            .map((p) => (p.playerId === this.myId ? "you" : p.displayName));
        if (unready.length > 0) return `Waiting for ${listNames(unready)} to get ready.`;
        if (this.isHost) return "";
        const host = players.find((p) => p.playerId === this.state.hostPlayerId);
        return `Waiting for ${host?.displayName ?? "the host"} to start.`;
    }

    /** The ball's panels: every place in both teams. */
    private getSeats(): Seat[] {
        return TEAMS.flatMap((team) => {
            const players = this.getTeam(team);
            return Array.from({ length: this.teamSize }, (_, i): Seat => {
                const player = players[i];
                return {
                    team: team === "RED" ? 1 : 2,
                    state: !player ? 0 : player.isReady && player.connected ? 2 : 1,
                };
            });
        });
    }

    /* ---- Drawing ---- */

    private getMarkup(): string {
        const team = (name: RoomTeam) => `
            <h2 class="tbg-page-${name.toLowerCase()}">${TEAM_NAMES[name]}</h2>
            <ul class="tbg-page-seats" data-seats="${name}"></ul>
            <button type="button" class="tbg-page-quiet" data-switch-team="${name}"></button>
        `;
        const rule = (name: RuleName) => {
            const { label, usual, min, max } = RULES[name];
            const picks = [...usual.map(String), "other"].map(
                (value) => `
                    <button type="button" class="tbg-page-pick" data-value="${value}" data-bold="${
                        value === "other" ? "Other" : value
                    }">${value === "other" ? "Other" : value}</button>
                `
            );
            return `
                <div role="group" aria-label="${label}" data-rule="${name}">
                    <span class="tbg-page-rule">${label}</span>
                    <div class="tbg-page-options">
                        ${picks.join("")}
                        <input
                            type="number"
                            class="tbg-page-other"
                            id="tbg-setting-${name}-custom"
                            min="${min}"
                            max="${max}"
                            step="1"
                            aria-label="${label}"
                            hidden
                        />
                    </div>
                    <strong class="tbg-page-set" id="tbg-setting-${name}-display"></strong>
                </div>
            `;
        };
        return frame({
            leave: `<button type="button" class="tbg-page-quiet" id="tbg-leave-match-btn">Leave room</button>`,
            corner: `<button type="button" class="tbg-page-quiet" id="tbg-lobby-signout">Sign out</button>`,
            top: `
                <h1>${escapeHtml(this.state.name)}</h1>
                <button type="button" class="tbg-page-quiet" id="tbg-copy-name-btn">Copy room name</button>
            `,
            left: team("RED"),
            right: team("BLUE"),
            lowLeft: rule("length"),
            low: `
                <div class="tbg-page-field tbg-page-field--selector" role="group" aria-label="Playing field">
                    <span class="tbg-page-rule" id="tbg-field-label">Field</span>
                    <div class="tbg-page-options tbg-page-field-options" id="tbg-field-options">
                        ${SUPPORTED_FIELD_IDS.map(
                            (id) => `
                                <button
                                    type="button"
                                    class="tbg-page-pick tbg-page-field-pick tbg-page-field-pick--${id}"
                                    data-field-id="${id}"
                                    data-bold="${FIELD_LABELS[id]}"
                                    title="${FIELD_TITLES[id]}"
                                    aria-pressed="false"
                                >${FIELD_ICONS[id]}<span>${FIELD_LABELS[id]}</span></button>
                            `
                        ).join("")}
                    </div>
                    <span class="tbg-page-rule tbg-page-field-display" id="tbg-field-display" hidden></span>
                </div>
                <div class="tbg-page-bots" role="group" aria-label="Bot filling">
                    <button
                        type="button"
                        class="tbg-page-pick tbg-page-bots-toggle"
                        id="tbg-fill-bots-toggle"
                        aria-pressed="false"
                    >
                        Fill remaining slots with Bots: <strong id="tbg-fill-bots-state">Off</strong>
                    </button>
                    <span class="tbg-page-rule tbg-page-bots-display" id="tbg-fill-bots-display" hidden></span>
                </div>
                <div class="tbg-page-go">
                    <button type="button" class="tbg-page-main" id="tbg-toggle-ready-btn" data-bold="Ready up"></button>
                    <button type="button" class="tbg-page-main" id="tbg-start-match-btn">Start match</button>
                </div>
                <p class="tbg-page-why" id="tbg-lobby-status" role="status"></p>
            `,
            lowRight: rule("goals"),
        });
    }

    /**
     * Puts the room's latest state on the page. Everything that can be pressed or typed in stays
     * where it is, so an update can't take the keyboard away or come between a press and a click.
     */
    private update(): void {
        const root = this.rootEl;
        if (!root) return;
        const { me, isHost } = this;
        const waitingFor = this.getWaitingFor();

        for (const team of TEAMS) {
            const list = this.find(`[data-seats="${team}"]`);
            const markup = this.getSeatsMarkup(team);
            if (list && list.dataset.markup !== markup) {
                list.innerHTML = markup;
                list.dataset.markup = markup;
            }
            const button = this.find(`[data-switch-team="${team}"]`);
            if (!button) continue;
            const full = this.getTeam(team).length >= this.teamSize;
            button.textContent = full
                ? `${TEAM_NAMES[team]} is full`
                : `Switch to ${TEAM_NAMES[team].toLowerCase()}`;
            setOff(button, full);
            const mine = me?.team === team;
            if (mine && button === document.activeElement) {
                this.find("#tbg-toggle-ready-btn")?.focus({ preventScroll: true });
            }
            button.style.visibility = mine ? "hidden" : "";
        }

        for (const name of RULE_NAMES) this.updateRule(name);

        const ready = this.find("#tbg-toggle-ready-btn");
        const canEditSettings = isHost && this.state.status === "LOBBY";
        const selectedFieldId = this.fieldSelection.getDisplayedFieldId();
        const fieldLabel = this.find("#tbg-field-label");
        const fieldOptions = this.find("#tbg-field-options");
        const fieldDisplay = this.find("#tbg-field-display");
        if (fieldLabel && fieldOptions && fieldDisplay) {
            fieldLabel.hidden = !canEditSettings;
            fieldOptions.hidden = !canEditSettings;
            fieldDisplay.hidden = canEditSettings;
            fieldDisplay.dataset.fieldId = selectedFieldId;
            fieldDisplay.innerHTML = `Field: ${FIELD_ICONS[selectedFieldId]}<strong>${FIELD_LABELS[selectedFieldId]}</strong>`;
            for (const btn of fieldOptions.querySelectorAll<HTMLButtonElement>(
                "[data-field-id]"
            )) {
                if (!canEditSettings && btn === document.activeElement) {
                    ready?.focus({ preventScroll: true });
                }
                btn.setAttribute(
                    "aria-pressed",
                    String(btn.dataset.fieldId === selectedFieldId)
                );
            }
        }
        const fillWithBots = this.state.settings.fillWithBots === true;
        const canEditBots = canEditSettings;
        const botsToggle = this.find("#tbg-fill-bots-toggle");
        const botsState = this.find("#tbg-fill-bots-state");
        const botsDisplay = this.find("#tbg-fill-bots-display");
        if (botsToggle && botsState && botsDisplay) {
            if (!canEditBots && botsToggle === document.activeElement) {
                ready?.focus({ preventScroll: true });
            }
            botsToggle.hidden = !canEditBots;
            botsToggle.setAttribute("aria-pressed", String(fillWithBots));
            botsState.textContent = fillWithBots ? "On" : "Off";
            botsDisplay.hidden = canEditBots;
            botsDisplay.textContent = `Fill remaining slots with Bots: ${fillWithBots ? "On" : "Off"}`;
        }
        if (ready) {
            const isReady = me?.isReady === true;
            ready.textContent = isReady ? "Ready" : "Ready up";
            ready.setAttribute("aria-pressed", String(isReady));
            if (isReady) ready.setAttribute("aria-label", "Ready, press to cancel");
            else ready.removeAttribute("aria-label");
            ready.title = isReady ? "Press to cancel" : "";
        }
        const start = this.find("#tbg-start-match-btn");
        if (start) {
            if (!isHost && start === document.activeElement) ready?.focus({ preventScroll: true });
            start.hidden = !isHost;
            setOff(start, waitingFor !== "" || this.offline !== null);
        }
        // Only when it changes, so screen readers don't repeat it.
        const status = this.find("#tbg-lobby-status");
        const words = this.error ?? this.offline ?? waitingFor;
        if (status && status.textContent !== words) status.textContent = words;
        status?.toggleAttribute("data-wrong", (this.error ?? this.offline) !== null);

        background.set({ seats: this.getSeats() });
    }

    private updateRule(name: RuleName): void {
        const group = this.find(`[data-rule="${name}"]`);
        const input = group?.querySelector<HTMLInputElement>("input");
        const shown = group?.querySelector<HTMLElement>(".tbg-page-set");
        const options = group?.querySelector<HTMLElement>(".tbg-page-options");
        if (!group || !input || !shown || !options) return;

        const rule = RULES[name];
        const value = rule.read(this.state.settings);
        const canEdit = this.isHost && this.state.status === "LOBBY";
        options.hidden = !canEdit;
        shown.hidden = canEdit;
        shown.textContent = rule.show(value);

        const other = this.other.has(name) || !rule.usual.includes(value);
        for (const button of options.querySelectorAll<HTMLButtonElement>("[data-value]")) {
            const chosen = other ? "other" : String(value);
            button.setAttribute("aria-pressed", String(button.dataset.value === chosen));
        }
        input.hidden = !other;
        // Leave what the host is typing alone.
        if (input !== document.activeElement) input.value = String(value);
    }

    private getSeatsMarkup(team: RoomTeam): string {
        const players = this.getTeam(team);
        const side = team === "RED" ? "left" : "right";
        const fillWithBots = this.state.settings.fillWithBots === true;
        return Array.from({ length: this.teamSize }, (_, i) => {
            const player = players[i];
            if (!player) {
                return fillWithBots
                    ? `<li class="tbg-page-open tbg-page-bot-slot" data-line="${side}">Bot (joins on start)</li>`
                    : `<li class="tbg-page-open" data-line="${side}">Open</li>`;
            }
            const ready = player.isReady && player.connected;
            const tags = [
                player.playerId === this.myId && "you",
                player.playerId === this.state.hostPlayerId && "host",
            ].filter(Boolean);
            const status = !player.connected
                ? "Reconnecting"
                : player.isReady
                  ? "Ready"
                  : "Not ready";
            const name = escapeHtml(player.displayName);
            return `
                <li data-line="${side}" data-team="${team.toLowerCase()}" ${ready ? "data-lit" : ""}>
                    <span class="tbg-page-name" title="${name}">${name}</span>
                    ${tags.length > 0 ? `<small>${tags.join(", ")}</small>` : ""}
                    <small ${ready ? "data-ready" : ""}>${status}</small>
                </li>
            `;
        }).join("");
    }

    private find(selector: string): HTMLElement | null {
        return this.rootEl?.querySelector<HTMLElement>(selector) ?? null;
    }

    /* ---- What the player can do ---- */

    private bindEvents(root: HTMLElement): void {
        const on = (selector: string, action: (button: HTMLButtonElement) => void) => {
            root.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => {
                button.addEventListener("click", () => {
                    // Buttons that are off stay in reach of the keyboard, and say so.
                    if (button.getAttribute("aria-disabled") !== "true") action(button);
                });
            });
        };

        on("#tbg-copy-name-btn", (button) => void this.copyName(button));
        on("#tbg-leave-match-btn", (button) => void this.leave(button));
        on("#tbg-lobby-signout", (button) => void this.signOut(button));

        on("[data-switch-team]", (button) => {
            const team: RoomTeam = button.dataset.switchTeam === "RED" ? "RED" : "BLUE";
            void this.send(
                () => this.socketClient.switchTeam(team),
                "You couldn’t switch teams. Please try again."
            );
        });
        on("[data-field-id]", (button) => {
            const raw = button.dataset.fieldId;
            if (!isValidFieldId(raw)) return;
            void this.sendFieldId(raw);
        });
        on("#tbg-fill-bots-toggle", () => {
            const next = this.state.settings.fillWithBots !== true;
            void this.sendFillWithBots(next);
        });
        on("#tbg-toggle-ready-btn", () => {
            const next = !this.me?.isReady;
            void this.send(
                () => this.socketClient.setReady(next),
                "That didn’t reach the server. Please try again."
            );
        });
        on("#tbg-start-match-btn", () => {
            void this.send(
                () => this.socketClient.startMatch(),
                "The match couldn’t start. Please try again."
            );
        });

        for (const name of RULE_NAMES) this.bindRule(root, name, on);
    }

    private bindRule(
        root: HTMLElement,
        name: RuleName,
        on: (selector: string, action: (button: HTMLButtonElement) => void) => void
    ): void {
        const rule = RULES[name];
        const input = root.querySelector<HTMLInputElement>(`#tbg-setting-${name}-custom`);

        on(`[data-rule="${name}"] [data-value]`, (button) => {
            if (button.dataset.value === "other") {
                this.other.add(name);
                this.update();
                input?.focus({ preventScroll: true });
                input?.select();
                return;
            }
            this.other.delete(name);
            void this.sendRule(name, Number(button.dataset.value));
        });

        input?.addEventListener("change", () => {
            const typed = Math.round(Number(input.value));
            const current = rule.read(this.state.settings);
            const value =
                input.value === "" || !Number.isFinite(typed)
                    ? current
                    : Math.max(rule.min, Math.min(rule.max, typed));
            input.value = String(value);
            // Keep Other open, even when its value is one of the usual ones.
            this.other.add(name);
            if (value !== current) void this.sendRule(name, value);
        });
    }

    private sendRule(name: RuleName, value: number): Promise<void> {
        const rule = RULES[name];
        const before = rule.read(this.state.settings);
        const change = (to: number) => {
            this.state = { ...this.state, settings: rule.write(this.state.settings, to) };
            this.update();
        };
        const patch =
            name === "length"
                ? { durationSeconds: value * 60 }
                : { goalLimit: value };
        // Shown at once, so that changing another rule before the answer comes keeps this one.
        change(value);
        return this.send(
            async () => {
                try {
                    return await this.socketClient.updateRoomSettings(patch);
                } catch (err) {
                    change(before);
                    throw err;
                }
            },
            `The ${rule.label.toLowerCase()} couldn’t be changed. Please try again.`,
            true
        );
    }

    private fieldEditContext() {
        return {
            canEdit: this.isHost && this.state.status === "LOBBY",
            isLeaving: this.isLeaving,
        };
    }

    private sendFieldId(value: FieldId): Promise<void> {
        const request = this.fieldSelection.beginRequest(
            value,
            this.fieldEditContext()
        );
        if (!request) {
            return Promise.resolve();
        }
        this.update();

        return this.send(
            async () => {
                try {
                    // Partial update: send only fieldId so unrelated room settings
                    // (durationSeconds, goalLimit, fillWithBots) cannot be overwritten.
                    const room = await this.socketClient.updateRoomSettings({
                        fieldId: request.fieldId,
                    });
                    const outcome = this.fieldSelection.completeSuccess(
                        request.seq,
                        room.settings?.fieldId
                    );
                    return outcome.applied ? room : undefined;
                } catch (err) {
                    const outcome = this.fieldSelection.completeFailure(
                        request.seq
                    );
                    if (outcome.isLatest) {
                        throw err;
                    }
                    // Stale/superseded request failed after a newer selection or
                    // authoritative room update already took precedence.
                    return undefined;
                }
            },
            "The playing field couldn’t be changed. Please try again.",
            true
        );
    }

    private sendFillWithBots(value: boolean): Promise<void> {
        const before = this.state.settings.fillWithBots;
        const change = (to: boolean) => {
            this.state = {
                ...this.state,
                settings: { ...this.state.settings, fillWithBots: to },
            };
            this.update();
        };
        change(value);
        return this.send(
            async () => {
                try {
                    return await this.socketClient.updateRoomSettings({
                        fillWithBots: value,
                    });
                } catch (err) {
                    change(before);
                    throw err;
                }
            },
            "Bot filling couldn’t be changed. Please try again.",
            true
        );
    }

    /** Sends something to the server and shows the answer. Presses while one is on its way are ignored. */
    private async send(
        action: () => Promise<RoomSessionState | void>,
        failed: string,
        overlap = false
    ): Promise<void> {
        if (this.isLeaving || (this.waiting && !overlap)) return;
        if (!overlap) this.waiting = true;
        this.setError(null);
        try {
            const room = await action();
            if (room) {
                this.state = room;
                this.offline = null;
            }
        } catch (err) {
            this.setError(describeRoomError(err, LOBBY_ERRORS, failed));
        } finally {
            if (!overlap) this.waiting = false;
        }
        this.update();
    }

    private setError(message: string | null): void {
        if (this.errorTimeout !== null) window.clearTimeout(this.errorTimeout);
        this.errorTimeout = null;
        this.error = message;
        if (message === null || !this.rootEl) return;
        this.errorTimeout = window.setTimeout(() => {
            this.setError(null);
            this.update();
        }, ERROR_MS);
    }

    private async copyName(button: HTMLButtonElement): Promise<void> {
        let words = "Copied";
        try {
            await navigator.clipboard.writeText(this.state.name);
        } catch {
            words = "Copy failed";
        }
        if (!this.rootEl) return;
        button.textContent = words;
        if (this.copyTimeout !== null) window.clearTimeout(this.copyTimeout);
        this.copyTimeout = window.setTimeout(() => {
            button.textContent = "Copy room name";
        }, 1800);
    }

    private async leave(button: HTMLButtonElement): Promise<void> {
        if (this.isLeaving) return;
        this.isLeaving = true;
        this.fieldSelection.cancelPending();
        this.setError(null);
        button.textContent = "Leaving...";
        try {
            await this.socketClient.leaveRoom();
            this.onLeaveMatch();
        } catch (err) {
            this.isLeaving = false;
            button.textContent = "Leave room";
            this.setError(
                describeRoomError(err, LOBBY_ERRORS, "You couldn’t leave the room. Please try again.")
            );
            this.update();
        }
    }

    private async signOut(button: HTMLButtonElement): Promise<void> {
        if (this.isLeaving) return;
        this.isLeaving = true;
        this.fieldSelection.cancelPending();
        button.textContent = "Signing out...";
        try {
            await this.socketClient.leaveRoom(3_000).catch(() => {});
            this.socketClient.disconnect();
            await auth.signOut();
        } finally {
            this.onSignOut();
        }
    }
}

/** Off, but still in reach of the keyboard, so an update can't drop the focus. */
function setOff(button: HTMLElement, off: boolean): void {
    if (off) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
}

/** "riya", "riya and zoya", or "3 players". Two long names count as too many, to stay on one line. */
function listNames(names: string[]): string {
    const all = names.join(" and ");
    return names.length > 2 || (names.length === 2 && all.length > 36) ? `${names.length} players` : all;
}
