import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs, Team } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";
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

export interface MatchTimingTelemetry {
    matchId: string;
    tick: number;
    totalSteps: number;
    stepsPerSecond: number;
    avgTickDurationMs: number;
    maxTickDurationMs: number;
    lastSchedulingDelayMs: number;
    maxSchedulingDelayMs: number;
    catchUpSteps: number;
    droppedSteps: number;
    tickDurationMs: PercentileSummary;
    schedulingDelayMs: PercentileSummary;
    broadcastIntervalMs: PercentileSummary;
    emitDurationMs: PercentileSummary;
}

interface InternalTimingTelemetry {
    totalSteps: number;
    totalTickDurationMs: number;
    maxTickDurationMs: number;
    lastSchedulingDelayMs: number;
    maxSchedulingDelayMs: number;
    catchUpSteps: number;
    droppedSteps: number;
    windowStartMs: number;
    windowSteps: number;
    lastStepsPerSecond: number;
    lastLoggedAtMs: number;
    lastEmittedAtMs: number | null;
    tickDurationStats: WindowedStats;
    schedulingDelayStats: WindowedStats;
    broadcastIntervalStats: WindowedStats;
    emitDurationStats: WindowedStats;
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
    lastProcessedInputSeq: Map<string, number>;
    lastProcessedInputTicks: Map<string, number>;
    participants: Map<string, MatchParticipant>;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    redScore: number;
    blueScore: number;
    abandonReason: string | null;
    tick: number;
    startedAtMonotonicMs: number | null;
    accumulatorMs: number;
    lastLoopAtMs: number | null;
    expectedCallbackAtMs: number | null;
    loopTimer: ReturnType<typeof setTimeout> | null;
    lastBroadcastTick: number;
    lastSnapshotServerTimeMs: number;
    telemetry: InternalTimingTelemetry;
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
    /** Explicit periodic snapshot cadence in physics ticks (overrides broadcastIntervalMs derivation). */
    broadcastEveryNTicks?: number;
    staleInputTimeoutMs?: number;
    maxCatchUpSteps?: number;
    autoTick?: boolean;
    /** Wall-clock time in epoch milliseconds (used for Date records). Defaults to Date.now. */
    now?: () => number;
    /** Monotonic clock in milliseconds (used for ticks, scheduling, timeouts). Defaults to performance.now(). */
    monotonicNow?: () => number;
    enableTelemetryLogging?: boolean;
    telemetryLogIntervalMs?: number;
    hooks?: MatchLifecycleHooks;
}

const DEFAULT_MIN_PLAYERS_TO_START = 2;
const DEFAULT_MAX_PLAYERS_PER_TEAM = 5;
const DEFAULT_TICK_RATE = 60;
const DEFAULT_BROADCAST_RATE_HZ = 30;
const DEFAULT_BROADCAST_INTERVAL_MS = 1000 / DEFAULT_BROADCAST_RATE_HZ;
const DEFAULT_STALE_INPUT_TIMEOUT_MS = 750;
const DEFAULT_MAX_CATCH_UP_STEPS = 5;
const DEFAULT_TELEMETRY_LOG_INTERVAL_MS = 10_000;
const TELEMETRY_SPS_WINDOW_MS = 1_000;
const TELEMETRY_TICK_WINDOW_CAPACITY = 600;
const TELEMETRY_BROADCAST_WINDOW_CAPACITY = 300;

