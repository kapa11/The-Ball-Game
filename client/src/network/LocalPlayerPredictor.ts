import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { Team } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";

export interface LocalPlayerPredictorOptions {
    /** Fixed simulation step in seconds. Defaults to 1/60 (matching server). */
    fixedDt?: number;
    /** Maximum fixed steps executed per frame to guard against browser stalls. Default: 5. */
    maxStepsPerUpdate?: number;
    /** Maximum number of fixed-step input history entries retained. Default: 180 (~3 s at 60 Hz). */
    maxHistoryEntries?: number;
    /** Maximum age of retained input history entries in milliseconds. Default: 2000 ms. */
    maxHistoryAgeMs?: number;
    /** Maximum steps replayed during a single reconciliation pass. Default: 120. */
    maxReplaySteps?: number;
    /** Exponential decay rate (1/s) for smooth visual correction offset. Default: 14 (~95% in 210 ms). */
    visualCorrectionDecayRate?: number;
    /** Maximum visual offset distance in world units before snapping immediately. Default: 120. */
    maxVisualOffset?: number;
    /** Offset distance below which visual correction snaps cleanly to 0. Default: 0.25. */
    visualOffsetEpsilon?: number;
}

export interface PredictedLocalPlayerState {
    id: string;
    team: Team;
    x: number;
    y: number;
    vx: number;
    vy: number;
    lastProcessedInputSeq?: number;
    lastProcessedInputTicks?: number;
}

export interface PredictedStepEntry {
    readonly seq: number;
    readonly stepIndexInSeq: number;
    readonly input: Readonly<PlayerInput>;
    readonly timestampMs: number;
}

export interface LocalPlayerPredictorMetrics {
    visualOffsetMagnitude: PercentileSummary & { current: number };
    hardSnapCount: number;
    largeOffsetSnapCount: number;
    historyTruncationCount: number;
    truncationResyncCount: number;
    reconciliationCount: number;
    reconciliationsPerSecond: number;
    pendingInputCount: number;
}

const DEFAULT_FIXED_DT = 1 / 60;
const DEFAULT_MAX_STEPS_PER_UPDATE = 5;
const DEFAULT_MAX_HISTORY_ENTRIES = 180;
const DEFAULT_MAX_HISTORY_AGE_MS = 2_000;
const DEFAULT_MAX_REPLAY_STEPS = 120;
const DEFAULT_VISUAL_CORRECTION_DECAY_RATE = 14;
const DEFAULT_MAX_VISUAL_OFFSET = 120;
const DEFAULT_VISUAL_OFFSET_EPSILON = 0.25;

const PITCH_MIN_X = Field.WORLD_MARGIN_X;
const PITCH_MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
const PITCH_MIN_Y = Field.WORLD_MARGIN_Y;
const PITCH_MAX_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT;
const GOAL_LEFT_BACK_X = PITCH_MIN_X - Field.GOAL_DEPTH;
const GOAL_RIGHT_BACK_X = PITCH_MAX_X + Field.GOAL_DEPTH;
const GOAL_TOP_Y =
    Field.WORLD_MARGIN_Y + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
const GOAL_BOTTOM_Y = GOAL_TOP_Y + Field.GOAL_WIDTH;

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

function isPairLessOrEqual(
    seqA: number,
    stepA: number,
    seqB: number,
    stepB: number
): boolean {
    return seqA < seqB || (seqA === seqB && stepA <= stepB);
}

/**
 * Clamps a visually offset rendered player position against the pitch and goal
 * boundaries anchored from the authoritative/predicted simulation position so
 * visual smoothing can never draw the player outside the arena walls.
 */
function clampRenderedPlayerPosition(
    simX: number,
    simY: number,
    renderX: number,
    renderY: number
): { x: number; y: number } {
    const r = Player.PLAYER_RADIUS;
    const pitchLeft = PITCH_MIN_X + r;
    const pitchRight = PITCH_MAX_X - r;
    const pitchTop = PITCH_MIN_Y + r;
    const pitchBottom = PITCH_MAX_Y - r;
    const goalLeftBack = GOAL_LEFT_BACK_X + r;
    const goalRightBack = GOAL_RIGHT_BACK_X - r;
    const goalTop = GOAL_TOP_Y + r;
    const goalBottom = GOAL_BOTTOM_Y - r;

    const simInGoalPocket = simX < pitchLeft || simX > pitchRight;
    if (simInGoalPocket) {
        const clampedX = clamp(renderX, goalLeftBack, goalRightBack);
        const stillInGoal = clampedX < pitchLeft || clampedX > pitchRight;
        const clampedY = stillInGoal
            ? clamp(renderY, goalTop, goalBottom)
            : clamp(renderY, pitchTop, pitchBottom);
        return { x: clampedX, y: clampedY };
    }

    const simInGoalMouthY = simY >= goalTop && simY <= goalBottom;
    const enteringGoal = renderX < pitchLeft || renderX > pitchRight;
    if (enteringGoal && simInGoalMouthY) {
        return {
            x: clamp(renderX, goalLeftBack, goalRightBack),
            y: clamp(renderY, goalTop, goalBottom),
        };
    }

    return Field.clampToRoundedCorner(
        clamp(renderX, pitchLeft, pitchRight),
        clamp(renderY, pitchTop, pitchBottom),
        r
    );
}

