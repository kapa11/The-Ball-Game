/**
 * Geometric outline family used by the client rendering pipeline.
 */
export type FieldVisualShape = "rounded-rectangle" | "ellipse";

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

export interface EllipticalSeatingTierVisual {
    readonly name: "lower" | "middle" | "upper";
    /** Radial offset in world units from the inner stadium bowl ellipse. */
    readonly innerOffset: number;
    readonly outerOffset: number;
    readonly rowCount: number;
    /** Concourse walkway gap immediately behind this tier (0 for outer tier). */
    readonly walkwayAfter: number;
}

export interface EllipticalArenaThemeVisual {
    /** Luminous pitch markings RGB (0..1) for WebGL. */
    readonly markingGlowRgb: readonly [number, number, number];
    /** Outer elliptical boundary RGB (0..1) for WebGL. */
    readonly boundaryEdgeRgb: readonly [number, number, number];
    /** Illuminated inner stadium bowl rim RGB (0..1) for WebGL. */
    readonly bowlRimGlowRgb: readonly [number, number, number];
    /** PixiJS fallback palette accents (hex). */
    readonly surfaceHex: number;
    readonly stripeHex: number;
    readonly apronHex: number;
    readonly rimAccentHex: number;
}

/**
 * Elliptical-specific arena visual configuration (Samsung Galaxy11–inspired
 * futuristic enclosed oval stadium).
 *
 * Playing surface and stadium perimeter ellipses are independently configured
 * so the stadium bowl, apron, tiers, radial aisles, and lighting geometry do
 * not assume a uniform scaling of the playing ellipse.
 */
export interface EllipticalFieldVisualConfig {
    /** Authoritative playing ellipse semi-axes (sourced from EllipticalField). */
    readonly pitchRadiusX: number;
    readonly pitchRadiusY: number;
    /** Straight chord goal-line X offset from pitch center (`rx * cos(alpha)`). */
    readonly goalLineOffsetX: number;
    /** Goal opening half-angle in radians (`asin(goalHalfWidth / ry)`). */
    readonly goalOpeningHalfAngle: number;
    /** Curved penalty-area arc radius centered on each goal center. */
    readonly curvedPenaltyAreaRadius: number;
    /** Curved goal-area arc radius centered on each goal center. */
    readonly curvedGoalAreaRadius: number;
    /** Penalty spot distance inward from each chord goal line. */
    readonly penaltySpotOffset: number;
    /** Penalty arc radius around the penalty spot. */
    readonly penaltyArcRadius: number;
    /** Pitch apron ellipse semi-axes (independently configured, clears goal pockets). */
    readonly apronRadiusX: number;
    readonly apronRadiusY: number;
    /** Inner stadium bowl ellipse semi-axes (where row 0 meets the arena rim). */
    readonly bowlRadiusX: number;
    readonly bowlRadiusY: number;
    /** Outer stadium roof/shell ellipse semi-axes. */
    readonly outerRimRadiusX: number;
    readonly outerRimRadiusY: number;
    /** Exact full perimeter of the inner stadium bowl ellipse in world units. */
    readonly bowlPerimeter: number;
    /** 2-term Fourier arc-length coefficients `[c2, c4]` for CPU/GPU seat parity. */
    readonly bowlArcFourier: readonly [number, number];
    /** Lower, middle, and upper elliptical seating tiers. */
    readonly tiers: readonly [
        EllipticalSeatingTierVisual,
        EllipticalSeatingTierVisual,
        EllipticalSeatingTierVisual,
    ];
    /** Total radial access aisles distributed uniformly around the 360° perimeter. */
    readonly radialAisleCount: number;
    /** Width of each radial access aisle in world units along the inner bowl ring. */
    readonly radialAisleWidth: number;
    /** Perimeter lighting nodes distributed around the elliptical stadium rim. */
    readonly perimeterLightCount: number;
    /** Cool titanium, silver-white, and electric-cyan arena palette. */
    readonly theme: EllipticalArenaThemeVisual;
}

/**
 * Client-side visual specification consumed by the WebGL MatchScene, GLSL
 * shaders, TrailBuffer, Crowd simulation, PlayerNames, StadiumEventBus, and
 * PixiJS fallback renderer.
 *
 * Strictly decoupled from the shared physics `PlayField` contract.
 */
export interface FieldVisualDefinition {
    readonly fieldId: string;
    readonly shape: FieldVisualShape;
    readonly pitch: PitchVisualGeometry;
    readonly goals: GoalVisualGeometry;
    readonly markings: PitchMarkingsVisual;
    readonly webgl: WebGLFieldVisualConfig;
    readonly crowd: CrowdBowlVisualConfig;
    readonly pixiStadium: PixiStadiumVisualConfig;
    /** Present when `shape === "ellipse"`; omitted for `"rounded-rectangle"`. */
    readonly elliptical?: EllipticalFieldVisualConfig;
}
