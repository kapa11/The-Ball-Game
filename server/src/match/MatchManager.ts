import { randomUUID } from "node:crypto";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs, Team } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import type {
    MatchParticipantPayload,
    MatchSettings,
    MatchStatus,
    MatchSummaryPayload,
    PlayerInput,
} from "../../../shared/protocol.ts";

export interface AuthenticatedPlayerIdentity {
    playerId: string;
    userId: string;
    username: string;
    displayName: string;
}

export interface MatchParticipant {
    playerId: string;
    username: string;
    displayName: string;
    team: Team;
    joinedAt: Date;
    leftAt: Date | null;
    connected: boolean;
}

/**
 * Immutable record preserved after match cleanup so M5 persistence
 * can safely read final match results and participant timestamps.
 */
export interface MatchArchiveRecord {
    matchId: string;
    status: MatchStatus;
    redScore: number;
    blueScore: number;
    settings: Readonly<MatchSettings>;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    abandonReason: string | null;
    participants: readonly {
        playerId: string;
        username: string;
        displayName: string;
        team: Team;
        joinedAt: Date;
        leftAt: Date | null;
        connected: boolean;
    }[];
}

interface ActiveMatch {
    id: string;
    status: MatchStatus;
    settings: Readonly<MatchSettings>;
    game: Game;
    inputs: PlayerInputs;
    lastRawKickState: Map<string, boolean>;
    lastInputAtMs: Map<string, number>;
    lastInputSeq: Map<string, number>;
    participants: Map<string, MatchParticipant>;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    redScore: number;
    blueScore: number;
    abandonReason: string | null;
    tickTimer: ReturnType<typeof setInterval> | null;
    lastBroadcastTime: number;
}

export interface MatchLifecycleHooks {
    onMatchCreated?: (summary: MatchSummaryPayload) => void;
    onPlayerJoined?: (
        matchId: string,
        participant: MatchParticipant,
        summary: MatchSummaryPayload
    ) => void;
    onPlayerLeft?: (
        matchId: string,
        participant: MatchParticipant,
        summary: MatchSummaryPayload
    ) => void;
    onMatchStarted?: (summary: MatchSummaryPayload) => void;
    onMatchSnapshot?: (matchId: string, snapshot: SimulationSnapshot) => void;
    onMatchCompleted?: (
        summary: MatchSummaryPayload,
        archive: MatchArchiveRecord
    ) => void;
    onMatchAbandoned?: (
        summary: MatchSummaryPayload,
        reason: string,
        archive: MatchArchiveRecord
    ) => void;
}

export interface MatchManagerOptions {
    minPlayersToStart?: number;
    maxPlayersPerTeam?: number;
    matchDurationSeconds?: number;
    goalLimit?: number;
    goalPauseDurationSeconds?: number;
    tickRate?: number;
    broadcastIntervalMs?: number;
    staleInputTimeoutMs?: number;
    autoTick?: boolean;
    now?: () => number;
    hooks?: MatchLifecycleHooks;
}

const DEFAULT_MIN_PLAYERS_TO_START = 2;
const DEFAULT_MAX_PLAYERS_PER_TEAM = 5;
const DEFAULT_TICK_RATE = 60;
const DEFAULT_BROADCAST_INTERVAL_MS = 50;
const DEFAULT_STALE_INPUT_TIMEOUT_MS = 750;

function createNeutralInput(): PlayerInput {
    return {
        up: false,
        down: false,
        left: false,
        right: false,
        kick: false,
    };
}

export class MatchManager {
    private readonly activeMatches = new Map<string, ActiveMatch>();
    private readonly finishedMatches = new Map<string, MatchArchiveRecord>();
    private readonly playerToMatchId = new Map<string, string>();

    private readonly minPlayersToStart: number;
    private readonly maxPlayersPerTeam: number;
    private readonly matchDurationSeconds: number;
    private readonly goalLimit: number;
    private readonly goalPauseDurationSeconds: number;
    private readonly tickRate: number;
    private readonly broadcastIntervalMs: number;
    private readonly staleInputTimeoutMs: number;
    private readonly autoTick: boolean;
    private readonly now: () => number;
    private readonly useWallClock: boolean;
    private readonly hooks: MatchLifecycleHooks;