/**
 * Predicts local player movement at a fixed 60 Hz timestep using the shared
 * deterministic `Player` and `Field` boundary physics, reconciles against
 * authoritative server snapshots using the two-dimensional C-lite
 * acknowledgement `(lastProcessedInputSeq, lastProcessedInputTicks)`, and
 * applies smooth decaying visual correction without mutating simulation state.
 *
 * Design notes (M8.4 + M8.5 C-lite):
 * - Records one bounded `PredictedStepEntry` per fixed 1/60s prediction step,
 *   tagged with `(seq, stepIndexInSeq)` where `stepIndexInSeq` starts at 1 for
 *   each new sequence and increments on consecutive steps of that sequence.
 * - On authoritative snapshot arrival (strictly ordered by finite non-negative
 *   `snapshot.tick`): drops only entries with
 *   `entry.seq < ackSeq || (entry.seq === ackSeq && entry.stepIndexInSeq <= ackTicks)`,
 *   never discarding entries with `entry.seq > ackSeq`.
 * - Resets the simulation body to authoritative `(x, y, vx, vy)`, replays the
 *   oldest remaining unacknowledged steps `[0..maxReplaySteps)` at fixed
 *   `dt = 1/60`, and stores the clamped rendered residual in `visualOffset`
 *   (snapping to 0 if the error exceeds `maxVisualOffset`).
 * - Never predicts kicks, ball physics, remote players, goals, or scoring.
 * - Composes a non-mutating display snapshot view shared by WebGL `MatchScene`
 *   and PixiJS `PixiMatch`.
 */
export class LocalPlayerPredictor {
    private readonly fixedDt: number;
    private readonly maxStepsPerUpdate: number;
    private readonly maxHistoryEntries: number;
    private readonly maxHistoryAgeMs: number;
    private readonly maxReplaySteps: number;
    private readonly visualCorrectionDecayRate: number;
    private readonly maxVisualOffsetSq: number;
    private readonly visualOffsetEpsilonSq: number;

    private readonly field = new Field();
    private readonly player = new Player();
    private readonly inputHistory: PredictedStepEntry[] = [];

    private initialized = false;
    private playerId: string | null = null;
    private team: Team = "RED";
    private lastProcessedInputSeq: number | undefined = undefined;
    private lastProcessedInputTicks: number | undefined = undefined;
    private lastAcknowledgedSeq = 0;
    private lastAcknowledgedTicks = 0;
    private lastRecordedSeq = 0;
    private lastRecordedStepIndexInSeq = 0;
    private lastTruncatedSeq = 0;
    private lastTruncatedStepIndexInSeq = 0;
    private lastReconciledTick = -1;
    private lastPhase: GameState | null = null;
    private accumulatorSec = 0;

    // Visual correction offset kept strictly separate from authoritative/predicted simulation state.
    private visualOffsetX = 0;
    private visualOffsetY = 0;

    // Performance & reconciliation instrumentation (read-only metrics).
    private readonly visualOffsetMagnitudeStats = new WindowedStats(200);
    private hardSnapCount = 0;
    private largeOffsetSnapCount = 0;
    private historyTruncationCount = 0;
    private truncationResyncCount = 0;
    private reconciliationCount = 0;
    private reconWindowStartMs: number | null = null;
    private reconWindowCount = 0;
    private lastReconciliationsPerSecond = 0;
    private lastReconClockMs: number | null = null;

