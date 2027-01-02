import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";

export interface MatchSceneShaderUniforms {
    readonly bake: {
        readonly uPitchHalf: readonly [number, number];
        readonly uCornerRadius: number;
        readonly uGoal: readonly [number, number];
        readonly uCenterCircleRadius: number;
        readonly uPenaltyArea: readonly [number, number];
        readonly uGoalArea: readonly [number, number];
        readonly uPenaltySpot: readonly [number, number];
        readonly uTexHalfSpan: readonly [number, number];
    };
    readonly frame: {
        readonly uPitchHalf: readonly [number, number];
        readonly uCornerRadius: number;
        readonly uGoal: readonly [number, number];
        readonly uTexSpan: readonly [number, number];
        readonly uTexClip: readonly [number, number];
        readonly uFloorTile: readonly [number, number];
        readonly uApronFade: readonly [number, number, number, number];
        readonly uDuskHalf: readonly [number, number];
        readonly uBowl: readonly [number, number, number];
        readonly uCrowdGeom: readonly [number, number];
        readonly uCrowdAisles: readonly [number, number, number];
        readonly uEntityRadii: readonly [number, number];
    };
}

/**
 * Pure mapping from a `FieldVisualDefinition` to the static WebGL uniform
 * values consumed by `bake.glsl` and the `FRAME` shader (`head`/`floor`/`crowd`/`main`).
 */
export function buildMatchSceneShaderUniforms(
    visual: FieldVisualDefinition
): MatchSceneShaderUniforms {
    const { pitch, goals, markings, webgl, crowd } = visual;
    return {
        bake: {
            uPitchHalf: [pitch.halfWidth, pitch.halfHeight],
            uCornerRadius: pitch.cornerRadius,
            uGoal: [goals.halfWidth, goals.depth],
            uCenterCircleRadius: markings.centreCircleRadius,
            uPenaltyArea: [markings.penaltyAreaDepth, markings.penaltyAreaHalfWidth],
            uGoalArea: [markings.goalAreaDepth, markings.goalAreaHalfWidth],
            uPenaltySpot: [markings.penaltySpotDistance, markings.penaltyArcRadius],
            uTexHalfSpan: [webgl.textureHalfSpanX, webgl.textureHalfSpanY],
        },
        frame: {
            uPitchHalf: [pitch.halfWidth, pitch.halfHeight],
            uCornerRadius: pitch.cornerRadius,
            uGoal: [goals.halfWidth, goals.depth],
            uTexSpan: [webgl.textureSpanWidth, webgl.textureSpanHeight],
            uTexClip: [webgl.textureClipHalfX, webgl.textureClipHalfY],
            uFloorTile: [webgl.floorTileWidth, webgl.floorTileHeight],
            uApronFade: webgl.apronFade,
            uDuskHalf: [webgl.duskHalfX, webgl.duskHalfY],
            uBowl: [crowd.bowlHalfX, crowd.bowlHalfY, crowd.bowlCornerRadius],
            uCrowdGeom: [crowd.quarterLength, crowd.seatSpacing],
            uCrowdAisles: crowd.aisleColumnIndices,
            uEntityRadii: [Player.PLAYER_RADIUS, Ball.BALL_RADIUS],
        },
    };
}

function isPositiveFinite(v: number): boolean {
    return Number.isFinite(v) && v > 0;
}

export function isValidVisualDefinition(visual: FieldVisualDefinition): boolean {
    const { pitch, goals, webgl, crowd } = visual;
    return (
        isPositiveFinite(pitch.halfWidth) &&
        isPositiveFinite(pitch.halfHeight) &&
        Number.isFinite(pitch.cornerRadius) &&
        pitch.cornerRadius >= 0 &&
        isPositiveFinite(goals.halfWidth) &&
        isPositiveFinite(goals.depth) &&
        isPositiveFinite(webgl.viewWidth) &&
        isPositiveFinite(webgl.viewHeight) &&
        Number.isSafeInteger(webgl.bakeTextureWidth) &&
        webgl.bakeTextureWidth > 0 &&
        Number.isSafeInteger(webgl.bakeTextureHeight) &&
        webgl.bakeTextureHeight > 0 &&
        isPositiveFinite(webgl.textureSpanWidth) &&
        isPositiveFinite(webgl.textureSpanHeight) &&
        isPositiveFinite(webgl.textureHalfSpanX) &&
        isPositiveFinite(webgl.textureHalfSpanY) &&
        isPositiveFinite(webgl.floorTileWidth) &&
        isPositiveFinite(webgl.floorTileHeight) &&
        isPositiveFinite(crowd.bowlCornerRadius) &&
        isPositiveFinite(crowd.quarterLength) &&
        isPositiveFinite(crowd.seatSpacing) &&
        Number.isSafeInteger(crowd.seats) &&
        crowd.seats > 0
    );
}