    constructor(options: MatchManagerOptions = {}) {
        this.minPlayersToStart =
            options.minPlayersToStart ?? DEFAULT_MIN_PLAYERS_TO_START;
        this.maxPlayersPerTeam =
            options.maxPlayersPerTeam ?? DEFAULT_MAX_PLAYERS_PER_TEAM;
        this.matchDurationSeconds =
            options.matchDurationSeconds ?? Game.MATCH_DURATION;
        this.goalLimit = options.goalLimit ?? Game.GOAL_LIMIT;
        this.goalPauseDurationSeconds =
            options.goalPauseDurationSeconds ?? Game.GOAL_PAUSE_DURATION;
        this.tickRate = options.tickRate ?? DEFAULT_TICK_RATE;
        this.broadcastIntervalMs =
            options.broadcastIntervalMs ?? DEFAULT_BROADCAST_INTERVAL_MS;
        this.staleInputTimeoutMs =
            options.staleInputTimeoutMs ?? DEFAULT_STALE_INPUT_TIMEOUT_MS;
        this.autoTick = options.autoTick ?? true;
        this.now = options.now ?? Date.now;
        this.useWallClock = options.now !== undefined || this.autoTick;
        this.hooks = options.hooks ?? {};
    }

    public createMatch(settings?: Partial<MatchSettings>): MatchSummaryPayload {
        const id = randomUUID();
        const lockedSettings: Readonly<MatchSettings> = Object.freeze({
            durationSeconds:
                settings?.durationSeconds ?? this.matchDurationSeconds,
            goalLimit: settings?.goalLimit ?? this.goalLimit,
        });

        const match: ActiveMatch = {
            id,
            status: "WAITING",
            settings: lockedSettings,
            game: new Game({
                matchDuration: lockedSettings.durationSeconds,
                goalLimit: lockedSettings.goalLimit,
                goalPauseDuration: this.goalPauseDurationSeconds,
            }),
            inputs: new Map<string, PlayerInput>(),
            lastRawKickState: new Map<string, boolean>(),
            lastInputAtMs: new Map<string, number>(),
            lastInputSeq: new Map<string, number>(),
            participants: new Map<string, MatchParticipant>(),
            createdAt: new Date(this.now()),
            startedAt: null,
            endedAt: null,
            redScore: 0,
            blueScore: 0,
            abandonReason: null,
            tickTimer: null,
            lastBroadcastTime: 0,
        };

        this.activeMatches.set(id, match);

        const summary = this.toSummary(match);
        this.hooks.onMatchCreated?.(summary);
        return summary;
    }

    public findOrCreateJoinableMatch(): MatchSummaryPayload {
        for (const match of this.activeMatches.values()) {
            if (
                match.status === "WAITING" &&
                this.getConnectedPlayerCount(match) < this.maxPlayersPerTeam * 2
            ) {
                return this.toSummary(match);
            }
        }

        return this.createMatch();
    }

    public getMatchSummary(matchId: string): MatchSummaryPayload | null {
        const active = this.activeMatches.get(matchId);
        if (active) {
            return this.toSummary(active);
        }

        const archived = this.finishedMatches.get(matchId);
        if (archived) {
            return this.archiveToSummary(archived);
        }

        return null;
    }

    public getCurrentSnapshot(matchId: string): SimulationSnapshot | null {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            return null;
        }

        const nowMs = this.now();
        if (this.useWallClock && match.startedAt && match.status === "PLAYING") {
            match.game.matchState.matchTime = Math.max(
                0,
                (nowMs - match.startedAt.getTime()) / 1000
            );
        }