    // Pre-allocated output structures so composing display snapshots allocates zero garbage.
    private readonly playerPool: SimulationSnapshot["players"][number][] = [];
    private readonly outputPlayers: SimulationSnapshot["players"][number][] = [];
    private readonly outputSnapshot: SimulationSnapshot = {
        players: this.outputPlayers,
        ball: { x: 0, y: 0, vx: 0, vy: 0 },
        score: { left: 0, right: 0 },
        timer: 0,
        durationSeconds: 0,
        remainingSeconds: 0,
        goalLimit: 0,
        tick: 0,
        serverTimeMs: 0,
        phase: GameState.PLAYING,
    };

    constructor(options: LocalPlayerPredictorOptions = {}) {
        this.fixedDt = options.fixedDt ?? DEFAULT_FIXED_DT;
        this.maxStepsPerUpdate = Math.max(
            1,
            Math.floor(options.maxStepsPerUpdate ?? DEFAULT_MAX_STEPS_PER_UPDATE)
        );
        this.maxHistoryEntries = Math.max(
            1,
            Math.floor(options.maxHistoryEntries ?? DEFAULT_MAX_HISTORY_ENTRIES)
        );
        this.maxHistoryAgeMs = Math.max(
            0,
            options.maxHistoryAgeMs ?? DEFAULT_MAX_HISTORY_AGE_MS
        );
        this.maxReplaySteps = Math.max(
            1,
            Math.floor(options.maxReplaySteps ?? DEFAULT_MAX_REPLAY_STEPS)
        );
        this.visualCorrectionDecayRate = Math.max(
            0,
            options.visualCorrectionDecayRate ??
                DEFAULT_VISUAL_CORRECTION_DECAY_RATE
        );
        const maxVisualOffset = Math.max(
            0,
            options.maxVisualOffset ?? DEFAULT_MAX_VISUAL_OFFSET
        );
        this.maxVisualOffsetSq = maxVisualOffset * maxVisualOffset;
        const epsilon = Math.max(
            0,
            options.visualOffsetEpsilon ?? DEFAULT_VISUAL_OFFSET_EPSILON
        );
        this.visualOffsetEpsilonSq = epsilon * epsilon;
    }

    public isInitialized(): boolean {
        return this.initialized;
    }

    /** Returns the unsmoothed simulation state (used for physics and replay). */
    public getPredictedState(): Readonly<PredictedLocalPlayerState> | null {
        if (!this.initialized || !this.playerId) {
            return null;
        }
        return {
            id: this.playerId,
            team: this.team,
            x: this.player.physicsPosition.x,
            y: this.player.physicsPosition.y,
            vx: this.player.velocity.x,
            vy: this.player.velocity.y,
            lastProcessedInputSeq: this.lastProcessedInputSeq,
            lastProcessedInputTicks: this.lastProcessedInputTicks,
        };
    }

    /** Returns the current rendered position (simulation + bounded visual offset, clamped to field). */
    public getRenderedPosition(): { x: number; y: number } | null {
        if (!this.initialized || !this.playerId) {
            return null;
        }
        return clampRenderedPlayerPosition(
            this.player.physicsPosition.x,
            this.player.physicsPosition.y,
            this.player.physicsPosition.x + this.visualOffsetX,
            this.player.physicsPosition.y + this.visualOffsetY
        );
    }

    public getVisualOffset(): { x: number; y: number } {
        return { x: this.visualOffsetX, y: this.visualOffsetY };
    }

    public getPendingInputCount(): number {
        return this.inputHistory.length;
    }

    public getPendingInputs(): readonly PredictedStepEntry[] {
        return this.inputHistory.map((entry) => ({
            seq: entry.seq,
            stepIndexInSeq: entry.stepIndexInSeq,
            input: { ...entry.input },
            timestampMs: entry.timestampMs,
        }));
    }

    public getLastAcknowledgedSeq(): number {
        return this.lastAcknowledgedSeq;
    }

    public getLastAcknowledgedTicks(): number {
        return this.lastAcknowledgedTicks;
    }

    public getLastRecordedSeq(): number {
        return this.lastRecordedSeq;
    }

    public getLastRecordedStepIndexInSeq(): number {
        return this.lastRecordedStepIndexInSeq;
    }

    public hasTruncatedHistory(): boolean {
        return this.lastTruncatedSeq > 0;
    }

    public getLastReconciledTick(): number {
        return this.lastReconciledTick;
    }

