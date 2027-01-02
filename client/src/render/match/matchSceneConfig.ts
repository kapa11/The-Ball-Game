import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import type {
    FieldVisualDefinition,
    FieldVisualShape,
} from "../field/FieldVisualDefinition.ts";

export interface EllipticalBakeShaderUniforms {
    readonly uEllGoalLineX: number;
    /** `(curvedPenaltyAreaRadius, curvedGoalAreaRadius, penaltySpotOffset, penaltyArcRadius)` */
    readonly uEllMarkings: readonly [number, number, number, number];
}

export interface EllipticalFrameShaderUniforms {
    readonly uEllGoalLineX: number;
    readonly uEllApronRadii: readonly [number, number];
    readonly uEllBowlRadii: readonly [number, number];
    readonly uEllOuterRimRadii: readonly [number, number];
    /** `(bowlPerimeter, c2, c4)` */
    readonly uEllBowlArc: readonly [number, number, number];
    /** `(radialAisleCount, radialAisleWidth, perimeterLightCount)` */
    readonly uEllArchitecture: readonly [number, number, number];
    /** `(tier0Inner, tier0Outer, tier1Inner, tier1Outer)` */
    readonly uEllTiers: readonly [number, number, number, number];
    /** `(tier2Inner, tier2Outer, mowingStripeWidth)` */
    readonly uEllTierUpper: readonly [number, number, number];
    readonly uEllRimGlow: readonly [number, number, number];
}

export interface EllipticalMatchSceneUniforms {
    readonly goalLineOffsetX: number;
    readonly pitchRadii: readonly [number, number];
    readonly apronRadii: readonly [number, number];
    readonly bowlRadii: readonly [number, number];
    readonly outerRimRadii: readonly [number, number];
    readonly bowlPerimeter: number;
    readonly bowlArcFourier: readonly [number, number];
    readonly curvedPenaltyAreaRadius: number;
    readonly curvedGoalAreaRadius: number;
    readonly penaltySpotOffset: number;
    readonly penaltyArcRadius: number;
    readonly radialAisleCount: number;
    readonly radialAisleWidth: number;
    readonly perimeterLightCount: number;
    readonly markingGlowRgb: readonly [number, number, number];
    readonly boundaryEdgeRgb: readonly [number, number, number];
    readonly bowlRimGlowRgb: readonly [number, number, number];
    readonly bake: EllipticalBakeShaderUniforms;
    readonly frame: EllipticalFrameShaderUniforms;
}

export interface MatchSceneShaderUniforms {
    readonly shape: FieldVisualShape;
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
    /** Present when `shape === "ellipse"`; prepared for Stage 5E elliptical shaders. */
    readonly elliptical?: EllipticalMatchSceneUniforms;
}

/**
 * Pure mapping from a `FieldVisualDefinition` to the static WebGL uniform
 * values consumed by `bake.glsl` and the `FRAME` shader (`head`/`floor`/`crowd`/`main`).
 */
export function buildMatchSceneShaderUniforms(
    visual: FieldVisualDefinition
): MatchSceneShaderUniforms {
    const { pitch, goals, markings, webgl, crowd } = visual;
    const ell = visual.shape === "ellipse" ? visual.elliptical : undefined;
    return {
        shape: visual.shape,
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
        ...(ell
            ? {
                  elliptical: {
                      goalLineOffsetX: ell.goalLineOffsetX,
                      pitchRadii: [ell.pitchRadiusX, ell.pitchRadiusY],
                      apronRadii: [ell.apronRadiusX, ell.apronRadiusY],
                      bowlRadii: [ell.bowlRadiusX, ell.bowlRadiusY],
                      outerRimRadii: [ell.outerRimRadiusX, ell.outerRimRadiusY],
                      bowlPerimeter: ell.bowlPerimeter,
                      bowlArcFourier: ell.bowlArcFourier,
                      curvedPenaltyAreaRadius: ell.curvedPenaltyAreaRadius,
                      curvedGoalAreaRadius: ell.curvedGoalAreaRadius,
                      penaltySpotOffset: ell.penaltySpotOffset,
                      penaltyArcRadius: ell.penaltyArcRadius,
                      radialAisleCount: ell.radialAisleCount,
                      radialAisleWidth: ell.radialAisleWidth,
                      perimeterLightCount: ell.perimeterLightCount,
                      markingGlowRgb: ell.theme.markingGlowRgb,
                      boundaryEdgeRgb: ell.theme.boundaryEdgeRgb,
                      bowlRimGlowRgb: ell.theme.bowlRimGlowRgb,
                      bake: {
                          uEllGoalLineX: ell.goalLineOffsetX,
                          uEllMarkings: [
                              ell.curvedPenaltyAreaRadius,
                              ell.curvedGoalAreaRadius,
                              ell.penaltySpotOffset,
                              ell.penaltyArcRadius,
                          ],
                      },
                      frame: {
                          uEllGoalLineX: ell.goalLineOffsetX,
                          uEllApronRadii: [ell.apronRadiusX, ell.apronRadiusY],
                          uEllBowlRadii: [ell.bowlRadiusX, ell.bowlRadiusY],
                          uEllOuterRimRadii: [
                              ell.outerRimRadiusX,
                              ell.outerRimRadiusY,
                          ],
                          uEllBowlArc: [
                              ell.bowlPerimeter,
                              ell.bowlArcFourier[0],
                              ell.bowlArcFourier[1],
                          ],
                          uEllArchitecture: [
                              ell.radialAisleCount,
                              ell.radialAisleWidth,
                              ell.perimeterLightCount,
                          ],
                          uEllTiers: [
                              ell.tiers[0].innerOffset,
                              ell.tiers[0].outerOffset,
                              ell.tiers[1].innerOffset,
                              ell.tiers[1].outerOffset,
                          ],
                          uEllTierUpper: [
                              ell.tiers[2].innerOffset,
                              ell.tiers[2].outerOffset,
                              markings.mowingStripeWidth,
                          ],
                          uEllRimGlow: ell.theme.bowlRimGlowRgb,
                      },
                  },
              }
            : {}),
    };
}

