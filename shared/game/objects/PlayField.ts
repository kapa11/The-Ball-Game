import type { Team } from "../game/PlayerData.ts";
import type { Vector2 } from "../math/Vector2.ts";
import type { Boundary } from "../physics/boundary/Boundary.ts";
import type { Ball } from "./Ball.ts";

/**
 * Supported playing field identifiers.
 * Future field shapes (e.g. elliptical) will extend this list in later stages.
 */
export const SUPPORTED_FIELD_IDS = ["regular"] as const;

export type FieldId = (typeof SUPPORTED_FIELD_IDS)[number];

export type GoalSide = "LEFT" | "RIGHT";

export type FieldCornerId =
    | "TOP_LEFT"
    | "TOP_RIGHT"
    | "BOTTOM_LEFT"
    | "BOTTOM_RIGHT";

export interface RectBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
    readonly width: number;
    readonly height: number;
}

export interface GoalGeometry {
    readonly side: GoalSide;
    /** X coordinate of the goal line meeting the playable pitch. */
    readonly lineX: number;
    /** X coordinate of the back wall of the goal pocket. */
    readonly backX: number;
    readonly topY: number;
    readonly bottomY: number;
    readonly center: Vector2;
    readonly width: number;
    readonly depth: number;
}

/**
 * Framework-independent playing-field contract consumed by authoritative
 * simulation, goal detection, bot AI, and client prediction/interpolation.
 *
 * Intentionally excludes rendering-specific properties (textures, shaders,
 * crowd layout, and pitch markings).
 */
export interface PlayField {
    /** Field identifier (e.g. `"regular"`, `"elliptical"`). */
    readonly id: string;
    readonly center: Vector2;
    /** Bounding box of the playable pitch (excluding goal pockets). */
    readonly playableBounds: RectBounds;
    /** Outer bounding box of the arena (including goal pockets). */
    readonly worldBounds: RectBounds;
    /** Physical boundary shapes consumed by CollisionSystem. */
    readonly boundary: Boundary;
    readonly leftGoal: GoalGeometry;
    readonly rightGoal: GoalGeometry;
    /**
     * True when the field has flat vertical endlines flanking the goal mouths
     * (e.g. a standard rectangular pitch). Curved fields set this to false.
     */
    readonly hasFlatEndlines: boolean;

    /** Returns which goal the ball has scored in, or null if no goal occurred. */
    checkGoal(ball: Ball): GoalSide | null;

    /**
     * Returns true when `pos` lies inside the playable pitch or either goal
     * pocket (inclusive of boundary lines).
     */
    isPointInsideArena(pos: Vector2): boolean;

    /**
     * Returns true when an entity of `radius` at `(x, y)` is positioned inside
     * either goal pocket beyond the playable pitch.
     */
    isInsideGoalPocket(x: number, y: number, radius: number): boolean;

    /**
     * Emergency containment recovery when a player-wall pinch pushes the ball
     * outside the arena before wall resolution runs. Mutates `ball.physicsPosition`
     * and `ball.velocity` in place with `restitution` and speed clamping.
     */
    containBall(ball: Ball, restitution: number): void;

    /**
     * Clamps a visually offset or extrapolated entity position `(targetX, targetY)`
     * of `radius` against the field and goal-pocket walls, anchored from the
     * simulation/origin position `(originX, originY)`.
     */
    clampVisualPoint(
        originX: number,
        originY: number,
        targetX: number,
        targetY: number,
        radius: number
    ): { x: number; y: number };

    /**
     * Clamps a tactical/navigation point inside the playable field (excluding
     * goal pockets) with at least `margin` clearance from outer walls.
     *
     * When `cornerMargin` is provided, rounded/corner walls use that clearance
     * instead of `margin`.
     */
    clampPlayablePoint(
        pos: Vector2,
        margin: number,
        cornerMargin?: number
    ): Vector2;

    /** Returns the kickoff and post-goal reset position for the ball. */
    getBallKickoffPosition(): Vector2;

    /** Returns deterministic kickoff spawn positions for `count` players on `team`. */
    getKickoffSpawnPositions(team: Team, count: number): Vector2[];

    /** Returns a non-overlapping spawn position for a player joining `team`. */
    getLateJoinSpawnPosition(team: Team, existingTeamCount: number): Vector2;

    /**
     * Detects whether `pos` lies inside a corner danger region of width `margin`.
     * Fields without discrete corners may return `null`.
     */
    detectCorner(pos: Vector2, margin: number): FieldCornerId | null;

    /**
     * Returns the reference vertex for `corner`, or `null` when the field has
     * no discrete corner geometry.
     */
    getCornerPoint(corner: FieldCornerId): Vector2 | null;
}