    public getMetrics(nowMs?: number): LocalPlayerPredictorMetrics {
        let reconciliationsPerSecond = this.lastReconciliationsPerSecond;
        const refNow = nowMs ?? this.lastReconClockMs;
        if (
            reconciliationsPerSecond === 0 &&
            this.reconWindowStartMs !== null &&
            refNow !== null &&
            this.reconWindowCount > 0
        ) {
            const elapsedMs = refNow - this.reconWindowStartMs;
            if (elapsedMs > 0) {
                reconciliationsPerSecond =
                    (this.reconWindowCount * 1000) / elapsedMs;
            }
        }

        return {
            visualOffsetMagnitude: {
                ...this.visualOffsetMagnitudeStats.getSummary(),
                current: Math.hypot(this.visualOffsetX, this.visualOffsetY),
            },
            hardSnapCount: this.hardSnapCount,
            largeOffsetSnapCount: this.largeOffsetSnapCount,
            historyTruncationCount: this.historyTruncationCount,
            truncationResyncCount: this.truncationResyncCount,
            reconciliationCount: this.reconciliationCount,
            reconciliationsPerSecond,
            pendingInputCount: this.inputHistory.length,
        };
    }

    public reset(): void {
        this.initialized = false;
        this.playerId = null;
        this.team = "RED";
        this.lastProcessedInputSeq = undefined;
        this.lastProcessedInputTicks = undefined;
        this.lastAcknowledgedSeq = 0;
        this.lastAcknowledgedTicks = 0;
        this.lastRecordedSeq = 0;
        this.lastRecordedStepIndexInSeq = 0;
        this.lastTruncatedSeq = 0;
        this.lastTruncatedStepIndexInSeq = 0;
        this.lastReconciledTick = -1;
        this.lastPhase = null;
        this.accumulatorSec = 0;
        this.visualOffsetX = 0;
        this.visualOffsetY = 0;
        this.visualOffsetMagnitudeStats.reset();
        this.hardSnapCount = 0;
        this.largeOffsetSnapCount = 0;
        this.historyTruncationCount = 0;
        this.truncationResyncCount = 0;
        this.reconciliationCount = 0;
        this.reconWindowStartMs = null;
        this.reconWindowCount = 0;
        this.lastReconciliationsPerSecond = 0;
        this.lastReconClockMs = null;
        this.inputHistory.length = 0;
        this.player.physicsPosition = new Vector2();
        this.player.velocity = new Vector2();
        this.player.acceleration = new Vector2();
        this.outputPlayers.length = 0;
    }

    /**
     * Resets prediction, input history, visual offset, and tick reconciliation
     * state for a mid-match controller switch and immediately seeds the
     * predictor from `latestSnapshot` for `newEntityId` (even if
     * `latestSnapshot.tick` was already reconciled for the previous entity).
     */
    public switchEntity(
        newEntityId: string,
        latestSnapshot: SimulationSnapshot | null,
        nowMs?: number
    ): void {
        this.reset();
        if (latestSnapshot) {
            this.syncFromAuthoritativeSnapshot(
                latestSnapshot,
                newEntityId,
                nowMs
            );
        }
    }

