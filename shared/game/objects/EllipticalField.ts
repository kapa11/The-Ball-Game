import type { Team } from "../game/PlayerData.ts";
import { Vector2 } from "../math/Vector2.ts";
import { Boundary } from "../physics/boundary/Boundary.ts";
import { EllipticalArc } from "../physics/boundary/EllipticalArc.ts";
import { LineSegment } from "../physics/boundary/LineSegment.ts";
import {
    closestPointOnEllipseInto,
    computeEllipseInwardNormal,
    type EllipseClosestPointMutableResult,
} from "../physics/geometry/ClosestPointEllipse.ts";
import { Ball } from "./Ball.ts";
import { Player } from "./Player.ts";
import type {
    FieldCornerId,
    GoalGeometry,
    GoalSide,
    PlayField,
    RectBounds,
} from "./PlayField.ts";

const ARENA_EPS = 1e-6;
const BROAD_PHASE_REL_EPS = 1e-9;

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

// Reusable scratch result for zero-allocation scalar ellipse projections.
const ellipseScratch: EllipseClosestPointMutableResult = {
    x: 0,
    y: 0,
    distance: 0,
    distanceSq: 0,
    angle: 0,
};

/**
 * Authoritative elliptical playing field inspired by the futuristic oval arena
 * in the Samsung Galaxy11: Alien vs. Human commercial.
 *
 * Geometry summary (Y-down world coordinates):
 * - Playing ellipse: center `(700, 440)`, semi-major `rx = 580`, semi-minor `ry = 360`.
 * - Vertical extent: `Y = 80` to `Y = 800` (`height = 720`).
 * - Goal mouth width: `120` (`topY = 380`, `bottomY = 500`, `halfWidth = 60`).
 * - Opening half-angle: `alpha = asin(60 / 360)`.
 * - Straight chord goal lines at `cx ± rx * cos(alpha)` connecting seamlessly
 *   to two exact open `EllipticalArc` boundaries and six recessed goal-pocket
 *   `LineSegment` walls (`goalDepth = 55`).
 */
export class EllipticalField implements PlayField {
    static readonly RADIUS_X = 580;
    static readonly RADIUS_Y = 360;

    static readonly CENTER_X = 700;
    static readonly CENTER_Y = 440;

    static readonly WORLD_MARGIN_X =
        EllipticalField.CENTER_X - EllipticalField.RADIUS_X; // 120
    static readonly WORLD_MARGIN_Y =
        EllipticalField.CENTER_Y - EllipticalField.RADIUS_Y; // 80

    static readonly GOAL_WIDTH = 120;
    static readonly GOAL_HALF_WIDTH = EllipticalField.GOAL_WIDTH / 2; // 60
    static readonly GOAL_DEPTH = 55;
    static readonly GOAL_POST_RADIUS = 4;

    static readonly GOAL_OPENING_HALF_ANGLE = Math.asin(
        EllipticalField.GOAL_HALF_WIDTH / EllipticalField.RADIUS_Y
    );
    static readonly GOAL_LINE_OFFSET_X =
        EllipticalField.RADIUS_X *
        Math.cos(EllipticalField.GOAL_OPENING_HALF_ANGLE);

    /** Minimum radius of curvature of the playing ellipse (`ry^2 / rx ≈ 223.45`). */
    private static readonly MIN_CURVATURE_RADIUS =
        (EllipticalField.RADIUS_Y * EllipticalField.RADIUS_Y) /
        EllipticalField.RADIUS_X;

    private static readonly TEAM_SPAWN_OFFSET_X = 380;

    readonly id = "elliptical" as const;
    readonly radiusX = EllipticalField.RADIUS_X;
    readonly radiusY = EllipticalField.RADIUS_Y;
    readonly goalOpeningHalfAngle = EllipticalField.GOAL_OPENING_HALF_ANGLE;
    readonly goalLineOffsetX = EllipticalField.GOAL_LINE_OFFSET_X;

    readonly center: Vector2;
    readonly playableBounds: RectBounds;
    readonly worldBounds: RectBounds;
    readonly boundary: Boundary;
    readonly leftGoal: GoalGeometry;
    readonly rightGoal: GoalGeometry;
    readonly hasFlatEndlines = false;