function isPositiveFinite(v: number): boolean {
    return Number.isFinite(v) && v > 0;
}

function isNonNegativeFinite(v: number): boolean {
    return Number.isFinite(v) && v >= 0;
}

function isRgbTuple(rgb: readonly [number, number, number]): boolean {
    return (
        rgb.length === 3 &&
        Number.isFinite(rgb[0]) &&
        rgb[0] >= 0 &&
        rgb[0] <= 1 &&
        Number.isFinite(rgb[1]) &&
        rgb[1] >= 0 &&
        rgb[1] <= 1 &&
        Number.isFinite(rgb[2]) &&
        rgb[2] >= 0 &&
        rgb[2] <= 1
    );
}

/**
 * Validates every static uniform value produced by `buildMatchSceneShaderUniforms()`
 * prior to WebGL upload. Prevents NaN, zero/negative radii, or inverted rings from
 * ever reaching the GPU.
 */
export function validateMatchSceneShaderUniforms(
    uniforms: MatchSceneShaderUniforms
): boolean {
    const { bake, frame } = uniforms;
    const baseOk =
        isPositiveFinite(bake.uPitchHalf[0]) &&
        isPositiveFinite(bake.uPitchHalf[1]) &&
        isNonNegativeFinite(bake.uCornerRadius) &&
        isPositiveFinite(bake.uGoal[0]) &&
        isPositiveFinite(bake.uGoal[1]) &&
        isPositiveFinite(bake.uCenterCircleRadius) &&
        isPositiveFinite(bake.uPenaltyArea[0]) &&
        isPositiveFinite(bake.uPenaltyArea[1]) &&
        isPositiveFinite(bake.uGoalArea[0]) &&
        isPositiveFinite(bake.uGoalArea[1]) &&
        isPositiveFinite(bake.uPenaltySpot[0]) &&
        isPositiveFinite(bake.uPenaltySpot[1]) &&
        isPositiveFinite(bake.uTexHalfSpan[0]) &&
        isPositiveFinite(bake.uTexHalfSpan[1]) &&
        isPositiveFinite(frame.uPitchHalf[0]) &&
        isPositiveFinite(frame.uPitchHalf[1]) &&
        isNonNegativeFinite(frame.uCornerRadius) &&
        isPositiveFinite(frame.uGoal[0]) &&
        isPositiveFinite(frame.uGoal[1]) &&
        isPositiveFinite(frame.uTexSpan[0]) &&
        isPositiveFinite(frame.uTexSpan[1]) &&
        isPositiveFinite(frame.uTexClip[0]) &&
        isPositiveFinite(frame.uTexClip[1]) &&
        isPositiveFinite(frame.uFloorTile[0]) &&
        isPositiveFinite(frame.uFloorTile[1]) &&
        frame.uApronFade.every((v) => Number.isFinite(v)) &&
        isPositiveFinite(frame.uDuskHalf[0]) &&
        isPositiveFinite(frame.uDuskHalf[1]) &&
        isPositiveFinite(frame.uBowl[0]) &&
        isPositiveFinite(frame.uBowl[1]) &&
        isNonNegativeFinite(frame.uBowl[2]) &&
        isPositiveFinite(frame.uCrowdGeom[0]) &&
        isPositiveFinite(frame.uCrowdGeom[1]) &&
        frame.uCrowdAisles.every((v) => isNonNegativeFinite(v)) &&
        isPositiveFinite(frame.uEntityRadii[0]) &&
        isPositiveFinite(frame.uEntityRadii[1]);

    if (!baseOk) {
        return false;
    }

    if (uniforms.shape === "ellipse") {
        const ell = uniforms.elliptical;
        if (!ell) {
            return false;
        }
        const [rx, ry] = ell.pitchRadii;
        const [arx, ary] = ell.apronRadii;
        const [brx, bry] = ell.bowlRadii;
        const [orx, ory] = ell.outerRimRadii;
        const [t0In, t0Out, t1In, t1Out] = ell.frame.uEllTiers;
        const [t2In, t2Out, stripeW] = ell.frame.uEllTierUpper;

        return (
            isPositiveFinite(ell.goalLineOffsetX) &&
            ell.goalLineOffsetX <= rx &&
            frame.uGoal[0] < ry &&
            isPositiveFinite(rx) &&
            isPositiveFinite(ry) &&
            isPositiveFinite(arx) &&
            isPositiveFinite(ary) &&
            isPositiveFinite(brx) &&
            isPositiveFinite(bry) &&
            isPositiveFinite(orx) &&
            isPositiveFinite(ory) &&
            rx < arx &&
            ell.goalLineOffsetX + frame.uGoal[1] < arx &&
            arx < brx &&
            brx < orx &&
            ry < ary &&
            ary < bry &&
            bry < ory &&
            isPositiveFinite(ell.bowlPerimeter) &&
            Number.isFinite(ell.bowlArcFourier[0]) &&
            Number.isFinite(ell.bowlArcFourier[1]) &&
            isPositiveFinite(ell.curvedPenaltyAreaRadius) &&
            isPositiveFinite(ell.curvedGoalAreaRadius) &&
            ell.curvedGoalAreaRadius < ell.curvedPenaltyAreaRadius &&
            isPositiveFinite(ell.penaltySpotOffset) &&
            isPositiveFinite(ell.penaltyArcRadius) &&
            isPositiveFinite(ell.radialAisleCount) &&
            isPositiveFinite(ell.radialAisleWidth) &&
            isPositiveFinite(ell.perimeterLightCount) &&
            isPositiveFinite(t0In) &&
            t0Out > t0In &&
            t1In >= t0Out &&
            t1Out > t1In &&
            t2In >= t1Out &&
            t2Out > t2In &&
            isPositiveFinite(stripeW) &&
            isRgbTuple(ell.markingGlowRgb) &&
            isRgbTuple(ell.boundaryEdgeRgb) &&
            isRgbTuple(ell.bowlRimGlowRgb)
        );
    }

    return isPositiveFinite(frame.uBowl[2]);
}