    /**
     * Reconciles local predicted state against an incoming authoritative server
     * snapshot using `(lastProcessedInputSeq, lastProcessedInputTicks)`.
     * Never mutates `snapshot`.
     */
    public syncFromAuthoritativeSnapshot(
        snapshot: SimulationSnapshot,
        localPlayerId: string | null,
        nowMs?: number
    ): void {
        if (!localPlayerId) {
            return;
        }

        // Reject invalid, non-finite, negative, duplicate, or out-of-order ticks
        // before mutating any acknowledgement state or prediction history.
        if (
            typeof snapshot.tick !== "number" ||
            !Number.isFinite(snapshot.tick) ||
            snapshot.tick < 0
        ) {
            return;
        }
        if (
            this.lastReconciledTick >= 0 &&
            snapshot.tick <= this.lastReconciledTick
        ) {
            return;
        }

        const authPlayer = snapshot.players.find(
            (p) => p.id === localPlayerId
        );
        if (!authPlayer) {
            this.initialized = false;
            this.playerId = null;
            this.lastPhase = snapshot.phase;
            this.accumulatorSec = 0;
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.inputHistory.length = 0;
            this.lastTruncatedSeq = 0;
            this.lastTruncatedStepIndexInSeq = 0;
            this.lastReconciledTick = snapshot.tick;
            return;
        }

        const phaseChanged =
            this.lastPhase !== null && this.lastPhase !== snapshot.phase;
        const isPlaying = snapshot.phase === GameState.PLAYING;
        const identityChanged =
            !this.initialized ||
            this.playerId !== authPlayer.id ||
            this.team !== authPlayer.team;
        const isHardSnap = identityChanged || !isPlaying || phaseChanged;

        const rawAck = authPlayer.lastProcessedInputSeq;
        const validAck =
            typeof rawAck === "number" &&
            Number.isSafeInteger(rawAck) &&
            rawAck >= 0
                ? rawAck
                : null;

        const rawTicks = authPlayer.lastProcessedInputTicks;
        const hasTicksField = rawTicks !== undefined;
        const validAckTicks =
            typeof rawTicks === "number" &&
            Number.isSafeInteger(rawTicks) &&
            rawTicks >= 0
                ? rawTicks
                : null;
        const hasMalformedTicks = hasTicksField && validAckTicks === null;

        // During ordinary PLAYING reconciliation, conservatively reject missing
        // sequence acks or malformed tick progress without corrupting history.
        if (!isHardSnap && (validAck === null || hasMalformedTicks)) {
            this.lastReconciledTick = snapshot.tick;
            return;
        }

        this.lastReconciledTick = snapshot.tick;
        this.playerId = authPlayer.id;
        this.team = authPlayer.team;
        this.lastPhase = snapshot.phase;

        // Hard snap: initial sync, identity/team change, or phase transition / non-PLAYING.
        if (isHardSnap) {
            if (this.initialized) {
                this.hardSnapCount += 1;
            }
            this.player.physicsPosition = new Vector2(
                authPlayer.x,
                authPlayer.y
            );
            this.player.velocity = new Vector2(authPlayer.vx, authPlayer.vy);
            this.player.acceleration = new Vector2();
            this.accumulatorSec = 0;
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.inputHistory.length = 0;
            this.lastTruncatedSeq = 0;
            this.lastTruncatedStepIndexInSeq = 0;

            if (validAck !== null) {
                if (identityChanged || validAck >= this.lastAcknowledgedSeq) {
                    this.lastAcknowledgedSeq = validAck;
                    // On phase transitions (e.g. GOAL_SCORED -> RESETTING -> PLAYING),
                    // the server legitimately resets per-seq tick progress to 0/1.
                    this.lastAcknowledgedTicks = validAckTicks ?? 0;
                }
                this.lastProcessedInputSeq = this.lastAcknowledgedSeq;
                this.lastProcessedInputTicks =
                    validAckTicks !== null
                        ? this.lastAcknowledgedTicks
                        : undefined;

                // Seed local step tracking from the valid acknowledgement pair so
                // the first step predicted after a kickoff or initial hard snap is
                // strictly greater than what the server has already processed.
                this.lastRecordedSeq = this.lastAcknowledgedSeq;
                this.lastRecordedStepIndexInSeq = isPlaying
                    ? this.lastAcknowledgedTicks
                    : 0;
            }

            this.initialized = true;
            return;
        }

        const hasValidAckTicks = validAckTicks !== null;

        // Advance the two-dimensional acknowledgement pair (seq, ticks) monotonically.
        if (validAck! > this.lastAcknowledgedSeq) {
            this.lastAcknowledgedSeq = validAck!;
            this.lastAcknowledgedTicks = validAckTicks ?? 0;
        } else if (
            validAck === this.lastAcknowledgedSeq &&
            validAckTicks !== null &&
            validAckTicks > this.lastAcknowledgedTicks
        ) {
            this.lastAcknowledgedTicks = validAckTicks;
        }
        this.lastProcessedInputSeq = this.lastAcknowledgedSeq;
        this.lastProcessedInputTicks = hasValidAckTicks
            ? this.lastAcknowledgedTicks
            : undefined;

        // Capture the clamped visual position actually shown by the renderer
        // BEFORE mutating simulation state so phantom behind-the-wall offsets
        // never carry across reconciliations.
        const prevRender = clampRenderedPlayerPosition(
            this.player.physicsPosition.x,
            this.player.physicsPosition.y,
            this.player.physicsPosition.x + this.visualOffsetX,
            this.player.physicsPosition.y + this.visualOffsetY
        );

        const ackSeq = this.lastAcknowledgedSeq;
        const ackTicks = this.lastAcknowledgedTicks;

        // 1. Check whether history truncation left an unbridgeable gap before this ack.
        let hasTruncationGap = false;
        if (this.lastTruncatedSeq > 0) {
            const ackPassedTruncation = hasValidAckTicks
                ? isPairLessOrEqual(
                      this.lastTruncatedSeq,
                      this.lastTruncatedStepIndexInSeq,
                      ackSeq,
                      ackTicks
                  )
                : this.lastTruncatedSeq <= ackSeq;

            if (ackPassedTruncation) {
                this.lastTruncatedSeq = 0;
                this.lastTruncatedStepIndexInSeq = 0;
            } else {
                hasTruncationGap = true;
            }
        }

        // 2. If a truncation gap prevents exact replay from this authoritative state,
        //    use an explicit resynchronization policy: discard the unbridgeable history
        //    and smoothly (or hard) correct from authoritative state.
        if (hasTruncationGap) {
            this.truncationResyncCount += 1;
            this.inputHistory.length = 0;
            this.lastTruncatedSeq = 0;
            this.lastTruncatedStepIndexInSeq = 0;
            if (hasValidAckTicks) {
                this.lastRecordedSeq = ackSeq;
                this.lastRecordedStepIndexInSeq = ackTicks;
            }
        } else {
            // Prune only history entries actually acknowledged by the server.
            let firstUnackedIndex = 0;
            if (hasValidAckTicks) {
                while (
                    firstUnackedIndex < this.inputHistory.length &&
                    isPairLessOrEqual(
                        this.inputHistory[firstUnackedIndex].seq,
                        this.inputHistory[firstUnackedIndex].stepIndexInSeq,
                        ackSeq,
                        ackTicks
                    )
                ) {
                    firstUnackedIndex += 1;
                }
            } else {
                // Backward-compatible fallback when lastProcessedInputTicks is omitted.
                while (
                    firstUnackedIndex < this.inputHistory.length &&
                    this.inputHistory[firstUnackedIndex].seq <= ackSeq
                ) {
                    firstUnackedIndex += 1;
                }
            }

            if (firstUnackedIndex > 0) {
                this.inputHistory.splice(0, firstUnackedIndex);
            }
        }

        // 3. Browser-stall / server-ahead recovery: if the server has progressed
        //    farther within the current sequence than locally recorded, advance
        //    the local step index so the next predicted step is strictly > ackTicks.
        if (hasValidAckTicks) {
            if (ackSeq > this.lastRecordedSeq) {
                this.lastRecordedSeq = ackSeq;
                this.lastRecordedStepIndexInSeq = ackTicks;
            } else if (
                ackSeq === this.lastRecordedSeq &&
                ackTicks > this.lastRecordedStepIndexInSeq
            ) {
                this.lastRecordedStepIndexInSeq = ackTicks;
            }
        }

        // 4. Reset simulation state to authoritative server state (preserving accumulatorSec).
        this.player.physicsPosition = new Vector2(authPlayer.x, authPlayer.y);
        this.player.velocity = new Vector2(authPlayer.vx, authPlayer.vy);
        this.player.acceleration = new Vector2();

        // 5. Replay from the oldest unacknowledged fixed 1/60s step [0..maxReplaySteps).
        const replayCount = Math.min(
            this.inputHistory.length,
            this.maxReplaySteps
        );
        for (let i = 0; i < replayCount; i++) {
            this.stepSimulation(this.inputHistory[i].input);
        }

        // 6. Compute smooth visual correction offset from the clamped prior render position.
        const newOffsetX = prevRender.x - this.player.physicsPosition.x;
        const newOffsetY = prevRender.y - this.player.physicsPosition.y;
        const offsetDistSq = newOffsetX * newOffsetX + newOffsetY * newOffsetY;
        const offsetDist = Math.sqrt(offsetDistSq);

        this.reconciliationCount += 1;
        this.visualOffsetMagnitudeStats.record(offsetDist);
        const clockMs =
            typeof nowMs === "number" && Number.isFinite(nowMs)
                ? nowMs
                : typeof snapshot.serverTimeMs === "number" &&
                    Number.isFinite(snapshot.serverTimeMs)
                  ? snapshot.serverTimeMs
                  : null;
        if (clockMs !== null) {
            this.lastReconClockMs = clockMs;
            if (this.reconWindowStartMs === null) {
                this.reconWindowStartMs = clockMs;
                this.reconWindowCount = 1;
            } else {
                this.reconWindowCount += 1;
                const windowElapsedMs = clockMs - this.reconWindowStartMs;
                if (windowElapsedMs >= 1_000) {
                    this.lastReconciliationsPerSecond =
                        (this.reconWindowCount * 1000) / windowElapsedMs;
                    this.reconWindowStartMs = clockMs;
                    this.reconWindowCount = 0;
                }
            }
        }

        if (offsetDistSq > this.maxVisualOffsetSq) {
            this.hardSnapCount += 1;
            this.largeOffsetSnapCount += 1;
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
        } else if (offsetDistSq <= this.visualOffsetEpsilonSq) {
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
        } else {
            this.visualOffsetX = newOffsetX;
            this.visualOffsetY = newOffsetY;
        }
    }

