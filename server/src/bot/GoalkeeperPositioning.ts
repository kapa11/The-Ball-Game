import type { Team } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { DEFAULT_PLAY_FIELD } from "../../../shared/game/objects/createField.ts";
import type { PlayField } from "../../../shared/game/objects/PlayField.ts";
import { Player } from "../../../shared/game/objects/Player.ts";

// ============================================================================
// Goalkeeper Positioning Constants & Physical Rationale
// ============================================================================

/**
 * Standard wall clearance matching BotManager's PLAYER_WALL_MARGIN (15 + 2 = 17).
 * Keeps goalkeeper targets strictly inside the playable pitch on both
 * RegularField and EllipticalField.
 */
export const GK_PLAYER_WALL_MARGIN = Player.PLAYER_RADIUS + 2;

/**
 * Distance forward of the defending goal line when sealing the near post or
 * defending the goal-line plane (17 units = PLAYER_WALL_MARGIN).
 * Stays strictly pitch-side of `ownGoal.lineX` to prevent accidental own-goal
 * pinches inside the net while removing the extra 6-unit gap behind the keeper.
 */
export const GK_SEAL_DEPTH_X = GK_PLAYER_WALL_MARGIN;

/**
 * Vertical inset from the near goalpost when sealing the post (15 + 4 = 19).
 * Together with GK_SEAL_DEPTH_X = 17:
 *   dist(sealAnchor, nearPost) = hypot(17, 19) ≈ 25.50 units.
 *   clear gap = 25.50 - PLAYER_RADIUS (15) ≈ 10.50 units < 20 (ball diameter).
 * Even with GK_NEAR_POST_ARRIVAL_RADIUS (4), worst-case clear gap is 14.50 < 20,
 * making it physically impossible for a diameter-20 ball to squeeze through.
 */
export const GK_SEAL_OFFSET_Y = Player.PLAYER_RADIUS + 4;

/** Tight steering stop radius during active shot interception dives. */
export const GK_INTERCEPT_ARRIVAL_RADIUS = 3;

/** Tight steering stop radius while sealing the near post. */
export const GK_NEAR_POST_ARRIVAL_RADIUS = 4;

/** Calm steering stop radius during normal Triangle-of-Defense coverage. */
export const GK_NORMAL_ARRIVAL_RADIUS = 10;

// --- Shot Interception Thresholds ---

/** Minimum total ball speed (u/s) to classify as an incoming shot. */
const GK_SHOT_MIN_SPEED = 90;
/** Minimum velocity component toward own goal line (u/s) for shot entry. */
const GK_SHOT_MIN_TOWARD_GOAL_VX = 60;
/** Lower hysteresis exit speed (u/s) when already intercepting an active shot. */
const GK_SHOT_EXIT_SPEED = 50;
/** Lower hysteresis toward-goal X speed (u/s) when already intercepting. */
const GK_SHOT_EXIT_TOWARD_GOAL_VX = 35;
/** Maximum lookahead horizon (seconds) for intercepting incoming shots. */
const GK_SHOT_MAX_LOOKAHEAD_SEC = 1.4;
/** Extra margin (Ball.BALL_RADIUS + 12 = 22) around goalposts for on-target shot check. */
const GK_SHOT_MOUTH_MARGIN = Ball.BALL_RADIUS + 12;
/** Effective body-to-ball interception reach (PLAYER_RADIUS + BALL_RADIUS - 3 = 22). */
const GK_INTERCEPT_EFFECTIVE_REACH = Player.PLAYER_RADIUS + Ball.BALL_RADIUS - 3;
/** Safety margin (seconds) required to prefer an aggressive forward cut-off over goal-line dive. */
const GK_INTERCEPT_PERP_MARGIN_SEC = 0.04;
/**
 * Maximum acceptable arrival-time shortfall (seconds) for diving to the goal-line
 * intersection. If the keeper is farther behind than this, the shot is treated as
 * kinematically unreachable rather than blindly chasing an impossible intercept point.
 */
const GK_INTERCEPT_FEASIBILITY_SLACK_SEC = 0.12;
/** Single-tick (60 Hz) control/reaction latency added to keeper arrival estimates. */
const GK_REACTION_LATENCY_SEC = 1 / 60;

// --- Boundary Wall-Glide Thresholds ---

/** Distance from outer pitch boundary (Ball.BALL_RADIUS + 35 = 45) defining wall-hugging play. */
const GK_WALL_HUG_BAND = Ball.BALL_RADIUS + 35;
/**
 * Curved-field lookahead range from the near post (440 units).
 * At 400 u/s along an elliptical wall, 440 units gives ~1.1 s of notice so a
 * 190 u/s keeper can physically run to and seal the near post before arrival.
 */