const VERSION_HEADER_RE = /^#version 300 es\r?\n/;

/**
 * Injects compile-time `#define` directives immediately after `#version 300 es`
 * so GLSL ES 3.00 keeps `#version` on line 1. Returns `source` untouched when
 * `defines` is empty.
 */
export function injectShaderDefines(
    source: string,
    defines: readonly string[]
): string {
    if (defines.length === 0) {
        return source;
    }
    const prefix = defines.map((d) => `#define ${d}`).join("\n");
    if (VERSION_HEADER_RE.test(source)) {
        return source.replace(
            VERSION_HEADER_RE,
            `#version 300 es\n${prefix}\n`
        );
    }
    return `${prefix}\n${source}`;
}

/**
 * Assembles the `bake.glsl` fragment shader source for the given field visual.
 * For `"rounded-rectangle"` (`RegularField`), returns `bakeSource` unchanged.
 */
export function buildBakeShaderSource(
    bakeSource: string,
    visual: FieldVisualDefinition
): string {
    if (visual.shape === "ellipse") {
        return injectShaderDefines(bakeSource, ["ELLIPTICAL_FIELD 1"]);
    }
    return bakeSource;
}

export interface FrameShaderParts {
    readonly head: string;
    readonly floor: string;
    readonly crowd: string;
    readonly main: string;
}

/**
 * Assembles the concatenated `FRAME` fragment shader source (`head + floor +
 * crowdDefines + crowd + main`). For `"rounded-rectangle"` (`RegularField`),
 * leaves `#define ELLIPTICAL_FIELD` undefined so the GLSL preprocessor strips
 * all elliptical code with zero runtime cost.
 */
export function buildFrameShaderSource(
    parts: FrameShaderParts,
    visual: FieldVisualDefinition,
    crowdDefines: string
): string {
    const combined =
        parts.head + parts.floor + crowdDefines + parts.crowd + parts.main;
    if (visual.shape === "ellipse") {
        return injectShaderDefines(combined, ["ELLIPTICAL_FIELD 1"]);
    }
    return combined;
}

