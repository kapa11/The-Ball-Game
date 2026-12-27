import { Boundary } from "../physics/boundary/Boundary.ts";
import { LineSegment } from "../physics/boundary/LineSegment.ts";
import { Vector2 } from "../math/Vector2.ts";

export class Field {

    static readonly SCALE = 10;

    static readonly WORLD_MARGIN_X = 120;
    static readonly WORLD_MARGIN_Y = 80;

    static readonly PITCH_WIDTH = 105 * Field.SCALE;
    static readonly PITCH_HEIGHT = 68 * Field.SCALE;


    static readonly GOAL_WIDTH = 12 * Field.SCALE;
    static readonly GOAL_DEPTH = 5 * Field.SCALE;
    static readonly GOAL_OPENING = Field.GOAL_WIDTH;
    static readonly GOAL_POST_RADIUS = 4;

    /** How far along each wall the diagonal across a pitch corner starts. */
    static readonly CORNER_CUT = 25;

    static readonly CENTRE_CIRCLE_RADIUS = 9.15 * Field.SCALE;

    static readonly PENALTY_AREA_DEPTH = 16.5 * Field.SCALE;
    static readonly PENALTY_AREA_WIDTH = 40.32 * Field.SCALE;

    static readonly GOAL_AREA_DEPTH = 5.5 * Field.SCALE;
    static readonly GOAL_AREA_WIDTH = 18.32 * Field.SCALE;

    static readonly PENALTY_SPOT_DISTANCE = 11 * Field.SCALE;
    static readonly PENALTY_ARC_RADIUS = 9.15 * Field.SCALE;

    readonly boundary: Boundary;

    constructor() {
        this.boundary = this.createBoundary();
    }

    /**
     * How far a point is on the playing side of the nearest corner diagonal.
     * Negative means it is behind the diagonal.
     */
    static distanceInsideCornerCut(pos: Vector2): number {
        const fromEndline = Math.min(
            pos.x - Field.WORLD_MARGIN_X,
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - pos.x
        );
        const fromTouchline = Math.min(
            pos.y - Field.WORLD_MARGIN_Y,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT - pos.y
        );
        return (fromEndline + fromTouchline - Field.CORNER_CUT) / Math.SQRT2;
    }

    /**
     * Returns true when a point lies inside the playable pitch, in front of the
     * corner diagonals, or in either goal pocket (inclusive of boundary lines).
     */
    static isPointInsideArena(pos: Vector2): boolean {
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return false;
        }
        const left = Field.WORLD_MARGIN_X;
        const right = left + Field.PITCH_WIDTH;
        const top = Field.WORLD_MARGIN_Y;
        const bottom = top + Field.PITCH_HEIGHT;
        const goalTop = top + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + Field.GOAL_WIDTH;
        const leftGoalBack = left - Field.GOAL_DEPTH;
        const rightGoalBack = right + Field.GOAL_DEPTH;

        const inPitch =
            pos.x >= left && pos.x <= right && pos.y >= top && pos.y <= bottom;
        if (inPitch) {
            return Field.distanceInsideCornerCut(pos) >= -1e-6;
        }

        const inGoalBandY = pos.y >= goalTop && pos.y <= goalBottom;
        const inLeftGoal = pos.x >= leftGoalBack && pos.x <= left && inGoalBandY;
        const inRightGoal = pos.x >= right && pos.x <= rightGoalBack && inGoalBandY;
        return inLeftGoal || inRightGoal;
    }

    private createBoundary(): Boundary {
        const boundary = new Boundary();

        const left = Field.WORLD_MARGIN_X;
        const right = left + Field.PITCH_WIDTH;

        const top = Field.WORLD_MARGIN_Y;
        const bottom = top + Field.PITCH_HEIGHT;

        const goalTop = top + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + Field.GOAL_WIDTH;
        const leftGoalBack = left - Field.GOAL_DEPTH;
        const rightGoalBack = right + Field.GOAL_DEPTH;

        // Top
        boundary.addShape(
            new LineSegment(
                new Vector2(left, top),
                new Vector2(right, top)
            )
        );

        // Bottom
        boundary.addShape(
            new LineSegment(
                new Vector2(left, bottom),
                new Vector2(right, bottom)
            )
        );

        // Left upper
        boundary.addShape(
            new LineSegment(
                new Vector2(left, top),
                new Vector2(left, goalTop)
            )
        );

        // Left lower
        boundary.addShape(
            new LineSegment(
                new Vector2(left, goalBottom),
                new Vector2(left, bottom)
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
                new Vector2(right, top),
                new Vector2(right, goalTop)
            )
        );

        // Right lower
        boundary.addShape(
            new LineSegment(
                new Vector2(right, goalBottom),
                new Vector2(right, bottom)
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

        // Diagonal corners. In a square corner the ball rests where no player can get
        // behind it, and every kick bounces straight back, so play got stuck there.
        for (const [cornerX, inwardX] of [[left, 1], [right, -1]]) {
            for (const [cornerY, inwardY] of [[top, 1], [bottom, -1]]) {
                boundary.addShape(
                    new LineSegment(
                        new Vector2(cornerX + inwardX * Field.CORNER_CUT, cornerY),
                        new Vector2(cornerX, cornerY + inwardY * Field.CORNER_CUT)
                    )
                );
            }
        }

        return boundary;
    }
}