    constructor() {
        const cx = EllipticalField.CENTER_X;
        const cy = EllipticalField.CENTER_Y;
        const rx = EllipticalField.RADIUS_X;
        const ry = EllipticalField.RADIUS_Y;
        const goalHalf = EllipticalField.GOAL_HALF_WIDTH;
        const goalDepth = EllipticalField.GOAL_DEPTH;
        const goalLineOffsetX = EllipticalField.GOAL_LINE_OFFSET_X;

        const leftLineX = cx - goalLineOffsetX;
        const rightLineX = cx + goalLineOffsetX;
        const leftBackX = leftLineX - goalDepth;
        const rightBackX = rightLineX + goalDepth;
        const topY = cy - ry; // 80
        const bottomY = cy + ry; // 800
        const goalTopY = cy - goalHalf; // 380
        const goalBottomY = cy + goalHalf; // 500

        this.center = new Vector2(cx, cy);
        this.playableBounds = {
            minX: leftLineX,
            maxX: rightLineX,
            minY: topY,
            maxY: bottomY,
            width: rightLineX - leftLineX,
            height: bottomY - topY,
        };
        this.worldBounds = {
            minX: leftBackX,
            maxX: rightBackX,
            minY: topY,
            maxY: bottomY,
            width: rightBackX - leftBackX,
            height: bottomY - topY,
        };
        this.leftGoal = {
            side: "LEFT",
            lineX: leftLineX,
            backX: leftBackX,
            topY: goalTopY,
            bottomY: goalBottomY,
            center: new Vector2(leftLineX, cy),
            width: EllipticalField.GOAL_WIDTH,
            depth: goalDepth,
        };
        this.rightGoal = {
            side: "RIGHT",
            lineX: rightLineX,
            backX: rightBackX,
            topY: goalTopY,
            bottomY: goalBottomY,
            center: new Vector2(rightLineX, cy),
            width: EllipticalField.GOAL_WIDTH,
            depth: goalDepth,
        };
        this.boundary = this.createBoundary(rx, ry);
    }

    /**
     * Clamps `(x, y)` inside the playing ellipse with at least `margin`
     * Euclidean clearance from the curved boundary.
     *
     * For all physically meaningful margins (`margin < ry^2 / rx ≈ 223.45`),
     * projects strictly along the exact analytical inward normal from the
     * closest point on the ellipse. For extreme margins (`>= minCurvatureRadius`),
     * falls back to the conservative norm-scaled inner ellipse so the result
     * stays strictly inside without crossing the evolute.
     */
    private clampInsideEllipse(
        x: number,
        y: number,
        margin: number
    ): { x: number; y: number } {
        const cx = this.center.x;
        const cy = this.center.y;
        const rx = this.radiusX;
        const ry = this.radiusY;
        const m = Number.isFinite(margin) ? Math.max(0, margin) : 0;

        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return { x: cx, y: cy };
        }

        const minAxis = rx < ry ? rx : ry;
        if (m >= minAxis) {
            return { x: cx, y: cy };
        }

        const nxNorm = (x - cx) / rx;
        const nyNorm = (y - cy) / ry;
        const normSq = nxNorm * nxNorm + nyNorm * nyNorm;

        // Conservative inner-ellipse fast accept when strictly deeper than `m`.
        const paddedM = m * (1 + BROAD_PHASE_REL_EPS);
        if (paddedM < minAxis) {
            const safeRatio = 1 - paddedM / minAxis;
            if (normSq < safeRatio * safeRatio) {
                return { x, y };
            }
        }

        // For extreme margins >= minCurvatureRadius, parallel inward offsets can
        // self-intersect past the evolute; use the strictly contained norm ellipse.
        if (m >= EllipticalField.MIN_CURVATURE_RADIUS) {
            const maxNorm = 1 - m / minAxis;
            if (normSq <= maxNorm * maxNorm) {
                return { x, y };
            }
            const scale = maxNorm / Math.sqrt(normSq);
            return {
                x: cx + (x - cx) * scale,
                y: cy + (y - cy) * scale,
            };
        }

        const ok = closestPointOnEllipseInto(
            x,
            y,
            cx,
            cy,
            rx,
            ry,
            ellipseScratch
        );
        if (!ok) {
            return { x: cx, y: cy };
        }

        // Already inside the ellipse with at least `m` Euclidean wall clearance.
        if (normSq < 1 && ellipseScratch.distance >= m) {
            return { x, y };
        }