const GK_WALL_GLIDE_RANGE_CURVED = 440;
/** Tighter boundary-glide lookahead on flat-endline fields (RegularField). */
const GK_WALL_GLIDE_RANGE_FLAT = 260;
/** Distance at which curved-wall glide ramps to full near-post seal (weight = 1.0). */
const GK_WALL_GLIDE_FULL_SEAL_CURVED = 285;
/** Distance at which flat-endline wall glide ramps to full near-post seal. */
const GK_WALL_GLIDE_FULL_SEAL_FLAT = 165;
/** Minimum ball speed along the wall toward the near post (u/s) to trigger wall-glide threat. */
const GK_WALL_GLIDE_MIN_APPROACH_SPEED = 45;
/** Maximum velocity-dot-inward-normal ratio (<= 0.50) ensuring the ball is hugging, not rebounding away. */
const GK_WALL_GLIDE_MAX_INWARD_NORMAL_RATIO = 0.5;

// --- Near-Post Selection, Continuous Blending & Hysteresis ---

/**
 * Lateral offset (units) on effectiveY required to lock onto TOP or BOTTOM post.
 * Also serves as the start of the smoothstep ramp so nearPostWeight is C1-continuous
 * (exactly 0.0 at entry with zero step discontinuity).
 */
const GK_NEAR_POST_ENTER_DY = 26;
/** Tighter entry offset when a boundary wall-glide is already detected. */
const GK_NEAR_POST_WALL_ENTER_DY = 24;
/** Inner hysteresis band (units) to release a locked post back to central/null. */
const GK_NEAR_POST_RELEASE_DY = 18;
/** Opposite-side crossing offset (units) required to switch directly from TOP <-> BOTTOM. */
const GK_NEAR_POST_SWITCH_DY = 28;
/** Outer distance from near post where positional near-post shading begins (curved fields). */
const GK_NEAR_POST_OUTER_RADIUS_CURVED = 320;
/** Outer distance from near post where positional near-post shading begins (flat-endline fields). */
const GK_NEAR_POST_OUTER_RADIUS_FLAT = 250;
/** Distance from near post where positional near-post shading reaches full seal (curved fields). */
const GK_NEAR_POST_SEAL_RADIUS_CURVED = 155;
/** Distance from near post where positional near-post shading reaches full seal (flat-endline fields). */
const GK_NEAR_POST_SEAL_RADIUS_FLAT = 135;
/** Extra distance hysteresis (units) added to outer radius while already in NEAR_POST mode. */
const GK_NEAR_POST_EXIT_HYSTERESIS = 45;
/** Outward X velocity (u/s) above which receding-ball attenuation starts. */
const GK_RECEDE_ATTEN_START_VX = 35;
/** Outward X velocity (u/s) above which receding-ball attenuation reaches zero (unless right on post). */
const GK_RECEDE_ATTEN_FULL_VX = 95;
/** Distance within which even a briefly rebounding ball still keeps near-post awareness active. */
const GK_POST_IMMEDIATE_RADIUS = 95;
/** Mode entry threshold on continuous nearPostWeight (hysteresis pair with EXIT). */
const GK_NEAR_POST_WEIGHT_ENTER = 0.14;
/** Mode exit threshold on continuous nearPostWeight. */
const GK_NEAR_POST_WEIGHT_EXIT = 0.05;
/** Distance from own goal within which an active keeper ignores teammate separation repulsion. */
export const GK_SEPARATION_IMMUNITY_RADIUS = 95;

// ============================================================================
// Public Types
// ============================================================================

export type GoalkeeperMode = "NORMAL" | "NEAR_POST" | "INTERCEPT";
export type NearPostSide = "TOP" | "BOTTOM" | null;

export interface GoalkeeperMemoryState {
    readonly mode: GoalkeeperMode;
    readonly lockedNearPost: NearPostSide;
}

export interface GoalkeeperThreatAssessment {
    readonly shotThreat: boolean;
    readonly interceptionFeasible: boolean;
    readonly wallGlideThreat: boolean;
    readonly wallGlideIntensity: number;
    readonly wideThreat: boolean;
    readonly isReceding: boolean;
    readonly isHarmlessLateralPass: boolean;
    readonly selectedPost: NearPostSide;
    readonly effectiveY: number;
    readonly nearPostWeight: number;
    readonly predictedGoalCrossY: number | null;
    readonly ballArrivalTimeSec: number | null;
    readonly keeperArrivalTimeSec: number | null;
    readonly interceptTarget: Vector2 | null;
    readonly sealAnchor: Vector2 | null;
}

export interface GoalkeeperTargetResult {
    readonly target: Vector2;
    readonly mode: GoalkeeperMode;
    readonly selectedPost: NearPostSide;
    readonly arrivalRadius: number;
    readonly urgentSteering: boolean;
    readonly immuneToTeammateSeparation: boolean;
    readonly threat: GoalkeeperThreatAssessment;
}

