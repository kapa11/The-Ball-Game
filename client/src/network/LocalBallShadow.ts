import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";

export interface LocalBallShadowOptions {
    /** Fixed simulation step in seconds. Defaults to 1/60 (matching server). */
    fixedDt?: number;
    /** Maximum fixed steps executed per render frame. Default: 5. */
    maxStepsPerUpdate?: number;
    /** Maximum forward prediction past the latest authoritative snapshot before freezing, in ms. Default: 100 ms. */
    maxPredictionMs?: number;
    /** Exponential decay rate (1/s) for smooth visual correction offset. Default: 18 (~95% in ~165 ms). */
    visualCorrectionDecayRate?: number;
    /** Maximum visual offset distance in world units before snapping immediately. Default: 120. */
    maxVisualOffset?: number;
    /** Offset distance below which visual correction snaps cleanly to 0. Default: 0.25. */
    visualOffsetEpsilon?: number;
    /** Maximum visual-only contact de-penetration distance in world units. Default: 25 (player + ball radii). */
    maxContactPush?: number;
    /** Distance (world units) at or below which rendered ball uses 100% LocalBallShadow. Default: 100. */
    blendInnerRadius?: number;
    /** Distance (world units) at or above which rendered ball uses 100% interpolated snapshot. Default: 220. */
    blendOuterRadius?: number;
    /** Maximum slew rate (alpha units / second) for proximity blend transitions. Default: 4.0 (250 ms full ramp). */
    blendMaxRatePerSec?: number;
}

export interface LocalBallShadowMetrics {
    active: boolean;
    lastSyncedTick: number;
    shadowBlendAlpha: number;
    visualOffsetMagnitude: PercentileSummary & { current: number };
    hardSnapCount: number;
    largeOffsetSnapCount: number;
    staleFreezeFrames: number;
    contactDePenetrationFrames: number;
}

export interface RenderedBallState {
    readonly x: number;
    readonly y: number;
    readonly vx: number;
    readonly vy: number;
}

const DEFAULT_FIXED_DT = 1 / 60;
const DEFAULT_MAX_STEPS_PER_UPDATE = 5;
const DEFAULT_MAX_PREDICTION_MS = 100;
const DEFAULT_VISUAL_CORRECTION_DECAY_RATE = 18;
const DEFAULT_MAX_VISUAL_OFFSET = 120;
const DEFAULT_VISUAL_OFFSET_EPSILON = 0.25;
const DEFAULT_MAX_CONTACT_PUSH = Player.PLAYER_RADIUS + Ball.BALL_RADIUS;
const DEFAULT_BLEND_INNER_RADIUS = 100;
const DEFAULT_BLEND_OUTER_RADIUS = 220;
const DEFAULT_BLEND_MAX_RATE_PER_SEC = 4.0;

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

/**
 * C¹-continuous Hermite smoothstep mapping `x` from `[edge0, edge1]` to `[0, 1]`.
 * Handles degenerate intervals (`edge1 <= edge0`) safely as a step at `edge0`.
 */