function createInternalTimingTelemetry(
    monoNow: number
): InternalTimingTelemetry {
    return {
        totalSteps: 0,
        totalTickDurationMs: 0,
        maxTickDurationMs: 0,
        lastSchedulingDelayMs: 0,
        maxSchedulingDelayMs: 0,
        catchUpSteps: 0,
        droppedSteps: 0,
        windowStartMs: monoNow,
        windowSteps: 0,
        lastStepsPerSecond: 0,
        lastLoggedAtMs: monoNow,
        lastEmittedAtMs: null,
        tickDurationStats: new WindowedStats(TELEMETRY_TICK_WINDOW_CAPACITY),
        schedulingDelayStats: new WindowedStats(TELEMETRY_TICK_WINDOW_CAPACITY),
        broadcastIntervalStats: new WindowedStats(
            TELEMETRY_BROADCAST_WINDOW_CAPACITY
        ),
        emitDurationStats: new WindowedStats(
            TELEMETRY_BROADCAST_WINDOW_CAPACITY
        ),
    };
}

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
    private readonly broadcastEveryNTicks: number;
    private readonly staleInputTimeoutMs: number;
    private readonly maxCatchUpSteps: number;
    private readonly autoTick: boolean;
    private readonly wallClockNow: () => number;
    private readonly monotonicNow: () => number;
    private readonly useElapsedClock: boolean;
    private readonly enableTelemetryLogging: boolean;
    private readonly telemetryLogIntervalMs: number;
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
            options.broadcastIntervalMs !== undefined &&
            Number.isFinite(options.broadcastIntervalMs) &&
            options.broadcastIntervalMs > 0
                ? options.broadcastIntervalMs
                : DEFAULT_BROADCAST_INTERVAL_MS;
        if (options.broadcastEveryNTicks !== undefined) {
            if (
                typeof options.broadcastEveryNTicks !== "number" ||
                !Number.isFinite(options.broadcastEveryNTicks) ||
                !Number.isInteger(options.broadcastEveryNTicks) ||
                options.broadcastEveryNTicks < 1
            ) {
                throw new RangeError(
                    "broadcastEveryNTicks must be a finite positive integer"
                );
            }
            this.broadcastEveryNTicks = options.broadcastEveryNTicks;
        } else {
            this.broadcastEveryNTicks = Math.max(
                1,
                Math.round((this.tickRate * this.broadcastIntervalMs) / 1000)
            );
        }
        this.staleInputTimeoutMs =
            options.staleInputTimeoutMs ?? DEFAULT_STALE_INPUT_TIMEOUT_MS;
        this.maxCatchUpSteps = Math.max(
            1,
            Math.floor(options.maxCatchUpSteps ?? DEFAULT_MAX_CATCH_UP_STEPS)
        );
        this.autoTick = options.autoTick ?? true;
        this.wallClockNow = options.now ?? Date.now;
        // Preserve backward compatibility with tests injecting only `now`, while
        // defaulting production to Node's monotonic performance.now() clock.
        this.monotonicNow =
            options.monotonicNow ?? options.now ?? (() => performance.now());
        this.useElapsedClock =
            options.monotonicNow !== undefined ||
            options.now !== undefined ||
            this.autoTick;
        this.enableTelemetryLogging =
            options.enableTelemetryLogging ??
            (process.env.TBG_TIMING_TELEMETRY === "1" ||
                process.env.TBG_PERF_METRICS === "1");
        this.telemetryLogIntervalMs =
            options.telemetryLogIntervalMs ?? DEFAULT_TELEMETRY_LOG_INTERVAL_MS;
        this.hooks = options.hooks ?? {};
    }

    public createMatch(settings?: Partial<MatchSettings>): MatchSummaryPayload {
        const id = randomUUID();
        const lockedSettings: Readonly<MatchSettings> = Object.freeze({
            durationSeconds:
                settings?.durationSeconds ?? this.matchDurationSeconds,
            goalLimit: settings?.goalLimit ?? this.goalLimit,
        });

        const monoNow = this.monotonicNow();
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
            lastProcessedInputSeq: new Map<string, number>(),
            lastProcessedInputTicks: new Map<string, number>(),
            participants: new Map<string, MatchParticipant>(),
            createdAt: new Date(this.wallClockNow()),
            startedAt: null,
            endedAt: null,
            redScore: 0,
            blueScore: 0,
            abandonReason: null,
            tick: 0,
            startedAtMonotonicMs: null,
            accumulatorMs: 0,
            lastLoopAtMs: null,
            expectedCallbackAtMs: null,
            loopTimer: null,
            lastBroadcastTick: -Infinity,
            lastSnapshotServerTimeMs: -Infinity,
            telemetry: createInternalTimingTelemetry(monoNow),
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

        const nowMonotonicMs = this.monotonicNow();
        if (
            this.useElapsedClock &&
            match.startedAtMonotonicMs !== null &&
            match.status === "PLAYING"
        ) {
            match.game.matchState.matchTime = Math.max(
                0,
                (nowMonotonicMs - match.startedAtMonotonicMs) / 1000
            );
        }

        return this.attachInputAcknowledgements(
            match,
            match.game.getSnapshot(nowMonotonicMs, match.tick)
        );
    }

    public getMatchTimingTelemetry(
        matchId: string
    ): MatchTimingTelemetry | null {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            return null;
        }

        const t = match.telemetry;
        const avgTickDurationMs =
            t.totalSteps > 0 ? t.totalTickDurationMs / t.totalSteps : 0;

        let stepsPerSecond = t.lastStepsPerSecond;
        const elapsedWindowMs = Math.max(0, this.monotonicNow() - t.windowStartMs);
        if (stepsPerSecond === 0 && elapsedWindowMs > 0 && t.windowSteps > 0) {
            stepsPerSecond = (t.windowSteps * 1000) / elapsedWindowMs;
        }

        return {
            matchId: match.id,
            tick: match.tick,
            totalSteps: t.totalSteps,
            stepsPerSecond,
            avgTickDurationMs,
            maxTickDurationMs: t.maxTickDurationMs,
            lastSchedulingDelayMs: t.lastSchedulingDelayMs,
            maxSchedulingDelayMs: t.maxSchedulingDelayMs,
            catchUpSteps: t.catchUpSteps,
            droppedSteps: t.droppedSteps,
            tickDurationMs: t.tickDurationStats.getSummary(),
            schedulingDelayMs: t.schedulingDelayStats.getSummary(),
            broadcastIntervalMs: t.broadcastIntervalStats.getSummary(),
            emitDurationMs: t.emitDurationStats.getSummary(),
        };
    }

    public getAllMatchTimingTelemetry(): MatchTimingTelemetry[] {
        const results: MatchTimingTelemetry[] = [];
        for (const matchId of this.activeMatches.keys()) {
            const telemetry = this.getMatchTimingTelemetry(matchId);
            if (telemetry) {
                results.push(telemetry);
            }
        }
        return results;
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
            match.lastProcessedInputSeq.set(player.playerId, 0);
            match.lastProcessedInputTicks.set(player.playerId, 0);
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
            joinedAt: new Date(this.wallClockNow()),
            leftAt: null,
            connected: true,
        };

        match.participants.set(player.playerId, participant);
        match.game.addPlayer(player.playerId, team);
        match.inputs.set(player.playerId, createNeutralInput());
        match.lastProcessedInputSeq.set(player.playerId, 0);
        match.lastProcessedInputTicks.set(player.playerId, 0);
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
            participant.leftAt = new Date(this.wallClockNow());
        }

        match.game.removePlayer(playerId);
        match.inputs.delete(playerId);
        match.lastRawKickState.delete(playerId);
        match.lastInputAtMs.delete(playerId);
        match.lastInputSeq.delete(playerId);
        match.lastProcessedInputSeq.delete(playerId);
        match.lastProcessedInputTicks.delete(playerId);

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

        const monoNow = this.monotonicNow();
        match.status = "PLAYING";
        match.startedAt = new Date(this.wallClockNow());
        match.startedAtMonotonicMs = monoNow;
        match.tick = 0;
        match.accumulatorMs = 0;
        match.lastLoopAtMs = monoNow;
        match.expectedCallbackAtMs = null;
        match.lastBroadcastTick = -Infinity;
        match.lastSnapshotServerTimeMs = -Infinity;
        match.telemetry = createInternalTimingTelemetry(monoNow);
        match.redScore = 0;
        match.blueScore = 0;
        match.game.resetForKickoff();

        match.lastRawKickState.clear();
        match.lastInputAtMs.clear();
        match.lastInputSeq.clear();
        match.lastProcessedInputSeq.clear();
        match.lastProcessedInputTicks.clear();
        for (const participant of match.participants.values()) {
            if (participant.connected) {
                match.inputs.set(participant.playerId, createNeutralInput());
                match.lastProcessedInputSeq.set(participant.playerId, 0);
                match.lastProcessedInputTicks.set(participant.playerId, 0);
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

        match.lastInputAtMs.set(playerId, this.monotonicNow());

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

        const result = this.stepMatch(match, dt);
        return (
            result.emittedSnapshot ??
            this.buildMatchSnapshot(match, result.stepServerTimeMs)
        );
    }

    /**
     * Advances the authoritative simulation by one fixed step without constructing
     * a snapshot unless an immediate event-driven broadcast (FINISHED, PLAYING kick,
     * or goal scored) requires one.
     *
     * `stepServerTimeMs` lets multi-step catch-up bursts assign each step its
     * true simulated timestamp (`callbackNowMs - (stepsToRun - 1 - i) * fixedStepMs`)
     * instead of compressing multiple physics steps into identical wall-clock timestamps.
     */
    private stepMatch(
        match: ActiveMatch,
        dt: number,
        stepServerTimeMsOverride?: number
    ): {
        stepServerTimeMs: number;
        emittedSnapshot: SimulationSnapshot | null;
    } {
        const tickStartMs = this.monotonicNow();
        const stepServerTimeMs = Math.max(
            match.lastSnapshotServerTimeMs,
            stepServerTimeMsOverride ?? tickStartMs
        );

        // Neutralize directional inputs independently for any player whose
        // last valid input packet is older than staleInputTimeoutMs.
        const stalePlayers = new Set<string>();
        for (const [playerId, playerInput] of match.inputs) {
            const lastAt = match.lastInputAtMs.get(playerId);
            if (
                lastAt !== undefined &&
                tickStartMs - lastAt >= this.staleInputTimeoutMs
            ) {
                playerInput.up = false;
                playerInput.down = false;
                playerInput.left = false;
                playerInput.right = false;
                playerInput.kick = false;
                stalePlayers.add(playerId);
            }
        }

        // Capture the latest received input sequence per non-stale player that
        // is about to be consumed by this authoritative simulation step.
        const consumedSeqByPlayer = new Map<string, number>();
        for (const playerId of match.inputs.keys()) {
            if (stalePlayers.has(playerId)) {
                continue;
            }
            const receivedSeq = match.lastInputSeq.get(playerId);
            if (receivedSeq !== undefined) {
                consumedSeqByPlayer.set(playerId, receivedSeq);
            }
        }

        let hadKick = false;
        for (const playerInput of match.inputs.values()) {
            if (playerInput.kick) {
                hadKick = true;
                break;
            }
        }

        const wasPlaying = match.game.matchState.state === GameState.PLAYING;
        const prevRedScore = match.redScore;
        const prevBlueScore = match.blueScore;
        const authoritativeElapsed =
            this.useElapsedClock && match.startedAtMonotonicMs !== null
                ? Math.max(
                      0,
                      (stepServerTimeMs - match.startedAtMonotonicMs) / 1000
                  )
                : undefined;

        match.game.step(dt, match.inputs, authoritativeElapsed);
        match.tick += 1;

        // Advance per-player acknowledgements only after the simulation step
        // has actually consumed the inputs. Track per-sequence tick progress
        // strictly during PLAYING; reset tick progress during non-PLAYING
        // phases (GOAL_SCORED / RESETTING) so the first PLAYING tick after
        // kickoff always starts at tick index 1.
        if (!wasPlaying) {
            for (const playerId of match.inputs.keys()) {
                match.lastProcessedInputTicks.set(playerId, 0);
            }
        }
        for (const [playerId, consumedSeq] of consumedSeqByPlayer) {
            const prevAck = match.lastProcessedInputSeq.get(playerId) ?? 0;
            if (consumedSeq > prevAck) {
                match.lastProcessedInputSeq.set(playerId, consumedSeq);
                match.lastProcessedInputTicks.set(
                    playerId,
                    wasPlaying ? 1 : 0
                );
            } else if (wasPlaying && consumedSeq === prevAck && prevAck > 0) {
                const prevTicks =
                    match.lastProcessedInputTicks.get(playerId) ?? 0;
                match.lastProcessedInputTicks.set(playerId, prevTicks + 1);
            }
        }

        const tickEndMs = this.monotonicNow();
        const tickDurationMs = Math.max(0, tickEndMs - tickStartMs);
        this.recordTickTelemetry(match, tickEndMs, tickDurationMs);

        // Consume latched kicks exactly once after this simulation tick.
        if (hadKick) {
            for (const playerInput of match.inputs.values()) {
                playerInput.kick = false;
            }
        }

        match.redScore = match.game.matchState.scoreLeft;
        match.blueScore = match.game.matchState.scoreRight;
        const goalScored =
            match.redScore !== prevRedScore ||
            match.blueScore !== prevBlueScore;
        const currentPhase = match.game.matchState.state;

        let emittedSnapshot: SimulationSnapshot | null = null;

        if (currentPhase === GameState.FINISHED) {
            // Emit the final FINISHED snapshot before completeMatch() triggers room cleanup.
            emittedSnapshot = this.buildMatchSnapshot(match, stepServerTimeMs);
            this.emitMatchSnapshot(match, emittedSnapshot);
            this.completeMatch(match.id);
        } else if ((wasPlaying && hadKick) || goalScored) {
            // Immediately broadcast kick (during PLAYING only) and goal events,
            // bypassing the periodic tick cadence. Uses the current simulation tick
            // without incrementing it.
            emittedSnapshot = this.buildMatchSnapshot(match, stepServerTimeMs);
            this.emitMatchSnapshot(match, emittedSnapshot);
        }

        return { stepServerTimeMs, emittedSnapshot };
    }

    /**
     * Advances a match's fixed-timestep accumulator using the monotonic clock.
     * Runs up to `maxCatchUpSteps` fixed-dt simulation steps; if accumulated
     * time still reaches or exceeds a full step after hitting the catch-up cap,
     * the dropped whole steps are counted in telemetry and `accumulatorMs` is
     * reset to `0` to prevent a spiral of death under heavy event-loop stalls.
     */
    public advanceMatchClock(matchId: string): number {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return 0;
        }

        const fixedStepMs = 1000 / this.tickRate;
        const dt = 1 / this.tickRate;
        const callbackNowMs = this.monotonicNow();

        if (match.expectedCallbackAtMs !== null) {
            const delayMs = Math.max(
                0,
                callbackNowMs - match.expectedCallbackAtMs
            );
            match.telemetry.lastSchedulingDelayMs = delayMs;
            match.telemetry.schedulingDelayStats.record(delayMs);
            if (delayMs > match.telemetry.maxSchedulingDelayMs) {
                match.telemetry.maxSchedulingDelayMs = delayMs;
            }
        }

        const elapsedMs =
            match.lastLoopAtMs !== null
                ? Math.max(0, callbackNowMs - match.lastLoopAtMs)
                : 0;
        match.lastLoopAtMs = callbackNowMs;
        match.accumulatorMs += elapsedMs;

        const stepsToRun = Math.min(
            Math.floor(match.accumulatorMs / fixedStepMs),
            this.maxCatchUpSteps
        );
        let stepsExecuted = 0;
        let lastStepServerTimeMs = callbackNowMs;

        for (let stepIndex = 0; stepIndex < stepsToRun; stepIndex++) {
            match.accumulatorMs -= fixedStepMs;
            // Space catch-up step timestamps at fixedStepMs intervals ending at
            // callbackNowMs so immediate + periodic snapshots within a burst
            // preserve true simulation spacing without drifting behind real time.
            const stepServerTimeMs =
                callbackNowMs - (stepsToRun - 1 - stepIndex) * fixedStepMs;
            const stepResult = this.stepMatch(match, dt, stepServerTimeMs);
            lastStepServerTimeMs = stepResult.stepServerTimeMs;
            stepsExecuted += 1;

            // Stop immediately if the match finished or was abandoned mid-catch-up.
            if (match.status !== "PLAYING") {
                break;
            }
        }

        if (stepsExecuted > 1) {
            match.telemetry.catchUpSteps += stepsExecuted - 1;
        }

        // Bounded catch-up policy: if accumulated debt still exceeds one full
        // step after hitting maxCatchUpSteps, discard the dropped whole steps
        // and reset the accumulator to 0 so the loop recovers cleanly without
        // carrying floating-point remainder debt into the next callback.
        if (
            match.status === "PLAYING" &&
            match.accumulatorMs >= fixedStepMs
        ) {
            const dropped = Math.floor(match.accumulatorMs / fixedStepMs);
            match.telemetry.droppedSteps += dropped;
            match.accumulatorMs = 0;
        }

        // Tick-aligned periodic snapshot broadcast (default: every 2nd tick at 60 Hz = exact 30 Hz).
        // Because emitMatchSnapshot updates lastBroadcastTick to match.tick, immediate
        // event-driven broadcasts cannot be followed by a duplicate periodic broadcast.
        if (
            stepsExecuted > 0 &&
            match.status === "PLAYING" &&
            match.game.matchState.state !== GameState.FINISHED &&
            match.tick - match.lastBroadcastTick >= this.broadcastEveryNTicks
        ) {
            const snapshot = this.buildMatchSnapshot(
                match,
                lastStepServerTimeMs
            );
            this.emitMatchSnapshot(match, snapshot);
        }

        return stepsExecuted;
    }

    public completeMatch(matchId: string): MatchSummaryPayload | null {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return null;
        }

        this.stopLoop(match);

        match.status = "COMPLETED";
        match.endedAt = new Date(this.wallClockNow());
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

        const endedAt = new Date(this.wallClockNow());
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
        match.lastProcessedInputSeq.clear();
        match.lastProcessedInputTicks.clear();
        this.activeMatches.delete(matchId);
    }

    private attachInputAcknowledgements(
        match: ActiveMatch,
        snapshot: SimulationSnapshot
    ): SimulationSnapshot {
        return {
            ...snapshot,
            players: snapshot.players.map((player) => ({
                ...player,
                lastProcessedInputSeq:
                    match.lastProcessedInputSeq.get(player.id) ?? 0,
                lastProcessedInputTicks:
                    match.lastProcessedInputTicks.get(player.id) ?? 0,
            })),
        };
    }

    public shutdown(): void {
        for (const match of this.activeMatches.values()) {
            this.stopLoop(match);
        }
        this.activeMatches.clear();
        this.playerToMatchId.clear();
    }

    private buildMatchSnapshot(
        match: ActiveMatch,
        serverTimeMs: number
    ): SimulationSnapshot {
        return this.attachInputAcknowledgements(
            match,
            match.game.getSnapshot(serverTimeMs, match.tick)
        );
    }

    private emitMatchSnapshot(
        match: ActiveMatch,
        snapshot: SimulationSnapshot
    ): void {
        const t = match.telemetry;
        const emitStartMs = this.monotonicNow();
        if (t.lastEmittedAtMs !== null) {
            t.broadcastIntervalStats.record(
                Math.max(0, emitStartMs - t.lastEmittedAtMs)
            );
        }
        t.lastEmittedAtMs = emitStartMs;

        this.hooks.onMatchSnapshot?.(match.id, snapshot);

        const emitEndMs = this.monotonicNow();
        t.emitDurationStats.record(Math.max(0, emitEndMs - emitStartMs));
        match.lastBroadcastTick = match.tick;
        if (
            typeof snapshot.serverTimeMs === "number" &&
            Number.isFinite(snapshot.serverTimeMs)
        ) {
            match.lastSnapshotServerTimeMs = Math.max(
                match.lastSnapshotServerTimeMs,
                snapshot.serverTimeMs
            );
        }
    }

    private recordTickTelemetry(
        match: ActiveMatch,
        nowMonotonicMs: number,
        tickDurationMs: number
    ): void {
        const t = match.telemetry;
        t.totalSteps += 1;
        t.totalTickDurationMs += tickDurationMs;
        t.tickDurationStats.record(tickDurationMs);
        if (tickDurationMs > t.maxTickDurationMs) {
            t.maxTickDurationMs = tickDurationMs;
        }

        t.windowSteps += 1;
        const windowElapsedMs = nowMonotonicMs - t.windowStartMs;
        if (windowElapsedMs >= TELEMETRY_SPS_WINDOW_MS) {
            t.lastStepsPerSecond = (t.windowSteps * 1000) / windowElapsedMs;
            t.windowStartMs = nowMonotonicMs;
            t.windowSteps = 0;
        }

        if (
            this.enableTelemetryLogging &&
            nowMonotonicMs - t.lastLoggedAtMs >= this.telemetryLogIntervalMs
        ) {
            t.lastLoggedAtMs = nowMonotonicMs;
            const summary = this.getMatchTimingTelemetry(match.id);
            if (summary) {
                console.debug("[MatchTimingTelemetry]", {
                    matchId: summary.matchId,
                    tick: summary.tick,
                    sps: Number(summary.stepsPerSecond.toFixed(1)),
                    avgTickMs: Number(summary.avgTickDurationMs.toFixed(3)),
                    maxTickMs: Number(summary.maxTickDurationMs.toFixed(3)),
                    tickP95Ms: Number(summary.tickDurationMs.p95.toFixed(3)),
                    schedP95Ms: Number(
                        summary.schedulingDelayMs.p95.toFixed(2)
                    ),
                    broadcastP95Ms: Number(
                        summary.broadcastIntervalMs.p95.toFixed(2)
                    ),
                    emitP95Ms: Number(summary.emitDurationMs.p95.toFixed(3)),
                    maxDelayMs: Number(summary.maxSchedulingDelayMs.toFixed(2)),
                    catchUpSteps: summary.catchUpSteps,
                    droppedSteps: summary.droppedSteps,
                });
            }
        }
    }

    private startLoop(match: ActiveMatch): void {
        if (match.loopTimer !== null) {
            return;
        }

        const fixedStepMs = 1000 / this.tickRate;

        const scheduleNext = () => {
            if (match.status !== "PLAYING") {
                match.loopTimer = null;
                match.expectedCallbackAtMs = null;
                return;
            }

            const delayMs = Math.max(
                1,
                Math.round(fixedStepMs - match.accumulatorMs)
            );
            match.expectedCallbackAtMs = this.monotonicNow() + delayMs;
            match.loopTimer = setTimeout(() => {
                match.loopTimer = null;
                this.advanceMatchClock(match.id);
                if (match.status === "PLAYING") {
                    scheduleNext();
                }
            }, delayMs);
        };

        scheduleNext();
    }

    private stopLoop(match: ActiveMatch): void {
        if (match.loopTimer !== null) {
            clearTimeout(match.loopTimer);
            match.loopTimer = null;
        }
        match.expectedCallbackAtMs = null;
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
