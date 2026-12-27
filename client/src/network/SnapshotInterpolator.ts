import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";

export interface SnapshotInterpolatorOptions {
    /** How far behind the estimated server timeline to render, in milliseconds. Default: 75 ms (2.25x 30 Hz interval). */
    interpolationDelayMs?: number;
    /** Maximum forward extrapolation when no future snapshot is available, in milliseconds. Default: 100 ms. */
    maxExtrapolationMs?: number;
    /** Maximum number of buffered snapshots retained. Default: 32. */
    bufferCapacity?: number;
    /** Distance in world units above which a position jump snaps instead of interpolating. Default: 150. */
    teleportThreshold?: number;
    /** Max upward clock-gap drift per snapshot in ms (conservative min-filter). Default: 0.15 ms (~4.5 ms/s at 30 Hz). */
    clockGapDriftMs?: number;
    /** Expected server simulation tick rate for fallback timestamp synthesis. Default: 60 Hz. */
    serverTickRate?: number;
}

export interface SnapshotInterpolatorMetrics {
    bufferedCount: number;
    lastAcceptedTick: number;
    interpolationDelayMs: number;
    maxExtrapolationMs: number;
    /**
     * Match-cumulative count of sampled frames rendered in GameState.PLAYING
     * (reset on reset()). Excludes non-PLAYING phases (COUNTDOWN, GOAL_SCORED,
     * RESETTING, FINISHED) where extrapolation is disabled, keeping the
     * denominator consistent with extrapolationFrames and freezeFrames.
     */
    totalSampleFrames: number;
    /** Match-cumulative count of PLAYING frames that required forward extrapolation. */
    extrapolationFrames: number;
    /** Match-cumulative count of PLAYING frames frozen past maxExtrapolationMs. */
    freezeFrames: number;
    /** Match-cumulative PLAYING-phase extrapolation ratio: extrapolationFrames / totalSampleFrames. */
    extrapolationRatio: number;
}

interface BufferedSnapshot {
    readonly snapshot: SimulationSnapshot;
    readonly tick: number;
    readonly serverTimeMs: number;
    readonly receivedAtMs: number;
}

/**
 * 75 ms = 2.25 x 33.33 ms (nominal 30 Hz snapshot interval).
 *
 * Delay budget & limitations:
 * - Theoretical single-packet positive-jitter headroom is 41.67 ms (75 - 33.33 ms),
 *   assuming steady 33.33 ms server emission and an accurate `clockGap`.
 * - Server event-loop/scheduling stalls consume part of this headroom directly
 *   (e.g., a 25 ms server stall leaves ~16.67 ms for network jitter).
 * - A single dropped/delayed 30 Hz snapshot spans 66.67 ms, leaving ~8.33 ms of
 *   margin before bounded extrapolation engages.
 * - Under a sustained upward RTT step exceeding the remaining headroom, `clockGap`
 *   adapts upward at `clockGapDriftMs` per snapshot (~4.5 ms/s at 30 Hz), so brief
 *   bounded extrapolation occurs until `clockGap` catches up.
 */
const DEFAULT_INTERPOLATION_DELAY_MS = 75;
const DEFAULT_MAX_EXTRAPOLATION_MS = 100;
const DEFAULT_BUFFER_CAPACITY = 32;
const DEFAULT_TELEPORT_THRESHOLD = 150;
const DEFAULT_CLOCK_GAP_DRIFT_MS = 0.15;
const DEFAULT_SERVER_TICK_RATE = 60;

const MIN_X = Field.WORLD_MARGIN_X - Field.GOAL_DEPTH;
const MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + Field.GOAL_DEPTH;
const PITCH_MIN_X = Field.WORLD_MARGIN_X;
const PITCH_MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
const PITCH_MIN_Y = Field.WORLD_MARGIN_Y;
const PITCH_MAX_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT;
const GOAL_TOP_Y =
    Field.WORLD_MARGIN_Y + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