export const INITIAL_GOALKEEPER_STATE: Readonly<GoalkeeperMemoryState> =
    Object.freeze({
        mode: "NORMAL",
        lockedNearPost: null,
    });

// ============================================================================
// Pure Mathematical & Kinematic Helpers
// ============================================================================

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    if (Math.abs(edge1 - edge0) < 1e-9) {
        return x >= edge1 ? 1 : 0;
    }
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function lerpVec(a: Vector2, b: Vector2, t: number): Vector2 {
    return new Vector2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
}

/**
 * Exact travel time (seconds) for the ball to cover `distance` along its current
 * velocity ray under linear `Ball.DECELERATION`, or `null` if the ball stops short.
 */
export function computeBallTravelTime(
    distance: number,
    initialSpeed: number
): number | null {
    if (!Number.isFinite(distance) || !Number.isFinite(initialSpeed)) {
        return null;
    }
    if (distance <= 0) {
        return 0;
    }
    if (initialSpeed <= 1e-6) {
        return null;
    }
    const decel = Ball.DECELERATION;
    if (decel <= 1e-9) {
        return distance / initialSpeed;
    }
    const discriminant = initialSpeed * initialSpeed - 2 * decel * distance;
    if (discriminant < 0) {
        return null;
    }
    return (initialSpeed - Math.sqrt(discriminant)) / decel;
}

/**
 * Realistic kinematic travel-time estimate (seconds) for the goalkeeper to move
 * from `keeperPos` (with velocity `keeperVel`) until its collision perimeter can
 * reach `targetPos`, accounting for braking, `Player.ACCELERATION`, `Player.MAX_SPEED`,
 * and single-tick control latency.
 */
export function estimateKeeperArrivalTime(
    keeperPos: Vector2,
    keeperVel: Vector2,
    targetPos: Vector2,
    effectiveReach = GK_INTERCEPT_EFFECTIVE_REACH
): number {
    const diff = targetPos.sub(keeperPos);
    const rawDist = diff.length();
    const reach = Math.max(0, effectiveReach);
    const neededDist = Math.max(0, rawDist - reach);
    if (neededDist <= 1e-6) {
        return 0;
    }

    const dir = diff.scale(1 / rawDist);
    const vAlong = clamp(
        keeperVel.dot(dir),
        -Player.MAX_SPEED,
        Player.MAX_SPEED
    );

    let time = GK_REACTION_LATENCY_SEC;
    let remainingDist = neededDist;
    let v0 = vAlong;

    // If currently moving away from the target, account for braking distance & time.
    if (v0 < 0) {
        const brakeSpeed = -v0;
        const tBrake = brakeSpeed / Player.DECELERATION;
        const dBrake = (brakeSpeed * brakeSpeed) / (2 * Player.DECELERATION);
        time += tBrake;
        remainingDist += dBrake;
        v0 = 0;
    }

    const vMax = Player.MAX_SPEED;
    const accel = Player.ACCELERATION;
    const tAccelToMax = Math.max(0, (vMax - v0) / accel);
    const dAccelToMax = (v0 + vMax) * 0.5 * tAccelToMax;

    if (remainingDist <= dAccelToMax) {
        // Solve v0 * t + 0.5 * accel * t^2 = remainingDist
        const disc = v0 * v0 + 2 * accel * remainingDist;
        time += (-v0 + Math.sqrt(Math.max(0, disc))) / accel;
    } else {
        time += tAccelToMax + (remainingDist - dAccelToMax) / vMax;
    }

    return time;
}

/**
 * Computes the sealed near-post anchor point for `team` and `post` (`"TOP"` | `"BOTTOM"`).
 * Positioned strictly pitch-side (`GK_SEAL_DEPTH_X = 17`) and `GK_SEAL_OFFSET_Y = 19`
 * inward from the goalpost so the clear gap (`~10.5` units) is strictly smaller than
 * the ball's diameter (`20` units).
 */
export function computeNearPostSealAnchor(
    team: Team,
    post: Exclude<NearPostSide, null>,
    field: PlayField = DEFAULT_PLAY_FIELD
): Vector2 {
    const own = team === "RED" ? field.leftGoal : field.rightGoal;
    const attackDirX = team === "RED" ? 1 : -1;
    const postY = post === "TOP" ? own.topY : own.bottomY;
    const postInwardSign = post === "TOP" ? 1 : -1;

    // Ensure the inset never crosses goal center on unusually narrow custom goals.
    const maxSafeOffsetY = Math.max(0, own.width * 0.5 - 2);
    const insetY = Math.min(GK_SEAL_OFFSET_Y, maxSafeOffsetY);

    const raw = new Vector2(
        own.lineX + attackDirX * GK_SEAL_DEPTH_X,
        postY + postInwardSign * insetY
    );
    return field.clampPlayablePoint(
        raw,
        GK_PLAYER_WALL_MARGIN,
        Player.PLAYER_RADIUS
    );
}

