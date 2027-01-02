import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition.ts";
import { sampleEllipticalPerimeter } from "../field/ellipsePerimeter.ts";
import type {
    EllipticalSeatingTierVisual,
    FieldVisualDefinition,
    FieldVisualShape,
} from "../field/FieldVisualDefinition.ts";

export interface RadialAisleGeometry {
    readonly index: number;
    readonly angle: number;
    readonly innerX: number;
    readonly innerY: number;
    readonly outerX: number;
    readonly outerY: number;
    readonly nx: number;
    readonly ny: number;
    readonly width: number;
}

export interface PerimeterLightGeometry {
    readonly index: number;
    readonly x: number;
    readonly y: number;
    readonly angle: number;
    /** Unit vector pointing inward toward pitch center. */
    readonly aimX: number;
    readonly aimY: number;
}

export interface EllipticalStadiumMetrics {
    readonly pitchRadiusX: number;
    readonly pitchRadiusY: number;
    readonly goalLineOffsetX: number;
    readonly goalOpeningHalfAngle: number;
    readonly apronRadiusX: number;
    readonly apronRadiusY: number;
    readonly standInnerRadiusX: number;
    readonly standInnerRadiusY: number;
    readonly standMidRadiusX: number;
    readonly standMidRadiusY: number;
    readonly standOuterRadiusX: number;
    readonly standOuterRadiusY: number;
    readonly tiers: readonly EllipticalSeatingTierVisual[];
    readonly radialAisles: readonly RadialAisleGeometry[];
    readonly perimeterLighting: readonly PerimeterLightGeometry[];
}

export interface StadiumGeometryMetrics {
    shape: FieldVisualShape;

    pitchLeft: number;
    pitchRight: number;
    pitchTop: number;
    pitchBottom: number;
    pitchWidth: number;
    pitchHeight: number;
    pitchCenterX: number;
    pitchCenterY: number;

    goalTop: number;
    goalWidth: number;
    goalDepth: number;
    goalLeftLineX: number;
    goalRightLineX: number;
    goalLeftBackX: number;
    goalRightBackX: number;

    apronLeft: number;
    apronRight: number;
    apronTop: number;
    apronBottom: number;

    standInnerLeft: number;
    standInnerRight: number;
    standInnerTop: number;
    standInnerBottom: number;

    standMidLeft: number;
    standMidRight: number;
    standMidTop: number;
    standMidBottom: number;

    standOuterLeft: number;
    standOuterRight: number;
    standOuterTop: number;
    standOuterBottom: number;

    worldLeft: number;
    worldRight: number;
    worldTop: number;
    worldBottom: number;
    worldWidth: number;
    worldHeight: number;

    floodlightPositions: { x: number; y: number }[];
    elliptical?: EllipticalStadiumMetrics;
}