    /**
     * Advances local player movement prediction using a fixed 1/60s accumulator,
     * records each executed fixed step into the bounded input history tagged
     * with `(activeInputSeq, stepIndexInSeq)`, and decays the visual correction
     * offset smoothly.
     *
     * Returns the number of fixed simulation steps executed.
     */
    public update(
        dtSec: number,
        input: PlayerInput,
        activeInputSeq = 0,
        nowMs = 0
    ): number {
        if (!Number.isFinite(dtSec) || dtSec <= 0) {
            return 0;
        }

        this.decayVisualOffset(dtSec);

        if (!this.initialized || this.lastPhase !== GameState.PLAYING) {
            return 0;
        }

        // Prediction covers movement only; kicks and ball physics remain server-authoritative.
        const movementInput: Readonly<PlayerInput> = {
            up: input.up === true,
            down: input.down === true,
            left: input.left === true,
            right: input.right === true,
            kick: false,
        };

        this.accumulatorSec += dtSec;

        let stepsExecuted = 0;
        while (
            this.accumulatorSec >= this.fixedDt &&
            stepsExecuted < this.maxStepsPerUpdate
        ) {
            this.accumulatorSec -= this.fixedDt;
            this.stepSimulation(movementInput);
            if (
                typeof activeInputSeq === "number" &&
                Number.isSafeInteger(activeInputSeq) &&
                activeInputSeq > 0
            ) {
                this.recordStep(activeInputSeq, movementInput, nowMs);
            }
            stepsExecuted += 1;
        }

        // Bounded catch-up policy: discard excess accumulated time after hitting
        // maxStepsPerUpdate so browser stalls never trigger unbounded step bursts.
        if (this.accumulatorSec >= this.fixedDt) {
            this.accumulatorSec = 0;
        }

        if (nowMs > 0) {
            this.pruneStaleHistory(nowMs);
        }

        return stepsExecuted;
    }