/**
 * Evaluates velocity-aware goalkeeper threats:
 *  1. Direct incoming shots (with kinematic arrival-time validation).
 *  2. Boundary wall-glides approaching the near post (especially on curved fields).
 *  3. Wide flank pressure near own goal.
 *  4. Receding balls and harmless lateral passes (to avoid unnecessary movement).
 */
export function assessGoalkeeperThreat(
    team: Team,
    ballPos: Vector2,
    ballVel: Vector2,
    keeperPos: Vector2,
    keeperVel: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD,
    maxDefensiveRadius = 150,
    prevState: GoalkeeperMemoryState = INITIAL_GOALKEEPER_STATE
): GoalkeeperThreatAssessment {
    const own = team === "RED" ? field.leftGoal : field.rightGoal;
    const attackDirX = team === "RED" ? 1 : -1;
    const goalHalfWidth = Math.max(1, own.width * 0.5);
    const goalCenterY = own.center.y;
    const topPost = new Vector2(own.lineX, own.topY);
    const bottomPost = new Vector2(own.lineX, own.bottomY);

    const ballSpeed = ballVel.length();
    const ballUnitVel =
        ballSpeed > 1e-6 ? ballVel.scale(1 / ballSpeed) : new Vector2(0, 0);

    // Positive when ball moves toward own goal line; negative when moving away.
    const towardGoalVx = -ballVel.x * attackDirX;
    const outwardVx = ballVel.x * attackDirX;

    // Signed pitch-side X distance from own goal line (> 0 when in front of goal).
    const distFromGoalLineX = (ballPos.x - own.lineX) * attackDirX;
    const distBallToOwnGoal = ballPos.sub(own.center).length();

    const toGoalCenter = own.center.sub(ballPos);
    const approachToGoalSpeed =
        distBallToOwnGoal > 1e-6
            ? ballVel.dot(toGoalCenter.scale(1 / distBallToOwnGoal))
            : 0;

    // ------------------------------------------------------------------------
    // 1. Direct Shot Assessment & Kinematic Interception Validation
    // ------------------------------------------------------------------------
    const wasIntercepting = prevState.mode === "INTERCEPT";
    const minShotSpeed = wasIntercepting
        ? GK_SHOT_EXIT_SPEED
        : GK_SHOT_MIN_SPEED;
    const minShotVx = wasIntercepting
        ? GK_SHOT_EXIT_TOWARD_GOAL_VX
        : GK_SHOT_MIN_TOWARD_GOAL_VX;

    let shotThreat = false;
    let interceptionFeasible = false;
    let predictedGoalCrossY: number | null = null;
    let ballArrivalTimeSec: number | null = null;
    let keeperArrivalTimeSec: number | null = null;
    let interceptTarget: Vector2 | null = null;

    if (
        distFromGoalLineX > 0 &&
        ballSpeed >= minShotSpeed &&
        towardGoalVx >= minShotVx
    ) {
        const uxTowardGoal = -ballUnitVel.x * attackDirX;
        if (uxTowardGoal > 1e-4) {
            const distToGoalLineAlongRay = distFromGoalLineX / uxTowardGoal;
            const stoppingDist =
                (ballSpeed * ballSpeed) / (2 * Ball.DECELERATION);

            if (distToGoalLineAlongRay <= stoppingDist + 20) {
                const effectiveRayDist = Math.min(
                    distToGoalLineAlongRay,
                    stoppingDist
                );
                const tGoal = computeBallTravelTime(effectiveRayDist, ballSpeed);
                if (tGoal !== null && tGoal <= GK_SHOT_MAX_LOOKAHEAD_SEC) {
                    const crossY =
                        ballPos.y + ballUnitVel.y * distToGoalLineAlongRay;
                    const mouthMinY = own.topY - GK_SHOT_MOUTH_MARGIN;
                    const mouthMaxY = own.bottomY + GK_SHOT_MOUTH_MARGIN;

                    if (crossY >= mouthMinY && crossY <= mouthMaxY) {
                        shotThreat = true;
                        predictedGoalCrossY = crossY;

                        // Baseline goal-line defense intersection at x = own.lineX + attackDirX * GK_SEAL_DEPTH_X
                        const defenseLineX =
                            own.lineX + attackDirX * GK_SEAL_DEPTH_X;
                        const distToDefLineX = Math.max(
                            0,
                            (ballPos.x - defenseLineX) * attackDirX
                        );
                        const sLine = distToDefLineX / uxTowardGoal;
                        const rawLineY = ballPos.y + ballUnitVel.y * sLine;
                        const clampedLineY = clamp(
                            rawLineY,
                            own.topY + Player.PLAYER_RADIUS,
                            own.bottomY - Player.PLAYER_RADIUS
                        );
                        const pLine = field.clampPlayablePoint(
                            new Vector2(defenseLineX, clampedLineY),
                            GK_PLAYER_WALL_MARGIN,
                            Player.PLAYER_RADIUS
                        );

                        const sLineClamped = Math.min(sLine, stoppingDist);
                        const tBallLine =
                            computeBallTravelTime(sLineClamped, ballSpeed) ??
                            tGoal;
                        const tKeeperLine = estimateKeeperArrivalTime(
                            keeperPos,
                            keeperVel,
                            pLine
                        );

                        // Also check whether an aggressive orthogonal cut-off point along
                        // [ballPos, pLine] is strictly reachable ahead of the ball.
                        let chosenPoint: Vector2 | null = null;
                        let chosenBallTime = tBallLine;
                        let chosenKeeperTime = tKeeperLine;

                        if (sLine > 15) {
                            const projS = clamp(
                                keeperPos.sub(ballPos).dot(ballUnitVel),
                                0,
                                sLine
                            );
                            const rawPerp = ballPos.add(
                                ballUnitVel.scale(projS)
                            );
                            const perpFromGoal = rawPerp
                                .sub(own.center)
                                .length();
                            const perpPitchDepth =
                                (rawPerp.x - own.lineX) * attackDirX;

                            if (
                                projS > 10 &&
                                perpPitchDepth >= GK_SEAL_DEPTH_X &&
                                perpFromGoal <= maxDefensiveRadius
                            ) {
                                const pPerp = field.clampPlayablePoint(
                                    rawPerp,
                                    GK_PLAYER_WALL_MARGIN,
                                    Player.PLAYER_RADIUS
                                );
                                // Ensure clamping didn't shift the cut-off off the shot ray.
                                if (pPerp.sub(rawPerp).length() <= 6) {
                                    const tBallPerp = computeBallTravelTime(
                                        Math.min(projS, stoppingDist),
                                        ballSpeed
                                    );
                                    const tKeeperPerp =
                                        estimateKeeperArrivalTime(
                                            keeperPos,
                                            keeperVel,
                                            pPerp
                                        );
                                    if (
                                        tBallPerp !== null &&
                                        tKeeperPerp <=
                                            tBallPerp -
                                                GK_INTERCEPT_PERP_MARGIN_SEC
                                    ) {
                                        chosenPoint = pPerp;
                                        chosenBallTime = tBallPerp;
                                        chosenKeeperTime = tKeeperPerp;
                                    }
                                }
                            }
                        }

                        if (chosenPoint !== null) {
                            interceptionFeasible = true;
                            interceptTarget = chosenPoint;
                            ballArrivalTimeSec = chosenBallTime;
                            keeperArrivalTimeSec = chosenKeeperTime;
                        } else if (
                            tKeeperLine <=
                            tBallLine + GK_INTERCEPT_FEASIBILITY_SLACK_SEC
                        ) {
                            interceptionFeasible = true;
                            interceptTarget = pLine;
                            ballArrivalTimeSec = tBallLine;
                            keeperArrivalTimeSec = tKeeperLine;
                        } else {
                            // Shot is kinematically unreachable before crossing the line.
                            // Record exact timings and do NOT pretend interception is feasible.
                            interceptionFeasible = false;
                            interceptTarget = null;
                            ballArrivalTimeSec = tBallLine;
                            keeperArrivalTimeSec = tKeeperLine;
                        }
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // 2. Trajectory-Aware Effective Y for Near-Post Selection
    //    Considers BOTH current ball position and short-horizon projected trajectory
    //    (clamped to the playable pitch so curved walls steer the projection).
    // ------------------------------------------------------------------------
    const baseOuterRadius = field.hasFlatEndlines
        ? GK_NEAR_POST_OUTER_RADIUS_FLAT
        : GK_NEAR_POST_OUTER_RADIUS_CURVED;
    const isReceding =
        outwardVx >= GK_RECEDE_ATTEN_FULL_VX &&
        Math.min(
            ballPos.sub(topPost).length(),
            ballPos.sub(bottomPost).length()
        ) > GK_POST_IMMEDIATE_RADIUS;

    let effectiveY = ballPos.y;
    if (ballSpeed > 45 && !isReceding && distFromGoalLineX > -Ball.BALL_RADIUS) {
        const stoppingDist = (ballSpeed * ballSpeed) / (2 * Ball.DECELERATION);
        let leadTimeSec = 0;

        if (towardGoalVx > 25) {
            const timeToLineX =
                distFromGoalLineX > 0 ? distFromGoalLineX / towardGoalVx : 0;
            leadTimeSec = clamp(timeToLineX, 0.05, 0.45);
        } else if (distBallToOwnGoal <= baseOuterRadius) {
            // Short lookahead for defensive-box lateral movement; avoids over-projecting
            // harmless midfield lateral passes.
            leadTimeSec = 0.2;
        }

        if (leadTimeSec > 0) {
            const leadDist = Math.min(
                stoppingDist,
                ballSpeed * leadTimeSec -
                    0.5 * Ball.DECELERATION * leadTimeSec * leadTimeSec
            );
            const rawProj = ballPos.add(
                ballUnitVel.scale(Math.max(0, leadDist))
            );
            const clampedProj = field.clampPlayablePoint(
                rawProj,
                Ball.BALL_RADIUS
            );

            // Weight projected Y strongly when ball is advancing toward goal, lightly otherwise.
            const approachMetric =
                Math.max(0, towardGoalVx) +
                Math.max(0, approachToGoalSpeed) * 0.5;
            const trajWeight = smoothstep(30, 165, approachMetric);
            const projectedY =
                predictedGoalCrossY !== null &&
                Math.abs(predictedGoalCrossY - goalCenterY) <=
                    goalHalfWidth + 80
                    ? predictedGoalCrossY
                    : clampedProj.y;

            effectiveY = ballPos.y + (projectedY - ballPos.y) * trajWeight;
        }
    }

    // ------------------------------------------------------------------------
    // 3. Boundary Wall-Glide Detection (Geometry-Agnostic via PlayField)
    // ------------------------------------------------------------------------
    const wallGlideRange = field.hasFlatEndlines
        ? GK_WALL_GLIDE_RANGE_FLAT
        : GK_WALL_GLIDE_RANGE_CURVED;
    const wallGlideFullSealDist = field.hasFlatEndlines
        ? GK_WALL_GLIDE_FULL_SEAL_FLAT
        : GK_WALL_GLIDE_FULL_SEAL_CURVED;

    // Candidate post for wall-glide evaluation uses effectiveY (with ballPos.y tiebreak).
    const rawEffectiveDy = effectiveY - goalCenterY;
    const candidatePost: Exclude<NearPostSide, null> =
        Math.abs(rawEffectiveDy) >= 1e-3
            ? rawEffectiveDy < 0
                ? "TOP"
                : "BOTTOM"
            : ballPos.y <= goalCenterY
              ? "TOP"
              : "BOTTOM";
    const candidatePostPos = candidatePost === "TOP" ? topPost : bottomPost;
    const distToCandidatePost = ballPos.sub(candidatePostPos).length();

    let wallGlideThreat = false;
    let wallGlideIntensity = 0;

    const outsideGoalMouthY =
        Math.abs(ballPos.y - goalCenterY) >= goalHalfWidth - Ball.BALL_RADIUS;
    if (
        outsideGoalMouthY &&
        distFromGoalLineX > -Ball.BALL_RADIUS &&
        distToCandidatePost <= wallGlideRange &&
        ballSpeed >= GK_WALL_GLIDE_MIN_APPROACH_SPEED
    ) {
        const inset = field.clampPlayablePoint(ballPos, GK_WALL_HUG_BAND);
        const insetDelta = inset.sub(ballPos);
        const insetLen = insetDelta.length();

        if (insetLen > 1e-3) {
            // `insetDelta / insetLen` is the exact inward wall normal on both
            // EllipticalField (via closestPointOnEllipse) and RegularField.
            const inwardNormal = insetDelta.scale(1 / insetLen);
            const inwardVelRatio = ballUnitVel.dot(inwardNormal);

            const toPost = candidatePostPos.sub(ballPos);
            const toPostDist = toPost.length();
            const approachPostSpeed =
                toPostDist > 1e-6
                    ? ballVel.dot(toPost.scale(1 / toPostDist))
                    : 0;

            const glidingAlongWall =
                inwardVelRatio <= GK_WALL_GLIDE_MAX_INWARD_NORMAL_RATIO;
            const advancingTowardPost =
                approachPostSpeed >= GK_WALL_GLIDE_MIN_APPROACH_SPEED ||
                (towardGoalVx > 30 && approachPostSpeed > 15);

            if (glidingAlongWall && advancingTowardPost) {
                wallGlideThreat = true;
                const distFactor =
                    1 -
                    smoothstep(
                        wallGlideFullSealDist,
                        wallGlideRange,
                        distToCandidatePost
                    );
                const speedFactor = smoothstep(35, 130, approachPostSpeed);
                // Ensure curved-wall glides ramp decisively to 1.0 well before arrival.
                wallGlideIntensity = clamp(
                    Math.max(distFactor, distFactor * 0.65 + speedFactor * 0.35),
                    0,
                    1
                );
                if (distToCandidatePost <= wallGlideFullSealDist) {
                    wallGlideIntensity = Math.max(
                        wallGlideIntensity,
                        speedFactor
                    );
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // 4. Near-Post Selection with Hysteresis
    // ------------------------------------------------------------------------
    const enterDy = wallGlideThreat
        ? GK_NEAR_POST_WALL_ENTER_DY
        : GK_NEAR_POST_ENTER_DY;

    let selectedPost: NearPostSide = prevState.lockedNearPost;
    if (selectedPost === null) {
        if (rawEffectiveDy <= -enterDy) {
            selectedPost = "TOP";
        } else if (rawEffectiveDy >= enterDy) {
            selectedPost = "BOTTOM";
        }
    } else if (selectedPost === "TOP") {
        if (rawEffectiveDy >= GK_NEAR_POST_SWITCH_DY) {
            selectedPost = "BOTTOM";
        } else if (rawEffectiveDy > -GK_NEAR_POST_RELEASE_DY) {
            selectedPost = null;
        }
    } else {
        // selectedPost === "BOTTOM"
        if (rawEffectiveDy <= -GK_NEAR_POST_SWITCH_DY) {
            selectedPost = "TOP";
        } else if (rawEffectiveDy < GK_NEAR_POST_RELEASE_DY) {
            selectedPost = null;
        }
    }

    // If wallGlideThreat is active on a clear flank, always ensure the matching post is selected.
    if (wallGlideThreat && selectedPost === null) {
        selectedPost = candidatePost;
    }

    // ------------------------------------------------------------------------
    // 5. Continuous Near-Post Weight (Smooth Blending + Harmless-Motion Damping)
    // ------------------------------------------------------------------------
    const activePostPos =
        selectedPost === "TOP"
            ? topPost
            : selectedPost === "BOTTOM"
              ? bottomPost
              : candidatePostPos;
    const distToSelectedPost = ballPos.sub(activePostPos).length();

    const outerRadius =
        baseOuterRadius +
        (prevState.mode === "NEAR_POST" ? GK_NEAR_POST_EXIT_HYSTERESIS : 0);
    const sealRadius = field.hasFlatEndlines
        ? GK_NEAR_POST_SEAL_RADIUS_FLAT
        : GK_NEAR_POST_SEAL_RADIUS_CURVED;

    const lateralStartDy = enterDy;
    const postContactDy = Math.max(
        lateralStartDy + 4,
        goalHalfWidth - Ball.BALL_RADIUS
    );
    const lateralFactor = smoothstep(
        lateralStartDy,
        postContactDy,
        Math.abs(rawEffectiveDy)
    );
    const proximityFactor =
        1 - smoothstep(sealRadius, outerRadius, distToSelectedPost);

    // Receding attenuation: smoothly decays to 0 as ball accelerates away from goal.
    const recedeAttenuation =
        distToSelectedPost <= GK_POST_IMMEDIATE_RADIUS
            ? 1
            : 1 -
              smoothstep(
                  GK_RECEDE_ATTEN_START_VX,
                  GK_RECEDE_ATTEN_FULL_VX,
                  outwardVx
              );

    // Harmless lateral pass detection: ball moving predominantly sideways outside
    // immediate danger and not hugging a curved wall into the post.
    const isHarmlessLateralPass =
        !shotThreat &&
        !wallGlideThreat &&
        distToSelectedPost > sealRadius + 10 &&
        towardGoalVx < 25 &&
        Math.abs(ballVel.y) > 70;

    // Dampen positional shading for sideways passes far from the post so the keeper
    // glides calmly instead of sprinting from post to post.
    const lateralMotionDamp =
        !wallGlideThreat &&
        distToSelectedPost > sealRadius + 10 &&
        Math.abs(ballVel.y) > 65
            ? 0.25 + 0.75 * smoothstep(-10, 50, towardGoalVx)
            : 1;

    const positionalWeight = lateralFactor * proximityFactor * lateralMotionDamp;
    const rawNearPostWeight =
        selectedPost === null
            ? 0
            : clamp(
                  Math.max(positionalWeight, wallGlideIntensity) *
                      recedeAttenuation,
                  0,
                  1
              );

    const wideThreat =
        selectedPost !== null &&
        rawNearPostWeight >= GK_NEAR_POST_WEIGHT_ENTER &&
        !isReceding;

    const sealAnchor =
        selectedPost !== null
            ? computeNearPostSealAnchor(team, selectedPost, field)
            : null;

    return {
        shotThreat,
        interceptionFeasible,
        wallGlideThreat,
        wallGlideIntensity,
        wideThreat,
        isReceding,
        isHarmlessLateralPass,
        selectedPost,
        effectiveY,
        nearPostWeight: rawNearPostWeight,
        predictedGoalCrossY,
        ballArrivalTimeSec,
        keeperArrivalTimeSec,
        interceptTarget,
        sealAnchor,
    };
}

/**
 * Computes the continuous, velocity-aware goalkeeper target by composing:
 *  - `INTERCEPT`: validated incoming-shot trajectory interception (highest priority).
 *  - `NEAR_POST`: smooth continuous blend from `normalTarget` toward the sealed
 *                 near-post anchor (`dist(seal, post) ≈ 25.5` -> clear gap `10.5 < 20`).
 *  - `NORMAL`: existing Triangle-of-Defense `normalTarget` unchanged.
 */
export function computeGoalkeeperTarget(
    team: Team,
    ballPos: Vector2,
    ballVel: Vector2,
    keeperPos: Vector2,
    keeperVel: Vector2,
    normalTarget: Vector2,
    field: PlayField = DEFAULT_PLAY_FIELD,
    maxDefensiveRadius = 150,
    prevState: GoalkeeperMemoryState = INITIAL_GOALKEEPER_STATE
): GoalkeeperTargetResult {
    const own = team === "RED" ? field.leftGoal : field.rightGoal;
    const threat = assessGoalkeeperThreat(
        team,
        ballPos,
        ballVel,
        keeperPos,
        keeperVel,
        field,
        maxDefensiveRadius,
        prevState
    );

    const distKeeperToOwnGoal = keeperPos.sub(own.center).length();

    // 1. Validated shot interception takes highest priority over near-post holding.
    if (
        threat.shotThreat &&
        threat.interceptionFeasible &&
        threat.interceptTarget !== null
    ) {
        return {
            target: threat.interceptTarget,
            mode: "INTERCEPT",
            selectedPost: threat.selectedPost,
            arrivalRadius: GK_INTERCEPT_ARRIVAL_RADIUS,
            urgentSteering: true,
            immuneToTeammateSeparation: true,
            threat,
        };
    }

    // 2. Continuous near-post coverage with mode-exit hysteresis.
    const nearPostThreshold =
        prevState.mode === "NEAR_POST"
            ? GK_NEAR_POST_WEIGHT_EXIT
            : GK_NEAR_POST_WEIGHT_ENTER;

    if (
        threat.selectedPost !== null &&
        threat.sealAnchor !== null &&
        threat.nearPostWeight >= nearPostThreshold
    ) {
        const blended = lerpVec(
            normalTarget,
            threat.sealAnchor,
            threat.nearPostWeight
        );
        const clampedTarget = field.clampPlayablePoint(
            blended,
            GK_PLAYER_WALL_MARGIN,
            Player.PLAYER_RADIUS
        );
        const arrivalRadius =
            threat.nearPostWeight >= 0.65 || threat.wallGlideThreat
                ? GK_NEAR_POST_ARRIVAL_RADIUS
                : Math.round(
                      GK_NORMAL_ARRIVAL_RADIUS +
                          (GK_NEAR_POST_ARRIVAL_RADIUS -
                              GK_NORMAL_ARRIVAL_RADIUS) *
                              threat.nearPostWeight
                  );
        const urgentSteering =
            threat.wallGlideThreat || threat.nearPostWeight >= 0.85;

        return {
            target: clampedTarget,
            mode: "NEAR_POST",
            selectedPost: threat.selectedPost,
            arrivalRadius,
            urgentSteering,
            immuneToTeammateSeparation:
                threat.wallGlideThreat ||
                threat.nearPostWeight >= 0.5 ||
                distKeeperToOwnGoal <= GK_SEPARATION_IMMUNITY_RADIUS,
            threat,
        };
    }

    // 3. Normal Triangle-of-Defense positioning (with subtle continuous lead-in
    //    if nearPostWeight is in (0, nearPostThreshold) so transitions never snap).
    const smoothNormalTarget =
        threat.selectedPost !== null &&
        threat.sealAnchor !== null &&
        threat.nearPostWeight > 1e-3
            ? field.clampPlayablePoint(
                  lerpVec(normalTarget, threat.sealAnchor, threat.nearPostWeight),
                  GK_PLAYER_WALL_MARGIN,
                  Player.PLAYER_RADIUS
              )
            : normalTarget;

    return {
        target: smoothNormalTarget,
        mode: "NORMAL",
        selectedPost: threat.selectedPost,
        arrivalRadius: GK_NORMAL_ARRIVAL_RADIUS,
        urgentSteering: false,
        immuneToTeammateSeparation:
            distKeeperToOwnGoal <= GK_SEPARATION_IMMUNITY_RADIUS,
        threat,
    };
}
