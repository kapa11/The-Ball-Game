import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";

export interface StadiumGeometryMetrics {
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

    // Turf apron surrounds the pitch and goal pockets cleanly.
    const apronLeft = pitchLeft - pixiStadium.apronPadX;
    const apronRight = pitchRight + pixiStadium.apronPadX;
    const apronTop = pitchTop - pixiStadium.apronPadY;
    const apronBottom = pitchBottom + pixiStadium.apronPadY;

    // Inner seating bowl starts just outside the advertising boards.
    const standInnerLeft = apronLeft - pixiStadium.standInnerGap;
    const standInnerRight = apronRight + pixiStadium.standInnerGap;
    const standInnerTop = apronTop - pixiStadium.standInnerGap;
    const standInnerBottom = apronBottom + pixiStadium.standInnerGap;

    // Mid-tier walkway separates lower and upper seating decks.
    const standMidLeft = standInnerLeft - pixiStadium.lowerTierDepthX;
    const standMidRight = standInnerRight + pixiStadium.lowerTierDepthX;
    const standMidTop = standInnerTop - pixiStadium.lowerTierDepthY;
    const standMidBottom = standInnerBottom + pixiStadium.lowerTierDepthY;

    // Outer stadium rim.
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
