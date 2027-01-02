import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type {
    PlayerData,
    PlayerInputs,
    Team,
} from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { DEFAULT_PLAY_FIELD } from "../../../shared/game/objects/createField.ts";
import type {
    FieldCornerId,
    PlayField,
} from "../../../shared/game/objects/PlayField.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import {
    assessGoalkeeperThreat,
    computeBallTravelTime,
    computeGoalkeeperTarget,
    computeNearPostSealAnchor,
    estimateKeeperArrivalTime,
    GK_INTERCEPT_ARRIVAL_RADIUS,
    GK_NEAR_POST_ARRIVAL_RADIUS,
    GK_NORMAL_ARRIVAL_RADIUS,
    GK_PLAYER_WALL_MARGIN,
    GK_SEAL_DEPTH_X,
    GK_SEAL_OFFSET_Y,
    GK_SEPARATION_IMMUNITY_RADIUS,
    INITIAL_GOALKEEPER_STATE,
    type GoalkeeperMemoryState,
    type GoalkeeperMode,
    type GoalkeeperTargetResult,
    type GoalkeeperThreatAssessment,
    type NearPostSide,
} from "./GoalkeeperPositioning.ts";

export {
    assessGoalkeeperThreat,
    computeBallTravelTime,
    computeGoalkeeperTarget,
    computeNearPostSealAnchor,
    estimateKeeperArrivalTime,
    GK_INTERCEPT_ARRIVAL_RADIUS,
    GK_NEAR_POST_ARRIVAL_RADIUS,
    GK_NORMAL_ARRIVAL_RADIUS,
    GK_PLAYER_WALL_MARGIN,
    GK_SEAL_DEPTH_X,
    GK_SEAL_OFFSET_Y,
    GK_SEPARATION_IMMUNITY_RADIUS,
    INITIAL_GOALKEEPER_STATE,
    type GoalkeeperMemoryState,
    type GoalkeeperMode,
    type GoalkeeperTargetResult,
    type GoalkeeperThreatAssessment,
    type NearPostSide,
};

// ============================================================================
// Entity & Tactical Constants (Field geometry is supplied via PlayField)
// ============================================================================

const PLAYER_WALL_MARGIN = Player.PLAYER_RADIUS + 2;

const KICK_REACH =
    Player.PLAYER_RADIUS + Ball.BALL_RADIUS + Player.KICK_RANGE;
const KICK_REACH_SQ = KICK_REACH * KICK_REACH;

// A ball that stays within this distance for this long in open play is stalled.
const OPEN_PLAY_STALL_RADIUS = 45;
const OPEN_PLAY_STALL_TICKS = 60;
// How long both bots step aside each time, before they go for the ball again.
const OPEN_PLAY_SIDESTEP_TICKS = 20;

// Human attack-priority motion thresholds (world units/sec).
const HUMAN_APPROACH_SPEED_MIN = 35;
const HUMAN_ACTIVE_CONTEST_SPEED_MIN = 25;
const HUMAN_RETREAT_SPEED_THRESHOLD = -25;

// Bounded, transition-triggered bot stall diagnostic thresholds (P2).
const BOT_STALL_DIAG_THRESHOLD_TICKS = 60;
const BOT_STALL_DIAG_MAX_EVENTS = 10;
const BOT_IDLE_SPEED_SQ_THRESHOLD = 4;

// sin(22.5 deg) cleanly splits 360 degrees into 8 equal 45-degree WASD sectors.
const OCTANT_AXIS_THRESHOLD = 0.3827;

// ============================================================================
// Public Types & Configurable Parameters (Difficulty Extensibility)
// ============================================================================

export type BotRole =
    | "PRESS_ATTACK"
    | "GOALKEEPER_SWEEPER"
    | "SUPPORT_SPACING"
    | "CLEAR_BALL"
    | "RECOVER";

export type BotFsmState =
    | "COVER_TRIANGLE"
    | "ATTACK_TRIANGLE"
    | "SUPPORT"
    | "CLEAR_BALL"
    | "RECOVER";

export type PitchCornerId = FieldCornerId;

export interface BotConfig {
    /** Ticks to wait at kickoff before acting (0 = immediate). Default: 2. */
    reactionDelayTicks: number;
    /** Simulation ticks between team-level role reallocations. Default: 10. */
    roleUpdateIntervalTicks: number;
    /** Stand-off offset behind ball beyond (playerRadius + ballRadius). Default: 10. */
    attackPositioningOffset: number;
    /** Maximum radius from own goal center for Triangle of Defense target. Default: 150. */
    maxDefensiveRadius: number;
    /** Distance from own goal center that triggers defensive CLEAR_BALL consideration. Default: 240. */
    defensiveDangerRadius: number;
    /** Ticks between directional movement re-evaluations (1 = 60 Hz). Default: 2. */
    movementDecisionIntervalTicks: number;
    /** Angular tolerance (radians) outside the exact goalpost cone for shooting. Default: 0.35 (~20 deg). */
    shootingAlignmentToleranceRad: number;
    /** Distance advantage (world units) required to take a role from an incumbent bot. Default: 40. */
    roleHysteresisDistance: number;
    /** Minimum preferred separation distance between teammates. Default: 75. */
    minTeammateSeparation: number;
    /** Geometric offset distance used to build spacing and coverage lanes. Default: 155. */
    supportOffset: number;
    /** Cooldown in simulation ticks between consecutive kicks by a single bot. Default: 22 (~367 ms). */
    kickCooldownTicks: number;
    /** Distance within which an actively approaching human claims primary attack role. Default: 240. */
    humanPriorityRadius: number;
    /** Close-control radius where a maneuvering or briefly paused human retains priority. Default: 75. */
    humanCloseControlRadius: number;
    /** Max consecutive PLAYING ticks a stationary human in close-control range retains priority (45 = 0.75s at 60 Hz). Default: 45. */
    humanPassiveTimeoutTicks: number;
    /** Blend factor [0..1] pulling the defensive incenter toward own goal center. Default: 0.30. */
    defenseGoalBias: number;
    /** Distance from both an endline and touchline defining each corner danger region. Default: Ball.BALL_RADIUS + Player.PLAYER_RADIUS * 4 (70). */
    cornerDangerMargin: number;
    /** Continuous PLAYING ticks the ball must remain trapped in a corner before triggering recovery (180 = 3.0s at 60 Hz). Default: 180. */
    cornerDeadlockDurationTicks: number;
    /** Max displacement from the corner anchor before resetting deadlock tracking (~1.5x ball radius). Default: Ball.BALL_RADIUS * 1.5 (15). */
    cornerDeadlockMovementThreshold: number;
    /** Radius from the trapped corner ball identifying congested entities. Default: Ball.BALL_RADIUS + Player.PLAYER_RADIUS * 6 (100). */
    cornerCongestionRadius: number;
    /** Maximum duration in simulation ticks for a yielding bot's recovery retreat (120 = 2.0s at 60 Hz). Default: 120. */
    cornerRecoveryDurationTicks: number;
    /** Cooldown in simulation ticks after recovery ends before another corner deadlock can trigger (150 = 2.5s at 60 Hz). Default: 150. */
    cornerRecoveryCooldownTicks: number;
    /** Distance from the trapped anchor that immediately counts as ball escape during recovery. Default: Ball.BALL_RADIUS * 4 (40). */
    cornerRecoveryEscapeDistance: number;
    /** Target retreat distance away from the trapped corner ball for the yielding bot. Default: 175. */
    cornerRecoveryRetreatDistance: number;
}

export const DEFAULT_BOT_CONFIG: Readonly<BotConfig> = Object.freeze({
    reactionDelayTicks: 2,
    roleUpdateIntervalTicks: 10,
    attackPositioningOffset: 10,
    maxDefensiveRadius: 150,
    defensiveDangerRadius: 240,
    movementDecisionIntervalTicks: 2,
    shootingAlignmentToleranceRad: 0.35,
    roleHysteresisDistance: 40,
    minTeammateSeparation: 75,
    supportOffset: 155,
    kickCooldownTicks: 22,
    humanPriorityRadius: 240,
    humanCloseControlRadius: 75,
    humanPassiveTimeoutTicks: 45,
    defenseGoalBias: 0.3,
    cornerDangerMargin: Ball.BALL_RADIUS + Player.PLAYER_RADIUS * 4,
    cornerDeadlockDurationTicks: 180,
    cornerDeadlockMovementThreshold: Ball.BALL_RADIUS * 1.5,
    cornerCongestionRadius: Ball.BALL_RADIUS + Player.PLAYER_RADIUS * 6,
    cornerRecoveryDurationTicks: 120,
    cornerRecoveryCooldownTicks: 150,
    cornerRecoveryEscapeDistance: Ball.BALL_RADIUS * 4,
    cornerRecoveryRetreatDistance: 175,
});

export interface TeamGoalGeometry {
    readonly team: Team;
    readonly ownGoalTop: Vector2;
    readonly ownGoalBottom: Vector2;
    readonly ownGoalCenter: Vector2;
    readonly oppGoalTop: Vector2;
    readonly oppGoalBottom: Vector2;
    readonly oppGoalCenter: Vector2;
    /** +1 for RED (attacks right), -1 for BLUE (attacks left). */
    readonly attackDirX: 1 | -1;
}

export interface TriangleGeometry {
    readonly pTop: Vector2;
    readonly pBottom: Vector2;
    readonly ball: Vector2;
    readonly isDegenerate: boolean;
}

export interface ShootingAngleEvaluation {
    readonly kickDirection: Vector2;
    readonly coneBisector: Vector2;
    readonly goalConeHalfAngleRad: number;
    readonly angularErrorRad: number;
    /** True when kick ray passes strictly between opponent goalposts (with ball-radius clearance). */
    readonly isOnTarget: boolean;
    /** True when aligned within goalpost cone + shootingAlignmentToleranceRad and directed forward. */
    readonly isAlignedToShoot: boolean;
    /** True when kicking from this geometry would send the ball toward own goal. */
    readonly wouldShootTowardOwnGoal: boolean;
}

export interface BotInspectionState {
    readonly botId: string;
    readonly team: Team;
    readonly role: BotRole;
    readonly fsmState: BotFsmState;
    readonly target: { readonly x: number; readonly y: number };
    readonly kickCooldownRemaining: number;
    readonly goalkeeperMode?: GoalkeeperMode;
    readonly nearPost?: NearPostSide;
}

export interface CornerDeadlockInspectionState {
    readonly trackedCorner: PitchCornerId | null;
    readonly trappedTicks: number;
    readonly recoveryActive: boolean;
    readonly yieldingBotId: string | null;
    readonly recoveryTicksRemaining: number;
    readonly cooldownTicksRemaining: number;
}

export interface BotStallDiagnosticEvent {
    readonly kind: "STALL_DETECTED" | "STALL_CLEARED";
    readonly matchId: string;
    readonly tick: number;
    readonly stalledTicks: number;
    readonly ballPos: { readonly x: number; readonly y: number };
    readonly ballSpeed: number;
    readonly aiCount: number;
    readonly bots: ReadonlyArray<{
        readonly botId: string;
        readonly team: Team;
        readonly role: BotRole;
        readonly fsmState: BotFsmState;
        readonly distToTarget: number;
        readonly distToBall: number;
    }>;
    readonly humans: ReadonlyArray<{
        readonly id: string;
        readonly team: Team;
        readonly distToBall: number;
        readonly speed: number;
        readonly passiveTicks: number;
    }>;
}

// ============================================================================
// Pure Geometric Helpers (Exported for Deterministic Testing)
// ============================================================================

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