const GOAL_BOTTOM_Y = GOAL_TOP_Y + Field.GOAL_WIDTH;

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

function clampEntityPosition(
    originX: number,
    originY: number,
    nextX: number,
    nextY: number,
    radius: number
): { x: number; y: number } {
    const pitchLeft = PITCH_MIN_X + radius;
    const pitchRight = PITCH_MAX_X - radius;
    const pitchTop = PITCH_MIN_Y + radius;
    const pitchBottom = PITCH_MAX_Y - radius;
    const goalLeftBack = MIN_X + radius;
    const goalRightBack = MAX_X - radius;
    const goalTop = GOAL_TOP_Y + radius;
    const goalBottom = GOAL_BOTTOM_Y - radius;

    const startedInGoalPocket =
        originX < pitchLeft || originX > pitchRight;
    const startedInGoalMouthY =
        originY >= goalTop && originY <= goalBottom;

    if (startedInGoalPocket) {
        const clampedX = clamp(nextX, goalLeftBack, goalRightBack);
        const stillInGoalPocket =
            clampedX < pitchLeft || clampedX > pitchRight;
        const clampedY = stillInGoalPocket
            ? clamp(nextY, goalTop, goalBottom)
            : clamp(nextY, pitchTop, pitchBottom);
        return { x: clampedX, y: clampedY };
    }

    const enteringGoalPocket = nextX < pitchLeft || nextX > pitchRight;
    if (enteringGoalPocket && startedInGoalMouthY) {
        return {
            x: clamp(nextX, goalLeftBack, goalRightBack),
            y: clamp(nextY, goalTop, goalBottom),
        };
    }

    return Field.clampToRoundedCorner(
        clamp(nextX, pitchLeft, pitchRight),
        clamp(nextY, pitchTop, pitchBottom),
        radius
    );
}

/**
 * Buffers authoritative server snapshots in tick order and produces smoothly
 * interpolated display snapshots rendered behind the estimated server timeline.
 *
 * Design notes:
 * - Pure, renderer-agnostic, and allocation-light (reuses output buffers).
 * - Never mutates incoming snapshots.
 * - Uses `tick` as the primary ordering key, rejecting duplicates and out-of-order packets.
 * - Tracks server-vs-client clock offset via a conservative min-filter (`clockGap`),
 *   cancelling unrelated `performance.now()` epochs without jumping on jittery packets.
 * - Enforces a strictly monotonic render timeline so delayed packets never pull rendering backwards.
 * - Snaps cleanly across phase transitions and teleports; caps extrapolation at `maxExtrapolationMs`.
 */
export class SnapshotInterpolator {
    private readonly interpolationDelayMs: number;
    private readonly maxExtrapolationMs: number;
    private readonly bufferCapacity: number;
    private readonly teleportThresholdSq: number;
    private readonly clockGapDriftMs: number;
    private readonly fallbackTickDurationMs: number;

    private readonly buffer: BufferedSnapshot[] = [];
    private lastAcceptedTick = -1;
    private clockGap = Infinity;
    private lastRenderTimeMs: number | null = null;
    private totalSampleFrames = 0;
    private extrapolationFrames = 0;
    private freezeFrames = 0;

    // Pre-allocated scratch / output structures to avoid per-frame GC allocations.
    private readonly playerLookupA = new Map<
        string,
        SimulationSnapshot["players"][number]
    >();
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

    constructor(options: SnapshotInterpolatorOptions = {}) {
        this.interpolationDelayMs = Math.max(
            0,
            options.interpolationDelayMs ?? DEFAULT_INTERPOLATION_DELAY_MS
        );
        this.maxExtrapolationMs = Math.max(
            0,
            options.maxExtrapolationMs ?? DEFAULT_MAX_EXTRAPOLATION_MS
        );
        this.bufferCapacity = Math.max(
            2,
            Math.floor(options.bufferCapacity ?? DEFAULT_BUFFER_CAPACITY)
        );
        const teleportThreshold =
            options.teleportThreshold ?? DEFAULT_TELEPORT_THRESHOLD;
        this.teleportThresholdSq = teleportThreshold * teleportThreshold;
        this.clockGapDriftMs = Math.max(
            0,
            options.clockGapDriftMs ?? DEFAULT_CLOCK_GAP_DRIFT_MS
        );
        const tickRate = options.serverTickRate ?? DEFAULT_SERVER_TICK_RATE;
        this.fallbackTickDurationMs = 1000 / tickRate;
    }

