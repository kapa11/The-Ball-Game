import type { Team } from "../game/PlayerData.ts";
import { Vector2 } from "../math/Vector2.ts";
import { Boundary } from "../physics/boundary/Boundary.ts";
import { LineSegment } from "../physics/boundary/LineSegment.ts";
import { Ball } from "./Ball.ts";
import type {
    FieldCornerId,
    FieldId,
    GoalGeometry,
    GoalSide,
    PlayField,
    RectBounds,
} from "./PlayField.ts";

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

export class RegularField implements PlayField {

    static readonly SCALE = 10;

    static readonly WORLD_MARGIN_X = 120;
    static readonly WORLD_MARGIN_Y = 80;

    static readonly PITCH_WIDTH = 105 * RegularField.SCALE;
    static readonly PITCH_HEIGHT = 68 * RegularField.SCALE;

    static readonly GOAL_WIDTH = 12 * RegularField.SCALE;
    static readonly GOAL_DEPTH = 5 * RegularField.SCALE;
    static readonly GOAL_OPENING = RegularField.GOAL_WIDTH;
    static readonly GOAL_POST_RADIUS = 4;

    /** Radius of the rounded pitch corners. The match shader bake.glsl repeats it. */
    static readonly CORNER_RADIUS = 50;
    /** Straight pieces per corner wall: at most 0.3 units away from the true curve. */
    private static readonly CORNER_SEGMENTS = 8;

    static readonly CENTRE_CIRCLE_RADIUS = 9.15 * RegularField.SCALE;

    static readonly PENALTY_AREA_DEPTH = 16.5 * RegularField.SCALE;
    static readonly PENALTY_AREA_WIDTH = 40.32 * RegularField.SCALE;

    static readonly GOAL_AREA_DEPTH = 5.5 * RegularField.SCALE;
    static readonly GOAL_AREA_WIDTH = 18.32 * RegularField.SCALE;

    static readonly PENALTY_SPOT_DISTANCE = 11 * RegularField.SCALE;
    static readonly PENALTY_ARC_RADIUS = 9.15 * RegularField.SCALE;

    readonly id: FieldId = "regular";
    readonly center: Vector2;
    readonly playableBounds: RectBounds;
    readonly worldBounds: RectBounds;
    readonly boundary: Boundary;
    readonly leftGoal: GoalGeometry;
    readonly rightGoal: GoalGeometry;
    readonly hasFlatEndlines = true;