function smoothstep(edge0: number, edge1: number, x: number): number {
    if (edge1 <= edge0) {
        return x <= edge0 ? 0 : 1;
    }
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

/**
 * Clamps a rendered ball position against the arena and goal-pocket walls,
 * anchored from the shadow simulation position so visual smoothing, sub-step
 * preview, or contact de-penetration can never draw the ball outside the pitch
 * or goal nets.
 */
function clampRenderedBallPosition(
    simX: number,
    simY: number,
    renderX: number,
    renderY: number
): { x: number; y: number } {
    const r = Ball.BALL_RADIUS;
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
    const enteringGoalPocket = renderX < pitchLeft || renderX > pitchRight;
    if (enteringGoalPocket && simInGoalMouthY) {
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
 * Client-side visual ball shadow predictor (M8.6.5).
 *
 * Bridges the timeline gap between the locally predicted player and the
 * 75 ms-delayed interpolated ball without altering server authority:
 * - Starts from the freshest authoritative server ball snapshot (never from
 *   the delayed interpolated snapshot).
 * - Advances using snapshot-relative elapsed time (`nowMs - lastSnapshotRecvAtMs`)
 *   via fixed 1/60 s shared `Ball.update()` + `CollisionSystem.resolveBallBoundaryCollision()`
 *   steps plus non-mutating sub-step remainder rendering, capped at `maxPredictionMs`
 *   (100 ms) so advancement is consistent across 60 Hz, 60.5 Hz, 120 Hz, and
 *   variable refresh rates without mid-frame over-advance or remainder loss.
 * - Keeps authoritative correction (`visualOffset`) strictly separate from local
 *   contact de-penetration (`contactOffset`, bounded to `maxContactPush = 25`),
 *   preventing both high-RTT ratcheting and single-frame teleports during blends.
 * - Hard-snaps on goals, resets, phase changes, or large teleports, and respects
 *   visible non-PLAYING phase boundaries in `composeSnapshot()`.
 */
export class LocalBallShadow {
    private readonly fixedDt: number;
    private readonly fixedStepMs: number;
    private readonly maxStepsPerUpdate: number;
    private readonly maxPredictionMs: number;
    private readonly visualCorrectionDecayRate: number;
    private readonly maxVisualOffsetSq: number;
    private readonly visualOffsetEpsilonSq: number;
    private readonly maxContactPush: number;
    private readonly blendInnerRadius: number;
    private readonly blendOuterRadius: number;
    private readonly blendMaxRatePerSec: number;

    private readonly field = new Field();
    private readonly ball = new Ball();

    private initialized = false;
    private lastSyncedTick = -1;
    private lastPhase: GameState | null = null;
    private lastSnapshotRecvAtMs: number | null = null;
    private predictedAheadMs = 0;
    private isFrozen = false;

    // Proximity-blended ball timeline state (Approach D):
    // 0.0 => pure interpolatedSnapshot.ball (matches remote players on 75 ms timeline).
    // 1.0 => pure LocalBallShadow (matches predicted local player on current timeline).
    private shadowBlendAlpha = 0;
    private blendAlphaInitialized = false;

    // Strictly separated visual correction layers:
    // - visualOffset: authoritative correction residual (decays exponentially; up to maxVisualOffset).
    // - contactOffset: local player de-penetration only (strictly bounded to maxContactPush).
    private visualOffsetX = 0;
    private visualOffsetY = 0;
    private contactOffsetX = 0;
    private contactOffsetY = 0;

    // Sub-step previewed simulated state (equal to ball state when remainder is 0).
    private simPreviewX = 0;
    private simPreviewY = 0;
    private simPreviewVx = 0;
    private simPreviewVy = 0;

    // Last rendered coordinates split into base (without contact) + applied contact
    // so snapshot sync preserves exact continuity without leaking contactOffset into visualOffset.
    private lastBaseRenderedX = 0;
    private lastBaseRenderedY = 0;
    private lastAppliedContactX = 0;
    private lastAppliedContactY = 0;
    private lastRenderedX = 0;
    private lastRenderedY = 0;

    private readonly visualOffsetMagnitudeStats = new WindowedStats(120);
    private hardSnapCount = 0;
    private largeOffsetSnapCount = 0;
    private staleFreezeFrames = 0;
    private contactDePenetrationFrames = 0;

    // Pre-allocated non-mutating output snapshot view.
    private readonly outputSnapshot: SimulationSnapshot = {
        players: [],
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

    constructor(options: LocalBallShadowOptions = {}) {
        this.fixedDt =
            options.fixedDt !== undefined &&
            Number.isFinite(options.fixedDt) &&
            options.fixedDt > 0
                ? options.fixedDt
                : DEFAULT_FIXED_DT;
        this.fixedStepMs = this.fixedDt * 1000;
        this.maxStepsPerUpdate = Math.max(
            1,
            Math.floor(options.maxStepsPerUpdate ?? DEFAULT_MAX_STEPS_PER_UPDATE)
        );
        this.maxPredictionMs = Math.max(
            0,
            options.maxPredictionMs ?? DEFAULT_MAX_PREDICTION_MS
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
        this.maxContactPush = Math.max(
            0,
            options.maxContactPush ?? DEFAULT_MAX_CONTACT_PUSH
        );
        const rawInner =
            options.blendInnerRadius !== undefined &&
            Number.isFinite(options.blendInnerRadius) &&
            options.blendInnerRadius >= 0
                ? options.blendInnerRadius
                : DEFAULT_BLEND_INNER_RADIUS;
        const rawOuter =
            options.blendOuterRadius !== undefined &&
            Number.isFinite(options.blendOuterRadius) &&
            options.blendOuterRadius >= 0
                ? options.blendOuterRadius
                : DEFAULT_BLEND_OUTER_RADIUS;
        this.blendInnerRadius = rawInner;
        this.blendOuterRadius = Math.max(rawOuter, rawInner);
        this.blendMaxRatePerSec =
            options.blendMaxRatePerSec !== undefined &&
            Number.isFinite(options.blendMaxRatePerSec) &&
            options.blendMaxRatePerSec > 0
                ? options.blendMaxRatePerSec
                : DEFAULT_BLEND_MAX_RATE_PER_SEC;
    }

    public isActive(): boolean {
        return this.initialized;
    }

    public getLastSyncedTick(): number {
        return this.lastSyncedTick;
    }

    public getShadowBlendAlpha(): number {
        return this.shadowBlendAlpha;
    }

    /**
     * Re-initializes proximity blend tracking immediately after the human
     * switches control to another entity so shadowBlendAlpha aligns with the
     * newly controlled entity's distance to the ball without a 250 ms ramp lag.
     */
    public notifyLocalPlayerSwitched(): void {
        this.blendAlphaInitialized = false;
    }

    public getSimulatedState(): RenderedBallState | null {
        if (!this.initialized) {
            return null;
        }
        return {
            x: this.simPreviewX,
            y: this.simPreviewY,
            vx: this.simPreviewVx,
            vy: this.simPreviewVy,
        };
    }

    public getRenderedState(): RenderedBallState | null {
        if (!this.initialized) {
            return null;
        }
        return {
            x: this.lastRenderedX,
            y: this.lastRenderedY,
            vx: this.isFrozen ? 0 : this.simPreviewVx,
            vy: this.isFrozen ? 0 : this.simPreviewVy,
        };
    }

    public getVisualOffset(): { x: number; y: number } {
        return { x: this.visualOffsetX, y: this.visualOffsetY };
    }

    public getContactOffset(): { x: number; y: number } {
        return { x: this.contactOffsetX, y: this.contactOffsetY };
    }

    public getMetrics(): LocalBallShadowMetrics {
        return {
            active: this.initialized,
            lastSyncedTick: this.lastSyncedTick,
            shadowBlendAlpha: this.shadowBlendAlpha,
            visualOffsetMagnitude: {
                ...this.visualOffsetMagnitudeStats.getSummary(),
                current: Math.hypot(this.visualOffsetX, this.visualOffsetY),
            },
            hardSnapCount: this.hardSnapCount,
            largeOffsetSnapCount: this.largeOffsetSnapCount,
            staleFreezeFrames: this.staleFreezeFrames,
            contactDePenetrationFrames: this.contactDePenetrationFrames,
        };
    }

    public reset(): void {
        this.initialized = false;
        this.lastSyncedTick = -1;
        this.lastPhase = null;
        this.lastSnapshotRecvAtMs = null;
        this.predictedAheadMs = 0;
        this.isFrozen = false;
        this.shadowBlendAlpha = 0;
        this.blendAlphaInitialized = false;
        this.visualOffsetX = 0;
        this.visualOffsetY = 0;
        this.contactOffsetX = 0;
        this.contactOffsetY = 0;
        this.simPreviewX = 0;
        this.simPreviewY = 0;
        this.simPreviewVx = 0;
        this.simPreviewVy = 0;
        this.lastBaseRenderedX = 0;
        this.lastBaseRenderedY = 0;
        this.lastAppliedContactX = 0;
        this.lastAppliedContactY = 0;
        this.lastRenderedX = 0;
        this.lastRenderedY = 0;
        this.ball.physicsPosition = new Vector2();
        this.ball.velocity = new Vector2();
        this.visualOffsetMagnitudeStats.reset();
        this.hardSnapCount = 0;
        this.largeOffsetSnapCount = 0;
        this.staleFreezeFrames = 0;
        this.contactDePenetrationFrames = 0;
    }

    /**
     * Synchronizes the shadow ball from a freshly received authoritative server
     * snapshot. Never mutates `snapshot`.
     */
    public syncFromAuthoritativeSnapshot(
        snapshot: SimulationSnapshot,
        receivedAtMs: number
    ): void {
        if (
            typeof snapshot.tick !== "number" ||
            !Number.isFinite(snapshot.tick) ||
            snapshot.tick < 0 ||
            !Number.isFinite(receivedAtMs)
        ) {
            return;
        }
        if (
            this.lastSyncedTick >= 0 &&
            snapshot.tick <= this.lastSyncedTick
        ) {
            return;
        }

        const authBall = snapshot.ball;
        if (
            !authBall ||
            !Number.isFinite(authBall.x) ||
            !Number.isFinite(authBall.y) ||
            !Number.isFinite(authBall.vx) ||
            !Number.isFinite(authBall.vy)
        ) {
            return;
        }

        const phaseChanged =
            this.lastPhase !== null && this.lastPhase !== snapshot.phase;
        const isPlaying = snapshot.phase === GameState.PLAYING;
        const isHardSnap = !this.initialized || !isPlaying || phaseChanged;

        // Before computing the authoritative discrepancy, advance the prior
        // PLAYING shadow simulation up to `receivedAtMs` (bounded by maxPredictionMs)
        // so prevBase and authBall are compared at the exact same timestamp rather
        // than comparing an older render frame against a newer snapshot.
        if (!isHardSnap) {
            this.advanceSimulationTo(receivedAtMs);
            this.updateRenderedCoords();
        }

        const prevBaseX = this.lastBaseRenderedX;
        const prevBaseY = this.lastBaseRenderedY;
        const prevContactX = this.lastAppliedContactX;
        const prevContactY = this.lastAppliedContactY;
        const prevRenderedX = this.lastRenderedX;
        const prevRenderedY = this.lastRenderedY;

        this.lastSyncedTick = snapshot.tick;
        this.lastPhase = snapshot.phase;
        this.lastSnapshotRecvAtMs = receivedAtMs;
        this.predictedAheadMs = 0;
        this.isFrozen = false;

        this.ball.physicsPosition = new Vector2(authBall.x, authBall.y);
        this.ball.velocity = new Vector2(authBall.vx, authBall.vy);
        this.simPreviewX = authBall.x;
        this.simPreviewY = authBall.y;
        this.simPreviewVx = authBall.vx;
        this.simPreviewVy = authBall.vy;

        if (isHardSnap) {
            const wasInitialized = this.initialized;
            if (wasInitialized) {
                this.hardSnapCount += 1;
            }
            this.initialized = true;
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.contactOffsetX = 0;
            this.contactOffsetY = 0;
            this.lastBaseRenderedX = authBall.x;
            this.lastBaseRenderedY = authBall.y;
            this.lastAppliedContactX = 0;
            this.lastAppliedContactY = 0;
            this.lastRenderedX = authBall.x;
            this.lastRenderedY = authBall.y;

            // Reset blend initialization on initial sync, kickoff transitions,
            // RESETTING, or FINISHED so the next PLAYING frame initializes directly
            // to the new kickoff geometry. During GOAL_SCORED (when already active),
            // preserve the pre-goal shadowBlendAlpha so a close-range local goal
            // does not rewind 75 ms back to the delayed interpolated ball before
            // the display exits PLAYING.
            if (!wasInitialized || snapshot.phase !== GameState.GOAL_SCORED) {
                this.shadowBlendAlpha = 0;
                this.blendAlphaInitialized = false;
            }
            return;
        }

        // Preserve exact visual continuity from prevRendered toward authBall while
        // keeping authoritative correction (visualOffset) strictly separate from
        // local contact de-penetration (contactOffset):
        // 1. rawVisual = prevBase - authBall (pure authoritative error).
        // 2. If the server advanced authBall along prevContact, cancel that confirmed
        //    portion out of both rawVisual and prevContact so confirmed pushes leave
        //    zero residual offset, while unconfirmed contact stays solely in
        //    contactOffset (never leaking into visualOffset or ratcheting).
        const totalErrX = prevRenderedX - authBall.x;
        const totalErrY = prevRenderedY - authBall.y;
        const totalErrSq = totalErrX * totalErrX + totalErrY * totalErrY;
        const totalErrMag = Math.sqrt(totalErrSq);
        this.visualOffsetMagnitudeStats.record(totalErrMag);

        if (totalErrSq > this.maxVisualOffsetSq) {
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.contactOffsetX = 0;
            this.contactOffsetY = 0;
            this.hardSnapCount += 1;
            this.largeOffsetSnapCount += 1;
            if (this.maxVisualOffsetSq > 0) {
                this.blendAlphaInitialized = false;
            }
        } else if (totalErrSq <= this.visualOffsetEpsilonSq) {
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.contactOffsetX = 0;
            this.contactOffsetY = 0;
        } else {
            let nextVisualX = prevBaseX - authBall.x;
            let nextVisualY = prevBaseY - authBall.y;
            let nextContactX = prevContactX;
            let nextContactY = prevContactY;

            const contactLen = Math.hypot(prevContactX, prevContactY);
            if (contactLen > 1e-8) {
                const ux = prevContactX / contactLen;
                const uy = prevContactY / contactLen;
                const confirmed = clamp(
                    -(nextVisualX * ux + nextVisualY * uy),
                    0,
                    contactLen
                );
                nextContactX -= ux * confirmed;
                nextContactY -= uy * confirmed;
                nextVisualX += ux * confirmed;
                nextVisualY += uy * confirmed;
            }

            if (
                nextVisualX * nextVisualX + nextVisualY * nextVisualY <=
                this.visualOffsetEpsilonSq
            ) {
                nextVisualX = 0;
                nextVisualY = 0;
            }
            if (
                nextContactX * nextContactX + nextContactY * nextContactY <=
                this.visualOffsetEpsilonSq
            ) {
                nextContactX = 0;
                nextContactY = 0;
            }

            this.visualOffsetX = nextVisualX;
            this.visualOffsetY = nextVisualY;
            this.contactOffsetX = nextContactX;
            this.contactOffsetY = nextContactY;
        }

        this.updateRenderedCoords();
    }

    /**
     * Advances the visual shadow ball using snapshot-relative elapsed time
     * (`nowMs - lastSnapshotRecvAtMs`) with fixed 1/60 s shared physics steps
     * plus non-mutating sub-step remainder rendering, decays visual offsets,
     * and applies bounded visual-only de-penetration against the local player.
     */
    public update(
        dtSec: number,
        nowMs: number,
        localPlayerPos: { readonly x: number; readonly y: number } | null
    ): void {
        if (!this.initialized || !Number.isFinite(dtSec) || dtSec <= 0) {
            return;
        }

        if (this.lastPhase !== GameState.PLAYING) {
            this.isFrozen = false;
            this.visualOffsetX = 0;
            this.visualOffsetY = 0;
            this.contactOffsetX = 0;
            this.contactOffsetY = 0;
            this.simPreviewX = this.ball.physicsPosition.x;
            this.simPreviewY = this.ball.physicsPosition.y;
            this.simPreviewVx = this.ball.velocity.x;
            this.simPreviewVy = this.ball.velocity.y;
            if (this.lastPhase !== GameState.GOAL_SCORED) {
                this.shadowBlendAlpha = 0;
                this.blendAlphaInitialized = false;
            }
            this.updateRenderedCoords();
            return;
        }

        const clampedDecayDt = Math.min(dtSec, 0.1);
        const stale = this.advanceSimulationTo(nowMs);

        if (stale) {
            this.isFrozen = true;
            this.staleFreezeFrames += 1;
        } else {
            this.isFrozen = false;
        }

        // Exponentially decay authoritative visual correction.
        this.decayVisualOffset(clampedDecayDt);

        const baseX = this.simPreviewX + this.visualOffsetX;
        const baseY = this.simPreviewY + this.visualOffsetY;

        // Visual-only, bounded one-way de-penetration against the local player's
        // rendered circle. Bounded strictly on contactOffset (<= maxContactPush),
        // never clamping or overwriting authoritative visualOffset.
        const hasValidLocalPlayer =
            localPlayerPos !== null &&
            Number.isFinite(localPlayerPos.x) &&
            Number.isFinite(localPlayerPos.y);

        // Update proximity-blended timeline factor (`shadowBlendAlpha`) using the
        // distance between the predicted local player and the fresh shadow ball
        // (`simPreview`, excluding `contactOffset` to avoid feedback oscillation).
        const maxAlphaStep = this.blendMaxRatePerSec * clampedDecayDt;
        const alphaSnapEpsilon = 1e-9;
        if (localPlayerPos === null) {
            if (this.blendAlphaInitialized) {
                const nextAlpha = this.shadowBlendAlpha - maxAlphaStep;
                this.shadowBlendAlpha =
                    nextAlpha <= alphaSnapEpsilon ? 0 : nextAlpha;
            } else {
                this.shadowBlendAlpha = 0;
            }
        } else if (hasValidLocalPlayer) {
            const distToLocal = Math.hypot(
                this.simPreviewX - localPlayerPos.x,
                this.simPreviewY - localPlayerPos.y
            );
            const targetAlpha =
                1 -
                smoothstep(
                    this.blendInnerRadius,
                    this.blendOuterRadius,
                    distToLocal
                );
            if (!this.blendAlphaInitialized) {
                this.shadowBlendAlpha = targetAlpha;
                this.blendAlphaInitialized = true;
            } else {
                const delta = targetAlpha - this.shadowBlendAlpha;
                let nextAlpha =
                    Math.abs(delta) <= maxAlphaStep + alphaSnapEpsilon
                        ? targetAlpha
                        : clamp(
                              this.shadowBlendAlpha +
                                  clamp(delta, -maxAlphaStep, maxAlphaStep),
                              0,
                              1
                          );
                if (nextAlpha <= alphaSnapEpsilon) {
                    nextAlpha = 0;
                } else if (nextAlpha >= 1 - alphaSnapEpsilon) {
                    nextAlpha = 1;
                }
                this.shadowBlendAlpha = nextAlpha;
            }
        }
        // Note: if localPlayerPos is non-null but contains NaN/Infinity, hold
        // the previous valid shadowBlendAlpha unchanged.

        let appliedContact = false;
        if (!stale && hasValidLocalPlayer && this.maxContactPush > 0) {
            const dx = baseX - localPlayerPos.x;
            const dy = baseY - localPlayerPos.y;
            const distSq = dx * dx + dy * dy;
            const minDist = Player.PLAYER_RADIUS + Ball.BALL_RADIUS;
            if (distSq < minDist * minDist && distSq > 1e-8) {
                const dist = Math.sqrt(distSq);
                const overlap = Math.min(minDist - dist, this.maxContactPush);
                this.contactOffsetX = (dx / dist) * overlap;
                this.contactOffsetY = (dy / dist) * overlap;
                this.contactDePenetrationFrames += 1;
                appliedContact = true;
            }
        }

        if (!appliedContact) {
            this.decayContactOffset(clampedDecayDt);
        }

        this.updateRenderedCoords();
    }

    /**
     * Composes a non-mutating display snapshot by proximity-blending the visual
     * ball shadow onto `baseSnapshot` (leaving players, score, timer, phase, and
     * tick strictly unchanged):
     * - `shadowBlendAlpha <= 0`: returns `baseSnapshot` unchanged (pure 75 ms
     *   interpolated ball matching remote players, eliminating ghost touches).
     * - `shadowBlendAlpha >= 1`: overlays the full `LocalBallShadow` state
     *   (preserving M8.6.5 local player-ball de-penetration).
     * - `0 < shadowBlendAlpha < 1`: smoothly interpolates position and velocity
     *   between `baseSnapshot.ball` and `LocalBallShadow`, clamped to valid
     *   pitch/goal boundaries and guarded against cross-pitch teleport blending.
     *
     * Falls back to `baseSnapshot` when uninitialized or during non-PLAYING
     * phase boundaries (`RESETTING`, `FINISHED`, or `GOAL_SCORED` display while
     * the shadow has already reset to kickoff).
     */
    public composeSnapshot(
        baseSnapshot: SimulationSnapshot | null
    ): SimulationSnapshot | null {
        if (!baseSnapshot) {
            return null;
        }
        if (
            !this.initialized ||
            baseSnapshot.phase === GameState.FINISHED ||
            baseSnapshot.phase === GameState.RESETTING ||
            (baseSnapshot.phase === GameState.GOAL_SCORED &&
                this.lastPhase !== GameState.GOAL_SCORED)
        ) {
            return baseSnapshot;
        }

        const alpha = this.shadowBlendAlpha;
        if (alpha <= 0) {
            return baseSnapshot;
        }

        const shadowVx = this.isFrozen ? 0 : this.simPreviewVx;
        const shadowVy = this.isFrozen ? 0 : this.simPreviewVy;

        let outX = this.lastRenderedX;
        let outY = this.lastRenderedY;
        let outVx = shadowVx;
        let outVy = shadowVy;

        if (alpha < 1) {
            const baseBall = baseSnapshot.ball;
            if (
                !baseBall ||
                !Number.isFinite(baseBall.x) ||
                !Number.isFinite(baseBall.y) ||
                !Number.isFinite(baseBall.vx) ||
                !Number.isFinite(baseBall.vy)
            ) {
                return baseSnapshot;
            }

            const dx = this.lastRenderedX - baseBall.x;
            const dy = this.lastRenderedY - baseBall.y;
            const diffSq = dx * dx + dy * dy;

            if (this.maxVisualOffsetSq > 0 && diffSq > this.maxVisualOffsetSq) {
                // Guard against blending across a teleport/kickoff reset: pick the
                // dominant timeline cleanly rather than interpolating mid-pitch.
                if (alpha < 0.5) {
                    return baseSnapshot;
                }
            } else {
                const invAlpha = 1 - alpha;
                const rawX = baseBall.x * invAlpha + this.lastRenderedX * alpha;
                const rawY = baseBall.y * invAlpha + this.lastRenderedY * alpha;
                // Choose an alpha-independent anchor so crossing alpha = 0.5 near
                // a goalpost corner never switches clamping modes discontinuously.
                const pitchLeft = PITCH_MIN_X + Ball.BALL_RADIUS;
                const pitchRight = PITCH_MAX_X - Ball.BALL_RADIUS;
                const shadowInGoal =
                    this.simPreviewX < pitchLeft ||
                    this.simPreviewX > pitchRight;
                const baseInGoal =
                    baseBall.x < pitchLeft || baseBall.x > pitchRight;
                const anchorX = shadowInGoal
                    ? this.simPreviewX
                    : baseInGoal
                      ? baseBall.x
                      : this.simPreviewX;
                const anchorY = shadowInGoal
                    ? this.simPreviewY
                    : baseInGoal
                      ? baseBall.y
                      : this.simPreviewY;
                const clamped = clampRenderedBallPosition(
                    anchorX,
                    anchorY,
                    rawX,
                    rawY
                );
                outX = clamped.x;
                outY = clamped.y;
                outVx = baseBall.vx * invAlpha + shadowVx * alpha;
                outVy = baseBall.vy * invAlpha + shadowVy * alpha;
            }
        }

        this.outputSnapshot.players = baseSnapshot.players;
        this.outputSnapshot.ball.x = outX;
        this.outputSnapshot.ball.y = outY;
        this.outputSnapshot.ball.vx = outVx;
        this.outputSnapshot.ball.vy = outVy;

        this.outputSnapshot.score.left = baseSnapshot.score.left;
        this.outputSnapshot.score.right = baseSnapshot.score.right;
        this.outputSnapshot.timer = baseSnapshot.timer;
        this.outputSnapshot.durationSeconds = baseSnapshot.durationSeconds;
        this.outputSnapshot.remainingSeconds = baseSnapshot.remainingSeconds;
        this.outputSnapshot.goalLimit = baseSnapshot.goalLimit;
        this.outputSnapshot.tick = baseSnapshot.tick;
        this.outputSnapshot.serverTimeMs = baseSnapshot.serverTimeMs;
        this.outputSnapshot.phase = baseSnapshot.phase;

        return this.outputSnapshot;
    }

    /**
     * Advances the shadow ball simulation to `targetNowMs` relative to
     * `lastSnapshotRecvAtMs`, capped at `maxPredictionMs`, using fixed 1/60 s
     * shared physics steps plus a non-mutating sub-step remainder preview.
     * Returns `true` if the snapshot is stale (`elapsed > maxPredictionMs`).
     */
    private advanceSimulationTo(targetNowMs: number): boolean {
        const elapsedSinceSnapshotMs =
            this.lastSnapshotRecvAtMs !== null && Number.isFinite(targetNowMs)
                ? Math.max(0, targetNowMs - this.lastSnapshotRecvAtMs)
                : this.predictedAheadMs;

        const stale = elapsedSinceSnapshotMs > this.maxPredictionMs;
        const targetAheadMs = Math.min(
            elapsedSinceSnapshotMs,
            this.maxPredictionMs
        );

        let steps = 0;
        while (
            this.predictedAheadMs + this.fixedStepMs <= targetAheadMs + 1e-6 &&
            steps < this.maxStepsPerUpdate
        ) {
            CollisionSystem.advanceBallWithBoundaries(
                this.ball,
                this.field.boundary,
                this.fixedDt,
                Game.WALL_RESTITUTION
            );
            this.predictedAheadMs += this.fixedStepMs;
            steps += 1;
        }

        const remainderSec = clamp(
            (targetAheadMs - this.predictedAheadMs) / 1000,
            0,
            this.fixedDt
        );
        this.computeSubStepPreview(remainderSec);

        return stale;
    }

    /**
     * Evaluates the fractional sub-step remainder [0, fixedDt] using the exact
     * same linear deceleration law as `Ball.update()` without mutating `this.ball`.
     */
    private computeSubStepPreview(remainderSec: number): void {
        const bx = this.ball.physicsPosition.x;
        const by = this.ball.physicsPosition.y;
        const vx = this.ball.velocity.x;
        const vy = this.ball.velocity.y;

        if (remainderSec <= 1e-9 || (vx === 0 && vy === 0)) {
            this.simPreviewX = bx;
            this.simPreviewY = by;
            this.simPreviewVx = vx;
            this.simPreviewVy = vy;
            return;
        }

        const speed = Math.hypot(vx, vy);
        const newSpeed = Math.max(0, speed - Ball.DECELERATION * remainderSec);
        const scale = speed > 0 ? newSpeed / speed : 0;
        const previewVx = vx * scale;
        const previewVy = vy * scale;

        const clamped = clampRenderedBallPosition(
            bx,
            by,
            bx + previewVx * remainderSec,
            by + previewVy * remainderSec
        );
        this.simPreviewX = clamped.x;
        this.simPreviewY = clamped.y;
        this.simPreviewVx = previewVx;
        this.simPreviewVy = previewVy;
    }

    private updateRenderedCoords(): void {
        const clampedBase = clampRenderedBallPosition(
            this.simPreviewX,
            this.simPreviewY,
            this.simPreviewX + this.visualOffsetX,
            this.simPreviewY + this.visualOffsetY
        );
        const clampedFinal = clampRenderedBallPosition(
            this.simPreviewX,
            this.simPreviewY,
            clampedBase.x + this.contactOffsetX,
            clampedBase.y + this.contactOffsetY
        );

        this.lastBaseRenderedX = clampedBase.x;
        this.lastBaseRenderedY = clampedBase.y;
        this.lastAppliedContactX = clampedFinal.x - clampedBase.x;
        this.lastAppliedContactY = clampedFinal.y - clampedBase.y;
        this.lastRenderedX = clampedFinal.x;
        this.lastRenderedY = clampedFinal.y;
    }

    private decayVisualOffset(dtSec: number): void {
        if (this.visualOffsetX === 0 && this.visualOffsetY === 0) {
            return;
        }
        const factor = Math.exp(-this.visualCorrectionDecayRate * dtSec);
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

    private decayContactOffset(dtSec: number): void {
        if (this.contactOffsetX === 0 && this.contactOffsetY === 0) {
            return;
        }
        const factor = Math.exp(-this.visualCorrectionDecayRate * dtSec);
        this.contactOffsetX *= factor;
        this.contactOffsetY *= factor;

        if (
            this.contactOffsetX * this.contactOffsetX +
                this.contactOffsetY * this.contactOffsetY <=
            this.visualOffsetEpsilonSq
        ) {
            this.contactOffsetX = 0;
            this.contactOffsetY = 0;
        }
    }
}