    /**
     * Produces a display snapshot combining interpolated remote players and ball
     * with the local player's predicted + visually corrected position.
     *
     * - Does NOT mutate `interpolatedSnapshot`.
     * - If the local player is temporarily absent from `interpolatedSnapshot`,
     *   the predicted local player is still included so it remains visible.
     */
    public composeSnapshot(
        interpolatedSnapshot: SimulationSnapshot | null
    ): SimulationSnapshot | null {
        if (!interpolatedSnapshot) {
            return null;
        }

        if (!this.initialized || !this.playerId) {
            return interpolatedSnapshot;
        }

        const rendered = clampRenderedPlayerPosition(
            this.player.physicsPosition.x,
            this.player.physicsPosition.y,
            this.player.physicsPosition.x + this.visualOffsetX,
            this.player.physicsPosition.y + this.visualOffsetY
        );

        let foundLocal = false;
        let outIndex = 0;

        for (let i = 0; i < interpolatedSnapshot.players.length; i++) {
            const p = interpolatedSnapshot.players[i];
            const out = this.acquireOutputPlayer(outIndex++);

            if (p.id === this.playerId) {
                foundLocal = true;
                out.id = this.playerId;
                out.team = this.team;
                out.x = rendered.x;
                out.y = rendered.y;
                out.vx = this.player.velocity.x;
                out.vy = this.player.velocity.y;
                out.lastProcessedInputSeq =
                    this.lastProcessedInputSeq ?? p.lastProcessedInputSeq;
                out.lastProcessedInputTicks =
                    this.lastProcessedInputTicks ?? p.lastProcessedInputTicks;
            } else {
                out.id = p.id;
                out.team = p.team;
                out.x = p.x;
                out.y = p.y;
                out.vx = p.vx;
                out.vy = p.vy;
                out.lastProcessedInputSeq = p.lastProcessedInputSeq;
                out.lastProcessedInputTicks = p.lastProcessedInputTicks;
            }
            this.outputPlayers[outIndex - 1] = out;
        }

        if (!foundLocal) {
            const out = this.acquireOutputPlayer(outIndex++);
            out.id = this.playerId;
            out.team = this.team;
            out.x = rendered.x;
            out.y = rendered.y;
            out.vx = this.player.velocity.x;
            out.vy = this.player.velocity.y;
            out.lastProcessedInputSeq = this.lastProcessedInputSeq;
            out.lastProcessedInputTicks = this.lastProcessedInputTicks;
            this.outputPlayers[outIndex - 1] = out;
        }

        this.outputPlayers.length = outIndex;

        this.outputSnapshot.ball.x = interpolatedSnapshot.ball.x;
        this.outputSnapshot.ball.y = interpolatedSnapshot.ball.y;
        this.outputSnapshot.ball.vx = interpolatedSnapshot.ball.vx;
        this.outputSnapshot.ball.vy = interpolatedSnapshot.ball.vy;

        this.outputSnapshot.score.left = interpolatedSnapshot.score.left;
        this.outputSnapshot.score.right = interpolatedSnapshot.score.right;

        this.outputSnapshot.timer = interpolatedSnapshot.timer;
        this.outputSnapshot.durationSeconds =
            interpolatedSnapshot.durationSeconds;
        this.outputSnapshot.remainingSeconds =
            interpolatedSnapshot.remainingSeconds;
        this.outputSnapshot.goalLimit = interpolatedSnapshot.goalLimit;
        this.outputSnapshot.tick = interpolatedSnapshot.tick;
        this.outputSnapshot.serverTimeMs = interpolatedSnapshot.serverTimeMs;
        this.outputSnapshot.phase = interpolatedSnapshot.phase;

        return this.outputSnapshot;
    }

