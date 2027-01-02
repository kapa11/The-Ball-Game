import type { FieldId } from "../../../../shared/game/objects/PlayField.ts";

/**
 * Geometric outline family used by the client rendering pipeline.
 * Future stages will extend this union (e.g. `"ellipse"`) without modifying
 * the shared physics `PlayField` contract.
 */
export type FieldVisualShape = "rounded-rectangle";

export interface PitchVisualGeometry {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
    readonly halfWidth: number;
    readonly halfHeight: number;
    readonly centerX: number;
    readonly centerY: number;
    readonly cornerRadius: number;
    /** Vertical inset pushed inward by rounded/curved corners at world X. */
    cornerInsetAtX(x: number): number;
}

export interface GoalVisualGeometry {
    readonly width: number;
    readonly halfWidth: number;
    readonly depth: number;
    readonly topY: number;
    readonly bottomY: number;
    readonly leftLineX: number;
    readonly rightLineX: number;
    readonly leftBackX: number;
    readonly rightBackX: number;
    readonly postRadius: number;
}

export interface PitchMarkingsVisual {
    readonly centreCircleRadius: number;
    readonly penaltyAreaDepth: number;
    readonly penaltyAreaWidth: number;
    readonly penaltyAreaHalfWidth: number;
    readonly goalAreaDepth: number;
    readonly goalAreaWidth: number;
    readonly goalAreaHalfWidth: number;
    readonly penaltySpotDistance: number;
    readonly penaltyArcRadius: number;
    readonly penaltyArcHalfAngleRad: number;
    readonly mowingStripeWidth: number;
    /** Distance from either goal mouth used to normalize stadium excitement. */
    readonly dangerRadius: number;
}

export interface WebGLFieldVisualConfig {
    /** Minimum visible world span for camera zoom framing. */
    readonly viewWidth: number;
    readonly viewHeight: number;
    /** Pixel dimensions of the pre-baked pitch markings texture. */
    readonly bakeTextureWidth: number;
    readonly bakeTextureHeight: number;
    /** Full world-space span mapped onto UV [0, 1] for markings and trails. */
    readonly textureSpanWidth: number;
    readonly textureSpanHeight: number;
    /** Half world-space span used by the bake shader to map UV -> world coords. */
    readonly textureHalfSpanX: number;
    readonly textureHalfSpanY: number;
    /** World half-extents outside which markings and trail samples are clipped. */
    readonly textureClipHalfX: number;
    readonly textureClipHalfY: number;
    /** Glass floor slab tile dimensions in world units. */
    readonly floorTileWidth: number;
    readonly floorTileHeight: number;
    /** Apron surround ambient falloff `[outerX, innerX, outerY, innerY]`. */
    readonly apronFade: readonly [number, number, number, number];
    /** Half-extents of the post-match dusk overlay box. */
    readonly duskHalfX: number;
    readonly duskHalfY: number;
}

export interface CrowdBowlVisualConfig {
    /** Half-dimensions of the straight inner core of the rounded stadium bowl. */
    readonly bowlHalfX: number;
    readonly bowlHalfY: number;
    /** Corner radius of the stadium bowl inner ring. */
    readonly bowlCornerRadius: number;
    /** Arc length of one rounded corner quadrant along the bowl inner ring. */
    readonly bowlCornerArcLength: number;
    /** Arc length along one quadrant of the bowl inner ring. */
    readonly quarterLength: number;
    /** Seat columns once round the bowl (crowd texture width). */
    readonly seats: number;
    /** World-unit seat spacing along the bowl inner ring. */
    readonly seatSpacing: number;
    /** Quadrant column indices for stair aisles. */
    readonly aisleColumnIndices: readonly [number, number, number];
    /** X-thresholds defining "behind goal" excitement `[startX, spanX]`. */
    readonly behindGoalStartX: number;
    readonly behindGoalSpanX: number;
    /** Horizontal scales controlling initial and live crowd team-territory split. */
    readonly initTeamSplitScaleX: number;
    readonly genTeamSplitScaleX: number;
    /** Vertical aim corridor half-width around goal centre for shot reactions. */
    readonly shotAimHalfWidth: number;
}

export interface PixiStadiumVisualConfig {
    readonly apronPadX: number;
    readonly apronPadY: number;
    readonly standInnerGap: number;
    readonly lowerTierDepthX: number;
    readonly lowerTierDepthY: number;
    readonly upperTierDepthX: number;
    readonly upperTierDepthY: number;
    readonly outerRimPad: number;
    readonly towerInsetX: number;
    readonly towerInsetY: number;
}

/**
 * Client-side visual specification consumed by the WebGL MatchScene, GLSL
 * shaders, TrailBuffer, Crowd simulation, PlayerNames, StadiumEventBus, and
 * PixiJS fallback renderer.
 *
 * Strictly decoupled from the shared physics `PlayField` contract.
 */
export interface FieldVisualDefinition {
    readonly fieldId: FieldId;
    readonly shape: FieldVisualShape;
    readonly pitch: PitchVisualGeometry;
    readonly goals: GoalVisualGeometry;
    readonly markings: PitchMarkingsVisual;
    readonly webgl: WebGLFieldVisualConfig;
    readonly crowd: CrowdBowlVisualConfig;
    readonly pixiStadium: PixiStadiumVisualConfig;
}