        return match.game.getSnapshot(nowMs);
    }

    public getFinishedMatch(matchId: string): MatchArchiveRecord | null {
        const archived = this.finishedMatches.get(matchId);
        return archived ? this.cloneAndFreezeArchive(archived) : null;
    }

    public releaseFinishedMatch(matchId: string): boolean {
        return this.finishedMatches.delete(matchId);
    }

    public discardEmptyMatch(matchId: string): boolean {
        const match = this.activeMatches.get(matchId);
        if (
            !match ||
            match.status !== "WAITING" ||
            match.participants.size > 0
        ) {
            return false;
        }

        this.stopLoop(match);
        this.activeMatches.delete(matchId);
        return true;
    }

    public getPlayerMatchId(playerId: string): string | null {
        return this.playerToMatchId.get(playerId) ?? null;
    }

    public getActiveMatchCount(): number {
        return this.activeMatches.size;
    }

    public canStartMatch(matchId: string): boolean {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "WAITING") {
            return false;
        }

        return this.getConnectedPlayerCount(match) >= this.minPlayersToStart;
    }

    public addPlayer(
        matchId: string,
        player: AuthenticatedPlayerIdentity,
        assignedTeam?: Team
    ): { match: MatchSummaryPayload; participant: MatchParticipant } {
        const existingMatchId = this.playerToMatchId.get(player.playerId);
        if (existingMatchId && existingMatchId !== matchId) {
            throw new Error(
                "Player is already participating in another active match"
            );
        }

        const match = this.activeMatches.get(matchId);
        if (!match) {
            throw new Error(`Match not found: ${matchId}`);
        }

        if (match.status !== "WAITING" && match.status !== "PLAYING") {
            throw new Error(
                `Cannot join match in status ${match.status}`
            );
        }

        const existingParticipant = match.participants.get(player.playerId);
        if (existingParticipant) {
            const wasDisconnected = !existingParticipant.connected;
            existingParticipant.connected = true;
            existingParticipant.leftAt = null;
            existingParticipant.username = player.username;
            existingParticipant.displayName = player.displayName;

            if (!match.game.players.has(player.playerId)) {
                match.game.addPlayer(player.playerId, existingParticipant.team);
            }

            // Reset per-player input tracking so a reconnecting or takeover client
            // starting from seq = 1 is never rejected and stale kick/movement state
            // from the previous socket cannot carry over.
            match.lastInputSeq.delete(player.playerId);
            match.lastInputAtMs.delete(player.playerId);
            match.lastRawKickState.delete(player.playerId);
            match.inputs.set(player.playerId, createNeutralInput());

            this.playerToMatchId.set(player.playerId, matchId);

            const summary = this.toSummary(match);
            if (wasDisconnected) {
                this.hooks.onPlayerJoined?.(
                    matchId,
                    { ...existingParticipant },
                    summary
                );
            }
            return { match: summary, participant: { ...existingParticipant } };
        }

        if (match.status !== "WAITING") {
            throw new Error(
                `Cannot join match in status ${match.status}`
            );
        }

        const team = assignedTeam
            ? this.validateAssignedTeam(match, assignedTeam)
            : this.assignBalancedTeam(match);
        if (!team) {
            throw new Error("Match is full");
        }

        const participant: MatchParticipant = {
            playerId: player.playerId,
            username: player.username,
            displayName: player.displayName,
            team,
            joinedAt: new Date(),
            leftAt: null,
            connected: true,
        };

        match.participants.set(player.playerId, participant);
        match.game.addPlayer(player.playerId, team);
        match.inputs.set(player.playerId, createNeutralInput());
        this.playerToMatchId.set(player.playerId, matchId);

        const summary = this.toSummary(match);
        this.hooks.onPlayerJoined?.(matchId, { ...participant }, summary);

        return { match: summary, participant: { ...participant } };
    }

    public removePlayer(playerId: string): MatchSummaryPayload | null {
        const matchId = this.playerToMatchId.get(playerId);
        if (!matchId) {
            return null;
        }

        const match = this.activeMatches.get(matchId);
        this.playerToMatchId.delete(playerId);

        if (!match) {
            return null;
        }

        const participant = match.participants.get(playerId);
        if (participant) {
            participant.connected = false;
            participant.leftAt = new Date();
        }

        match.game.removePlayer(playerId);
        match.inputs.delete(playerId);
        match.lastRawKickState.delete(playerId);
        match.lastInputAtMs.delete(playerId);
        match.lastInputSeq.delete(playerId);

        const summaryAfterLeave = this.toSummary(match);
        if (participant) {
            this.hooks.onPlayerLeft?.(
                matchId,
                { ...participant },
                summaryAfterLeave
            );
        }

        if (
            (match.status === "PLAYING" || match.status === "WAITING") &&
            this.getConnectedPlayerCount(match) === 0
        ) {
            const reason =
                match.status === "PLAYING"
                    ? "All players disconnected"
                    : "All players left before match started";
            return this.abandonMatch(matchId, reason);
        }

        return summaryAfterLeave;
    }

    public startMatch(matchId: string): MatchSummaryPayload {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            throw new Error(`Match not found: ${matchId}`);
        }

        if (match.status !== "WAITING") {
            throw new Error(
                `Cannot start match from status ${match.status}`
            );
        }

        const connectedCount = this.getConnectedPlayerCount(match);
        if (connectedCount < this.minPlayersToStart) {
            throw new Error(
                `At least ${this.minPlayersToStart} players are required to start a match`
            );
        }

        match.status = "PLAYING";
        match.startedAt = new Date(this.now());
        match.redScore = 0;
        match.blueScore = 0;
        match.game.resetForKickoff();

        match.lastRawKickState.clear();
        match.lastInputAtMs.clear();
        match.lastInputSeq.clear();
        for (const participant of match.participants.values()) {
            if (participant.connected) {
                match.inputs.set(participant.playerId, createNeutralInput());
            }
        }

        const summary = this.toSummary(match);
        this.hooks.onMatchStarted?.(summary);

        if (this.autoTick) {
            this.startLoop(match);
        }

        return summary;
    }

    public updatePlayerInput(
        playerId: string,
        input: PlayerInput,
        seq?: number
    ): boolean {
        const matchId = this.playerToMatchId.get(playerId);
        if (!matchId) {
            return false;
        }

        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return false;
        }

        const participant = match.participants.get(playerId);
        if (!participant || !participant.connected) {
            return false;
        }

        if (seq !== undefined) {
            if (
                typeof seq !== "number" ||
                !Number.isSafeInteger(seq) ||
                seq <= 0
            ) {
                return false;
            }

            const prevSeq = match.lastInputSeq.get(playerId);
            if (prevSeq !== undefined && seq <= prevSeq) {
                return false;
            }

            match.lastInputSeq.set(playerId, seq);
        }

        match.lastInputAtMs.set(playerId, this.now());

        const previousInput = match.inputs.get(playerId);
        const rawKick = input.kick === true;
        const prevRawKick = match.lastRawKickState.get(playerId) === true;
        const isKickRisingEdge = rawKick && !prevRawKick;

        match.lastRawKickState.set(playerId, rawKick);

        match.inputs.set(playerId, {
            up: input.up === true,
            down: input.down === true,
            left: input.left === true,
            right: input.right === true,
            // Latch an unconsumed rising-edge kick so a subsequent kick:false
            // packet cannot erase it before the next simulation tick.
            kick: previousInput?.kick === true || isKickRisingEdge,
        });

        return true;
    }

    public tickMatch(matchId: string, dt: number): SimulationSnapshot | null {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return null;
        }

        const nowMs = this.now();

        // Neutralize directional inputs independently for any player whose
        // last valid input packet is older than staleInputTimeoutMs.
        for (const [playerId, playerInput] of match.inputs) {
            const lastAt = match.lastInputAtMs.get(playerId);
            if (
                lastAt !== undefined &&
                nowMs - lastAt >= this.staleInputTimeoutMs
            ) {
                playerInput.up = false;
                playerInput.down = false;
                playerInput.left = false;
                playerInput.right = false;
            }
        }

        let hadKick = false;
        for (const playerInput of match.inputs.values()) {
            if (playerInput.kick) {
                hadKick = true;
                break;
            }
        }

        const prevRedScore = match.redScore;
        const prevBlueScore = match.blueScore;
        const authoritativeElapsed =
            this.useWallClock && match.startedAt
                ? Math.max(0, (nowMs - match.startedAt.getTime()) / 1000)
                : undefined;

        const rawSnapshot = match.game.update(
            dt,
            match.inputs,
            authoritativeElapsed
        );
        const snapshot: SimulationSnapshot = {
            ...rawSnapshot,
            serverTimeMs: nowMs,
        };

        // Consume latched kicks exactly once after this simulation tick.
        if (hadKick) {
            for (const playerInput of match.inputs.values()) {
                playerInput.kick = false;
            }
        }

        match.redScore = snapshot.score.left;
        match.blueScore = snapshot.score.right;
        const goalScored =
            match.redScore !== prevRedScore ||
            match.blueScore !== prevBlueScore;

        if (snapshot.phase === GameState.FINISHED) {
            // Emit the final FINISHED snapshot before completeMatch() triggers room cleanup.
            this.hooks.onMatchSnapshot?.(match.id, snapshot);
            match.lastBroadcastTime = nowMs;
            this.completeMatch(matchId);
        } else if (hadKick || goalScored) {
            // Immediately broadcast kick and goal events, bypassing the 20 Hz throttle.
            this.hooks.onMatchSnapshot?.(match.id, snapshot);
            match.lastBroadcastTime = nowMs;
        }

        return snapshot;
    }

    public completeMatch(matchId: string): MatchSummaryPayload | null {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return null;
        }

        this.stopLoop(match);

        match.status = "COMPLETED";
        match.endedAt = new Date(this.now());
        match.redScore = match.game.matchState.scoreLeft;
        match.blueScore = match.game.matchState.scoreRight;
        match.inputs.clear();

        const archive = this.createArchiveRecord(match);
        const summary = this.toSummary(match);

        this.cleanupMatch(matchId, archive);
        this.hooks.onMatchCompleted?.(
            summary,
            this.cloneAndFreezeArchive(archive)
        );

        return summary;
    }

    public abandonMatch(
        matchId: string,
        reason = "Match abandoned"
    ): MatchSummaryPayload | null {
        const match = this.activeMatches.get(matchId);
        if (
            !match ||
            (match.status !== "WAITING" && match.status !== "PLAYING")
        ) {
            return null;
        }

        this.stopLoop(match);

        const endedAt = new Date(this.now());
        match.status = "ABANDONED";
        match.endedAt = endedAt;
        match.abandonReason = reason;
        match.redScore = match.game.matchState.scoreLeft;
        match.blueScore = match.game.matchState.scoreRight;
        match.inputs.clear();

        for (const participant of match.participants.values()) {
            if (participant.connected) {
                participant.connected = false;
                participant.leftAt = endedAt;
            }
        }

        const archive = this.createArchiveRecord(match);
        const summary = this.toSummary(match);

        this.cleanupMatch(matchId, archive);
        this.hooks.onMatchAbandoned?.(
            summary,
            reason,
            this.cloneAndFreezeArchive(archive)
        );

        return summary;
    }

    /**
     * Releases live simulation resources and player bindings while retaining
     * the immutable MatchArchiveRecord for downstream M5 persistence.
     */
    public cleanupMatch(matchId: string, archive?: MatchArchiveRecord): void {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            return;
        }

        this.stopLoop(match);

        const recordToArchive = archive ?? this.createArchiveRecord(match);
        this.finishedMatches.set(
            matchId,
            this.cloneAndFreezeArchive(recordToArchive)
        );

        for (const playerId of match.participants.keys()) {
            if (this.playerToMatchId.get(playerId) === matchId) {
                this.playerToMatchId.delete(playerId);
            }
        }

        match.inputs.clear();
        match.lastRawKickState.clear();
        match.lastInputAtMs.clear();
        match.lastInputSeq.clear();
        this.activeMatches.delete(matchId);
    }

    public shutdown(): void {
        for (const match of this.activeMatches.values()) {
            this.stopLoop(match);
        }
        this.activeMatches.clear();
        this.playerToMatchId.clear();
    }

    private startLoop(match: ActiveMatch): void {
        if (match.tickTimer !== null) {
            return;
        }

        const dt = 1 / this.tickRate;

        match.tickTimer = setInterval(() => {
            const snapshot = this.tickMatch(match.id, dt);
            if (!snapshot || snapshot.phase === GameState.FINISHED) {
                return;
            }

            const now = this.now();
            if (now - match.lastBroadcastTime >= this.broadcastIntervalMs) {
                this.hooks.onMatchSnapshot?.(match.id, snapshot);
                match.lastBroadcastTime = now;
            }
        }, 1000 / this.tickRate);
    }

    private stopLoop(match: ActiveMatch): void {
        if (match.tickTimer !== null) {
            clearInterval(match.tickTimer);
            match.tickTimer = null;
        }
    }

    private getConnectedPlayerCount(match: ActiveMatch): number {
        let count = 0;
        for (const participant of match.participants.values()) {
            if (participant.connected) {
                count++;
            }
        }
        return count;
    }

    private validateAssignedTeam(match: ActiveMatch, team: Team): Team | null {
        let teamCount = 0;
        for (const participant of match.participants.values()) {
            if (participant.connected && participant.team === team) {
                teamCount++;
            }
        }
        return teamCount < this.maxPlayersPerTeam ? team : null;
    }

    private assignBalancedTeam(match: ActiveMatch): Team | null {
        let redCount = 0;
        let blueCount = 0;

        for (const participant of match.participants.values()) {
            if (!participant.connected) {
                continue;
            }
            if (participant.team === "RED") {
                redCount++;
            } else {
                blueCount++;
            }
        }

        if (
            redCount >= this.maxPlayersPerTeam &&
            blueCount >= this.maxPlayersPerTeam
        ) {
            return null;
        }

        if (redCount <= blueCount && redCount < this.maxPlayersPerTeam) {
            return "RED";
        }

        if (blueCount < this.maxPlayersPerTeam) {
            return "BLUE";
        }

        return "RED";
    }

    private createArchiveRecord(match: ActiveMatch): MatchArchiveRecord {
        return this.cloneAndFreezeArchive({
            matchId: match.id,
            status: match.status,
            redScore: match.redScore,
            blueScore: match.blueScore,
            settings: match.settings,
            createdAt: match.createdAt,
            startedAt: match.startedAt,
            endedAt: match.endedAt,
            abandonReason: match.abandonReason,
            participants: Array.from(match.participants.values(), (p) => ({
                playerId: p.playerId,
                username: p.username,
                displayName: p.displayName,
                team: p.team,
                joinedAt: p.joinedAt,
                leftAt: p.leftAt,
                connected: p.connected,
            })),
        });
    }

    private cloneAndFreezeArchive(
        record: MatchArchiveRecord
    ): MatchArchiveRecord {
        const frozenParticipants = Object.freeze(
            record.participants.map((p) =>
                Object.freeze({
                    playerId: p.playerId,
                    username: p.username,
                    displayName: p.displayName,
                    team: p.team,
                    joinedAt: new Date(p.joinedAt.getTime()),
                    leftAt: p.leftAt ? new Date(p.leftAt.getTime()) : null,
                    connected: p.connected,
                })
            )
        );

        return Object.freeze({
            matchId: record.matchId,
            status: record.status,
            redScore: record.redScore,
            blueScore: record.blueScore,
            settings: Object.freeze({ ...record.settings }),
            createdAt: new Date(record.createdAt.getTime()),
            startedAt: record.startedAt
                ? new Date(record.startedAt.getTime())
                : null,
            endedAt: record.endedAt
                ? new Date(record.endedAt.getTime())
                : null,
            abandonReason: record.abandonReason,
            participants: frozenParticipants,
        });
    }

    private toSummary(match: ActiveMatch): MatchSummaryPayload {
        const players: MatchParticipantPayload[] = Array.from(
            match.participants.values(),
            (p) => ({
                playerId: p.playerId,
                username: p.username,
                displayName: p.displayName,
                team: p.team,
                connected: p.connected,
            })
        );

        return {
            matchId: match.id,
            status: match.status,
            redScore: match.redScore,
            blueScore: match.blueScore,
            settings: { ...match.settings },
            createdAt: match.createdAt.toISOString(),
            startedAt: match.startedAt ? match.startedAt.toISOString() : null,
            endedAt: match.endedAt ? match.endedAt.toISOString() : null,
            players,
        };
    }

    private archiveToSummary(archive: MatchArchiveRecord): MatchSummaryPayload {
        return {
            matchId: archive.matchId,
            status: archive.status,
            redScore: archive.redScore,
            blueScore: archive.blueScore,
            settings: { ...archive.settings },
            createdAt: archive.createdAt.toISOString(),
            startedAt: archive.startedAt ? archive.startedAt.toISOString() : null,
            endedAt: archive.endedAt ? archive.endedAt.toISOString() : null,
            players: archive.participants.map((p) => ({
                playerId: p.playerId,
                username: p.username,
                displayName: p.displayName,
                team: p.team,
                connected: p.connected,
            })),
        };
    }
}