    constructor() {
        const left = RegularField.WORLD_MARGIN_X;
        const right = left + RegularField.PITCH_WIDTH;
        const top = RegularField.WORLD_MARGIN_Y;
        const bottom = top + RegularField.PITCH_HEIGHT;
        const centerX = left + RegularField.PITCH_WIDTH / 2;
        const centerY = top + RegularField.PITCH_HEIGHT / 2;
        const goalTop = top + (RegularField.PITCH_HEIGHT - RegularField.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + RegularField.GOAL_WIDTH;
        const leftGoalBack = left - RegularField.GOAL_DEPTH;
        const rightGoalBack = right + RegularField.GOAL_DEPTH;

        this.center = new Vector2(centerX, centerY);
        this.playableBounds = {
            minX: left,
            maxX: right,
            minY: top,
            maxY: bottom,
            width: RegularField.PITCH_WIDTH,
            height: RegularField.PITCH_HEIGHT,
        };
        this.worldBounds = {
            minX: leftGoalBack,
            maxX: rightGoalBack,
            minY: top,
            maxY: bottom,
            width: RegularField.PITCH_WIDTH + 2 * RegularField.GOAL_DEPTH,
            height: RegularField.PITCH_HEIGHT,
        };
        this.leftGoal = {
            side: "LEFT",
            lineX: left,
            backX: leftGoalBack,
            topY: goalTop,
            bottomY: goalBottom,
            center: new Vector2(left, centerY),
            width: RegularField.GOAL_WIDTH,
            depth: RegularField.GOAL_DEPTH,
        };
        this.rightGoal = {
            side: "RIGHT",
            lineX: right,
            backX: rightGoalBack,
            topY: goalTop,
            bottomY: goalBottom,
            center: new Vector2(right, centerY),
            width: RegularField.GOAL_WIDTH,
            depth: RegularField.GOAL_DEPTH,
        };
        this.boundary = this.createBoundary();
    }

    /**
     * Centre of the curve that rounds off the corner `pos` is in, or null when
     * `pos` is not beside a rounded corner.
     */
    static cornerCentreFor(pos: Vector2): Vector2 | null {
        const r = RegularField.CORNER_RADIUS;
        const x = Math.max(
            RegularField.WORLD_MARGIN_X + r,
            Math.min(RegularField.WORLD_MARGIN_X + RegularField.PITCH_WIDTH - r, pos.x)
        );
        const y = Math.max(
            RegularField.WORLD_MARGIN_Y + r,
            Math.min(RegularField.WORLD_MARGIN_Y + RegularField.PITCH_HEIGHT - r, pos.y)
        );
        return x === pos.x || y === pos.y ? null : new Vector2(x, y);
    }

    /** How far the rounded corners push the touchlines in at `x` (0 between them). */
    static cornerInset(x: number): number {
        const r = RegularField.CORNER_RADIUS;
        const fromEndline = Math.min(
            x - RegularField.WORLD_MARGIN_X,
            RegularField.WORLD_MARGIN_X + RegularField.PITCH_WIDTH - x
        );
        const beyondCentre = Math.max(0, Math.min(r, r - fromEndline));
        return r - Math.sqrt(r * r - beyondCentre * beyondCentre);
    }

    /**
     * Moves the centre of a circle of `radius` back inside the rounded corner it
     * pokes out of. Positions elsewhere come back unchanged.
     *
     * Uses pure scalar math to avoid intermediate Vector2 allocations on hot
     * client prediction, ball shadow, and interpolation paths.
     */
    static clampToRoundedCorner(
        x: number,
        y: number,
        radius: number
    ): { x: number; y: number } {
        const r = RegularField.CORNER_RADIUS;
        const minCx = RegularField.WORLD_MARGIN_X + r;
        const maxCx = RegularField.WORLD_MARGIN_X + RegularField.PITCH_WIDTH - r;
        const minCy = RegularField.WORLD_MARGIN_Y + r;
        const maxCy = RegularField.WORLD_MARGIN_Y + RegularField.PITCH_HEIGHT - r;

        const cx = x < minCx ? minCx : x > maxCx ? maxCx : x;
        const cy = y < minCy ? minCy : y > maxCy ? maxCy : y;
        if (cx === x || cy === y) {
            return { x, y };
        }

        const dx = x - cx;
        const dy = y - cy;
        const reach = r - radius;
        const distSq = dx * dx + dy * dy;
        if (reach >= 0 && distSq <= reach * reach) {
            return { x, y };
        }

        const dist = Math.sqrt(distSq);
        if (dist === 0) {
            return { x, y };
        }

        const scale = reach / dist;
        return { x: cx + dx * scale, y: cy + dy * scale };
    }

    /**
     * Returns true when a point lies inside the playable pitch, inside the
     * rounded corners, or in either goal pocket (inclusive of boundary lines).
     */
    static isPointInsideArena(pos: Vector2): boolean {
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return false;
        }
        const left = RegularField.WORLD_MARGIN_X;
        const right = left + RegularField.PITCH_WIDTH;
        const top = RegularField.WORLD_MARGIN_Y;
        const bottom = top + RegularField.PITCH_HEIGHT;
        const goalTop = top + (RegularField.PITCH_HEIGHT - RegularField.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + RegularField.GOAL_WIDTH;
        const leftGoalBack = left - RegularField.GOAL_DEPTH;
        const rightGoalBack = right + RegularField.GOAL_DEPTH;

        const inPitch =
            pos.x >= left && pos.x <= right && pos.y >= top && pos.y <= bottom;
        if (inPitch) {
            const r = RegularField.CORNER_RADIUS;
            const cx = clamp(pos.x, left + r, right - r);
            const cy = clamp(pos.y, top + r, bottom - r);
            if (cx === pos.x || cy === pos.y) {
                return true;
            }
            const dx = pos.x - cx;
            const dy = pos.y - cy;
            const maxDist = r + 1e-6;
            return dx * dx + dy * dy <= maxDist * maxDist;
        }

        const inGoalBandY = pos.y >= goalTop && pos.y <= goalBottom;
        const inLeftGoal = pos.x >= leftGoalBack && pos.x <= left && inGoalBandY;
        const inRightGoal = pos.x >= right && pos.x <= rightGoalBack && inGoalBandY;
        return inLeftGoal || inRightGoal;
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
        return RegularField.isPointInsideArena(pos);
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
            x < this.playableBounds.minX + r &&
            y >= this.leftGoal.topY + r &&
            y <= this.leftGoal.bottomY - r;
        if (inLeftGoal) {
            return true;
        }
        return (
            x > this.playableBounds.maxX - r &&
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
        const left = this.playableBounds.minX;
        const right = this.playableBounds.maxX;
        const top = this.playableBounds.minY;
        const bottom = this.playableBounds.maxY;
        const goalTop = this.leftGoal.topY;
        const goalBottom = this.leftGoal.bottomY;

        const inGoalMouthY = y >= goalTop + r && y <= goalBottom - r;
        const minX = inGoalMouthY ? this.leftGoal.backX + r : left + r;
        const maxX = inGoalMouthY ? this.rightGoal.backX - r : right - r;
        const clampedX = clamp(x, minX, maxX);

        const inGoalPocket = clampedX < left + r || clampedX > right - r;
        const minY = inGoalPocket ? goalTop + r : top + r;
        const maxY = inGoalPocket ? goalBottom - r : bottom - r;
        const clampedY = clamp(y, minY, maxY);

        let vx = ball.velocity.x;
        let vy = ball.velocity.y;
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

        let finalX = clampedX;
        let finalY = clampedY;

        const cr = RegularField.CORNER_RADIUS;
        const cx = clamp(finalX, left + cr, right - cr);
        const cy = clamp(finalY, top + cr, bottom - cr);
        if (cx !== finalX && cy !== finalY) {
            const toCx = cx - finalX;
            const toCy = cy - finalY;
            const dist = Math.hypot(toCx, toCy);
            const behindCorner = dist + r - cr;
            if (behindCorner > 0 && dist > 0) {
                const invDist = 1 / dist;
                const inwardX = toCx * invDist;
                const inwardY = toCy * invDist;
                finalX += inwardX * behindCorner;
                finalY += inwardY * behindCorner;
                const outwardSpeed = -(vx * inwardX + vy * inwardY);
                if (outwardSpeed > 0) {
                    const impulse = outwardSpeed * (1 + restitution);
                    vx += inwardX * impulse;
                    vy += inwardY * impulse;
                }
            }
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
        const pitchLeft = this.playableBounds.minX + radius;
        const pitchRight = this.playableBounds.maxX - radius;
        const pitchTop = this.playableBounds.minY + radius;
        const pitchBottom = this.playableBounds.maxY - radius;
        const goalLeftBack = this.leftGoal.backX + radius;
        const goalRightBack = this.rightGoal.backX - radius;
        const goalTop = this.leftGoal.topY + radius;
        const goalBottom = this.leftGoal.bottomY - radius;

        const originInGoalPocket = originX < pitchLeft || originX > pitchRight;
        if (originInGoalPocket) {
            const clampedX = clamp(targetX, goalLeftBack, goalRightBack);
            const stillInGoalPocket =
                clampedX < pitchLeft || clampedX > pitchRight;
            const clampedY = stillInGoalPocket
                ? clamp(targetY, goalTop, goalBottom)
                : clamp(targetY, pitchTop, pitchBottom);
            return { x: clampedX, y: clampedY };
        }

        const originInGoalMouthY = originY >= goalTop && originY <= goalBottom;
        const enteringGoalPocket = targetX < pitchLeft || targetX > pitchRight;
        if (enteringGoalPocket && originInGoalMouthY) {
            return {
                x: clamp(targetX, goalLeftBack, goalRightBack),
                y: clamp(targetY, goalTop, goalBottom),
            };
        }

        return RegularField.clampToRoundedCorner(
            clamp(targetX, pitchLeft, pitchRight),
            clamp(targetY, pitchTop, pitchBottom),
            radius
        );
    }

    clampPlayablePoint(
        pos: Vector2,
        margin: number,
        cornerMargin?: number
    ): Vector2 {
        const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0;
        const rawCornerMargin =
            cornerMargin !== undefined && Number.isFinite(cornerMargin)
                ? Math.max(0, cornerMargin)
                : safeMargin;
        const minX = Math.min(this.center.x, this.playableBounds.minX + safeMargin);
        const maxX = Math.max(this.center.x, this.playableBounds.maxX - safeMargin);
        const minY = Math.min(this.center.y, this.playableBounds.minY + safeMargin);
        const maxY = Math.max(this.center.y, this.playableBounds.maxY - safeMargin);
        const cornerRadiusClearance = Math.min(
            rawCornerMargin,
            RegularField.CORNER_RADIUS
        );
        const clamped = RegularField.clampToRoundedCorner(
            clamp(pos.x, minX, maxX),
            clamp(pos.y, minY, maxY),
            cornerRadiusClearance
        );
        return new Vector2(clamped.x, clamped.y);
    }

    getBallKickoffPosition(): Vector2 {
        return new Vector2(this.center.x, this.center.y);
    }

    private getTeamSpawnX(team: Team): number {
        return team === "RED"
            ? this.playableBounds.minX + 100
            : this.playableBounds.maxX - 100;
    }

    getKickoffSpawnPositions(team: Team, count: number): Vector2[] {
        if (count <= 0) {
            return [];
        }
        const spawnX = this.getTeamSpawnX(team);
        const centerY = this.center.y;

        let offsets: number[];
        if (count === 1) {
            offsets = [0];
        } else if (count === 2) {
            offsets = [-70, 70];
        } else if (count === 3) {
            offsets = [-100, 0, 100];
        } else {
            const maxSpan = Math.min(200, (count - 1) * 55);
            offsets = [];
            for (let i = 0; i < count; i++) {
                offsets.push(-maxSpan + (2 * maxSpan * i) / (count - 1));
            }
        }

        return offsets.map((dy) => new Vector2(spawnX, centerY + dy));
    }

    getLateJoinSpawnPosition(team: Team, existingTeamCount: number): Vector2 {
        const spawnX = this.getTeamSpawnX(team);
        const initialOffsets = [0, -70, 70, -140, 140];
        const yOffset =
            initialOffsets[existingTeamCount] ??
            ((existingTeamCount % 2 === 0 ? 1 : -1) *
                Math.min(200, existingTeamCount * 40));
        return new Vector2(spawnX, this.center.y + yOffset);
    }

    detectCorner(pos: Vector2, margin: number): FieldCornerId | null {
        const effectiveMargin = Math.max(Ball.BALL_RADIUS, margin);
        const { minX, maxX, minY, maxY } = this.playableBounds;
        const nearLeft =
            pos.x >= minX - Ball.BALL_RADIUS && pos.x <= minX + effectiveMargin;
        const nearRight =
            pos.x <= maxX + Ball.BALL_RADIUS && pos.x >= maxX - effectiveMargin;
        const nearTop =
            pos.y >= minY - Ball.BALL_RADIUS && pos.y <= minY + effectiveMargin;
        const nearBottom =
            pos.y <= maxY + Ball.BALL_RADIUS && pos.y >= maxY - effectiveMargin;

        if (nearLeft && nearTop) return "TOP_LEFT";
        if (nearRight && nearTop) return "TOP_RIGHT";
        if (nearLeft && nearBottom) return "BOTTOM_LEFT";
        if (nearRight && nearBottom) return "BOTTOM_RIGHT";
        return null;
    }

    getCornerPoint(corner: FieldCornerId): Vector2 {
        const { minX, maxX, minY, maxY } = this.playableBounds;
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

    private createBoundary(): Boundary {
        const boundary = new Boundary();

        const left = RegularField.WORLD_MARGIN_X;
        const right = left + RegularField.PITCH_WIDTH;

        const top = RegularField.WORLD_MARGIN_Y;
        const bottom = top + RegularField.PITCH_HEIGHT;

        const goalTop = top + (RegularField.PITCH_HEIGHT - RegularField.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + RegularField.GOAL_WIDTH;
        const leftGoalBack = left - RegularField.GOAL_DEPTH;
        const rightGoalBack = right + RegularField.GOAL_DEPTH;

        const r = RegularField.CORNER_RADIUS;

        // Top
        boundary.addShape(
            new LineSegment(
                new Vector2(left + r, top),
                new Vector2(right - r, top)
            )
        );

        // Bottom
        boundary.addShape(
            new LineSegment(
                new Vector2(left + r, bottom),
                new Vector2(right - r, bottom)
            )
        );

        // Left upper
        boundary.addShape(
            new LineSegment(
                new Vector2(left, top + r),
                new Vector2(left, goalTop)
            )
        );

        // Left lower
        boundary.addShape(
            new LineSegment(
                new Vector2(left, goalBottom),
                new Vector2(left, bottom - r)
            )
        );

        // Left goal top
        boundary.addShape(
            new LineSegment(
                new Vector2(left, goalTop),
                new Vector2(leftGoalBack, goalTop)
            )
        );

        // Left goal bottom
        boundary.addShape(
            new LineSegment(
                new Vector2(leftGoalBack, goalBottom),
                new Vector2(left, goalBottom)
            )
        );

        // Left goal back
        boundary.addShape(
            new LineSegment(
                new Vector2(leftGoalBack, goalTop),
                new Vector2(leftGoalBack, goalBottom)
            )
        );

        // Right upper
        boundary.addShape(
            new LineSegment(
                new Vector2(right, top + r),
                new Vector2(right, goalTop)
            )
        );

        // Right lower
        boundary.addShape(
            new LineSegment(
                new Vector2(right, goalBottom),
                new Vector2(right, bottom - r)
            )
        );

        // Right goal top
        boundary.addShape(
            new LineSegment(
                new Vector2(right, goalTop),
                new Vector2(rightGoalBack, goalTop)
            )
        );

        // Right goal bottom
        boundary.addShape(
            new LineSegment(
                new Vector2(right, goalBottom),
                new Vector2(rightGoalBack, goalBottom)
            )
        );

        // Right goal back
        boundary.addShape(
            new LineSegment(
                new Vector2(rightGoalBack, goalTop),
                new Vector2(rightGoalBack, goalBottom)
            )
        );

        // Rounded corners. In a square corner the ball rests where no player can get
        // behind it, and every kick bounces straight back, so play got stuck there.
        for (const [centreX, outwardX] of [[left + r, -1], [right - r, 1]]) {
            for (const [centreY, outwardY] of [[top + r, -1], [bottom - r, 1]]) {
                const pointAt = (step: number): Vector2 => {
                    const angle = (step / RegularField.CORNER_SEGMENTS) * (Math.PI / 2);
                    return new Vector2(
                        centreX + outwardX * r * Math.cos(angle),
                        centreY + outwardY * r * Math.sin(angle)
                    );
                };
                for (let step = 0; step < RegularField.CORNER_SEGMENTS; step++) {
                    boundary.addShape(new LineSegment(pointAt(step), pointAt(step + 1)));
                }
            }
        }

        return boundary;
    }
}

/**
 * Backwards-compatible alias for existing renderers, shaders, and tests that
 * still reference the rectangular field constants statically.
 */
export { RegularField as Field };