    private stepSimulation(input: Readonly<PlayerInput>): void {
        this.player.update(this.fixedDt, input);
        CollisionSystem.resolveBodyBoundaryCollision(
            this.player,
            this.field.boundary,
            Game.PLAYER_WALL_RESTITUTION
        );
    }

    private recordStep(
        seq: number,
        input: Readonly<PlayerInput>,
        timestampMs: number
    ): void {
        if (seq !== this.lastRecordedSeq) {
            this.lastRecordedSeq = seq;
            this.lastRecordedStepIndexInSeq = 1;
        } else {
            this.lastRecordedStepIndexInSeq += 1;
        }

        this.inputHistory.push({
            seq,
            stepIndexInSeq: this.lastRecordedStepIndexInSeq,
            input,
            timestampMs,
        });

        if (this.inputHistory.length > this.maxHistoryEntries) {
            const overflow = this.inputHistory.length - this.maxHistoryEntries;
            const lastDropped = this.inputHistory[overflow - 1];
            this.historyTruncationCount += overflow;
            this.markTruncated(lastDropped.seq, lastDropped.stepIndexInSeq);
            this.inputHistory.splice(0, overflow);
        }
    }

    private pruneStaleHistory(nowMs: number): void {
        if (this.maxHistoryAgeMs <= 0 || this.inputHistory.length === 0) {
            return;
        }
        const cutoff = nowMs - this.maxHistoryAgeMs;
        let expiredCount = 0;
        while (
            expiredCount < this.inputHistory.length &&
            this.inputHistory[expiredCount].timestampMs > 0 &&
            this.inputHistory[expiredCount].timestampMs < cutoff
        ) {
            expiredCount += 1;
        }
        if (expiredCount > 0) {
            const lastDropped = this.inputHistory[expiredCount - 1];
            this.historyTruncationCount += expiredCount;
            this.markTruncated(lastDropped.seq, lastDropped.stepIndexInSeq);
            this.inputHistory.splice(0, expiredCount);
        }
    }

    private markTruncated(seq: number, stepIndexInSeq: number): void {
        if (
            this.lastTruncatedSeq === 0 ||
            !isPairLessOrEqual(
                seq,
                stepIndexInSeq,
                this.lastTruncatedSeq,
                this.lastTruncatedStepIndexInSeq
            )
        ) {
            this.lastTruncatedSeq = seq;
            this.lastTruncatedStepIndexInSeq = stepIndexInSeq;
        }
    }

    private decayVisualOffset(dtSec: number): void {
        if (this.visualOffsetX === 0 && this.visualOffsetY === 0) {
            return;
        }

        const clampedDt = Math.min(dtSec, 0.1);
        const factor = Math.exp(-this.visualCorrectionDecayRate * clampedDt);
        this.visualOffsetX *= factor;
        this.visualOffsetY *= factor;

        if (
            this.visualOffsetX * this.visualOffsetX +
                this.visualOffsetY * this.visualOffsetY <=
            this.visualOffsetEpsilonSq
        ) {
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
        }
    }

    private acquireOutputPlayer(
        index: number
    ): SimulationSnapshot["players"][number] {
        let slot = this.playerPool[index];
        if (!slot) {
            slot = {
                id: "",
                team: "RED",
                x: 0,
                y: 0,
                vx: 0,
                vy: 0,
            };
            this.playerPool[index] = slot;
        }
        return slot;
    }
}