    public getBufferedCount(): number {
        return this.buffer.length;
    }

    public getLastAcceptedTick(): number {
        return this.lastAcceptedTick;
    }

    public getLastRenderTimeMs(): number | null {
        return this.lastRenderTimeMs;
    }

    public getMetrics(): SnapshotInterpolatorMetrics {
        return {
            bufferedCount: this.buffer.length,
            lastAcceptedTick: this.lastAcceptedTick,
            interpolationDelayMs: this.interpolationDelayMs,
            maxExtrapolationMs: this.maxExtrapolationMs,
            totalSampleFrames: this.totalSampleFrames,
            extrapolationFrames: this.extrapolationFrames,
            freezeFrames: this.freezeFrames,
            extrapolationRatio:
                this.totalSampleFrames > 0
                    ? this.extrapolationFrames / this.totalSampleFrames
                    : 0,
        };
    }

    public reset(): void {
        this.buffer.length = 0;
        this.lastAcceptedTick = -1;
        this.clockGap = Infinity;
        this.lastRenderTimeMs = null;
        this.totalSampleFrames = 0;
        this.extrapolationFrames = 0;
        this.freezeFrames = 0;
        this.playerLookupA.clear();
        this.outputPlayers.length = 0;
    }

    /**
     * Inserts a new authoritative snapshot into the bounded buffer.
     * Rejects duplicate or out-of-order ticks without mutating `snapshot`.
     * Returns `true` if accepted, `false` if rejected.
     */
    public push(
        snapshot: SimulationSnapshot,
        localReceiveTimeMs: number
    ): boolean {
        const tick = snapshot.tick;
        if (typeof tick !== "number" || !Number.isFinite(tick) || tick < 0) {
            return false;
        }

        if (this.lastAcceptedTick >= 0 && tick <= this.lastAcceptedTick) {
            return false;
        }

        const prev =
            this.buffer.length > 0
                ? this.buffer[this.buffer.length - 1]
                : null;

        let serverTimeMs: number;
        if (
            typeof snapshot.serverTimeMs === "number" &&
            Number.isFinite(snapshot.serverTimeMs)
        ) {
            serverTimeMs = snapshot.serverTimeMs;
        } else if (prev !== null) {
            serverTimeMs =
                prev.serverTimeMs +
                (tick - prev.tick) * this.fallbackTickDurationMs;
        } else {
            serverTimeMs = localReceiveTimeMs;
        }

        // Enforce monotonic server timestamps even if two snapshots share the same ms.
        if (prev !== null && serverTimeMs < prev.serverTimeMs) {
            serverTimeMs = prev.serverTimeMs;
        }

        // Conservative min-filter for clock offset: locks onto minimum one-way latency
        // and drifts upward very slowly so delayed/jittery packets never yank renderTime.
        const sampleGap = localReceiveTimeMs - serverTimeMs;
        if (this.clockGap === Infinity) {
            this.clockGap = sampleGap;
        } else {
            this.clockGap = Math.min(
                sampleGap,
                this.clockGap + this.clockGapDriftMs
            );
        }

        this.buffer.push({
            snapshot,
            tick,
            serverTimeMs,
            receivedAtMs: localReceiveTimeMs,
        });
        this.lastAcceptedTick = tick;

        while (this.buffer.length > this.bufferCapacity) {
            this.buffer.shift();
        }

        return true;
    }

