import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { normalizeFieldId } from "../../../shared/game/objects/createField.ts";
import type { PlayerInputs, Team } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";
import {
    DEFAULT_FILL_WITH_BOTS,
    type MatchParticipantPayload,
    type MatchSettings,
    type MatchStatus,
    type MatchSummaryPayload,
    type MaxPlayersOption,
    type PlayerInput,
    type SwitchControlAck,
} from "../../../shared/protocol.ts";
import {
    BotManager,
    type BotConfig,
    type BotInspectionState,
} from "../bot/BotManager.ts";

export type EntityController =
    | { readonly type: "HUMAN"; readonly humanPlayerId: string }
    | { readonly type: "BOT"; readonly controllerId: string };

export interface HumanControlSnapshot {
    readonly humanPlayerId: string;
    readonly controlledEntityId: string | null;
    readonly controlEpoch: number;
}

export interface MatchControlSnapshot {
    readonly entityControllers: ReadonlyMap<string, EntityController>;
    readonly humanControlledEntity: ReadonlyMap<string, string>;
    readonly aiControlledEntityIds: ReadonlySet<string>;
    readonly humanSwitchReservations: ReadonlySet<string>;
    readonly entitySwitchReservations: ReadonlyMap<string, string>;
}

export const BOT_ID_PREFIX = "bot:";

export function isBotPlayerId(playerId: string): boolean {
    return playerId.startsWith(BOT_ID_PREFIX);
}