export function isValidVisualDefinition(visual: FieldVisualDefinition): boolean {
    const { pitch, goals, markings, webgl, crowd } = visual;
    const baseValid =
        isPositiveFinite(pitch.halfWidth) &&
        isPositiveFinite(pitch.halfHeight) &&
        Number.isFinite(pitch.centerX) &&
        Number.isFinite(pitch.centerY) &&
        Number.isFinite(pitch.cornerRadius) &&
        pitch.cornerRadius >= 0 &&
        isPositiveFinite(goals.halfWidth) &&
        isPositiveFinite(goals.depth) &&
        Number.isFinite(goals.leftLineX) &&
        Number.isFinite(goals.rightLineX) &&
        goals.leftLineX < pitch.centerX &&
        goals.rightLineX > pitch.centerX &&
        Number.isFinite(goals.leftBackX) &&
        Number.isFinite(goals.rightBackX) &&
        goals.leftBackX < goals.leftLineX &&
        goals.rightBackX > goals.rightLineX &&
        isPositiveFinite(markings.mowingStripeWidth) &&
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
        isPositiveFinite(crowd.quarterLength) &&
        isPositiveFinite(crowd.seatSpacing) &&
        Number.isSafeInteger(crowd.seats) &&
        crowd.seats > 0;

    if (!baseValid) {
        return false;
    }

    if (visual.shape === "ellipse") {
        const ell = visual.elliptical;
        if (!ell) {
            return false;
        }
        const ringsValid =
            isPositiveFinite(ell.pitchRadiusX) &&
            isPositiveFinite(ell.pitchRadiusY) &&
            isPositiveFinite(ell.goalLineOffsetX) &&
            ell.goalLineOffsetX <= ell.pitchRadiusX &&
            goals.halfWidth < ell.pitchRadiusY &&
            isPositiveFinite(ell.curvedPenaltyAreaRadius) &&
            isPositiveFinite(ell.curvedGoalAreaRadius) &&
            ell.curvedGoalAreaRadius < ell.curvedPenaltyAreaRadius &&
            isPositiveFinite(ell.penaltySpotOffset) &&
            isPositiveFinite(ell.penaltyArcRadius) &&
            isPositiveFinite(ell.apronRadiusX) &&
            isPositiveFinite(ell.apronRadiusY) &&
            isPositiveFinite(ell.bowlRadiusX) &&
            isPositiveFinite(ell.bowlRadiusY) &&
            isPositiveFinite(ell.outerRimRadiusX) &&
            isPositiveFinite(ell.outerRimRadiusY) &&
            ell.pitchRadiusX < ell.apronRadiusX &&
            ell.goalLineOffsetX + goals.depth < ell.apronRadiusX &&
            ell.apronRadiusX < ell.bowlRadiusX &&
            ell.bowlRadiusX < ell.outerRimRadiusX &&
            ell.pitchRadiusY < ell.apronRadiusY &&
            ell.apronRadiusY < ell.bowlRadiusY &&
            ell.bowlRadiusY < ell.outerRimRadiusY &&
            isPositiveFinite(ell.bowlPerimeter) &&
            Number.isFinite(ell.bowlArcFourier[0]) &&
            Number.isFinite(ell.bowlArcFourier[1]) &&
            Number.isSafeInteger(ell.radialAisleCount) &&
            ell.radialAisleCount > 0 &&
            isPositiveFinite(ell.radialAisleWidth) &&
            Number.isSafeInteger(ell.perimeterLightCount) &&
            ell.perimeterLightCount > 0 &&
            isRgbTuple(ell.theme.markingGlowRgb) &&
            isRgbTuple(ell.theme.boundaryEdgeRgb) &&
            isRgbTuple(ell.theme.bowlRimGlowRgb);

        if (!ringsValid || ell.tiers.length !== 3) {
            return false;
        }

        let prevOuter = 0;
        for (const tier of ell.tiers) {
            if (
                !isPositiveFinite(tier.innerOffset) ||
                !isPositiveFinite(tier.outerOffset) ||
                tier.outerOffset <= tier.innerOffset ||
                tier.innerOffset < prevOuter ||
                !Number.isSafeInteger(tier.rowCount) ||
                tier.rowCount <= 0 ||
                !Number.isFinite(tier.walkwayAfter) ||
                tier.walkwayAfter < 0
            ) {
                return false;
            }
            prevOuter = tier.outerOffset + tier.walkwayAfter;
        }
        return true;
    }

    return isPositiveFinite(crowd.bowlCornerRadius);
}