function clampToPlayablePitch(
    v: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    return field.clampPlayablePoint(v, PLAYER_WALL_MARGIN, Player.PLAYER_RADIUS);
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

export function normalizeBotConfig(
    overrides?: Partial<BotConfig>
): BotConfig {
    const pickNonNegInt = (
        val: number | undefined,
        fallback: number,
        min = 0
    ): number =>
        val !== undefined && Number.isFinite(val) && val >= min
            ? Math.floor(val)
            : fallback;
    const pickPos = (val: number | undefined, fallback: number): number =>
        val !== undefined && Number.isFinite(val) && val > 0 ? val : fallback;
    const pickNonNeg = (val: number | undefined, fallback: number): number =>
        val !== undefined && Number.isFinite(val) && val >= 0 ? val : fallback;

    return {
        reactionDelayTicks: pickNonNegInt(
            overrides?.reactionDelayTicks,
            DEFAULT_BOT_CONFIG.reactionDelayTicks,
            0
        ),
        roleUpdateIntervalTicks: pickNonNegInt(
            overrides?.roleUpdateIntervalTicks,
            DEFAULT_BOT_CONFIG.roleUpdateIntervalTicks,
            1
        ),
        attackPositioningOffset: pickNonNeg(
            overrides?.attackPositioningOffset,
            DEFAULT_BOT_CONFIG.attackPositioningOffset
        ),
        maxDefensiveRadius: pickPos(
            overrides?.maxDefensiveRadius,
            DEFAULT_BOT_CONFIG.maxDefensiveRadius
        ),
        defensiveDangerRadius: pickPos(
            overrides?.defensiveDangerRadius,
            DEFAULT_BOT_CONFIG.defensiveDangerRadius
        ),
        movementDecisionIntervalTicks: pickNonNegInt(
            overrides?.movementDecisionIntervalTicks,
            DEFAULT_BOT_CONFIG.movementDecisionIntervalTicks,
            1
        ),
        shootingAlignmentToleranceRad: pickNonNeg(
            overrides?.shootingAlignmentToleranceRad,
            DEFAULT_BOT_CONFIG.shootingAlignmentToleranceRad
        ),
        roleHysteresisDistance: pickNonNeg(
            overrides?.roleHysteresisDistance,
            DEFAULT_BOT_CONFIG.roleHysteresisDistance
        ),
        minTeammateSeparation: pickNonNeg(
            overrides?.minTeammateSeparation,
            DEFAULT_BOT_CONFIG.minTeammateSeparation
        ),
        supportOffset: pickPos(
            overrides?.supportOffset,
            DEFAULT_BOT_CONFIG.supportOffset
        ),
        kickCooldownTicks: pickNonNegInt(
            overrides?.kickCooldownTicks,
            DEFAULT_BOT_CONFIG.kickCooldownTicks,
            1
        ),
        humanPriorityRadius: pickNonNeg(
            overrides?.humanPriorityRadius,
            DEFAULT_BOT_CONFIG.humanPriorityRadius
        ),
        humanCloseControlRadius: pickNonNeg(
            overrides?.humanCloseControlRadius,
            DEFAULT_BOT_CONFIG.humanCloseControlRadius
        ),
        humanPassiveTimeoutTicks: pickNonNegInt(
            overrides?.humanPassiveTimeoutTicks,
            DEFAULT_BOT_CONFIG.humanPassiveTimeoutTicks,
            0
        ),
        defenseGoalBias: clamp(
            overrides?.defenseGoalBias !== undefined &&
                Number.isFinite(overrides.defenseGoalBias)
                ? overrides.defenseGoalBias
                : DEFAULT_BOT_CONFIG.defenseGoalBias,
            0,
            1
        ),
        cornerDangerMargin: pickPos(
            overrides?.cornerDangerMargin,
            DEFAULT_BOT_CONFIG.cornerDangerMargin
        ),
        cornerDeadlockDurationTicks: pickNonNegInt(
            overrides?.cornerDeadlockDurationTicks,
            DEFAULT_BOT_CONFIG.cornerDeadlockDurationTicks,
            1
        ),
        cornerDeadlockMovementThreshold: pickPos(
            overrides?.cornerDeadlockMovementThreshold,
            DEFAULT_BOT_CONFIG.cornerDeadlockMovementThreshold
        ),
        cornerCongestionRadius: pickPos(
            overrides?.cornerCongestionRadius,
            DEFAULT_BOT_CONFIG.cornerCongestionRadius
        ),
        cornerRecoveryDurationTicks: pickNonNegInt(
            overrides?.cornerRecoveryDurationTicks,
            DEFAULT_BOT_CONFIG.cornerRecoveryDurationTicks,
            1
        ),
        cornerRecoveryCooldownTicks: pickNonNegInt(
            overrides?.cornerRecoveryCooldownTicks,
            DEFAULT_BOT_CONFIG.cornerRecoveryCooldownTicks,
            0
        ),
        cornerRecoveryEscapeDistance: pickPos(
            overrides?.cornerRecoveryEscapeDistance,
            DEFAULT_BOT_CONFIG.cornerRecoveryEscapeDistance
        ),
        cornerRecoveryRetreatDistance: pickPos(
            overrides?.cornerRecoveryRetreatDistance,
            DEFAULT_BOT_CONFIG.cornerRecoveryRetreatDistance
        ),
    };
}

export function getTeamGoalGeometry(
    team: Team,
    field: PlayField = DEFAULT_PLAY_FIELD
): TeamGoalGeometry {
    const own = team === "RED" ? field.leftGoal : field.rightGoal;
    const opp = team === "RED" ? field.rightGoal : field.leftGoal;

    return {
        team,
        ownGoalTop: new Vector2(own.lineX, own.topY),
        ownGoalBottom: new Vector2(own.lineX, own.bottomY),
        ownGoalCenter: new Vector2(own.center.x, own.center.y),
        oppGoalTop: new Vector2(opp.lineX, opp.topY),
        oppGoalBottom: new Vector2(opp.lineX, opp.bottomY),
        oppGoalCenter: new Vector2(opp.center.x, opp.center.y),
        attackDirX: team === "RED" ? 1 : -1,
    };
}

function triangleTwiceArea(a: Vector2, b: Vector2, c: Vector2): number {
    return Math.abs(
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    );
}

/**
 * Constructs the Triangle of Defense: (Ptop, Pbottom, Ball) for `team`'s own goal.
 */
export function buildDefenseTriangle(
    team: Team,
    ballPos: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD
): TriangleGeometry {
    const g = getTeamGoalGeometry(team, field);
    const twiceArea = triangleTwiceArea(g.ownGoalTop, g.ownGoalBottom, ballPos);
    const behindGoalLine =
        team === "RED"
            ? ballPos.x <= g.ownGoalCenter.x + 1e-3
            : ballPos.x >= g.ownGoalCenter.x - 1e-3;
    return {
        pTop: g.ownGoalTop,
        pBottom: g.ownGoalBottom,
        ball: new Vector2(ballPos.x, ballPos.y),
        isDegenerate: twiceArea < 1e-3 || behindGoalLine,
    };
}

/**
 * Constructs the Triangle of Attack: (Otop, Obottom, Ball) for the opponent's goal.
 */
export function buildAttackTriangle(
    team: Team,
    ballPos: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD
): TriangleGeometry {
    const g = getTeamGoalGeometry(team, field);
    const twiceArea = triangleTwiceArea(g.oppGoalTop, g.oppGoalBottom, ballPos);
    const behindOppGoalLine =
        team === "RED"
            ? ballPos.x >= g.oppGoalCenter.x - 1e-3
            : ballPos.x <= g.oppGoalCenter.x + 1e-3;
    return {
        pTop: g.oppGoalTop,
        pBottom: g.oppGoalBottom,
        ball: new Vector2(ballPos.x, ballPos.y),
        isDegenerate: twiceArea < 1e-3 || behindOppGoalLine,
    };
}

/**
 * Computes the exact incenter of triangle (a, b, c).
 * Falls back safely to the centroid if the perimeter is degenerate.
 */
export function computeTriangleIncenter(
    a: Vector2,
    b: Vector2,
    c: Vector2
): Vector2 {
    const sideA = b.sub(c).length();
    const sideB = a.sub(c).length();
    const sideC = a.sub(b).length();
    const perimeter = sideA + sideB + sideC;
    if (perimeter < 1e-6) {
        return new Vector2(
            (a.x + b.x + c.x) / 3,
            (a.y + b.y + c.y) / 3
        );
    }
    return new Vector2(
        (sideA * a.x + sideB * b.x + sideC * c.x) / perimeter,
        (sideA * a.y + sideB * b.y + sideC * c.y) / perimeter
    );
}

/**
 * Computes the strategic defensive target inside the Triangle of Defense:
 * - Uses the triangle's incenter (which lies on the shot-cone angle bisector),
 *   biased toward the goal center by `defenseGoalBias`.
 * - Handles degenerate triangles (ball on or behind own goal line) safely.
 * - Constrains the target to at most `maxDefensiveRadius` from the goal line center.
 */
export function computeDefensiveTarget(
    team: Team,
    ballPos: Vector2,
    config: Pick<BotConfig, "maxDefensiveRadius" | "defenseGoalBias"> = DEFAULT_BOT_CONFIG,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const g = getTeamGoalGeometry(team, field);
    const tri = buildDefenseTriangle(team, ballPos, field);
    const bounds = field.playableBounds;
    const playerMinX = bounds.minX + PLAYER_WALL_MARGIN;
    const playerMaxX = bounds.maxX - PLAYER_WALL_MARGIN;
    const playerMinY = bounds.minY + PLAYER_WALL_MARGIN;
    const playerMaxY = bounds.maxY - PLAYER_WALL_MARGIN;
    const minPitchDepth = Player.PLAYER_RADIUS + 8;

    let rawTarget: Vector2;
    if (tri.isDegenerate) {
        // Ball is collinear with or inside own goal mouth: guard near-post mouth inside pitch.
        const guardY = clamp(
            ballPos.y,
            g.ownGoalTop.y + Player.PLAYER_RADIUS,
            g.ownGoalBottom.y - Player.PLAYER_RADIUS
        );
        rawTarget = new Vector2(
            g.ownGoalCenter.x + g.attackDirX * minPitchDepth,
            guardY
        );
    } else {
        const incenter = computeTriangleIncenter(
            tri.pTop,
            tri.pBottom,
            tri.ball
        );
        const bias = clamp(config.defenseGoalBias, 0, 1);
        rawTarget = new Vector2(
            incenter.x + (g.ownGoalCenter.x - incenter.x) * bias,
            incenter.y + (g.ownGoalCenter.y - incenter.y) * bias
        );
    }

    // Constrain to maxDefensiveRadius from own goal center.
    const offset = rawTarget.sub(g.ownGoalCenter);
    const dist = offset.length();
    if (dist > config.maxDefensiveRadius && dist > 1e-6) {
        rawTarget = g.ownGoalCenter.add(
            offset.scale(config.maxDefensiveRadius / dist)
        );
    }

    // Keep defender on the pitch side of the goal line and inside pitch boundaries.
    const minX =
        team === "RED"
            ? g.ownGoalCenter.x + minPitchDepth
            : g.ownGoalCenter.x - config.maxDefensiveRadius;
    const maxX =
        team === "RED"
            ? g.ownGoalCenter.x + config.maxDefensiveRadius
            : g.ownGoalCenter.x - minPitchDepth;

    const bounded = clampToPlayablePitch(
        new Vector2(
            clamp(rawTarget.x, Math.max(playerMinX, minX), Math.min(playerMaxX, maxX)),
            clamp(rawTarget.y, playerMinY, playerMaxY)
        ),
        field
    );

    // Re-verify Euclidean radius constraint after clamping.
    const finalOffset = bounded.sub(g.ownGoalCenter);
    const finalDist = finalOffset.length();
    if (finalDist > config.maxDefensiveRadius && finalDist > 1e-6) {
        const scaled = g.ownGoalCenter.add(
            finalOffset.scale(config.maxDefensiveRadius / finalDist)
        );
        return clampToPlayablePitch(scaled, field);
    }

    return bounded;
}

/**
 * Computes the attacking approach target behind the ball relative to opponent goal:
 *   P_target = P_ball - unit(P_ball -> opponentGoalCenter) * (playerRadius + ballRadius + offset)
 * Clamped safely inside the playable pitch boundaries.
 */
export function computeAttackTarget(
    team: Team,
    ballPos: Vector2,
    offset = DEFAULT_BOT_CONFIG.attackPositioningOffset,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const g = getTeamGoalGeometry(team, field);
    const toGoal = g.oppGoalCenter.sub(ballPos);
    const dist = toGoal.length();
    const unitToGoal =
        dist > 1e-6 ? toGoal.scale(1 / dist) : new Vector2(g.attackDirX, 0);

    const standoff = Player.PLAYER_RADIUS + Ball.BALL_RADIUS + Math.max(0, offset);
    const rawTarget = ballPos.sub(unitToGoal.scale(standoff));
    return clampToPlayablePitch(rawTarget, field);
}

/**
 * Evaluates shooting alignment using the exact Triangle of Attack goalpost cone
 * (Otop, Obottom, Ball) and checks whether kicking would risk an own goal.
 */
export function evaluateShootingAngle(
    team: Team,
    botPos: Vector2,
    ballPos: Vector2,
    toleranceRad = DEFAULT_BOT_CONFIG.shootingAlignmentToleranceRad,
    field: PlayField = DEFAULT_PLAY_FIELD
): ShootingAngleEvaluation {
    const g = getTeamGoalGeometry(team, field);
    const toBall = ballPos.sub(botPos);
    const toBallLen = toBall.length();
    const kickDirection =
        toBallLen > 1e-6
            ? toBall.scale(1 / toBallLen)
            : new Vector2(g.attackDirX, 0);

    // Inset goalposts slightly by ball radius so "on target" means clean passage.
    const oppGoalWidth = Math.max(0, g.oppGoalBottom.y - g.oppGoalTop.y);
    const postInset = Math.min(Ball.BALL_RADIUS, oppGoalWidth * 0.25);
    const oppTopIn = new Vector2(g.oppGoalTop.x, g.oppGoalTop.y + postInset);
    const oppBottomIn = new Vector2(
        g.oppGoalBottom.x,
        g.oppGoalBottom.y - postInset
    );

    const rTopRaw = oppTopIn.sub(ballPos);
    const rBottomRaw = oppBottomIn.sub(ballPos);
    const rTop =
        rTopRaw.length() > 1e-6
            ? rTopRaw.normalize()
            : new Vector2(g.attackDirX, -0.2).normalize();
    const rBottom =
        rBottomRaw.length() > 1e-6
            ? rBottomRaw.normalize()
            : new Vector2(g.attackDirX, 0.2).normalize();

    const coneCos = clamp(rTop.dot(rBottom), -1, 1);
    const goalConeHalfAngleRad = Math.acos(coneCos) / 2;

    const bisectorSum = rTop.add(rBottom);
    const coneBisector =
        bisectorSum.length() > 1e-6
            ? bisectorSum.normalize()
            : g.oppGoalCenter.sub(ballPos).length() > 1e-6
              ? g.oppGoalCenter.sub(ballPos).normalize()
              : new Vector2(g.attackDirX, 0);

    const errCos = clamp(kickDirection.dot(coneBisector), -1, 1);
    const angularErrorRad = Math.acos(errCos);

    const movingForward = kickDirection.x * g.attackDirX > 0.2;
    const isOnTarget = movingForward && angularErrorRad <= goalConeHalfAngleRad + 1e-6;
    const isAlignedToShoot =
        movingForward &&
        angularErrorRad <= goalConeHalfAngleRad + Math.max(0, toleranceRad);

    // Own-goal hazard check using expanded own-goal goalpost cone + directional guard.
    const ownTopExpanded = new Vector2(
        g.ownGoalTop.x,
        g.ownGoalTop.y - Ball.BALL_RADIUS * 2
    );
    const ownBottomExpanded = new Vector2(
        g.ownGoalBottom.x,
        g.ownGoalBottom.y + Ball.BALL_RADIUS * 2
    );
    const ownRTop = ownTopExpanded.sub(ballPos).normalize();
    const ownRBottom = ownBottomExpanded.sub(ballPos).normalize();
    const ownHalfAngle =
        Math.acos(clamp(ownRTop.dot(ownRBottom), -1, 1)) / 2;
    const ownBisectorRaw = ownRTop.add(ownRBottom);
    const ownBisector =
        ownBisectorRaw.length() > 1e-6
            ? ownBisectorRaw.normalize()
            : g.ownGoalCenter.sub(ballPos).length() > 1e-6
              ? g.ownGoalCenter.sub(ballPos).normalize()
              : new Vector2(-g.attackDirX, 0);
    const ownErr = Math.acos(clamp(kickDirection.dot(ownBisector), -1, 1));
    const distToOwnGoal = ballPos.sub(g.ownGoalCenter).length();
    const towardOwnGoalHalf = kickDirection.x * g.attackDirX < -0.15;

    const wouldShootTowardOwnGoal =
        (towardOwnGoalHalf && ownErr <= ownHalfAngle + 0.35) ||
        (distToOwnGoal < 420 && kickDirection.dot(ownBisector) > 0.45) ||
        kickDirection.x * g.attackDirX < -0.55;

    return {
        kickDirection,
        coneBisector,
        goalConeHalfAngleRad,
        angularErrorRad,
        isOnTarget,
        isAlignedToShoot: isAlignedToShoot && !wouldShootTowardOwnGoal,
        wouldShootTowardOwnGoal,
    };
}

/**
 * Computes a safe clearance direction and approach target when executing CLEAR_BALL.
 * Directs the ball into the opponent's half (away from own goal, favoring the wider flank).
 */
export function computeClearancePlan(
    team: Team,
    ballPos: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD
): { readonly direction: Vector2; readonly approachTarget: Vector2 } {
    const g = getTeamGoalGeometry(team, field);
    // Clear forward into the opponent half, angled slightly away from pitch center toward open flank.
    const lateralBias = ballPos.y >= field.center.y ? 0.32 : -0.32;
    const direction = new Vector2(g.attackDirX, lateralBias).normalize();
    const standoff = Player.PLAYER_RADIUS + Ball.BALL_RADIUS + 8;
    const approachTarget = clampToPlayablePitch(
        ballPos.sub(direction.scale(standoff)),
        field
    );
    return { direction, approachTarget };
}

/**
 * Computes a geometric spacing/coverage position for a support bot (strictly for
 * team spacing, loose-ball readiness, and defensive/attacking balance — no passing).
 * Uses `supportSlotIndex` for distinct lanes, `preferredFlankSign` hysteresis to
 * avoid centerline flip-flopping, and minimum teammate separation repulsion.
 */
export function computeSupportTarget(
    team: Team,
    ballPos: Vector2,
    supportSlotIndex: number,
    teammatePositions: readonly Vector2[],
    config: Pick<BotConfig, "supportOffset" | "minTeammateSeparation"> = DEFAULT_BOT_CONFIG,
    preferredFlankSign?: 1 | -1,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const g = getTeamGoalGeometry(team, field);
    const bounds = field.playableBounds;
    const centerY = field.center.y;
    const offset = config.supportOffset;

    // Determine pitch progress in [0, 1] from own goal (0) to opponent goal (1).
    const goalSpanX = Math.max(1, Math.abs(g.oppGoalCenter.x - g.ownGoalCenter.x));
    const progress = clamp(
        ((ballPos.x - g.ownGoalCenter.x) * g.attackDirX) / goalSpanX,
        0,
        1
    );

    // Choose the open vertical flank away from the ball; apply a 35px centerline
    // hysteresis band when preferredFlankSign is provided so a ball rolling near
    // centerY does not flip the support bot back and forth across the pitch.
    let primaryFlankSign: 1 | -1;
    if (
        preferredFlankSign !== undefined &&
        Math.abs(ballPos.y - centerY) < 35
    ) {
        primaryFlankSign = preferredFlankSign;
    } else {
        primaryFlankSign = ballPos.y >= centerY ? -1 : 1;
    }
    const laneSign = supportSlotIndex % 2 === 0 ? primaryFlankSign : -primaryFlankSign;
    const depthMultiplier =
        supportSlotIndex === 0
            ? progress < 0.42
                ? -0.35 // Hold slightly deeper for defensive coverage in own half
                : progress > 0.72
                  ? -0.45 // Hold edge-of-box coverage for rebounds in opponent third
                  : 0.35
            : -0.55 - 0.25 * Math.floor(supportSlotIndex / 2);

    const yPad = Math.min(70, bounds.height * 0.25);
    const xPad = Math.min(90, bounds.width * 0.25);
    const rawX = ballPos.x + g.attackDirX * offset * depthMultiplier;
    const rawY =
        supportSlotIndex === 0
            ? clamp(
                  ballPos.y + laneSign * offset,
                  bounds.minY + yPad,
                  bounds.maxY - yPad
              )
            : clamp(
                  centerY + laneSign * (offset * 0.75),
                  bounds.minY + yPad,
                  bounds.maxY - yPad
              );

    let target = new Vector2(
        clamp(rawX, bounds.minX + xPad, bounds.maxX - xPad),
        rawY
    );

    // Keep support bot out of own immediate goal mouth.
    const distFromOwnGoal = target.sub(g.ownGoalCenter).length();
    if (distFromOwnGoal < 170) {
        const pushOut =
            distFromOwnGoal > 1e-6
                ? target.sub(g.ownGoalCenter).normalize()
                : new Vector2(g.attackDirX, laneSign * 0.5).normalize();
        target = g.ownGoalCenter.add(pushOut.scale(175));
    }

    // Apply deterministic repulsion from teammates within minTeammateSeparation.
    if (config.minTeammateSeparation > 0 && teammatePositions.length > 0) {
        let repulseX = 0;
        let repulseY = 0;
        for (const mate of teammatePositions) {
            const diff = target.sub(mate);
            const dist = diff.length();
            if (dist < config.minTeammateSeparation) {
                const pushMag = config.minTeammateSeparation - dist;
                const dir =
                    dist > 1e-6
                        ? diff.scale(1 / dist)
                        : new Vector2(g.attackDirX, laneSign).normalize();
                repulseX += dir.x * pushMag;
                repulseY += dir.y * pushMag;
            }
        }
        target = new Vector2(target.x + repulseX, target.y + repulseY);
    }

    return clampToPlayablePitch(target, field);
}

/**
 * Computes an arcing recovery waypoint around the ball when a bot is trapped on
 * the wrong side of the ball relative to its objective direction.
 */
export function computeRecoverWaypoint(
    botPos: Vector2,
    ballPos: Vector2,
    desiredForwardDir: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const bounds = field.playableBounds;
    const playerMinX = bounds.minX + PLAYER_WALL_MARGIN;
    const playerMaxX = bounds.maxX - PLAYER_WALL_MARGIN;
    const playerMinY = bounds.minY + PLAYER_WALL_MARGIN;
    const playerMaxY = bounds.maxY - PLAYER_WALL_MARGIN;
    const fwd =
        desiredForwardDir.length() > 1e-6
            ? desiredForwardDir.normalize()
            : new Vector2(1, 0);
    // Two perpendicular detour directions around the ball.
    const perpA = new Vector2(-fwd.y, fwd.x);
    const perpB = new Vector2(fwd.y, -fwd.x);
    const radius = Player.PLAYER_RADIUS + Ball.BALL_RADIUS + 42;

    const candA = ballPos.add(perpA.scale(radius)).sub(fwd.scale(24));
    const candB = ballPos.add(perpB.scale(radius)).sub(fwd.scale(24));

    const scoreCandidate = (p: Vector2): number => {
        let nearWall: boolean;
        if (field.hasFlatEndlines) {
            const wallMargin = Math.min(
                p.x - playerMinX,
                playerMaxX - p.x,
                p.y - playerMinY,
                playerMaxY - p.y
            );
            nearWall = wallMargin < 15;
        } else {
            // Curved fields (e.g. EllipticalField): check true field-aware clearance
            // rather than rectangular AABB bounds so detours arc inward away from
            // curved walls instead of clipping into them.
            const insetPoint = field.clampPlayablePoint(
                p,
                PLAYER_WALL_MARGIN + 15
            );
            nearWall = insetPoint.sub(p).lengthSq() > 1e-6;
        }
        const penalty = nearWall ? 400 : 0;
        return p.sub(botPos).length() + penalty;
    };

    const chosen = scoreCandidate(candA) <= scoreCandidate(candB) ? candA : candB;
    return clampToPlayablePitch(chosen, field);
}

/**
 * Returns which of the playable pitch corner danger regions contains `ballPos`,
 * or `null` if the ball is outside all corner regions (or the field has no corners).
 */
export function detectPitchCorner(
    ballPos: Vector2,
    cornerMargin = DEFAULT_BOT_CONFIG.cornerDangerMargin,
    field: PlayField = DEFAULT_PLAY_FIELD
): PitchCornerId | null {
    return field.detectCorner(ballPos, cornerMargin);
}

/**
 * Returns the exact playable pitch vertex coordinate for the given corner.
 */
export function getCornerPoint(
    corner: PitchCornerId,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const point = field.getCornerPoint(corner);
    if (point !== null) {
        return point;
    }
    const { minX, maxX, minY, maxY } = field.playableBounds;
    switch (corner) {
        case "TOP_LEFT":
            return new Vector2(minX, minY);
        case "TOP_RIGHT":
            return new Vector2(maxX, minY);
        case "BOTTOM_LEFT":
            return new Vector2(minX, maxY);
        case "BOTTOM_RIGHT":
            return new Vector2(maxX, maxY);
    }
}

/**
 * Returns the unit vector pointing diagonally inward from `corner` toward open pitch space.
 */
export function getCornerInwardDirection(corner: PitchCornerId): Vector2 {
    switch (corner) {
        case "TOP_LEFT":
            return new Vector2(1, 1).normalize();
        case "TOP_RIGHT":
            return new Vector2(-1, 1).normalize();
        case "BOTTOM_LEFT":
            return new Vector2(1, -1).normalize();
        case "BOTTOM_RIGHT":
            return new Vector2(-1, -1).normalize();
    }
}

/**
 * Computes a clamped open-pitch retreat target away from both the trapped ball
 * and the corner walls so the yielding bot creates clear space for another player.
 */
export function computeCornerRetreatTarget(
    corner: PitchCornerId,
    ballPos: Vector2,
    botPos: Vector2,
    retreatDistance = DEFAULT_BOT_CONFIG.cornerRecoveryRetreatDistance,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const inward = getCornerInwardDirection(corner);
    const awayRaw = botPos.sub(ballPos);
    const awayDir = awayRaw.length() > 1e-3 ? awayRaw.normalize() : inward;

    let retreatDir = inward.scale(0.65).add(awayDir.scale(0.35));
    if (retreatDir.length() < 1e-3 || retreatDir.normalize().dot(inward) < 0.35) {
        retreatDir = inward;
    } else {
        retreatDir = retreatDir.normalize();
    }

    return clampToPlayablePitch(
        ballPos.add(retreatDir.scale(Math.max(Player.PLAYER_RADIUS * 4, retreatDistance))),
        field
    );
}

/**
 * Selects the single least-favourably-positioned bot among `candidates` to yield
 * during a corner deadlock. Higher unfavourability score = preferred to yield:
 * - further from the ball,
 * - pushing/pinning the ball deeper into the corner vertex,
 * - facing the corner endline rather than clearing inward,
 * - risking an own goal if kicking.
 * Deterministic tie-breaking by entity ID.
 */
export function selectCornerYieldBot(
    corner: PitchCornerId,
    ballPos: Vector2,
    candidates: readonly PlayerData[],
    field: PlayField = DEFAULT_PLAY_FIELD
): PlayerData | null {
    if (candidates.length === 0) {
        return null;
    }

    const inward = getCornerInwardDirection(corner);
    let worstBot: PlayerData | null = null;
    let worstScore = -Infinity;

    for (const bot of candidates) {
        const botPos = bot.body.physicsPosition;
        const toBall = ballPos.sub(botPos);
        const distToBall = toBall.length();
        const toBallDir =
            distToBall > 1e-6 ? toBall.scale(1 / distToBall) : inward.scale(-1);
        const g = getTeamGoalGeometry(bot.team, field);
        const shotEval = evaluateShootingAngle(
            bot.team,
            botPos,
            ballPos,
            undefined,
            field
        );

        // Negative dot with inward means the bot is pushing the ball deeper into the corner.
        const inwardProgress = toBallDir.dot(inward);
        const cornerPinPenalty = Math.max(0, -inwardProgress) * 55;

        // Bot on the wrong side of the ball relative to its team's attack direction.
        const attackProgress = toBallDir.x * g.attackDirX;
        const wrongSidePenalty = Math.max(0, -attackProgress) * 40;

        // Team whose natural forward direction pushes into the corner endline (attacking)
        // has less escape leverage than the defending team clearing inward.
        const endlinePinBias = -(g.attackDirX * inward.x) * 20;

        const ownGoalPenalty = shotEval.wouldShootTowardOwnGoal ? 35 : 0;

        const unfavourabilityScore =
            distToBall +
            cornerPinPenalty +
            wrongSidePenalty +
            endlinePinBias +
            ownGoalPenalty;

        if (
            worstBot === null ||
            unfavourabilityScore > worstScore + 1e-4 ||
            (Math.abs(unfavourabilityScore - worstScore) <= 1e-4 &&
                bot.id.localeCompare(worstBot.id) > 0)
        ) {
            worstScore = unfavourabilityScore;
            worstBot = bot;
        }
    }

    return worstBot;
}

/**
 * Narrowly scoped check for unpinning a ball pressed flush against a team's own
 * endline (strictly outside the goal mouth with safety margin) where physical
 * player/ball radii prevent the defending bot from getting behind `ballPos.x`.
 * Never weakens `wouldShootTowardOwnGoal` and only permits kicks moving laterally
 * away from the own goal mouth or cleanly inward into the pitch.
 */
export function canExecuteEndlineUnpinKick(
    team: Team,
    _botPos: Vector2,
    ballPos: Vector2,
    shotEval: ShootingAngleEvaluation,
    field: PlayField = DEFAULT_PLAY_FIELD
): boolean {
    if (!field.hasFlatEndlines || shotEval.wouldShootTowardOwnGoal) {
        return false;
    }

    const g = getTeamGoalGeometry(team, field);
    const distToOwnEndline =
        (ballPos.x - g.ownGoalCenter.x) * g.attackDirX;
    if (distToOwnEndline < -Ball.BALL_RADIUS || distToOwnEndline > Ball.BALL_RADIUS + 8) {
        return false;
    }

    const postMargin = Ball.BALL_RADIUS * 2;
    const aboveGoalMouth = ballPos.y <= g.ownGoalTop.y - postMargin;
    const belowGoalMouth = ballPos.y >= g.ownGoalBottom.y + postMargin;
    if (!aboveGoalMouth && !belowGoalMouth) {
        return false;
    }

    const dir = shotEval.kickDirection;
    const inwardX = dir.x * g.attackDirX;
    if (aboveGoalMouth) {
        return (
            (dir.y <= -0.65 && inwardX >= -0.35) ||
            (inwardX >= 0.05 && dir.y <= 0.15)
        );
    }
    return (
        (dir.y >= 0.65 && inwardX >= -0.35) ||
        (inwardX >= 0.05 && dir.y >= -0.15)
    );
}

/**
 * Converts a continuous target point into discrete 8-directional WASD inputs
 * using light velocity damping to prevent overshoot and oscillation.
 */
export function steerTowardTarget(
    botPos: Vector2,
    botVel: Vector2,
    target: Vector2,
    arrivalRadius = 8
): Pick<PlayerInput, "up" | "down" | "left" | "right"> {
    const rawDiff = target.sub(botPos);
    if (rawDiff.lengthSq() <= arrivalRadius * arrivalRadius) {
        return { up: false, down: false, left: false, right: false };
    }

    // Damped lead vector accounts for Player.DECELERATION stopping distance.
    const damped = new Vector2(
        rawDiff.x - botVel.x * 0.08,
        rawDiff.y - botVel.y * 0.08
    );
    const steer = damped.lengthSq() > 4 ? damped : rawDiff;
    const len = steer.length();
    if (len < 1e-6) {
        return { up: false, down: false, left: false, right: false };
    }

    const ux = steer.x / len;
    const uy = steer.y / len;

    return {
        right: ux > OCTANT_AXIS_THRESHOLD,
        left: ux < -OCTANT_AXIS_THRESHOLD,
        down: uy > OCTANT_AXIS_THRESHOLD,
        up: uy < -OCTANT_AXIS_THRESHOLD,
    };
}

// ============================================================================
// Team Role Allocation & Per-Match BotManager
// ============================================================================

interface BotMemory {
    botId: string;
    team: Team;
    role: BotRole;
    fsmState: BotFsmState;
    goalkeeperMode: GoalkeeperMode;
    lockedNearPost: NearPostSide;
    supportSlotIndex: number;
    preferredFlankSign: 1 | -1;
    target: Vector2;
    kickCooldownRemaining: number;
    lastMoveDecisionTick: number;
    cachedMove: Pick<PlayerInput, "up" | "down" | "left" | "right">;
}

interface TeamAllocationMemory {
    lastAllocatedTick: number;
    attackerBotId: string | null;
    keeperBotId: string | null;
    clearerBotId: string | null;
    wasInDangerZone: boolean;
    wasInGoalThreat: boolean;
    allocationCount: number;
}

interface CornerDeadlockMemory {
    trackedCorner: PitchCornerId | null;
    anchorPos: Vector2 | null;
    trappedTicks: number;
    yieldingBotId: string | null;
    recoveryCorner: PitchCornerId | null;
    recoveryAnchorPos: Vector2 | null;
    recoveryRetreatTarget: Vector2 | null;
    recoveryTicksRemaining: number;
    cooldownTicksRemaining: number;
}

/** Tracks a ball held in place in open play by two bots kicking against each other. */
interface OpenPlayStallMemory {
    anchorPos: Vector2 | null;
    stalledTicks: number;
}

interface MatchBotContext {
    lastPhase: GameState | null;
    playingTicksElapsed: number;
    bots: Map<string, BotMemory>;
    humanPassiveTicksById: Map<string, number>;
    teamAllocations: Record<Team, TeamAllocationMemory>;
    cornerDeadlock: CornerDeadlockMemory;
    openPlayStall: OpenPlayStallMemory;
    allBotsIdleTicks: number;
    stallDiagActive: boolean;
    stallDiagEvents: BotStallDiagnosticEvent[];
}

function isBotDiagEnabled(): boolean {
    return process.env.TBG_BOT_DIAG === "1";
}

function createTeamAllocationMemory(): TeamAllocationMemory {
    return {
        lastAllocatedTick: -Infinity,
        attackerBotId: null,
        keeperBotId: null,
        clearerBotId: null,
        wasInDangerZone: false,
        wasInGoalThreat: false,
        allocationCount: 0,
    };
}

function createCornerDeadlockMemory(): CornerDeadlockMemory {
    return {
        trackedCorner: null,
        anchorPos: null,
        trappedTicks: 0,
        yieldingBotId: null,
        recoveryCorner: null,
        recoveryAnchorPos: null,
        recoveryRetreatTarget: null,
        recoveryTicksRemaining: 0,
        cooldownTicksRemaining: 0,
    };
}

export class BotManager {
    private readonly config: BotConfig;
    private readonly matchContexts = new Map<string, MatchBotContext>();

    constructor(config?: Partial<BotConfig>) {
        this.config = normalizeBotConfig(config);
    }

    public getConfig(): Readonly<BotConfig> {
        return { ...this.config };
    }

    public cleanupMatch(matchId: string): void {
        this.matchContexts.delete(matchId);
    }

    public resetAll(): void {
        this.matchContexts.clear();
    }

    public getMatchBotStates(matchId: string): BotInspectionState[] {
        const ctx = this.matchContexts.get(matchId);
        if (!ctx) {
            return [];
        }
        return Array.from(ctx.bots.values(), (b) => ({
            botId: b.botId,
            team: b.team,
            role: b.role,
            fsmState: b.fsmState,
            target: { x: b.target.x, y: b.target.y },
            kickCooldownRemaining: b.kickCooldownRemaining,
            goalkeeperMode: b.goalkeeperMode,
            nearPost: b.lockedNearPost,
        }));
    }

    public getCornerDeadlockState(
        matchId: string
    ): CornerDeadlockInspectionState | null {
        const ctx = this.matchContexts.get(matchId);
        if (!ctx) {
            return null;
        }
        const dl = ctx.cornerDeadlock;
        return {
            trackedCorner: dl.trackedCorner,
            trappedTicks: dl.trappedTicks,
            recoveryActive: dl.yieldingBotId !== null,
            yieldingBotId: dl.yieldingBotId,
            recoveryTicksRemaining: dl.recoveryTicksRemaining,
            cooldownTicksRemaining: dl.cooldownTicksRemaining,
        };
    }

    public getTeamAllocationCount(matchId: string, team: Team): number {
        const ctx = this.matchContexts.get(matchId);
        return ctx ? ctx.teamAllocations[team].allocationCount : 0;
    }

    public getStallDiagnostics(
        matchId: string
    ): readonly BotStallDiagnosticEvent[] {
        const ctx = this.matchContexts.get(matchId);
        return ctx ? ctx.stallDiagEvents.slice() : [];
    }

    /**
     * Computes authoritative `PlayerInput` objects for every currently
     * AI-controlled entity in `aiControlledEntityIds` and writes them into
     * `inputs` strictly for those entities (never modifying human-controlled
     * entries). Distinguishes AI-controlled entities from human-controlled
     * entities purely by membership in `aiControlledEntityIds`, remaining
     * compatible with dynamic controller switching.
     */
    public updateMatchBots(
        matchId: string,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>,
        inputs: PlayerInputs,
        tick: number,
        _dt: number
    ): void {
        if (aiControlledEntityIds.size === 0) {
            return;
        }

        const ctx = this.getOrCreateContext(matchId);
        const phase = game.matchState.state;
        const field = game.field;

        // Prune entities no longer AI-controlled and register any newly AI-controlled entities.
        for (const existingId of ctx.bots.keys()) {
            if (
                !aiControlledEntityIds.has(existingId) ||
                !game.players.has(existingId)
            ) {
                ctx.bots.delete(existingId);
            }
        }
        for (const entityId of aiControlledEntityIds) {
            const pData = game.players.get(entityId);
            if (!pData) {
                continue;
            }
            if (!ctx.bots.has(entityId)) {
                ctx.bots.set(entityId, {
                    botId: entityId,
                    team: pData.team,
                    role: "SUPPORT_SPACING",
                    fsmState: "SUPPORT",
                    goalkeeperMode: "NORMAL",
                    lockedNearPost: null,
                    supportSlotIndex: 0,
                    preferredFlankSign:
                        pData.body.physicsPosition.y >= field.center.y ? 1 : -1,
                    target: new Vector2(
                        pData.body.physicsPosition.x,
                        pData.body.physicsPosition.y
                    ),
                    kickCooldownRemaining: 0,
                    lastMoveDecisionTick: -Infinity,
                    cachedMove: {
                        up: false,
                        down: false,
                        left: false,
                        right: false,
                    },
                });
            }
        }

        // Handle non-PLAYING states cleanly: output neutral inputs and reset kickoff delay
        // and corner deadlock tracking.
        if (phase !== GameState.PLAYING) {
            ctx.lastPhase = phase;
            ctx.playingTicksElapsed = 0;
            ctx.cornerDeadlock = createCornerDeadlockMemory();
            ctx.openPlayStall = { anchorPos: null, stalledTicks: 0 };
            ctx.humanPassiveTicksById.clear();
            ctx.allBotsIdleTicks = 0;
            ctx.stallDiagActive = false;
            for (const bot of ctx.bots.values()) {
                bot.kickCooldownRemaining = 0;
                bot.goalkeeperMode = "NORMAL";
                bot.lockedNearPost = null;
                bot.lastMoveDecisionTick = -Infinity;
                bot.cachedMove = {
                    up: false,
                    down: false,
                    left: false,
                    right: false,
                };
                inputs.set(bot.botId, createNeutralInput());
            }
            ctx.teamAllocations.RED.lastAllocatedTick = -Infinity;
            ctx.teamAllocations.BLUE.lastAllocatedTick = -Infinity;
            ctx.teamAllocations.RED.wasInDangerZone = false;
            ctx.teamAllocations.BLUE.wasInDangerZone = false;
            ctx.teamAllocations.RED.wasInGoalThreat = false;
            ctx.teamAllocations.BLUE.wasInGoalThreat = false;
            return;
        }

        // Reset reaction delay, deadlock tracker, & force fresh role allocation when entering PLAYING.
        if (ctx.lastPhase !== GameState.PLAYING) {
            ctx.lastPhase = GameState.PLAYING;
            ctx.playingTicksElapsed = 0;
            ctx.cornerDeadlock = createCornerDeadlockMemory();
            ctx.openPlayStall = { anchorPos: null, stalledTicks: 0 };
            ctx.humanPassiveTicksById.clear();
            ctx.allBotsIdleTicks = 0;
            ctx.stallDiagActive = false;
            ctx.teamAllocations.RED.lastAllocatedTick = -Infinity;
            ctx.teamAllocations.BLUE.lastAllocatedTick = -Infinity;
            ctx.teamAllocations.RED.wasInDangerZone = false;
            ctx.teamAllocations.BLUE.wasInDangerZone = false;
            ctx.teamAllocations.RED.wasInGoalThreat = false;
            ctx.teamAllocations.BLUE.wasInGoalThreat = false;
        }

        const currentPlayTick = ctx.playingTicksElapsed;
        ctx.playingTicksElapsed += 1;

        // Track corner deadlocks, open-play stalls, and human close-control activity
        // strictly during active PLAYING ticks after kickoff delay.
        if (currentPlayTick >= this.config.reactionDelayTicks) {
            this.updateCornerDeadlock(ctx, game, aiControlledEntityIds);
            this.updateOpenPlayStall(ctx, game.ball.physicsPosition, field);
            this.updateHumanActivityTracking(
                ctx,
                game,
                aiControlledEntityIds,
                inputs
            );
        }

        // Allocate roles per team (recalculated every roleUpdateIntervalTicks, or on kickoff/recovery).
        for (const team of ["RED", "BLUE"] as const) {
            this.maybeAllocateTeamRoles(
                ctx,
                game,
                aiControlledEntityIds,
                inputs,
                team,
                tick
            );
        }

        // Reaction delay at kickoff: hold neutral inputs for reactionDelayTicks.
        if (currentPlayTick < this.config.reactionDelayTicks) {
            for (const bot of ctx.bots.values()) {
                inputs.set(bot.botId, createNeutralInput());
            }
            return;
        }

        // Execute individual bot FSMs and generate standard PlayerInput objects.
        for (const bot of ctx.bots.values()) {
            const playerData = game.players.get(bot.botId);
            if (!playerData) {
                continue;
            }
            const input = this.executeBotFsm(
                ctx,
                bot,
                playerData,
                game,
                tick
            );
            inputs.set(bot.botId, input);
        }

        this.updateStallDiagnostics(
            matchId,
            ctx,
            game,
            aiControlledEntityIds,
            inputs,
            tick
        );
    }

    private getOrCreateContext(matchId: string): MatchBotContext {
        let ctx = this.matchContexts.get(matchId);
        if (!ctx) {
            ctx = {
                lastPhase: null,
                playingTicksElapsed: 0,
                bots: new Map(),
                humanPassiveTicksById: new Map(),
                teamAllocations: {
                    RED: createTeamAllocationMemory(),
                    BLUE: createTeamAllocationMemory(),
                },
                cornerDeadlock: createCornerDeadlockMemory(),
                openPlayStall: { anchorPos: null, stalledTicks: 0 },
                allBotsIdleTicks: 0,
                stallDiagActive: false,
                stallDiagEvents: [],
            };
            this.matchContexts.set(matchId, ctx);
        }
        return ctx;
    }

    private updateCornerDeadlock(
        ctx: MatchBotContext,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>
    ): void {
        const dl = ctx.cornerDeadlock;
        const field = game.field;
        const ballPos = game.ball.physicsPosition;
        const currentCorner = detectPitchCorner(
            ballPos,
            this.config.cornerDangerMargin,
            field
        );

        // 1. Active corner recovery lifecycle.
        if (dl.yieldingBotId !== null) {
            dl.recoveryTicksRemaining -= 1;

            const yieldingBotInvalid =
                !aiControlledEntityIds.has(dl.yieldingBotId) ||
                !game.players.has(dl.yieldingBotId);
            const ballEscapedCorner =
                currentCorner === null ||
                (dl.recoveryCorner !== null &&
                    currentCorner !== dl.recoveryCorner);
            const ballMovedFar =
                dl.recoveryAnchorPos !== null &&
                ballPos.sub(dl.recoveryAnchorPos).length() >=
                    this.config.cornerRecoveryEscapeDistance;
            const timeoutExpired = dl.recoveryTicksRemaining <= 0;

            if (
                yieldingBotInvalid ||
                ballEscapedCorner ||
                ballMovedFar ||
                timeoutExpired
            ) {
                dl.yieldingBotId = null;
                dl.recoveryCorner = null;
                dl.recoveryAnchorPos = null;
                dl.recoveryRetreatTarget = null;
                dl.recoveryTicksRemaining = 0;
                dl.trackedCorner = null;
                dl.anchorPos = null;
                dl.trappedTicks = 0;
                dl.cooldownTicksRemaining =
                    this.config.cornerRecoveryCooldownTicks;
                ctx.teamAllocations.RED.lastAllocatedTick = -Infinity;
                ctx.teamAllocations.BLUE.lastAllocatedTick = -Infinity;
            }
            return;
        }

        // 2. Post-recovery re-trigger cooldown.
        if (dl.cooldownTicksRemaining > 0) {
            dl.cooldownTicksRemaining -= 1;
            dl.trackedCorner = null;
            dl.anchorPos = null;
            dl.trappedTicks = 0;
            return;
        }

        // 3. Ball outside all corner danger regions: reset deadlock tracking.
        if (currentCorner === null) {
            dl.trackedCorner = null;
            dl.anchorPos = null;
            dl.trappedTicks = 0;
            return;
        }

        // 4. Require active corner congestion (>= 2 entities within congestion radius,
        //    including >= 1 AI-controlled bot) BEFORE advancing the deadlock timer so
        //    a loose ball resting in an empty corner never accumulates deadlock ticks.
        const congestionRadiusSq =
            this.config.cornerCongestionRadius *
            this.config.cornerCongestionRadius;
        let congestedEntityCount = 0;
        const congestedAiBots: PlayerData[] = [];

        for (const pData of game.players.values()) {
            const distSq = pData.body.physicsPosition.sub(ballPos).lengthSq();
            if (distSq <= congestionRadiusSq) {
                congestedEntityCount += 1;
                if (aiControlledEntityIds.has(pData.id)) {
                    congestedAiBots.push(pData);
                }
            }
        }

        if (congestedEntityCount < 2 || congestedAiBots.length === 0) {
            dl.trackedCorner = null;
            dl.anchorPos = null;
            dl.trappedTicks = 0;
            return;
        }

        // 5. Track continuous congested trapped duration within ~1.5x ball radius of anchor.
        if (dl.trackedCorner !== currentCorner || dl.anchorPos === null) {
            dl.trackedCorner = currentCorner;
            dl.anchorPos = new Vector2(ballPos.x, ballPos.y);
            dl.trappedTicks = 1;
        } else {
            const displacement = ballPos.sub(dl.anchorPos).length();
            if (displacement > this.config.cornerDeadlockMovementThreshold) {
                dl.anchorPos = new Vector2(ballPos.x, ballPos.y);
                dl.trappedTicks = 0;
                return;
            }
            dl.trappedTicks = Math.min(
                dl.trappedTicks + 1,
                this.config.cornerDeadlockDurationTicks
            );
        }

        if (dl.trappedTicks < this.config.cornerDeadlockDurationTicks) {
            return;
        }

        // 6. Deadlock confirmed under congestion: pick exactly one bot to yield.
        const chosen = selectCornerYieldBot(
            currentCorner,
            ballPos,
            congestedAiBots,
            field
        );
        if (!chosen) {
            return;
        }

        dl.yieldingBotId = chosen.id;
        dl.recoveryCorner = currentCorner;
        dl.recoveryAnchorPos = new Vector2(ballPos.x, ballPos.y);
        dl.recoveryRetreatTarget = computeCornerRetreatTarget(
            currentCorner,
            ballPos,
            chosen.body.physicsPosition,
            this.config.cornerRecoveryRetreatDistance,
            field
        );
        dl.recoveryTicksRemaining = this.config.cornerRecoveryDurationTicks;

        const chosenMem = ctx.bots.get(chosen.id);
        if (chosenMem) {
            chosenMem.lastMoveDecisionTick = -Infinity;
        }
        ctx.teamAllocations[chosen.team].lastAllocatedTick = -Infinity;
    }

    private updateOpenPlayStall(
        ctx: MatchBotContext,
        ballPos: Vector2,
        field: PlayField
    ): void {
        const stall = ctx.openPlayStall;
        const inCorner =
            detectPitchCorner(
                ballPos,
                this.config.cornerDangerMargin,
                field
            ) !== null;
        if (
            inCorner ||
            stall.anchorPos === null ||
            ballPos.sub(stall.anchorPos).length() > OPEN_PLAY_STALL_RADIUS
        ) {
            stall.anchorPos = inCorner ? null : ballPos;
            stall.stalledTicks = 0;
            return;
        }
        stall.stalledTicks += 1;
    }

    /**
     * Tracks per-human passivity within close-control range of the ball so a
     * stationary or retreating human cannot indefinitely suppress bot attackers
     * or defensive clearers, while still giving brief aim/control grace to a
     * human right next to the ball.
     */
    private updateHumanActivityTracking(
        ctx: MatchBotContext,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>,
        inputs: PlayerInputs
    ): void {
        for (const trackedId of ctx.humanPassiveTicksById.keys()) {
            if (
                aiControlledEntityIds.has(trackedId) ||
                !game.players.has(trackedId)
            ) {
                ctx.humanPassiveTicksById.delete(trackedId);
            }
        }

        const ballPos = game.ball.physicsPosition;
        const closeControlRadius = Math.min(
            this.config.humanCloseControlRadius,
            this.config.humanPriorityRadius
        );
        const timeoutTicks = this.config.humanPassiveTimeoutTicks;

        for (const pData of game.players.values()) {
            if (aiControlledEntityIds.has(pData.id)) {
                continue;
            }
            const toBall = ballPos.sub(pData.body.physicsPosition);
            const dist = toBall.length();
            if (dist > closeControlRadius) {
                ctx.humanPassiveTicksById.delete(pData.id);
                continue;
            }

            const prev = ctx.humanPassiveTicksById.get(pData.id) ?? 0;
            const humanInput = inputs.get(pData.id);
            const hasExplicitNeutralInput =
                humanInput !== undefined &&
                !humanInput.up &&
                !humanInput.down &&
                !humanInput.left &&
                !humanInput.right &&
                !humanInput.kick;

            // If a human already timed out as passive and is still sending neutral
            // input, ignore residual collision knockback (e.g., being brushed by a
            // teammate bot heading for the ball) until the human actually provides input.
            if (prev > timeoutTicks && hasExplicitNeutralInput) {
                continue;
            }

            const speed = pData.body.velocity.length();
            const approachSpeed =
                dist > 1e-6
                    ? pData.body.velocity.dot(toBall.scale(1 / dist))
                    : 0;

            if (
                approachSpeed > HUMAN_APPROACH_SPEED_MIN ||
                (speed > HUMAN_ACTIVE_CONTEST_SPEED_MIN &&
                    approachSpeed >= HUMAN_RETREAT_SPEED_THRESHOLD)
            ) {
                ctx.humanPassiveTicksById.set(pData.id, 0);
            } else if (approachSpeed < HUMAN_RETREAT_SPEED_THRESHOLD) {
                const expired = timeoutTicks + 1;
                ctx.humanPassiveTicksById.set(pData.id, expired);
                if (prev <= timeoutTicks) {
                    ctx.teamAllocations[pData.team].lastAllocatedTick =
                        -Infinity;
                }
            } else {
                const next = Math.min(prev + 1, timeoutTicks + 1);
                ctx.humanPassiveTicksById.set(pData.id, next);
                // Force immediate role reallocation on the exact tick passivity expires.
                if (prev <= timeoutTicks && next > timeoutTicks) {
                    ctx.teamAllocations[pData.team].lastAllocatedTick =
                        -Infinity;
                }
            }
        }
    }

    /**
     * Bounded, transition-triggered stall detector. Zero allocations on normal
     * ticks; records a compact snapshot only when all AI bots remain stationary
     * with neutral inputs for BOT_STALL_DIAG_THRESHOLD_TICKS (1.0 s) and once
     * again when movement resumes. Logs only when `TBG_BOT_DIAG=1`.
     */
    private updateStallDiagnostics(
        matchId: string,
        ctx: MatchBotContext,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>,
        inputs: PlayerInputs,
        tick: number
    ): void {
        if (ctx.bots.size === 0) {
            ctx.allBotsIdleTicks = 0;
            ctx.stallDiagActive = false;
            return;
        }

        let allBotsIdle = true;
        for (const bot of ctx.bots.values()) {
            const pData = game.players.get(bot.botId);
            const inp = inputs.get(bot.botId);
            if (!pData || !inp) {
                continue;
            }
            if (
                inp.up ||
                inp.down ||
                inp.left ||
                inp.right ||
                inp.kick ||
                pData.body.velocity.lengthSq() >= BOT_IDLE_SPEED_SQ_THRESHOLD
            ) {
                allBotsIdle = false;
                break;
            }
        }

        if (allBotsIdle) {
            ctx.allBotsIdleTicks += 1;
            if (
                !ctx.stallDiagActive &&
                ctx.allBotsIdleTicks >= BOT_STALL_DIAG_THRESHOLD_TICKS
            ) {
                ctx.stallDiagActive = true;
                this.pushStallDiagEvent(
                    "STALL_DETECTED",
                    matchId,
                    ctx,
                    game,
                    aiControlledEntityIds,
                    tick
                );
            }
        } else {
            if (ctx.stallDiagActive) {
                this.pushStallDiagEvent(
                    "STALL_CLEARED",
                    matchId,
                    ctx,
                    game,
                    aiControlledEntityIds,
                    tick
                );
                ctx.stallDiagActive = false;
            }
            ctx.allBotsIdleTicks = 0;
        }
    }

    private pushStallDiagEvent(
        kind: "STALL_DETECTED" | "STALL_CLEARED",
        matchId: string,
        ctx: MatchBotContext,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>,
        tick: number
    ): void {
        const ballPos = game.ball.physicsPosition;
        const bots: BotStallDiagnosticEvent["bots"][number][] = [];
        for (const bot of ctx.bots.values()) {
            const pData = game.players.get(bot.botId);
            if (!pData) continue;
            bots.push({
                botId: bot.botId,
                team: bot.team,
                role: bot.role,
                fsmState: bot.fsmState,
                distToTarget: Math.round(
                    pData.body.physicsPosition.sub(bot.target).length()
                ),
                distToBall: Math.round(
                    pData.body.physicsPosition.sub(ballPos).length()
                ),
            });
        }
        const humans: BotStallDiagnosticEvent["humans"][number][] = [];
        for (const pData of game.players.values()) {
            if (aiControlledEntityIds.has(pData.id)) continue;
            humans.push({
                id: pData.id,
                team: pData.team,
                distToBall: Math.round(
                    pData.body.physicsPosition.sub(ballPos).length()
                ),
                speed: Math.round(pData.body.velocity.length()),
                passiveTicks: ctx.humanPassiveTicksById.get(pData.id) ?? 0,
            });
        }

        const event: BotStallDiagnosticEvent = {
            kind,
            matchId,
            tick,
            stalledTicks: ctx.allBotsIdleTicks,
            ballPos: {
                x: Math.round(ballPos.x),
                y: Math.round(ballPos.y),
            },
            ballSpeed: Math.round(game.ball.velocity.length()),
            aiCount: ctx.bots.size,
            bots,
            humans,
        };

        ctx.stallDiagEvents.push(event);
        if (ctx.stallDiagEvents.length > BOT_STALL_DIAG_MAX_EVENTS) {
            ctx.stallDiagEvents.shift();
        }
        if (isBotDiagEnabled()) {
            console.warn(`[BotDiag] ${kind}`, JSON.stringify(event));
        }
    }

    private maybeAllocateTeamRoles(
        ctx: MatchBotContext,
        game: Game,
        aiControlledEntityIds: ReadonlySet<string>,
        inputs: PlayerInputs,
        team: Team,
        tick: number
    ): void {
        const teamMem = ctx.teamAllocations[team];
        const field = game.field;
        const ballPos = game.ball.physicsPosition;
        const ballVel = game.ball.velocity;
        const g = getTeamGoalGeometry(team, field);

        const teamBots: PlayerData[] = [];
        const teamHumans: PlayerData[] = [];
        for (const pData of game.players.values()) {
            if (pData.team !== team) {
                continue;
            }
            if (aiControlledEntityIds.has(pData.id)) {
                teamBots.push(pData);
            } else {
                teamHumans.push(pData);
            }
        }

        const distBallToOwnGoal = ballPos.sub(g.ownGoalCenter).length();
        const ballInDangerZone =
            distBallToOwnGoal <= this.config.defensiveDangerRadius;
        const teamGoalThreatEval = assessGoalkeeperThreat(
            team,
            ballPos,
            ballVel,
            g.ownGoalCenter,
            new Vector2(0, 0),
            field,
            this.config.maxDefensiveRadius
        );
        const goalThreatActive =
            teamGoalThreatEval.shotThreat ||
            (teamGoalThreatEval.wallGlideThreat && !field.hasFlatEndlines);
        const urgentDanger =
            (ballInDangerZone && !teamMem.wasInDangerZone) ||
            (goalThreatActive && !teamMem.wasInGoalThreat);
        teamMem.wasInDangerZone = ballInDangerZone;
        teamMem.wasInGoalThreat = goalThreatActive;

        if (teamBots.length === 0) {
            teamMem.attackerBotId = null;
            teamMem.keeperBotId = null;
            teamMem.clearerBotId = null;
            return;
        }

        const intervalElapsed =
            tick - teamMem.lastAllocatedTick >=
            this.config.roleUpdateIntervalTicks;

        const yieldingBotId = ctx.cornerDeadlock.yieldingBotId;
        const yieldingMismatch = teamBots.some((b) => {
            const mem = ctx.bots.get(b.id);
            const shouldYield = b.id === yieldingBotId;
            return mem ? (mem.role === "RECOVER") !== shouldYield : false;
        });

        // Also reallocate immediately if any incumbent entity changed control
        // (dynamic controller switching), corner yield state changed, or danger urgently arose
        // on the rising edge of entering the defensive danger zone.
        const incumbentChanged =
            (teamMem.attackerBotId !== null &&
                (!aiControlledEntityIds.has(teamMem.attackerBotId) ||
                    teamMem.attackerBotId === yieldingBotId)) ||
            (teamMem.keeperBotId !== null &&
                (!aiControlledEntityIds.has(teamMem.keeperBotId) ||
                    teamMem.keeperBotId === yieldingBotId)) ||
            (teamMem.clearerBotId !== null &&
                (!aiControlledEntityIds.has(teamMem.clearerBotId) ||
                    teamMem.clearerBotId === yieldingBotId));
        if (
            !intervalElapsed &&
            !urgentDanger &&
            !incumbentChanged &&
            !yieldingMismatch
        ) {
            return;
        }

        teamMem.lastAllocatedTick = tick;
        teamMem.allocationCount += 1;

        // Deterministic ordering by entity ID for tie-breaking.
        teamBots.sort((a, b) => a.id.localeCompare(b.id));

        const assignedRoles = new Map<string, BotRole>();
        const eligibleBots: PlayerData[] = [];
        for (const bot of teamBots) {
            if (bot.id === yieldingBotId) {
                assignedRoles.set(bot.id, "RECOVER");
                if (teamMem.attackerBotId === bot.id) teamMem.attackerBotId = null;
                if (teamMem.keeperBotId === bot.id) teamMem.keeperBotId = null;
                if (teamMem.clearerBotId === bot.id) teamMem.clearerBotId = null;
            } else {
                eligibleBots.push(bot);
            }
        }

        if (eligibleBots.length === 0) {
            teamMem.attackerBotId = null;
            teamMem.keeperBotId = null;
            teamMem.clearerBotId = null;
            this.commitRoles(ctx, teamBots, assignedRoles);
            return;
        }

        // 1. Evaluate whether a human-controlled teammate has primary attacking priority.
        // Only grant priority when the human is actively approaching the ball or actively
        // contesting within close-control range (with a short passive grace window so brief
        // pauses to aim or controller switches do not abruptly steal the ball, while
        // stationary/passive or retreating humans never indefinitely stall bots).
        let closestBotDist = Infinity;
        for (const bot of eligibleBots) {
            const d = bot.body.physicsPosition.sub(ballPos).length();
            if (d < closestBotDist) {
                closestBotDist = d;
            }
        }

        const closeControlRadius = Math.min(
            this.config.humanCloseControlRadius,
            this.config.humanPriorityRadius
        );
        let humanHasAttackPriority = false;
        let closestActiveHumanDist = Infinity;
        for (const human of teamHumans) {
            const passiveTicks = ctx.humanPassiveTicksById.get(human.id) ?? 0;
            const humanInput = inputs.get(human.id);
            const hasExplicitNeutralInput =
                humanInput !== undefined &&
                !humanInput.up &&
                !humanInput.down &&
                !humanInput.left &&
                !humanInput.right &&
                !humanInput.kick;
            if (
                passiveTicks > this.config.humanPassiveTimeoutTicks &&
                hasExplicitNeutralInput
            ) {
                continue;
            }

            const toBall = ballPos.sub(human.body.physicsPosition);
            const dist = toBall.length();
            const speed = human.body.velocity.length();
            const approachSpeed =
                dist > 1e-6
                    ? human.body.velocity.dot(toBall.scale(1 / dist))
                    : 0;
            const humanMovingAway =
                approachSpeed < HUMAN_RETREAT_SPEED_THRESHOLD;
            const humanActivelyApproaching =
                dist <= this.config.humanPriorityRadius &&
                approachSpeed > HUMAN_APPROACH_SPEED_MIN;
            const humanActivelyContestingClose =
                dist <= closeControlRadius &&
                dist <= closestBotDist + 40 &&
                !humanMovingAway &&
                (speed > HUMAN_ACTIVE_CONTEST_SPEED_MIN ||
                    passiveTicks <= this.config.humanPassiveTimeoutTicks);

            if (humanActivelyApproaching || humanActivelyContestingClose) {
                humanHasAttackPriority = true;
                if (dist < closestActiveHumanDist) {
                    closestActiveHumanDist = dist;
                }
            }
        }

        // 2. Single-bot team handling (no permanent goalkeeper; dynamically adapts to ball & teammates).
        if (eligibleBots.length === 1) {
            const soleBot = eligibleBots[0];
            const botPos = soleBot.body.physicsPosition;
            const soleBotDistToBall = botPos.sub(ballPos).length();
            const botAheadOfBall =
                (botPos.x - ballPos.x) * g.attackDirX > Player.PLAYER_RADIUS;
            const ballHeadingToOwnGoal =
                distBallToOwnGoal > 1e-6 &&
                ballVel.dot(g.ownGoalCenter.sub(ballPos).normalize()) > 90;
            const wasDefendingOrClearing =
                teamMem.keeperBotId === soleBot.id ||
                teamMem.clearerBotId === soleBot.id;
            const nearOwnGoal =
                distBallToOwnGoal <=
                this.config.defensiveDangerRadius +
                    (wasDefendingOrClearing ? 45 : 0);
            const threateningCounter =
                (distBallToOwnGoal <= this.config.defensiveDangerRadius + 90 &&
                    ballHeadingToOwnGoal &&
                    botAheadOfBall) ||
                (goalThreatActive &&
                    (botAheadOfBall || soleBotDistToBall > 140));

            const yieldToHuman =
                humanHasAttackPriority &&
                (!nearOwnGoal ||
                    closestActiveHumanDist + 20 < soleBotDistToBall);

            if (yieldToHuman) {
                // Yield primary attack to human teammate; defend own half or support attack.
                const ballInOwnHalf =
                    (ballPos.x - field.center.x) * g.attackDirX <=
                    (teamMem.keeperBotId === soleBot.id ? 95 : 40);
                const role: BotRole = ballInOwnHalf
                    ? "GOALKEEPER_SWEEPER"
                    : "SUPPORT_SPACING";
                assignedRoles.set(soleBot.id, role);
                teamMem.keeperBotId =
                    role === "GOALKEEPER_SWEEPER" ? soleBot.id : null;
                teamMem.attackerBotId = null;
                teamMem.clearerBotId = null;
            } else if (nearOwnGoal) {
                // Near own goal: clear immediately if goal-side, else recover into Triangle of Defense.
                if (botAheadOfBall) {
                    assignedRoles.set(soleBot.id, "GOALKEEPER_SWEEPER");
                    teamMem.keeperBotId = soleBot.id;
                    teamMem.clearerBotId = null;
                    teamMem.attackerBotId = null;
                } else {
                    assignedRoles.set(soleBot.id, "CLEAR_BALL");
                    teamMem.clearerBotId = soleBot.id;
                    teamMem.keeperBotId = soleBot.id;
                    teamMem.attackerBotId = null;
                }
            } else if (threateningCounter) {
                assignedRoles.set(soleBot.id, "GOALKEEPER_SWEEPER");
                teamMem.keeperBotId = soleBot.id;
                teamMem.clearerBotId = null;
                teamMem.attackerBotId = null;
            } else {
                // Midfield or near opponent goal: actively intercept and attack.
                assignedRoles.set(soleBot.id, "PRESS_ATTACK");
                teamMem.attackerBotId = soleBot.id;
                teamMem.keeperBotId = null;
                teamMem.clearerBotId = null;
            }

            this.commitRoles(ctx, teamBots, assignedRoles);
            return;
        }

        // 3. Multi-bot team (2 or 3 AI-controlled entities):
        // No bot is permanently locked into goalkeeper; roles rotate dynamically with hysteresis.
        const wasClearing = teamMem.clearerBotId !== null;
        const stillInDanger =
            distBallToOwnGoal <=
            this.config.defensiveDangerRadius + (wasClearing ? 45 : 0);

        let clearerBot: PlayerData | null = null;
        let attackerBot: PlayerData | null = null;
        let keeperBot: PlayerData | null = null;

        // When an active shot or curved-wall glide threatens own goal, lock the
        // bot closest to ownGoalCenter into GOALKEEPER_SWEEPER FIRST so the keeper
        // never abandons the net just because teammates are further upfield.
        if (goalThreatActive) {
            let bestKeeperScore = Infinity;
            for (const bot of eligibleBots) {
                const dGoal = bot.body.physicsPosition
                    .sub(g.ownGoalCenter)
                    .length();
                const bonus =
                    bot.id === teamMem.keeperBotId
                        ? this.config.roleHysteresisDistance
                        : 0;
                if (dGoal - bonus < bestKeeperScore) {
                    bestKeeperScore = dGoal - bonus;
                    keeperBot = bot;
                }
            }
            if (keeperBot) {
                assignedRoles.set(keeperBot.id, "GOALKEEPER_SWEEPER");
            }
        }

        if (stillInDanger) {
            // Danger zone: closest remaining eligible bot clears; another bot covers Triangle of Defense.
            const clearCandidates = eligibleBots.filter(
                (b) => !assignedRoles.has(b.id)
            );
            let bestClearScore = Infinity;
            let bestClearCandidate: PlayerData | null = null;
            for (const bot of clearCandidates) {
                const d = bot.body.physicsPosition.sub(ballPos).length();
                const bonus =
                    bot.id === teamMem.clearerBotId
                        ? this.config.roleHysteresisDistance
                        : 0;
                const score = d - bonus;
                if (score < bestClearScore) {
                    bestClearScore = score;
                    bestClearCandidate = bot;
                }
            }
            if (bestClearCandidate) {
                const candidateActualDist =
                    bestClearCandidate.body.physicsPosition
                        .sub(ballPos)
                        .length();
                const humanAlreadyCloser =
                    humanHasAttackPriority &&
                    closestActiveHumanDist + 20 < candidateActualDist;
                if (!humanAlreadyCloser) {
                    clearerBot = bestClearCandidate;
                    assignedRoles.set(clearerBot.id, "CLEAR_BALL");
                }
            }

            // Assign remaining bot closest to own goal as GOALKEEPER_SWEEPER behind the clearer
            // (so two bots never chase the same ball inside the defensive box).
            if (!keeperBot) {
                const nonClearers = eligibleBots.filter(
                    (b) => !assignedRoles.has(b.id)
                );
                if (nonClearers.length > 0) {
                    let bestKeeperScore = Infinity;
                    for (const bot of nonClearers) {
                        const dGoal = bot.body.physicsPosition
                            .sub(g.ownGoalCenter)
                            .length();
                        const bonus =
                            bot.id === teamMem.keeperBotId
                                ? this.config.roleHysteresisDistance
                                : 0;
                        if (dGoal - bonus < bestKeeperScore) {
                            bestKeeperScore = dGoal - bonus;
                            keeperBot = bot;
                        }
                    }
                    if (keeperBot) {
                        assignedRoles.set(keeperBot.id, "GOALKEEPER_SWEEPER");
                    }
                }
            }
        } else {
            // Normal play (midfield / attacking):
            // Step A — Assign PRESS_ATTACK first to the closest available bot unless human claims priority.
            if (!humanHasAttackPriority) {
                const attackCandidates = eligibleBots.filter(
                    (b) => !assignedRoles.has(b.id)
                );
                let bestAttackScore = Infinity;
                for (const bot of attackCandidates) {
                    const distToBall = bot.body.physicsPosition
                        .sub(ballPos)
                        .length();
                    const bonus =
                        bot.id === teamMem.attackerBotId
                            ? this.config.roleHysteresisDistance
                            : 0;
                    const score = distToBall - bonus;
                    if (score < bestAttackScore) {
                        bestAttackScore = score;
                        attackerBot = bot;
                    }
                }
                if (attackerBot) {
                    assignedRoles.set(attackerBot.id, "PRESS_ATTACK");
                }
            }

            // Step B — Assign GOALKEEPER_SWEEPER to the remaining bot closest to own goal.
            if (!keeperBot) {
                const remainingForKeeper = eligibleBots.filter(
                    (b) => !assignedRoles.has(b.id)
                );
                if (remainingForKeeper.length > 0) {
                    let bestKeeperScore = Infinity;
                    for (const bot of remainingForKeeper) {
                        const distToOwnGoal = bot.body.physicsPosition
                            .sub(g.ownGoalCenter)
                            .length();
                        const bonus =
                            bot.id === teamMem.keeperBotId
                                ? this.config.roleHysteresisDistance
                                : 0;
                        const score = distToOwnGoal - bonus;
                        if (score < bestKeeperScore) {
                            bestKeeperScore = score;
                            keeperBot = bot;
                        }
                    }
                    if (keeperBot) {
                        assignedRoles.set(keeperBot.id, "GOALKEEPER_SWEEPER");
                    }
                }
            }
        }

        teamMem.clearerBotId = clearerBot ? clearerBot.id : null;
        teamMem.attackerBotId = attackerBot ? attackerBot.id : null;
        teamMem.keeperBotId = keeperBot ? keeperBot.id : null;

        // Step C — Any remaining eligible bots take SUPPORT_SPACING (spacing & coverage, no passing).
        for (const bot of eligibleBots) {
            if (!assignedRoles.has(bot.id)) {
                assignedRoles.set(bot.id, "SUPPORT_SPACING");
            }
        }

        this.commitRoles(ctx, teamBots, assignedRoles);
    }

    private commitRoles(
        ctx: MatchBotContext,
        teamBots: readonly PlayerData[],
        assignedRoles: ReadonlyMap<string, BotRole>
    ): void {
        let supportSlot = 0;
        for (const botData of teamBots) {
            const mem = ctx.bots.get(botData.id);
            if (!mem) {
                continue;
            }
            const nextRole = assignedRoles.get(botData.id) ?? "SUPPORT_SPACING";
            mem.role = nextRole;
            if (nextRole === "SUPPORT_SPACING") {
                mem.supportSlotIndex = supportSlot;
                supportSlot += 1;
            } else {
                mem.supportSlotIndex = 0;
            }
        }
    }

    private executeBotFsm(
        ctx: MatchBotContext,
        bot: BotMemory,
        playerData: PlayerData,
        game: Game,
        tick: number
    ): PlayerInput {
        if (bot.kickCooldownRemaining > 0) {
            bot.kickCooldownRemaining -= 1;
        }

        const field = game.field;
        const pos = playerData.body.physicsPosition;
        const vel = playerData.body.velocity;
        const ballPos = game.ball.physicsPosition;
        const ballVel = game.ball.velocity;
        const g = getTeamGoalGeometry(bot.team, field);
        const distToBallSq = ballPos.sub(pos).lengthSq();
        const distToBall = Math.sqrt(distToBallSq);

        // Collect all other teammates' positions for separation & support geometry.
        const teammatePositions: Vector2[] = [];
        for (const other of game.players.values()) {
            if (other.team === bot.team && other.id !== bot.botId) {
                teammatePositions.push(other.body.physicsPosition);
            }
        }

        // Determine desired FSM state from allocated role + wrong-side recovery check.
        const shotEval = evaluateShootingAngle(
            bot.team,
            pos,
            ballPos,
            this.config.shootingAlignmentToleranceRad,
            field
        );
        const endlineUnpinReady = canExecuteEndlineUnpinKick(
            bot.team,
            pos,
            ballPos,
            shotEval,
            field
        );
        const cornerForRebound = endlineUnpinReady
            ? detectPitchCorner(ballPos, Ball.BALL_RADIUS + 14, field)
            : null;
        const letCornerReboundClear =
            cornerForRebound !== null &&
            bot.kickCooldownRemaining >
                Math.max(0, this.config.kickCooldownTicks - 12);
        const onWrongSideOfBall =
            !endlineUnpinReady &&
            distToBall < 95 &&
            (pos.x - ballPos.x) * g.attackDirX > Player.PLAYER_RADIUS * 0.5;

        let target: Vector2;
        let arrivalRadius = 8;
        let wantKick = false;
        let urgentSteering = false;
        let gkImmuneToSeparation = false;

        if (bot.role !== "GOALKEEPER_SWEEPER") {
            bot.goalkeeperMode = "NORMAL";
            bot.lockedNearPost = null;
        }

        if (bot.role === "RECOVER") {
            // Corner deadlock yield: retreat away from the trapped corner ball without kicking.
            bot.fsmState = "RECOVER";
            const dl = ctx.cornerDeadlock;
            if (dl.recoveryRetreatTarget) {
                target = dl.recoveryRetreatTarget;
            } else {
                const corner =
                    dl.recoveryCorner ??
                    detectPitchCorner(
                        ballPos,
                        this.config.cornerDangerMargin,
                        field
                    ) ??
                    "TOP_LEFT";
                target = computeCornerRetreatTarget(
                    corner,
                    ballPos,
                    pos,
                    this.config.cornerRecoveryRetreatDistance,
                    field
                );
            }
            arrivalRadius = 10;
            wantKick = false;
        } else if (bot.role === "GOALKEEPER_SWEEPER") {
            const normalDefTarget = computeDefensiveTarget(
                bot.team,
                ballPos,
                this.config,
                field
            );
            const gkResult = computeGoalkeeperTarget(
                bot.team,
                ballPos,
                ballVel,
                pos,
                vel,
                normalDefTarget,
                field,
                this.config.maxDefensiveRadius,
                {
                    mode: bot.goalkeeperMode,
                    lockedNearPost: bot.lockedNearPost,
                }
            );
            bot.goalkeeperMode = gkResult.mode;
            bot.lockedNearPost = gkResult.selectedPost;

            const defTarget = gkResult.target;
            const toDefTarget = defTarget.sub(pos);
            const ballBlocksRetreat =
                onWrongSideOfBall &&
                distToBall < 70 &&
                toDefTarget.length() > 1e-6 &&
                ballPos.sub(pos).dot(toDefTarget) > 0;

            if (ballBlocksRetreat) {
                // Arc around the ball when retreating to the Triangle of Defense
                // so the keeper never accidentally dribbles the ball into its own net.
                bot.fsmState = "RECOVER";
                target = computeRecoverWaypoint(
                    pos,
                    ballPos,
                    new Vector2(g.attackDirX, 0),
                    field
                );
                arrivalRadius = 6;
            } else {
                bot.fsmState = "COVER_TRIANGLE";
                target = defTarget;
                arrivalRadius = gkResult.arrivalRadius;
                urgentSteering = gkResult.urgentSteering;
                gkImmuneToSeparation = gkResult.immuneToTeammateSeparation;

                // Opportunistic safe clear if the ball rolls directly into keeper's kick reach
                // and kicking sends it safely away from own goal.
                if (
                    distToBallSq <= KICK_REACH_SQ &&
                    ((!shotEval.wouldShootTowardOwnGoal &&
                        shotEval.kickDirection.x * g.attackDirX > 0.2) ||
                        endlineUnpinReady)
                ) {
                    wantKick = true;
                }
            }
        } else if (bot.role === "CLEAR_BALL") {
            const clearPlan = computeClearancePlan(bot.team, ballPos, field);
            if (onWrongSideOfBall) {
                bot.fsmState = "RECOVER";
                target = computeRecoverWaypoint(
                    pos,
                    ballPos,
                    clearPlan.direction,
                    field
                );
                arrivalRadius = 6;
            } else {
                bot.fsmState = "CLEAR_BALL";
                const distToApproach = pos
                    .sub(clearPlan.approachTarget)
                    .length();
                // Once behind the ball on clearance side (or aligned for an endline unpin),
                // drive directly through ball to kick; immediately after a corner wall-unpin
                // kick, briefly step clear so the bot does not body-block the wall rebound.
                target = letCornerReboundClear
                    ? clampToPlayablePitch(
                          ballPos.add(
                              getCornerInwardDirection(cornerForRebound!).scale(
                                  65
                              )
                          ),
                          field
                      )
                    : distToApproach < 24 || endlineUnpinReady
                      ? ballPos
                      : clearPlan.approachTarget;
                arrivalRadius = 2;

                if (
                    distToBallSq <= KICK_REACH_SQ &&
                    ((!shotEval.wouldShootTowardOwnGoal &&
                        shotEval.kickDirection.x * g.attackDirX > 0.15) ||
                        endlineUnpinReady)
                ) {
                    wantKick = true;
                }
            }
        } else if (bot.role === "PRESS_ATTACK") {
            const attackTarget = computeAttackTarget(
                bot.team,
                ballPos,
                this.config.attackPositioningOffset,
                field
            );
            const toGoal = g.oppGoalCenter.sub(ballPos);
            const forwardDir =
                toGoal.length() > 1e-6
                    ? toGoal.normalize()
                    : new Vector2(g.attackDirX, 0);

            if (onWrongSideOfBall) {
                bot.fsmState = "RECOVER";
                target = computeRecoverWaypoint(pos, ballPos, forwardDir, field);
                arrivalRadius = 6;
            } else {
                bot.fsmState = "ATTACK_TRIANGLE";
                const distToAttackTarget = pos.sub(attackTarget).length();
                const alignedForDrive =
                    shotEval.isAlignedToShoot ||
                    endlineUnpinReady ||
                    (distToAttackTarget < 34 &&
                        !shotEval.wouldShootTowardOwnGoal &&
                        shotEval.kickDirection.x * g.attackDirX > 0.3);

                // Move behind the ball first; once reasonably behind in the Triangle
                // of Attack, drive directly into the ball and shoot decisively.
                // After a corner wall-unpin kick, briefly step clear of the rebound path.
                target = letCornerReboundClear
                    ? clampToPlayablePitch(
                          ballPos.add(
                              getCornerInwardDirection(cornerForRebound!).scale(
                                  65
                              )
                          ),
                          field
                      )
                    : alignedForDrive
                      ? ballPos
                      : attackTarget;
                arrivalRadius = 2;

                if (
                    distToBallSq <= KICK_REACH_SQ &&
                    !shotEval.wouldShootTowardOwnGoal
                ) {
                    // Decisive shooting: take any viable shot directed toward the
                    // opponent's goal without waiting for perfect center alignment
                    // or an unobstructed lane.
                    const viableForwardShot =
                        shotEval.kickDirection.x * g.attackDirX >= 0.45 &&
                        shotEval.angularErrorRad <=
                            Math.max(
                                shotEval.goalConeHalfAngleRad +
                                    this.config.shootingAlignmentToleranceRad,
                                0.55
                            );
                    if (
                        shotEval.isAlignedToShoot ||
                        viableForwardShot ||
                        endlineUnpinReady
                    ) {
                        wantKick = true;
                    }
                }
            }
        } else {
            // SUPPORT_SPACING (spacing & pitch coverage only; no deliberate passing)
            bot.fsmState = "SUPPORT";
            if (Math.abs(ballPos.y - field.center.y) >= 35) {
                bot.preferredFlankSign = ballPos.y >= field.center.y ? -1 : 1;
            }
            target = computeSupportTarget(
                bot.team,
                ballPos,
                bot.supportSlotIndex,
                teammatePositions,
                this.config,
                bot.preferredFlankSign,
                field
            );
            arrivalRadius = 12;

            // Take an opportunistic goal-directed shot if a loose ball enters kick reach.
            if (
                distToBallSq <= KICK_REACH_SQ &&
                shotEval.isAlignedToShoot &&
                !shotEval.wouldShootTowardOwnGoal
            ) {
                wantKick = true;
            }
        }

        // Break an open-play stalemate, where opposing bots kick the ball back and forth
        // between them. Both step to the same side of the ball, so it comes out on the
        // other side, towards the middle, and neither team gains from it.
        if (
            ctx.openPlayStall.stalledTicks >= OPEN_PLAY_STALL_TICKS &&
            ctx.openPlayStall.stalledTicks % OPEN_PLAY_STALL_TICKS <
                OPEN_PLAY_SIDESTEP_TICKS &&
            distToBall < KICK_REACH * 1.5 &&
            (bot.role === "PRESS_ATTACK" || bot.role === "CLEAR_BALL") &&
            !onWrongSideOfBall
        ) {
            const side = ballPos.y > field.center.y ? 1 : -1;
            target = clampToPlayablePitch(
                new Vector2(
                    ballPos.x - g.attackDirX * (Player.PLAYER_RADIUS + 2),
                    ballPos.y + side * (Player.PLAYER_RADIUS + 2)
                ),
                field
            );
        }

        // Apply subtle teammate avoidance during movement to prevent clumping.
        // Exempt active goalkeepers defending near goal so teammates cannot push them off the post.
        if (
            !gkImmuneToSeparation &&
            bot.fsmState !== "CLEAR_BALL" &&
            !(bot.fsmState === "ATTACK_TRIANGLE" && distToBall < 65) &&
            this.config.minTeammateSeparation > 0
        ) {
            let sepX = 0;
            let sepY = 0;
            const sepThreshold = this.config.minTeammateSeparation * 0.75;
            for (const mate of teammatePositions) {
                const diff = pos.sub(mate);
                const d = diff.length();
                if (d < sepThreshold && d > 1e-6) {
                    const push = (sepThreshold - d) * 0.6;
                    sepX += (diff.x / d) * push;
                    sepY += (diff.y / d) * push;
                }
            }
            if (sepX !== 0 || sepY !== 0) {
                target = clampToPlayablePitch(
                    new Vector2(target.x + sepX, target.y + sepY),
                    field
                );
            }
        }

        bot.target = target;

        // Movement decision frequency throttling for configurable reaction smoothness.
        // Urgent goalkeeper dives/near-post seals re-evaluate immediately every tick.
        const shouldUpdateMove =
            urgentSteering ||
            tick - bot.lastMoveDecisionTick >=
                this.config.movementDecisionIntervalTicks;
        if (shouldUpdateMove) {
            bot.lastMoveDecisionTick = tick;
            bot.cachedMove = steerTowardTarget(pos, vel, target, arrivalRadius);
        }

        // Single-tick kick activation gated by kickCooldownTicks.
        let kick = false;
        if (wantKick && bot.kickCooldownRemaining === 0) {
            kick = true;
            bot.kickCooldownRemaining = this.config.kickCooldownTicks;
        }

        return {
            up: bot.cachedMove.up,
            down: bot.cachedMove.down,
            left: bot.cachedMove.left,
            right: bot.cachedMove.right,
            kick,
        };
    }
}