export function createBotPlayerId(team: Team, slotNumber: number): string {
    const teamSlug = team === "RED" ? "red" : "blue";
    return `${BOT_ID_PREFIX}${teamSlug}:${slotNumber}`;
}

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
    isBot?: boolean;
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
        isBot?: boolean;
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
    /** Entities originally spawned as runtime bots (used for persistence/counting only). */
    botIds: Set<string>;
    /** Human players who permanently left (voluntary Leave Match or expired grace period). */
    permanentlyDepartedHumanIds: Set<string>;
    /** Explicit authoritative controller ownership per simulation entity. */
    entityControllers: Map<string, EntityController>;
    /** Currently controlled entity ID per connected human participant. */
    humanControlledEntity: Map<string, string>;
    /** Monotonic control epoch per human (rejects stale pre-switch inputs). */
    humanControlEpoch: Map<string, number>;
    /** Authoritative set of entities currently controlled by AI (passed to BotManager). */
    aiControlledEntityIds: Set<string>;
    /** Per-human switching reservation preventing overlapping switch operations. */
    humanSwitchReservations: Set<string>;
    /** Per-entity switching reservation (entityId -> reserving humanPlayerId). */
    entitySwitchReservations: Map<string, string>;
    /** Monotonic timestamp of each human's last successful switch (anti-spam). */
    lastSwitchAtMsByHuman: Map<string, number>;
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
    switchCooldownMs?: number;
    botConfig?: Partial<BotConfig>;
    botManager?: BotManager;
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
const DEFAULT_SWITCH_COOLDOWN_MS = 150;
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
    private readonly switchCooldownMs: number;
    private readonly botManager: BotManager;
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
        this.switchCooldownMs =
            options.switchCooldownMs !== undefined &&
            Number.isFinite(options.switchCooldownMs) &&
            options.switchCooldownMs >= 0
                ? options.switchCooldownMs
                : DEFAULT_SWITCH_COOLDOWN_MS;
        this.botManager =
            options.botManager ?? new BotManager(options.botConfig);
        this.hooks = options.hooks ?? {};
    }

    public createMatch(settings?: Partial<MatchSettings>): MatchSummaryPayload {
        const id = randomUUID();
        const lockedSettings: Readonly<MatchSettings> = Object.freeze({
            durationSeconds:
                settings?.durationSeconds ?? this.matchDurationSeconds,
            goalLimit: settings?.goalLimit ?? this.goalLimit,
            fillWithBots: settings?.fillWithBots ?? DEFAULT_FILL_WITH_BOTS,
            fieldId: normalizeFieldId(settings?.fieldId),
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
                fieldId: lockedSettings.fieldId,
            }),
            inputs: new Map<string, PlayerInput>(),
            lastRawKickState: new Map<string, boolean>(),
            lastInputAtMs: new Map<string, number>(),
            lastInputSeq: new Map<string, number>(),
            lastProcessedInputSeq: new Map<string, number>(),
            lastProcessedInputTicks: new Map<string, number>(),
            participants: new Map<string, MatchParticipant>(),
            botIds: new Set<string>(),
            permanentlyDepartedHumanIds: new Set<string>(),
            entityControllers: new Map<string, EntityController>(),
            humanControlledEntity: new Map<string, string>(),
            humanControlEpoch: new Map<string, number>(),
            aiControlledEntityIds: new Set<string>(),
            humanSwitchReservations: new Set<string>(),
            entitySwitchReservations: new Map<string, string>(),
            lastSwitchAtMsByHuman: new Map<string, number>(),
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

    public getConnectedHumanCount(matchId: string): number {
        const match = this.activeMatches.get(matchId);
        return match ? this.countConnectedHumans(match) : 0;
    }

    public getBotCount(matchId: string): number {
        const match = this.activeMatches.get(matchId);
        return match ? match.botIds.size : 0;
    }

    public getEntityCount(matchId: string): number {
        const match = this.activeMatches.get(matchId);
        return match ? match.game.players.size : 0;
    }

    public getMatchBotStates(matchId: string): BotInspectionState[] {
        return this.botManager.getMatchBotStates(matchId);
    }

    public getHumanControlState(
        humanPlayerId: string
    ): HumanControlSnapshot | null {
        const matchId = this.playerToMatchId.get(humanPlayerId);
        if (!matchId) {
            return null;
        }
        const match = this.activeMatches.get(matchId);
        if (!match) {
            return null;
        }
        return {
            humanPlayerId,
            controlledEntityId:
                match.humanControlledEntity.get(humanPlayerId) ?? null,
            controlEpoch: match.humanControlEpoch.get(humanPlayerId) ?? 0,
        };
    }

    public getMatchControlSnapshot(
        matchId: string
    ): MatchControlSnapshot | null {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            return null;
        }
        return {
            entityControllers: new Map(match.entityControllers),
            humanControlledEntity: new Map(match.humanControlledEntity),
            aiControlledEntityIds: new Set(match.aiControlledEntityIds),
            humanSwitchReservations: new Set(match.humanSwitchReservations),
            entitySwitchReservations: new Map(match.entitySwitchReservations),
        };
    }

    public canStartMatch(matchId: string): boolean {
        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "WAITING") {
            return false;
        }

        return (
            this.countConnectedHumans(match) >= 1 &&
            this.countActiveEntities(match) >= this.minPlayersToStart
        );
    }

    public addPlayer(
        matchId: string,
        player: AuthenticatedPlayerIdentity,
        assignedTeam?: Team
    ): { match: MatchSummaryPayload; participant: MatchParticipant } {
        if (isBotPlayerId(player.playerId)) {
            throw new Error(
                "Human player ID cannot use the reserved bot namespace"
            );
        }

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

            // Determine authoritative entity assignment BEFORE mutating participant
            // connection state so a reconnecting human is never marked connected
            // without a valid controlled entity, and never steals another human's entity.
            let assignedEntityId: string | null = null;
            let needsSpawnOriginal = false;

            if (!wasDisconnected) {
                const current = match.humanControlledEntity.get(player.playerId);
                if (
                    current &&
                    match.game.players.has(current) &&
                    match.entityControllers.get(current)?.type === "HUMAN" &&
                    (
                        match.entityControllers.get(current) as {
                            type: "HUMAN";
                            humanPlayerId: string;
                        }
                    ).humanPlayerId === player.playerId
                ) {
                    assignedEntityId = current;
                }
            }

            if (!assignedEntityId) {
                if (!match.game.players.has(player.playerId)) {
                    needsSpawnOriginal = true;
                    assignedEntityId = player.playerId;
                } else {
                    const origCtrl = match.entityControllers.get(
                        player.playerId
                    );
                    if (
                        !origCtrl ||
                        origCtrl.type === "BOT" ||
                        origCtrl.humanPlayerId === player.playerId
                    ) {
                        assignedEntityId = player.playerId;
                    } else {
                        // Original entity is currently controlled by another human teammate;
                        // claim an eligible AI-controlled teammate without stealing from another human.
                        const fallback = this.selectClosestEligibleAiTeammate(
                            match,
                            existingParticipant.team,
                            null
                        );
                        if (fallback.targetEntityId) {
                            assignedEntityId = fallback.targetEntityId;
                        }
                    }
                }
            }

            if (!assignedEntityId) {
                throw new Error(
                    "No available entity on team to assign reconnecting player"
                );
            }

            existingParticipant.connected = true;
            existingParticipant.leftAt = null;
            existingParticipant.username = player.username;
            existingParticipant.displayName = player.displayName;
            match.permanentlyDepartedHumanIds.delete(player.playerId);

            this.releaseHumanSwitchReservations(match, player.playerId);

            if (needsSpawnOriginal) {
                match.game.addPlayer(player.playerId, existingParticipant.team);
            }
            this.assignEntityToHuman(match, assignedEntityId, player.playerId);

            match.humanControlEpoch.set(
                player.playerId,
                (match.humanControlEpoch.get(player.playerId) ?? 0) + 1
            );

            // Reset per-entity input tracking so a reconnecting or takeover client
            // starting from seq = 1 is never rejected and stale kick/movement state
            // from the previous socket cannot carry over.
            this.resetEntityInputTracking(match, assignedEntityId);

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
            isBot: false,
        };

        match.participants.set(player.playerId, participant);
        match.game.addPlayer(player.playerId, team);
        this.assignEntityToHuman(match, player.playerId, player.playerId);
        match.humanControlEpoch.set(player.playerId, 0);
        this.resetEntityInputTracking(match, player.playerId);
        this.playerToMatchId.set(player.playerId, matchId);

        const summary = this.toSummary(match);
        this.hooks.onPlayerJoined?.(matchId, { ...participant }, summary);

        return { match: summary, participant: { ...participant } };
    }

    /**
     * Registers a runtime-only bot entity into a WAITING match.
     * Bots never enter playerToMatchId, authentication, or database persistence.
     */
    public addBot(
        matchId: string,
        team: Team,
        options?: {
            botId?: string;
            displayName?: string;
        }
    ): { match: MatchSummaryPayload; participant: MatchParticipant } {
        if (team !== "RED" && team !== "BLUE") {
            throw new Error("Invalid bot team");
        }

        const match = this.activeMatches.get(matchId);
        if (!match) {
            throw new Error(`Match not found: ${matchId}`);
        }

        if (match.status !== "WAITING") {
            throw new Error(
                `Cannot add bot to match in status ${match.status}`
            );
        }

        const validTeam = this.validateAssignedTeam(match, team);
        if (!validTeam) {
            throw new Error(`${team} team is full`);
        }

        let botId: string;
        let slotNumber = 1;
        if (options?.botId !== undefined) {
            if (!isBotPlayerId(options.botId)) {
                throw new Error(
                    `Bot ID must start with "${BOT_ID_PREFIX}"`
                );
            }
            if (
                match.participants.has(options.botId) ||
                match.game.players.has(options.botId)
            ) {
                throw new Error(`Duplicate bot ID: ${options.botId}`);
            }
            botId = options.botId;
        } else {
            while (
                match.participants.has(createBotPlayerId(team, slotNumber)) ||
                match.game.players.has(createBotPlayerId(team, slotNumber))
            ) {
                slotNumber += 1;
            }
            botId = createBotPlayerId(team, slotNumber);
        }

        const teamLabel = team === "RED" ? "Red" : "Blue";
        const displayName =
            options?.displayName ?? `Bot ${teamLabel} ${slotNumber}`;
        const username = `bot_${team.toLowerCase()}_${slotNumber}`;

        const participant: MatchParticipant = {
            playerId: botId,
            username,
            displayName,
            team,
            joinedAt: new Date(this.wallClockNow()),
            leftAt: null,
            connected: true,
            isBot: true,
        };

        match.participants.set(botId, participant);
        match.botIds.add(botId);
        match.game.addPlayer(botId, team);
        this.assignEntityToAi(match, botId);
        this.resetEntityInputTracking(match, botId);

        const summary = this.toSummary(match);
        return { match: summary, participant: { ...participant } };
    }

    /**
     * Fills remaining open team slots in a WAITING match up to `maxPlayers`
     * with deterministic runtime-only bot entities.
     */
    public fillRemainingSlotsWithBots(
        matchId: string,
        maxPlayers: MaxPlayersOption
    ): MatchParticipant[] {
        const match = this.activeMatches.get(matchId);
        if (!match) {
            throw new Error(`Match not found: ${matchId}`);
        }

        if (match.status !== "WAITING") {
            throw new Error(
                `Cannot fill bots in match with status ${match.status}`
            );
        }

        const maxPerTeam = maxPlayers / 2;
        let redCount = 0;
        let blueCount = 0;
        for (const participant of match.participants.values()) {
            if (!participant.connected) {
                continue;
            }
            if (participant.team === "RED") {
                redCount += 1;
            } else {
                blueCount += 1;
            }
        }

        if (redCount > maxPerTeam || blueCount > maxPerTeam) {
            throw new Error("Team capacity exceeded");
        }

        const added: MatchParticipant[] = [];
        for (let i = 0; i < maxPerTeam - redCount; i++) {
            added.push(this.addBot(matchId, "RED").participant);
        }
        for (let i = 0; i < maxPerTeam - blueCount; i++) {
            added.push(this.addBot(matchId, "BLUE").participant);
        }

        return added;
    }

    /**
     * Takes a player out of their match. The match ends once no human is connected,
     * unless `keepMatchOpen` says that someone can still come back to it. The caller
     * must then abandon the match itself if nobody does.
     *
     * When `voluntary` is true, the player has permanently left (not merely dropped
     * for the reconnect grace window), so their original entity is removed once
     * released even in bot-enabled matches.
     */
    public removePlayer(
        playerId: string,
        options: { keepMatchOpen?: boolean; voluntary?: boolean } = {}
    ): MatchSummaryPayload | null {
        if (isBotPlayerId(playerId)) {
            return null;
        }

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
        if (participant?.isBot) {
            return null;
        }
        if (participant) {
            participant.connected = false;
            participant.leftAt = new Date(this.wallClockNow());
        }
        if (options.voluntary) {
            match.permanentlyDepartedHumanIds.add(playerId);
        }

        // Release all switching reservations & invalidate control epoch for this human.
        this.releaseHumanSwitchReservations(match, playerId);
        match.humanControlEpoch.set(
            playerId,
            (match.humanControlEpoch.get(playerId) ?? 0) + 1
        );
        match.lastSwitchAtMsByHuman.delete(playerId);

        // Release the entity this human was controlling, if it was not their own.
        const controlledEntityId = match.humanControlledEntity.get(playerId);
        match.humanControlledEntity.delete(playerId);
        if (
            controlledEntityId &&
            controlledEntityId !== playerId &&
            match.game.players.has(controlledEntityId)
        ) {
            this.releaseEntity(match, controlledEntityId);
        }

        // Release the human's original entity too, unless another connected human
        // teammate is actively controlling it.
        const origController = match.entityControllers.get(playerId);
        const controlledByAnotherHuman =
            origController?.type === "HUMAN" &&
            origController.humanPlayerId !== playerId;
        if (!controlledByAnotherHuman && match.game.players.has(playerId)) {
            this.releaseEntity(match, playerId);
        }

        const summaryAfterLeave = this.toSummary(match);
        if (participant) {
            this.hooks.onPlayerLeft?.(
                matchId,
                { ...participant },
                summaryAfterLeave
            );
        }

        // Match abandonment depends strictly on connected human participants,
        // never on runtime bot entities.
        if (
            (match.status === "WAITING" ||
                (match.status === "PLAYING" && !options.keepMatchOpen)) &&
            this.countConnectedHumans(match) === 0
        ) {
            const reason =
                match.status === "PLAYING"
                    ? options.voluntary
                        ? "All players left"
                        : "All players disconnected"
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

        const connectedHumanCount = this.countConnectedHumans(match);
        if (connectedHumanCount < 1) {
            throw new Error(
                "At least 1 human player is required to start a match"
            );
        }

        const activeEntityCount = this.countActiveEntities(match);
        if (activeEntityCount < this.minPlayersToStart) {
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
        match.entityControllers.clear();
        match.humanControlledEntity.clear();
        match.humanControlEpoch.clear();
        match.aiControlledEntityIds.clear();
        match.humanSwitchReservations.clear();
        match.entitySwitchReservations.clear();
        match.lastSwitchAtMsByHuman.clear();

        for (const participant of match.participants.values()) {
            if (!participant.connected || !match.game.players.has(participant.playerId)) {
                continue;
            }
            if (participant.isBot) {
                this.assignEntityToAi(match, participant.playerId);
            } else {
                this.assignEntityToHuman(
                    match,
                    participant.playerId,
                    participant.playerId
                );
                match.humanControlEpoch.set(participant.playerId, 0);
            }
            this.resetEntityInputTracking(match, participant.playerId);
        }

        const summary = this.toSummary(match);
        this.hooks.onMatchStarted?.(summary);

        if (this.autoTick) {
            this.startLoop(match);
        }

        return summary;
    }

    /**
     * Atomically switches control for `humanPlayerId` from their currently
     * controlled entity to the closest eligible AI-controlled teammate entity
     * on the same team, using per-human and per-bot reservations.
     *
     * Entities themselves are never recreated, teleported, or modified in team
     * or physics state — only controller ownership changes.
     */
    public switchPlayerControl(humanPlayerId: string): SwitchControlAck {
        const prepared = this.beginSwitchTransaction(humanPlayerId);
        if (!prepared.ok) {
            return prepared.ack;
        }
        try {
            return this.commitSwitchTransaction(prepared);
        } finally {
            this.endSwitchTransaction(prepared);
        }
    }

    /**
     * Async-capable variant of `switchPlayerControl` sharing the exact same
     * reservation, revalidation, atomic swap, and `finally` release guarantees.
     * Allows deterministic concurrency testing of overlapping reservations
     * without adding any `await` overhead to the synchronous fast path.
     */
    public async switchPlayerControlAsync(
        humanPlayerId: string,
        hooks?: {
            onTargetReserved?: (targetEntityId: string) => Promise<void> | void;
        }
    ): Promise<SwitchControlAck> {
        const prepared = this.beginSwitchTransaction(humanPlayerId);
        if (!prepared.ok) {
            return prepared.ack;
        }
        try {
            if (hooks?.onTargetReserved) {
                await hooks.onTargetReserved(prepared.targetEntityId);
            }
            return this.commitSwitchTransaction(prepared);
        } finally {
            this.endSwitchTransaction(prepared);
        }
    }

    public updatePlayerInput(
        playerId: string,
        input: PlayerInput,
        seq?: number,
        controlEpoch?: number
    ): boolean {
        if (isBotPlayerId(playerId)) {
            return false;
        }

        const matchId = this.playerToMatchId.get(playerId);
        if (!matchId) {
            return false;
        }

        const match = this.activeMatches.get(matchId);
        if (!match || match.status !== "PLAYING") {
            return false;
        }

        const participant = match.participants.get(playerId);
        if (!participant || participant.isBot || !participant.connected) {
            return false;
        }

        const currentEpoch = match.humanControlEpoch.get(playerId) ?? 0;
        if (currentEpoch > 0) {
            // Once a human's control epoch has advanced (via switching or reconnect/takeover),
            // controlEpoch is mandatory and must match exactly to prevent stale-input bypasses.
            if (controlEpoch === undefined || controlEpoch !== currentEpoch) {
                return false;
            }
        } else if (controlEpoch !== undefined && controlEpoch !== currentEpoch) {
            return false;
        }

        const controlledEntityId = match.humanControlledEntity.get(playerId);
        if (!controlledEntityId) {
            return false;
        }

        const controller = match.entityControllers.get(controlledEntityId);
        if (
            !controller ||
            controller.type !== "HUMAN" ||
            controller.humanPlayerId !== playerId
        ) {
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

            const prevSeq = match.lastInputSeq.get(controlledEntityId);
            if (prevSeq !== undefined && seq <= prevSeq) {
                return false;
            }

            match.lastInputSeq.set(controlledEntityId, seq);
        }

        match.lastInputAtMs.set(controlledEntityId, this.monotonicNow());

        const previousInput = match.inputs.get(controlledEntityId);
        const rawKick = input.kick === true;
        const prevRawKick =
            match.lastRawKickState.get(controlledEntityId) === true;
        const isKickRisingEdge = rawKick && !prevRawKick;

        match.lastRawKickState.set(controlledEntityId, rawKick);

        match.inputs.set(controlledEntityId, {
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

        // Neutralize directional inputs independently for any currently
        // human-controlled entity whose last valid input packet is stale.
        const stalePlayers = new Set<string>();
        for (const [entityId, playerInput] of match.inputs) {
            if (match.aiControlledEntityIds.has(entityId)) {
                continue;
            }
            const lastAt = match.lastInputAtMs.get(entityId);
            if (
                lastAt !== undefined &&
                tickStartMs - lastAt >= this.staleInputTimeoutMs
            ) {
                playerInput.up = false;
                playerInput.down = false;
                playerInput.left = false;
                playerInput.right = false;
                playerInput.kick = false;
                stalePlayers.add(entityId);
            }
        }

        // Capture the latest received input sequence per non-stale human-controlled
        // entity that is about to be consumed by this authoritative simulation step.
        const consumedSeqByPlayer = new Map<string, number>();
        for (const entityId of match.inputs.keys()) {
            if (
                match.aiControlledEntityIds.has(entityId) ||
                stalePlayers.has(entityId)
            ) {
                continue;
            }
            const receivedSeq = match.lastInputSeq.get(entityId);
            if (receivedSeq !== undefined) {
                consumedSeqByPlayer.set(entityId, receivedSeq);
            }
        }

        // Compute geometric AI inputs strictly for currently AI-controlled entities
        // immediately before scanning kicks and invoking Game.step().
        if (match.aiControlledEntityIds.size > 0) {
            this.botManager.updateMatchBots(
                match.id,
                match.game,
                match.aiControlledEntityIds,
                match.inputs,
                match.tick,
                dt
            );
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
        } else if (
            (wasPlaying && hadKick) ||
            goalScored ||
            (wasPlaying && currentPhase === GameState.RESETTING)
        ) {
            // Immediately broadcast kick (during PLAYING only), goal events, and
            // direct PLAYING -> RESETTING transitions (e.g. stuck-ball kickoff reset)
            // so 30 Hz clients never miss a 1-tick RESETTING phase before kickoff teleport.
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
        match.botIds.clear();
        match.entityControllers.clear();
        match.humanControlledEntity.clear();
        match.humanControlEpoch.clear();
        match.aiControlledEntityIds.clear();
        match.humanSwitchReservations.clear();
        match.entitySwitchReservations.clear();
        match.lastSwitchAtMsByHuman.clear();
        this.botManager.cleanupMatch(matchId);
        this.activeMatches.delete(matchId);
    }

    private assignEntityToHuman(
        match: ActiveMatch,
        entityId: string,
        humanPlayerId: string
    ): void {
        match.entityControllers.set(entityId, {
            type: "HUMAN",
            humanPlayerId,
        });
        match.aiControlledEntityIds.delete(entityId);
        match.humanControlledEntity.set(humanPlayerId, entityId);
    }

    private assignEntityToAi(match: ActiveMatch, entityId: string): void {
        match.entityControllers.set(entityId, {
            type: "BOT",
            controllerId: `ai:${entityId}`,
        });
        match.aiControlledEntityIds.add(entityId);
    }

    /**
     * Marks a previously disconnected human as permanently departed (e.g. after
     * their reconnect grace window expires) so their original entity is removed
     * once no connected human teammate controls it.
     */
    public markPlayerPermanentlyDeparted(
        playerId: string,
        matchId?: string | null
    ): void {
        if (isBotPlayerId(playerId)) {
            return;
        }

        const resolvedMatchId =
            matchId ?? this.playerToMatchId.get(playerId) ?? null;
        if (!resolvedMatchId) {
            return;
        }

        const match = this.activeMatches.get(resolvedMatchId);
        if (!match) {
            return;
        }

        const participant = match.participants.get(playerId);
        if (!participant || participant.isBot || participant.connected) {
            return;
        }

        match.permanentlyDepartedHumanIds.add(playerId);

        const controller = match.entityControllers.get(playerId);
        const controlledByAnotherHuman =
            controller?.type === "HUMAN" &&
            controller.humanPlayerId !== playerId;
        if (!controlledByAnotherHuman && match.game.players.has(playerId)) {
            this.removeEntityFromMatch(match, playerId);
        }
    }

    /**
     * Gives up human control of an entity. The computer takes over for bot entities
     * and for temporarily disconnected humans in bot-enabled matches (so their team
     * stays at full strength during reconnect). A departed human's own entity is
     * removed when bots are disabled OR when that human permanently left.
     */
    private releaseEntity(match: ActiveMatch, entityId: string): void {
        if (
            this.isDepartedHumanOriginalEntity(match, entityId) &&
            (!match.settings.fillWithBots ||
                match.permanentlyDepartedHumanIds.has(entityId))
        ) {
            this.removeEntityFromMatch(match, entityId);
            return;
        }
        this.assignEntityToAi(match, entityId);
        this.resetEntityInputTracking(match, entityId);
    }

    private isDepartedHumanOriginalEntity(
        match: ActiveMatch,
        entityId: string
    ): boolean {
        if (match.botIds.has(entityId) || isBotPlayerId(entityId)) {
            return false;
        }
        const owner = match.participants.get(entityId);
        return owner !== undefined && !owner.isBot && !owner.connected;
    }

    private removeEntityFromMatch(match: ActiveMatch, entityId: string): void {
        match.game.removePlayer(entityId);
        match.entityControllers.delete(entityId);
        match.aiControlledEntityIds.delete(entityId);
        match.entitySwitchReservations.delete(entityId);
        match.inputs.delete(entityId);
        match.lastRawKickState.delete(entityId);
        match.lastInputAtMs.delete(entityId);
        match.lastInputSeq.delete(entityId);
        match.lastProcessedInputSeq.delete(entityId);
        match.lastProcessedInputTicks.delete(entityId);
    }

    private resetEntityInputTracking(
        match: ActiveMatch,
        entityId: string
    ): void {
        match.lastInputSeq.delete(entityId);
        match.lastInputAtMs.delete(entityId);
        match.lastRawKickState.delete(entityId);
        match.lastProcessedInputSeq.set(entityId, 0);
        match.lastProcessedInputTicks.set(entityId, 0);
        match.inputs.set(entityId, createNeutralInput());
    }

    private releaseHumanSwitchReservations(
        match: ActiveMatch,
        humanPlayerId: string
    ): void {
        match.humanSwitchReservations.delete(humanPlayerId);
        for (const [entityId, holderId] of match.entitySwitchReservations) {
            if (holderId === humanPlayerId) {
                match.entitySwitchReservations.delete(entityId);
            }
        }
    }

    private selectClosestEligibleAiTeammate(
        match: ActiveMatch,
        team: Team,
        excludeEntityId: string | null
    ): { targetEntityId: string | null; blockedByReservation: boolean } {
        const ballPos = match.game.ball.physicsPosition;
        let bestId: string | null = null;
        let bestDistSq = Infinity;
        let blockedByReservation = false;

        for (const entityId of match.aiControlledEntityIds) {
            if (entityId === excludeEntityId) {
                continue;
            }
            const entityData = match.game.players.get(entityId);
            if (!entityData || entityData.team !== team) {
                continue;
            }
            const ctrl = match.entityControllers.get(entityId);
            if (!ctrl || ctrl.type !== "BOT") {
                continue;
            }
            if (match.entitySwitchReservations.has(entityId)) {
                blockedByReservation = true;
                continue;
            }

            const distSq = entityData.body.physicsPosition
                .sub(ballPos)
                .lengthSq();
            if (
                distSq < bestDistSq - 1e-6 ||
                (Math.abs(distSq - bestDistSq) <= 1e-6 &&
                    bestId !== null &&
                    entityId.localeCompare(bestId) < 0)
            ) {
                bestDistSq = distSq;
                bestId = entityId;
            }
        }

        return { targetEntityId: bestId, blockedByReservation };
    }

    private beginSwitchTransaction(humanPlayerId: string):
        | {
              ok: true;
              match: ActiveMatch;
              humanPlayerId: string;
              team: Team;
              currentEntityId: string;
              targetEntityId: string;
          }
        | { ok: false; ack: SwitchControlAck } {
        if (isBotPlayerId(humanPlayerId)) {
            return {
                ok: false,
                ack: {
                    ok: false,
                    code: "NOT_IN_MATCH",
                    error: "Only human players can switch control",
                },
            };
        }

        const matchId = this.playerToMatchId.get(humanPlayerId);
        if (!matchId) {
            return {
                ok: false,
                ack: {
                    ok: false,
                    code: "NOT_IN_MATCH",
                    error: "You are not in an active match",
                },
            };
        }

        const match = this.activeMatches.get(matchId);
        if (
            !match ||
            match.status !== "PLAYING" ||
            match.game.matchState.state !== GameState.PLAYING
        ) {
            return {
                ok: false,
                ack: {
                    ok: false,
                    code: "MATCH_NOT_PLAYING",
                    error: "Cannot switch players right now",
                },
            };
        }

        const participant = match.participants.get(humanPlayerId);
        if (!participant || participant.isBot || !participant.connected) {
            return {
                ok: false,
                ack: {
                    ok: false,
                    code: "NOT_IN_MATCH",
                    error: "You are not connected to this match",
                },
            };
        }

        // Step 2: Acquire per-human switching reservation.
        if (match.humanSwitchReservations.has(humanPlayerId)) {
            return {
                ok: false,
                ack: {
                    ok: false,
                    code: "SWITCH_IN_PROGRESS",
                    error: "A player switch is already in progress",
                },
            };
        }
        match.humanSwitchReservations.add(humanPlayerId);

        let keepHumanReservation = false;
        try {
            const nowMs = this.monotonicNow();
            const lastAt = match.lastSwitchAtMsByHuman.get(humanPlayerId);
            if (
                this.switchCooldownMs > 0 &&
                lastAt !== undefined &&
                nowMs - lastAt < this.switchCooldownMs
            ) {
                return {
                    ok: false,
                    ack: {
                        ok: false,
                        code: "SWITCH_COOLDOWN",
                        error: "Please wait a moment before switching again",
                    },
                };
            }

            const currentEntityId =
                match.humanControlledEntity.get(humanPlayerId);
            if (!currentEntityId || !match.game.players.has(currentEntityId)) {
                return {
                    ok: false,
                    ack: {
                        ok: false,
                        code: "NOT_IN_MATCH",
                        error: "No active player entity to switch from",
                    },
                };
            }

            // Step 3: Identify closest eligible AI-controlled teammate bot.
            const selection = this.selectClosestEligibleAiTeammate(
                match,
                participant.team,
                currentEntityId
            );
            if (!selection.targetEntityId) {
                return {
                    ok: false,
                    ack: selection.blockedByReservation
                        ? {
                              ok: false,
                              code: "BOT_RESERVED",
                              error: "Teammate bot is already being claimed",
                          }
                        : {
                              ok: false,
                              code: "NO_ELIGIBLE_BOT",
                              error: "No AI teammate available to switch to",
                          },
                };
            }

            // Step 4: Acquire per-entity switching reservation (strict Human -> Entity order).
            const targetEntityId = selection.targetEntityId;
            if (match.entitySwitchReservations.has(targetEntityId)) {
                return {
                    ok: false,
                    ack: {
                        ok: false,
                        code: "BOT_RESERVED",
                        error: "Teammate bot is already being claimed",
                    },
                };
            }
            match.entitySwitchReservations.set(targetEntityId, humanPlayerId);
            keepHumanReservation = true;

            return {
                ok: true,
                match,
                humanPlayerId,
                team: participant.team,
                currentEntityId,
                targetEntityId,
            };
        } finally {
            if (!keepHumanReservation) {
                match.humanSwitchReservations.delete(humanPlayerId);
            }
        }
    }

    private commitSwitchTransaction(prepared: {
        match: ActiveMatch;
        humanPlayerId: string;
        team: Team;
        currentEntityId: string;
        targetEntityId: string;
    }): SwitchControlAck {
        const { match, humanPlayerId, team, currentEntityId, targetEntityId } =
            prepared;

        // Step 5: Revalidate match phase, ownership, team, and reservations.
        if (
            this.activeMatches.get(match.id) !== match ||
            match.status !== "PLAYING" ||
            match.game.matchState.state !== GameState.PLAYING
        ) {
            return {
                ok: false,
                code: "MATCH_NOT_PLAYING",
                error: "Cannot switch players right now",
            };
        }

        const participant = match.participants.get(humanPlayerId);
        if (!participant || participant.isBot || !participant.connected) {
            return {
                ok: false,
                code: "NOT_IN_MATCH",
                error: "You are not connected to this match",
            };
        }

        const currentCtrl = match.entityControllers.get(currentEntityId);
        const targetCtrl = match.entityControllers.get(targetEntityId);
        const currentEntity = match.game.players.get(currentEntityId);
        const targetEntity = match.game.players.get(targetEntityId);

        if (
            !currentEntity ||
            !targetEntity ||
            currentEntity.team !== team ||
            targetEntity.team !== team ||
            match.humanControlledEntity.get(humanPlayerId) !== currentEntityId ||
            !currentCtrl ||
            currentCtrl.type !== "HUMAN" ||
            currentCtrl.humanPlayerId !== humanPlayerId
        ) {
            return {
                ok: false,
                code: "NOT_IN_MATCH",
                error: "Current controller ownership is no longer valid",
            };
        }

        if (
            !targetCtrl ||
            targetCtrl.type !== "BOT" ||
            !match.aiControlledEntityIds.has(targetEntityId) ||
            match.entitySwitchReservations.get(targetEntityId) !== humanPlayerId
        ) {
            return {
                ok: false,
                code: "BOT_RESERVED",
                error: "Teammate bot is no longer available",
            };
        }

        // Step 6 & 7: Atomically exchange controller assignments & update aiControlledEntityIds.
        this.assignEntityToHuman(match, targetEntityId, humanPlayerId);
        this.releaseEntity(match, currentEntityId);

        const nextEpoch = (match.humanControlEpoch.get(humanPlayerId) ?? 0) + 1;
        match.humanControlEpoch.set(humanPlayerId, nextEpoch);
        match.lastSwitchAtMsByHuman.set(humanPlayerId, this.monotonicNow());

        // Reset input/ack state on the newly controlled entity so no human inputs bleed across.
        this.resetEntityInputTracking(match, targetEntityId);

        const targetParticipant = match.participants.get(targetEntityId);
        return {
            ok: true,
            controlledEntityId: targetEntityId,
            previousEntityId: currentEntityId,
            controlEpoch: nextEpoch,
            controlledDisplayName:
                targetParticipant?.displayName ?? targetEntityId,
            isBotEntity: match.botIds.has(targetEntityId),
        };
    }

    private endSwitchTransaction(prepared: {
        match: ActiveMatch;
        humanPlayerId: string;
        targetEntityId: string;
    }): void {
        const { match, humanPlayerId, targetEntityId } = prepared;
        if (
            match.entitySwitchReservations.get(targetEntityId) === humanPlayerId
        ) {
            match.entitySwitchReservations.delete(targetEntityId);
        }
        match.humanSwitchReservations.delete(humanPlayerId);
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

    /** Ends every match, so that each one is saved before the server stops. */
    public abandonAllMatches(reason: string): void {
        for (const matchId of Array.from(this.activeMatches.keys())) {
            this.abandonMatch(matchId, reason);
        }
    }

    public shutdown(): void {
        for (const match of this.activeMatches.values()) {
            this.stopLoop(match);
        }
        this.botManager.resetAll();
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
        return this.countActiveEntities(match);
    }

    private countActiveEntities(match: ActiveMatch): number {
        let count = 0;
        for (const participant of match.participants.values()) {
            if (participant.connected) {
                count++;
            }
        }
        return count;
    }

    private countConnectedHumans(match: ActiveMatch): number {
        let count = 0;
        for (const participant of match.participants.values()) {
            if (!participant.isBot && participant.connected) {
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
                ...(p.isBot ? { isBot: true } : {}),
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
                    ...(p.isBot ? { isBot: true } : {}),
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
                ...(p.isBot ? { isBot: true } : {}),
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
                ...(p.isBot ? { isBot: true } : {}),
            })),
        };
    }
}
