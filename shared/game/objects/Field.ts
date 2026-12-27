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

    /** Radius of the rounded pitch corners. The match shader bake.glsl repeats it. */
    static readonly CORNER_RADIUS = 50;
    /** Straight pieces per corner wall: at most 0.3 units away from the true curve. */
    private static readonly CORNER_SEGMENTS = 8;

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
     * Centre of the curve that rounds off the corner `pos` is in, or null when
     * `pos` is not beside a rounded corner.
     */
    static cornerCentreFor(pos: Vector2): Vector2 | null {
        const r = Field.CORNER_RADIUS;
        const x = Math.max(
            Field.WORLD_MARGIN_X + r,
            Math.min(Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - r, pos.x)
        );
        const y = Math.max(
            Field.WORLD_MARGIN_Y + r,
            Math.min(Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT - r, pos.y)
        );
        return x === pos.x || y === pos.y ? null : new Vector2(x, y);
    }

    /** How far the rounded corners push the touchlines in at `x` (0 between them). */
    static cornerInset(x: number): number {
        const r = Field.CORNER_RADIUS;
        const fromEndline = Math.min(
            x - Field.WORLD_MARGIN_X,
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - x
        );
        const beyondCentre = Math.max(0, Math.min(r, r - fromEndline));
        return r - Math.sqrt(r * r - beyondCentre * beyondCentre);
    }

    /**
     * Moves the centre of a circle of `radius` back inside the rounded corner it
     * pokes out of. Positions elsewhere come back unchanged.
     */
    static clampToRoundedCorner(
        x: number,
        y: number,
        radius: number
    ): { x: number; y: number } {
        const pos = new Vector2(x, y);
        const centre = Field.cornerCentreFor(pos);
        const reach = Field.CORNER_RADIUS - radius;
        if (centre === null || pos.sub(centre).length() <= reach) {
            return { x, y };
        }
        const clamped = centre.add(pos.sub(centre).normalize().scale(reach));
        return { x: clamped.x, y: clamped.y };
    }

    /**
     * Returns true when a point lies inside the playable pitch, inside the
     * rounded corners, or in either goal pocket (inclusive of boundary lines).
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
            const centre = Field.cornerCentreFor(pos);
            return (
                centre === null ||
                pos.sub(centre).length() <= Field.CORNER_RADIUS + 1e-6
            );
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

        const r = Field.CORNER_RADIUS;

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
                    const angle = (step / Field.CORNER_SEGMENTS) * (Math.PI / 2);
                    return new Vector2(
                        centreX + outwardX * r * Math.cos(angle),
                        centreY + outwardY * r * Math.sin(angle)
                    );
                };
                for (let step = 0; step < Field.CORNER_SEGMENTS; step++) {
                    boundary.addShape(new LineSegment(pointAt(step), pointAt(step + 1)));
                }
            }
        }

        return boundary;
    }
}