    /**
     * Evaluates the interpolated (or boundedly extrapolated) world state for
     * `localNowMs` on the client's monotonic clock.
     *
     * Returns a reusable `SimulationSnapshot` view, or `null` if no snapshots
     * have been received yet.
     */
    public sample(localNowMs: number): SimulationSnapshot | null {
        const count = this.buffer.length;
        if (count === 0) {
            return null;
        }

        const estimatedServerTimeMs = localNowMs - this.clockGap;
        const targetRenderTimeMs =
            estimatedServerTimeMs - this.interpolationDelayMs;

        // Enforce strictly non-decreasing renderTime so delayed packets or clock-gap
        // adjustments never move the rendered game backwards.
        const renderTimeMs =
            this.lastRenderTimeMs === null
                ? targetRenderTimeMs
                : Math.max(this.lastRenderTimeMs, targetRenderTimeMs);
        this.lastRenderTimeMs = renderTimeMs;

        // Evict stale snapshots older than the left bracket of `renderTimeMs`,
        // always retaining at least 2 entries when available so bracketing works.
        while (
            this.buffer.length > 2 &&
            this.buffer[1].serverTimeMs <= renderTimeMs
        ) {
            this.buffer.shift();
        }

        const first = this.buffer[0];
        const last = this.buffer[this.buffer.length - 1];

        let result: SimulationSnapshot;

        // Case 1: Render time is at or before our oldest buffered snapshot.
        if (renderTimeMs <= first.serverTimeMs || this.buffer.length === 1) {
            if (renderTimeMs <= first.serverTimeMs) {
                result = this.writeExactSnapshot(
                    first.snapshot,
                    first.serverTimeMs
                );
            } else {
                result = this.writeExtrapolatedSnapshot(last, renderTimeMs);
            }
        } else if (renderTimeMs >= last.serverTimeMs) {
            // Case 2: Render time is beyond our newest snapshot -> bounded extrapolation / freeze.
            result = this.writeExtrapolatedSnapshot(last, renderTimeMs);
        } else {
            // Case 3: Find bracketing pair [A, B] where A.serverTimeMs <= renderTimeMs <= B.serverTimeMs.
            let indexA = 0;
            for (let i = 0; i < this.buffer.length - 1; i++) {
                if (this.buffer[i + 1].serverTimeMs >= renderTimeMs) {
                    indexA = i;
                    break;
                }
            }

            const entryA = this.buffer[indexA];
            const entryB = this.buffer[indexA + 1];

            result = this.writeInterpolatedSnapshot(
                entryA,
                entryB,
                renderTimeMs
            );
        }

        // Count only PLAYING-phase frames so totalSampleFrames uses the exact
        // same phase eligibility rule as extrapolationFrames and freezeFrames.
        if (result.phase === GameState.PLAYING) {
            this.totalSampleFrames += 1;
        }

        return result;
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

    private writeExactSnapshot(
        source: SimulationSnapshot,
        serverTimeMs: number
    ): SimulationSnapshot {
        this.outputPlayers.length = source.players.length;
        for (let i = 0; i < source.players.length; i++) {
            const p = source.players[i];
            const out = this.acquireOutputPlayer(i);
            out.id = p.id;
            out.team = p.team;
            out.x = p.x;
            out.y = p.y;
            out.vx = p.vx;
            out.vy = p.vy;
            out.lastProcessedInputSeq = p.lastProcessedInputSeq;
            out.lastProcessedInputTicks = p.lastProcessedInputTicks;
            this.outputPlayers[i] = out;
        }

        this.outputSnapshot.ball.x = source.ball.x;
        this.outputSnapshot.ball.y = source.ball.y;
        this.outputSnapshot.ball.vx = source.ball.vx;
        this.outputSnapshot.ball.vy = source.ball.vy;

        this.outputSnapshot.score.left = source.score.left;
        this.outputSnapshot.score.right = source.score.right;

        this.outputSnapshot.timer = source.timer;
        this.outputSnapshot.durationSeconds = source.durationSeconds;
        this.outputSnapshot.remainingSeconds = source.remainingSeconds;
        this.outputSnapshot.goalLimit = source.goalLimit;
        this.outputSnapshot.tick = source.tick;
        this.outputSnapshot.serverTimeMs = serverTimeMs;
        this.outputSnapshot.phase = source.phase;

        return this.outputSnapshot;
    }

    private writeInterpolatedSnapshot(
        entryA: BufferedSnapshot,
        entryB: BufferedSnapshot,
        renderTimeMs: number
    ): SimulationSnapshot {
        const snapA = entryA.snapshot;
        const snapB = entryB.snapshot;

        // Never interpolate across incompatible match phases (e.g. PLAYING -> GOAL_SCORED,
        // GOAL_SCORED -> RESETTING, RESETTING -> PLAYING, PLAYING -> FINISHED).
        if (snapA.phase !== snapB.phase) {
            return renderTimeMs >= entryB.serverTimeMs
                ? this.writeExactSnapshot(snapB, entryB.serverTimeMs)
                : this.writeExactSnapshot(snapA, renderTimeMs);
        }

        const spanMs = entryB.serverTimeMs - entryA.serverTimeMs;
        const t =
            spanMs > 0
                ? clamp((renderTimeMs - entryA.serverTimeMs) / spanMs, 0, 1)
                : 1;

        // Index players in A without allocating a new Map.
        this.playerLookupA.clear();
        for (let i = 0; i < snapA.players.length; i++) {
            const pA = snapA.players[i];
            this.playerLookupA.set(pA.id, pA);
        }

        // Players present in B define active membership (handles joins & leaves cleanly).
        this.outputPlayers.length = snapB.players.length;
        for (let i = 0; i < snapB.players.length; i++) {
            const pB = snapB.players[i];
            const pA = this.playerLookupA.get(pB.id);
            const out = this.acquireOutputPlayer(i);

            out.id = pB.id;
            out.team = pB.team;
            const ackSource = t >= 1 || !pA ? pB : pA;
            out.lastProcessedInputSeq = ackSource.lastProcessedInputSeq;
            out.lastProcessedInputTicks = ackSource.lastProcessedInputTicks;

            if (pA && pA.team === pB.team) {
                const dx = pB.x - pA.x;
                const dy = pB.y - pA.y;
                if (dx * dx + dy * dy <= this.teleportThresholdSq) {
                    out.x = pA.x + dx * t;
                    out.y = pA.y + dy * t;
                    out.vx = pA.vx + (pB.vx - pA.vx) * t;
                    out.vy = pA.vy + (pB.vy - pA.vy) * t;
                } else {
                    // Teleport discontinuity: snap cleanly to B.
                    out.x = pB.x;
                    out.y = pB.y;
                    out.vx = pB.vx;
                    out.vy = pB.vy;
                }
            } else {
                // Newly joined player (or team swap): snap to B without interpolating from origin.
                out.x = pB.x;
                out.y = pB.y;
                out.vx = pB.vx;
                out.vy = pB.vy;
            }

            this.outputPlayers[i] = out;
        }

        // Interpolate ball unless it teleported (e.g. kickoff reset).
        const ballDx = snapB.ball.x - snapA.ball.x;
        const ballDy = snapB.ball.y - snapA.ball.y;
        if (ballDx * ballDx + ballDy * ballDy <= this.teleportThresholdSq) {
            this.outputSnapshot.ball.x = snapA.ball.x + ballDx * t;
            this.outputSnapshot.ball.y = snapA.ball.y + ballDy * t;
            this.outputSnapshot.ball.vx =
                snapA.ball.vx + (snapB.ball.vx - snapA.ball.vx) * t;
            this.outputSnapshot.ball.vy =
                snapA.ball.vy + (snapB.ball.vy - snapA.ball.vy) * t;
        } else {
            this.outputSnapshot.ball.x = snapB.ball.x;
            this.outputSnapshot.ball.y = snapB.ball.y;
            this.outputSnapshot.ball.vx = snapB.ball.vx;
            this.outputSnapshot.ball.vy = snapB.ball.vy;
        }

        // Discrete state (never interpolated).
        const discreteSource = t >= 1 ? snapB : snapA;
        this.outputSnapshot.score.left = discreteSource.score.left;
        this.outputSnapshot.score.right = discreteSource.score.right;
        this.outputSnapshot.phase = discreteSource.phase;
        this.outputSnapshot.durationSeconds = discreteSource.durationSeconds;
        this.outputSnapshot.goalLimit = discreteSource.goalLimit;
        this.outputSnapshot.tick = discreteSource.tick;

        // Smooth continuous match clock.
        this.outputSnapshot.timer =
            snapA.timer + (snapB.timer - snapA.timer) * t;
        this.outputSnapshot.remainingSeconds =
            snapA.remainingSeconds +
            (snapB.remainingSeconds - snapA.remainingSeconds) * t;
        this.outputSnapshot.serverTimeMs = renderTimeMs;

        return this.outputSnapshot;
    }

    private writeExtrapolatedSnapshot(
        latest: BufferedSnapshot,
        renderTimeMs: number
    ): SimulationSnapshot {
        const source = latest.snapshot;
        const overshootMs = Math.max(0, renderTimeMs - latest.serverTimeMs);

        // Only extrapolate during active PLAYING; pause/reset/finished phases stay exact.
        if (source.phase !== GameState.PLAYING || overshootMs === 0) {
            return this.writeExactSnapshot(source, renderTimeMs);
        }

        const isFrozen = overshootMs > this.maxExtrapolationMs;
        this.extrapolationFrames += 1;
        if (isFrozen) {
            this.freezeFrames += 1;
        }
        const extrapSec =
            Math.min(overshootMs, this.maxExtrapolationMs) / 1000;

        this.outputPlayers.length = source.players.length;
        for (let i = 0; i < source.players.length; i++) {
            const p = source.players[i];
            const out = this.acquireOutputPlayer(i);
            const clamped = clampEntityPosition(
                p.x,
                p.y,
                p.x + p.vx * extrapSec,
                p.y + p.vy * extrapSec,
                Player.PLAYER_RADIUS
            );
            out.id = p.id;
            out.team = p.team;
            out.x = clamped.x;
            out.y = clamped.y;
            out.vx = isFrozen ? 0 : p.vx;
            out.vy = isFrozen ? 0 : p.vy;
            out.lastProcessedInputSeq = p.lastProcessedInputSeq;
            out.lastProcessedInputTicks = p.lastProcessedInputTicks;
            this.outputPlayers[i] = out;
        }

        const clampedBall = clampEntityPosition(
            source.ball.x,
            source.ball.y,
            source.ball.x + source.ball.vx * extrapSec,
            source.ball.y + source.ball.vy * extrapSec,
            Ball.BALL_RADIUS
        );
        this.outputSnapshot.ball.x = clampedBall.x;
        this.outputSnapshot.ball.y = clampedBall.y;
        this.outputSnapshot.ball.vx = isFrozen ? 0 : source.ball.vx;
        this.outputSnapshot.ball.vy = isFrozen ? 0 : source.ball.vy;

        this.outputSnapshot.score.left = source.score.left;
        this.outputSnapshot.score.right = source.score.right;
        this.outputSnapshot.timer = source.timer + extrapSec;
        this.outputSnapshot.durationSeconds = source.durationSeconds;
        this.outputSnapshot.remainingSeconds = Math.max(
            0,
            source.remainingSeconds - extrapSec
        );
        this.outputSnapshot.goalLimit = source.goalLimit;
        this.outputSnapshot.tick = source.tick;
        this.outputSnapshot.serverTimeMs = renderTimeMs;
        this.outputSnapshot.phase = source.phase;

        return this.outputSnapshot;
    }
}