        const inward = computeEllipseInwardNormal(
            ellipseScratch.x,
            ellipseScratch.y,
            cx,
            cy,
            rx,
            ry
        );
        if (inward === null) {
            return { x: cx, y: cy };
        }

        return {
            x: ellipseScratch.x + inward.x * m,
            y: ellipseScratch.y + inward.y * m,
        };
    }

    checkGoal(ball: Ball): GoalSide | null {
        const ballX = ball.physicsPosition.x;
        const ballY = ball.physicsPosition.y;
        const r = ball.radius;

        if (
            ballX + r < this.leftGoal.lineX &&
            ballY >= this.leftGoal.topY &&
            ballY <= this.leftGoal.bottomY
        ) {
            return "LEFT";
        }

        if (
            ballX - r > this.rightGoal.lineX &&
            ballY >= this.rightGoal.topY &&
            ballY <= this.rightGoal.bottomY
        ) {
            return "RIGHT";
        }

        return null;
    }

    isPointInsideArena(pos: Vector2): boolean {
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return false;
        }

        const x = pos.x;
        const y = pos.y;

        // Playable trimmed ellipse: inside ellipse AND between the chord goal lines.
        if (
            x >= this.leftGoal.lineX - ARENA_EPS &&
            x <= this.rightGoal.lineX + ARENA_EPS
        ) {
            const nx = (x - this.center.x) / this.radiusX;
            const ny = (y - this.center.y) / this.radiusY;
            if (nx * nx + ny * ny <= 1 + ARENA_EPS) {
                return true;
            }
        }

        // Left or right recessed goal pocket.
        const inGoalBandY =
            y >= this.leftGoal.topY - ARENA_EPS &&
            y <= this.leftGoal.bottomY + ARENA_EPS;
        if (!inGoalBandY) {
            return false;
        }

        const inLeftGoal =
            x >= this.leftGoal.backX - ARENA_EPS &&
            x <= this.leftGoal.lineX + ARENA_EPS;
        const inRightGoal =
            x >= this.rightGoal.lineX - ARENA_EPS &&
            x <= this.rightGoal.backX + ARENA_EPS;
        return inLeftGoal || inRightGoal;
    }

    isInsideGoalPocket(x: number, y: number, radius: number): boolean {
        if (
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            !Number.isFinite(radius)
        ) {
            return false;
        }
        const r = Math.max(0, radius);
        const inLeftGoal =
            x >= this.leftGoal.backX &&
            x < this.leftGoal.lineX + r &&
            y >= this.leftGoal.topY + r &&
            y <= this.leftGoal.bottomY - r;
        if (inLeftGoal) {
            return true;
        }
        return (
            x > this.rightGoal.lineX - r &&
            x <= this.rightGoal.backX &&
            y >= this.rightGoal.topY + r &&
            y <= this.rightGoal.bottomY - r
        );
    }

    containBall(ball: Ball, restitution: number): void {
        const { x, y } = ball.physicsPosition;
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            ball.physicsPosition = this.getBallKickoffPosition();
            ball.velocity = new Vector2();
            return;
        }

        const r = ball.radius;
        const leftLine = this.leftGoal.lineX;
        const rightLine = this.rightGoal.lineX;
        const leftBack = this.leftGoal.backX;
        const rightBack = this.rightGoal.backX;
        const goalTop = this.leftGoal.topY;
        const goalBottom = this.leftGoal.bottomY;

        let vx = ball.velocity.x;
        let vy = ball.velocity.y;

        // 1. Goal-pocket containment: handles balls inside or pinched across a
        //    goal pocket's back/side walls without ejecting them onto the pitch.
        const beyondGoalLine = x < leftLine + r || x > rightLine - r;
        const inGoalPocketBand =
            (y >= goalTop + r && y <= goalBottom - r) ||
            ((x < leftLine || x > rightLine) &&
                y >= goalTop - r &&
                y <= goalBottom + r);

        if (beyondGoalLine && inGoalPocketBand) {
            const clampedX = clamp(x, leftBack + r, rightBack - r);
            const clampedY = clamp(y, goalTop + r, goalBottom - r);

            if (clampedX !== x) {
                vx =
                    clampedX > x
                        ? Math.abs(vx) * restitution
                        : -Math.abs(vx) * restitution;
            }
            if (clampedY !== y) {
                vy =
                    clampedY > y
                        ? Math.abs(vy) * restitution
                        : -Math.abs(vy) * restitution;
            }

            ball.physicsPosition = new Vector2(clampedX, clampedY);
            ball.velocity = new Vector2(vx, vy);
            ball.clampSpeed();
            return;
        }

        // 2. Curved elliptical boundary containment (including deep escapes).
        const cx = this.center.x;
        const cy = this.center.y;
        const rx = this.radiusX;
        const ry = this.radiusY;
        const nxNorm = (x - cx) / rx;
        const nyNorm = (y - cy) / ry;
        const normSq = nxNorm * nxNorm + nyNorm * nyNorm;

        const ok = closestPointOnEllipseInto(
            x,
            y,
            cx,
            cy,
            rx,
            ry,
            ellipseScratch
        );
        if (!ok) {
            ball.physicsPosition = this.getBallKickoffPosition();
            ball.velocity = new Vector2();
            return;
        }

        if (normSq < 1 && ellipseScratch.distance >= r) {
            // Strictly inside the curved ellipse with >= r clearance.
            ball.clampSpeed();
            return;
        }

        const inward = computeEllipseInwardNormal(
            ellipseScratch.x,
            ellipseScratch.y,
            cx,
            cy,
            rx,
            ry
        );
        if (inward === null) {
            ball.physicsPosition = this.getBallKickoffPosition();
            ball.velocity = new Vector2();
            return;
        }

        const finalX = ellipseScratch.x + inward.x * r;
        const finalY = ellipseScratch.y + inward.y * r;

        const outwardSpeed = -(vx * inward.x + vy * inward.y);
        if (outwardSpeed > 0) {
            const impulse = outwardSpeed * (1 + restitution);
            vx += inward.x * impulse;
            vy += inward.y * impulse;
        }

        ball.physicsPosition = new Vector2(finalX, finalY);
        ball.velocity = new Vector2(vx, vy);
        ball.clampSpeed();
    }

    clampVisualPoint(
        originX: number,
        originY: number,
        targetX: number,
        targetY: number,
        radius: number
    ): { x: number; y: number } {
        const r = Number.isFinite(radius) ? Math.max(0, radius) : 0;
        const pitchLeft = this.leftGoal.lineX + r;
        const pitchRight = this.rightGoal.lineX - r;
        const goalLeftBack = this.leftGoal.backX + r;
        const goalRightBack = this.rightGoal.backX - r;
        const goalTop = this.leftGoal.topY + r;
        const goalBottom = this.leftGoal.bottomY - r;

        const originInGoalPocket =
            (originX < pitchLeft || originX > pitchRight) &&
            originY >= this.leftGoal.topY - r &&
            originY <= this.leftGoal.bottomY + r;

        if (originInGoalPocket) {
            const clampedX = clamp(targetX, goalLeftBack, goalRightBack);
            const stillInGoalPocket =
                clampedX < pitchLeft || clampedX > pitchRight;
            if (stillInGoalPocket) {
                return {
                    x: clampedX,
                    y: clamp(targetY, goalTop, goalBottom),
                };
            }
            return this.clampInsideEllipse(clampedX, targetY, r);
        }

        const originInGoalMouthY =
            originY >= goalTop && originY <= goalBottom;
        const enteringGoalPocket =
            targetX < pitchLeft || targetX > pitchRight;
        if (enteringGoalPocket && originInGoalMouthY) {
            return {
                x: clamp(targetX, goalLeftBack, goalRightBack),
                y: clamp(targetY, goalTop, goalBottom),
            };
        }

        return this.clampInsideEllipse(targetX, targetY, r);
    }

    clampPlayablePoint(
        pos: Vector2,
        margin: number,
        _cornerMargin?: number
    ): Vector2 {
        const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0;
        const clamped = this.clampInsideEllipse(pos.x, pos.y, safeMargin);

        // Keep tactical points on the pitch side of the chord goal lines.
        const minX = Math.min(this.center.x, this.leftGoal.lineX + safeMargin);
        const maxX = Math.max(this.center.x, this.rightGoal.lineX - safeMargin);
        const x = clamp(clamped.x, minX, maxX);

        return new Vector2(x, clamped.y);
    }

    getBallKickoffPosition(): Vector2 {
        return new Vector2(this.center.x, this.center.y);
    }

    private getTeamSpawnX(team: Team): number {
        return team === "RED"
            ? this.center.x - EllipticalField.TEAM_SPAWN_OFFSET_X
            : this.center.x + EllipticalField.TEAM_SPAWN_OFFSET_X;
    }

    getKickoffSpawnPositions(team: Team, count: number): Vector2[] {
        if (count <= 0) {
            return [];
        }

        const spawnX = this.getTeamSpawnX(team);
        const cy = this.center.y;
        const spawnMargin = Player.PLAYER_RADIUS + 20;

        let offsets: number[];
        if (count === 1) {
            offsets = [0];
        } else if (count === 2) {
            offsets = [-75, 75];
        } else if (count === 3) {
            offsets = [-110, 0, 110];
        } else {
            const maxSpan = Math.min(180, (count - 1) * 50);
            offsets = [];
            for (let i = 0; i < count; i++) {
                offsets.push(-maxSpan + (2 * maxSpan * i) / (count - 1));
            }
        }

        return offsets.map((dy) =>
            this.clampPlayablePoint(new Vector2(spawnX, cy + dy), spawnMargin)
        );
    }

    getLateJoinSpawnPosition(team: Team, existingTeamCount: number): Vector2 {
        const spawnX = this.getTeamSpawnX(team);
        const spawnMargin = Player.PLAYER_RADIUS + 20;
        const initialOffsets = [0, -75, 75, -140, 140];
        const yOffset =
            initialOffsets[existingTeamCount] ??
            (existingTeamCount % 2 === 0 ? 1 : -1) *
                Math.min(180, existingTeamCount * 40);
        return this.clampPlayablePoint(
            new Vector2(spawnX, this.center.y + yOffset),
            spawnMargin
        );
    }

    detectCorner(_pos: Vector2, _margin: number): FieldCornerId | null {
        return null;
    }

    getCornerPoint(_corner: FieldCornerId): Vector2 | null {
        return null;
    }

    private createBoundary(rx: number, ry: number): Boundary {
        const boundary = new Boundary();
        const alpha = this.goalOpeningHalfAngle;

        // 1. Two exact open EllipticalArc boundaries (lower & upper) connecting
        //    the four goalposts with inward analytical normals.
        const lowerArc = new EllipticalArc(
            this.center,
            rx,
            ry,
            alpha,
            Math.PI - alpha,
            "inward"
        );
        const upperArc = new EllipticalArc(
            this.center,
            rx,
            ry,
            Math.PI + alpha,
            Math.PI * 2 - alpha,
            "inward"
        );

        boundary.addShape(lowerArc);
        boundary.addShape(upperArc);

        // 2. Six recessed goal-pocket LineSegments anchored directly to the exact
        //    arc endpoint coordinates (zero seam gap, explicit inward normals).
        const leftTopPost = upperArc.startPoint;
        const leftBottomPost = lowerArc.endPoint;
        const rightTopPost = upperArc.endPoint;
        const rightBottomPost = lowerArc.startPoint;

        const leftBackTop = new Vector2(this.leftGoal.backX, leftTopPost.y);
        const leftBackBottom = new Vector2(
            this.leftGoal.backX,
            leftBottomPost.y
        );
        const rightBackTop = new Vector2(this.rightGoal.backX, rightTopPost.y);
        const rightBackBottom = new Vector2(
            this.rightGoal.backX,
            rightBottomPost.y
        );

        // Left goal pocket (top, bottom, back)
        boundary.addShape(
            new LineSegment(leftTopPost, leftBackTop, new Vector2(0, 1))
        );
        boundary.addShape(
            new LineSegment(leftBackBottom, leftBottomPost, new Vector2(0, -1))
        );
        boundary.addShape(
            new LineSegment(leftBackTop, leftBackBottom, new Vector2(1, 0))
        );

        // Right goal pocket (top, bottom, back)
        boundary.addShape(
            new LineSegment(rightTopPost, rightBackTop, new Vector2(0, 1))
        );
        boundary.addShape(
            new LineSegment(
                rightBackBottom,
                rightBottomPost,
                new Vector2(0, -1)
            )
        );
        boundary.addShape(
            new LineSegment(rightBackTop, rightBackBottom, new Vector2(-1, 0))
        );

        return boundary;
    }
}