export function createStadiumMetrics(
    visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL
): StadiumGeometryMetrics {
    const { pitch, goals, pixiStadium } = visual;
    const pitchLeft = pitch.left;
    const pitchRight = pitch.right;
    const pitchTop = pitch.top;
    const pitchBottom = pitch.bottom;
    const pitchWidth = pitch.width;
    const pitchHeight = pitch.height;
    const pitchCenterX = pitch.centerX;
    const pitchCenterY = pitch.centerY;

    if (visual.shape === "ellipse" && visual.elliptical) {
        const ell = visual.elliptical;
        const apronRadiusX = ell.apronRadiusX;
        const apronRadiusY = ell.apronRadiusY;
        const standInnerRadiusX = ell.bowlRadiusX;
        const standInnerRadiusY = ell.bowlRadiusY;
        const standOuterRadiusX = ell.outerRimRadiusX;
        const standOuterRadiusY = ell.outerRimRadiusY;
        const standMidRadiusX =
            standInnerRadiusX + (standOuterRadiusX - standInnerRadiusX) * 0.46;
        const standMidRadiusY =
            standInnerRadiusY + (standOuterRadiusY - standInnerRadiusY) * 0.46;

        const apronLeft = pitchCenterX - apronRadiusX;
        const apronRight = pitchCenterX + apronRadiusX;
        const apronTop = pitchCenterY - apronRadiusY;
        const apronBottom = pitchCenterY + apronRadiusY;

        const standInnerLeft = pitchCenterX - standInnerRadiusX;
        const standInnerRight = pitchCenterX + standInnerRadiusX;
        const standInnerTop = pitchCenterY - standInnerRadiusY;
        const standInnerBottom = pitchCenterY + standInnerRadiusY;

        const standMidLeft = pitchCenterX - standMidRadiusX;
        const standMidRight = pitchCenterX + standMidRadiusX;
        const standMidTop = pitchCenterY - standMidRadiusY;
        const standMidBottom = pitchCenterY + standMidRadiusY;

        const standOuterLeft = pitchCenterX - standOuterRadiusX;
        const standOuterRight = pitchCenterX + standOuterRadiusX;
        const standOuterTop = pitchCenterY - standOuterRadiusY;
        const standOuterBottom = pitchCenterY + standOuterRadiusY;

        const worldLeft = standOuterLeft - pixiStadium.outerRimPad;
        const worldRight = standOuterRight + pixiStadium.outerRimPad;
        const worldTop = standOuterTop - pixiStadium.outerRimPad;
        const worldBottom = standOuterBottom + pixiStadium.outerRimPad;

        // Radial access aisles distributed uniformly by elliptical arc length
        // around the inner stadium bowl, projecting outward to the outer rim.
        const aisleDepth = Math.min(
            standOuterRadiusX - standInnerRadiusX,
            standOuterRadiusY - standInnerRadiusY
        );
        const aisleSamples = sampleEllipticalPerimeter(
            standInnerRadiusX,
            standInnerRadiusY,
            ell.radialAisleCount,
            0.5
        );
        const radialAisles: RadialAisleGeometry[] = aisleSamples.map(
            (pt, index) => ({
                index,
                angle: pt.angle,
                innerX: pitchCenterX + pt.x,
                innerY: pitchCenterY + pt.y,
                outerX: pitchCenterX + pt.x + pt.nx * aisleDepth,
                outerY: pitchCenterY + pt.y + pt.ny * aisleDepth,
                nx: pt.nx,
                ny: pt.ny,
                width: ell.radialAisleWidth,
            })
        );

        // Perimeter lighting nodes spaced uniformly around the outer roof rim.
        const lightRimRx = Math.max(
            standInnerRadiusX,
            standOuterRadiusX - pixiStadium.towerInsetX
        );
        const lightRimRy = Math.max(
            standInnerRadiusY,
            standOuterRadiusY - pixiStadium.towerInsetY
        );
        const lightSamples = sampleEllipticalPerimeter(
            lightRimRx,
            lightRimRy,
            ell.perimeterLightCount,
            0.5
        );
        const perimeterLighting: PerimeterLightGeometry[] = lightSamples.map(
            (pt, index) => {
                const x = pitchCenterX + pt.x;
                const y = pitchCenterY + pt.y;
                const dx = pitchCenterX - x;
                const dy = pitchCenterY - y;
                const len = Math.hypot(dx, dy) || 1;
                return {
                    index,
                    x,
                    y,
                    angle: pt.angle,
                    aimX: dx / len,
                    aimY: dy / len,
                };
            }
        );

        const floodlightPositions = perimeterLighting.map((l) => ({
            x: l.x,
            y: l.y,
        }));

        return {
            shape: visual.shape,
            pitchLeft,
            pitchRight,
            pitchTop,
            pitchBottom,
            pitchWidth,
            pitchHeight,
            pitchCenterX,
            pitchCenterY,
            goalTop: goals.topY,
            goalWidth: goals.width,
            goalDepth: goals.depth,
            goalLeftLineX: goals.leftLineX,
            goalRightLineX: goals.rightLineX,
            goalLeftBackX: goals.leftBackX,
            goalRightBackX: goals.rightBackX,
            apronLeft,
            apronRight,
            apronTop,
            apronBottom,
            standInnerLeft,
            standInnerRight,
            standInnerTop,
            standInnerBottom,
            standMidLeft,
            standMidRight,
            standMidTop,
            standMidBottom,
            standOuterLeft,
            standOuterRight,
            standOuterTop,
            standOuterBottom,
            worldLeft,
            worldRight,
            worldTop,
            worldBottom,
            worldWidth: worldRight - worldLeft,
            worldHeight: worldBottom - worldTop,
            floodlightPositions,
            elliptical: {
                pitchRadiusX: ell.pitchRadiusX,
                pitchRadiusY: ell.pitchRadiusY,
                goalLineOffsetX: ell.goalLineOffsetX,
                goalOpeningHalfAngle: ell.goalOpeningHalfAngle,
                apronRadiusX,
                apronRadiusY,
                standInnerRadiusX,
                standInnerRadiusY,
                standMidRadiusX,
                standMidRadiusY,
                standOuterRadiusX,
                standOuterRadiusY,
                tiers: ell.tiers,
                radialAisles,
                perimeterLighting,
            },
        };
    }

    // RegularField rounded-rectangle stadium metrics (preserved identically).
    const apronLeft = pitchLeft - pixiStadium.apronPadX;
    const apronRight = pitchRight + pixiStadium.apronPadX;
    const apronTop = pitchTop - pixiStadium.apronPadY;
    const apronBottom = pitchBottom + pixiStadium.apronPadY;

    const standInnerLeft = apronLeft - pixiStadium.standInnerGap;
    const standInnerRight = apronRight + pixiStadium.standInnerGap;
    const standInnerTop = apronTop - pixiStadium.standInnerGap;
    const standInnerBottom = apronBottom + pixiStadium.standInnerGap;

    const standMidLeft = standInnerLeft - pixiStadium.lowerTierDepthX;
    const standMidRight = standInnerRight + pixiStadium.lowerTierDepthX;
    const standMidTop = standInnerTop - pixiStadium.lowerTierDepthY;
    const standMidBottom = standInnerBottom + pixiStadium.lowerTierDepthY;

    const standOuterLeft = standMidLeft - pixiStadium.upperTierDepthX;
    const standOuterRight = standMidRight + pixiStadium.upperTierDepthX;
    const standOuterTop = standMidTop - pixiStadium.upperTierDepthY;
    const standOuterBottom = standMidBottom + pixiStadium.upperTierDepthY;

    const worldLeft = standOuterLeft - pixiStadium.outerRimPad;
    const worldRight = standOuterRight + pixiStadium.outerRimPad;
    const worldTop = standOuterTop - pixiStadium.outerRimPad;
    const worldBottom = standOuterBottom + pixiStadium.outerRimPad;

    const floodlightPositions = [
        { x: standOuterLeft + pixiStadium.towerInsetX, y: standOuterTop + pixiStadium.towerInsetY },
        { x: standOuterRight - pixiStadium.towerInsetX, y: standOuterTop + pixiStadium.towerInsetY },
        { x: standOuterLeft + pixiStadium.towerInsetX, y: standOuterBottom - pixiStadium.towerInsetY },
        { x: standOuterRight - pixiStadium.towerInsetX, y: standOuterBottom - pixiStadium.towerInsetY },
    ];

    return {
        shape: visual.shape,
        pitchLeft,
        pitchRight,
        pitchTop,
        pitchBottom,
        pitchWidth,
        pitchHeight,
        pitchCenterX,
        pitchCenterY,
        goalTop: goals.topY,
        goalWidth: goals.width,
        goalDepth: goals.depth,
        goalLeftLineX: goals.leftLineX,
        goalRightLineX: goals.rightLineX,
        goalLeftBackX: goals.leftBackX,
        goalRightBackX: goals.rightBackX,
        apronLeft,
        apronRight,
        apronTop,
        apronBottom,
        standInnerLeft,
        standInnerRight,
        standInnerTop,
        standInnerBottom,
        standMidLeft,
        standMidRight,
        standMidTop,
        standMidBottom,
        standOuterLeft,
        standOuterRight,
        standOuterTop,
        standOuterBottom,
        worldLeft,
        worldRight,
        worldTop,
        worldBottom,
        worldWidth: worldRight - worldLeft,
        worldHeight: worldBottom - worldTop,
        floodlightPositions,
    };
}
