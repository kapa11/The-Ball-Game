import {
    DEFAULT_PLAY_FIELD,
    normalizeFieldId,
} from "../../../../shared/game/objects/createField.ts";
import { RegularField } from "../../../../shared/game/objects/Field.ts";
import type {
    FieldId,
    PlayField,
} from "../../../../shared/game/objects/PlayField.ts";
import { SEATS, SEAT_SPACING } from "../match/crowdSettings.ts";
import type { FieldVisualDefinition } from "./FieldVisualDefinition.ts";

function isPlayField(value: unknown): value is PlayField {
    return (
        typeof value === "object" &&
        value !== null &&
        "playableBounds" in value &&
        "leftGoal" in value &&
        "rightGoal" in value
    );
}

/**
 * Builds the client-side visual definition for `RegularField`.
 *
 * Core bounds and goal dimensions are sourced from the authoritative `PlayField`
 * (defaulting to `DEFAULT_PLAY_FIELD`), while markings, WebGL shader framing,
 * crowd bowl geometry, and PixiJS stadium metrics preserve the exact existing
 * RegularField appearance.
 */
export function createRegularFieldVisualDefinition(
    field: PlayField = DEFAULT_PLAY_FIELD
): FieldVisualDefinition {
    const bounds = field.playableBounds;
    const leftGoal = field.leftGoal;
    const rightGoal = field.rightGoal;

    const left = bounds.minX;
    const right = bounds.maxX;
    const top = bounds.minY;
    const bottom = bounds.maxY;
    const width = bounds.width;
    const height = bounds.height;
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    const centerX = field.center.x;
    const centerY = field.center.y;
    const cornerRadius = RegularField.CORNER_RADIUS;

    const cornerInsetAtX = (x: number): number => {
        const fromEndline = Math.min(x - left, right - x);
        const beyondCentre = Math.max(
            0,
            Math.min(cornerRadius, cornerRadius - fromEndline)
        );
        return (
            cornerRadius -
            Math.sqrt(cornerRadius * cornerRadius - beyondCentre * beyondCentre)
        );
    };

    const goalWidth = leftGoal.width;
    const goalHalfWidth = goalWidth / 2;
    const goalDepth = leftGoal.depth;

    const penaltyAreaDepth = RegularField.PENALTY_AREA_DEPTH;
    const penaltyAreaWidth = RegularField.PENALTY_AREA_WIDTH;
    const goalAreaDepth = RegularField.GOAL_AREA_DEPTH;
    const goalAreaWidth = RegularField.GOAL_AREA_WIDTH;

    return Object.freeze({
        fieldId: "regular",
        shape: "rounded-rectangle",
        pitch: Object.freeze({
            left,
            right,
            top,
            bottom,
            width,
            height,
            halfWidth,
            halfHeight,
            centerX,
            centerY,
            cornerRadius,
            cornerInsetAtX,
        }),
        goals: Object.freeze({
            width: goalWidth,
            halfWidth: goalHalfWidth,
            depth: goalDepth,
            topY: leftGoal.topY,
            bottomY: leftGoal.bottomY,
            leftLineX: leftGoal.lineX,
            rightLineX: rightGoal.lineX,
            leftBackX: leftGoal.backX,
            rightBackX: rightGoal.backX,
            postRadius: RegularField.GOAL_POST_RADIUS,
        }),
        markings: Object.freeze({
            centreCircleRadius: RegularField.CENTRE_CIRCLE_RADIUS,
            penaltyAreaDepth,
            penaltyAreaWidth,
            penaltyAreaHalfWidth: penaltyAreaWidth / 2,
            goalAreaDepth,
            goalAreaWidth,
            goalAreaHalfWidth: goalAreaWidth / 2,
            penaltySpotDistance: RegularField.PENALTY_SPOT_DISTANCE,
            penaltyArcRadius: RegularField.PENALTY_ARC_RADIUS,
            penaltyArcHalfAngleRad: 0.92,
            mowingStripeWidth: 5 * RegularField.SCALE,
            dangerRadius: penaltyAreaDepth * 2.1,
        }),
        webgl: Object.freeze({
            viewWidth: 1560,
            viewHeight: 980,
            bakeTextureWidth: 2560,
            bakeTextureHeight: 1706,
            textureSpanWidth: 1280,
            textureSpanHeight: 853.333,
            textureHalfSpanX: 640,
            textureHalfSpanY: 426.667,
            textureClipHalfX: 640,
            textureClipHalfY: 426,
            floorTileWidth: 75,
            floorTileHeight: 85,
            apronFade: Object.freeze([620, 560, 392, 372] as const),
            duskHalfX: 580,
            duskHalfY: 350,
        }),
        crowd: Object.freeze({
            bowlHalfX: 465,
            bowlHalfY: 238,
            bowlCornerRadius: 140,
            bowlCornerArcLength: 219.911,
            quarterLength: 922.9115,
            seats: SEATS,
            seatSpacing: SEAT_SPACING,
            aisleColumnIndices: Object.freeze([18, 35, 53] as const),
            behindGoalStartX: 380,
            behindGoalSpanX: 180,
            initTeamSplitScaleX: 420,
            genTeamSplitScaleX: 620,
            shotAimHalfWidth: 130,
        }),
        pixiStadium: Object.freeze({
            apronPadX: goalDepth + 28,
            apronPadY: 40,
            standInnerGap: 14,
            lowerTierDepthX: 86,
            lowerTierDepthY: 74,
            upperTierDepthX: 96,
            upperTierDepthY: 80,
            outerRimPad: 36,
            towerInsetX: 24,
            towerInsetY: 24,
        }),
    });
}

/**
 * Shared read-only default visual definition for `"regular"`.
 */
export const DEFAULT_FIELD_VISUAL: FieldVisualDefinition =
    createRegularFieldVisualDefinition(DEFAULT_PLAY_FIELD);

/**
 * Resolves the client-side `FieldVisualDefinition` for a `PlayField` instance
 * or a `FieldId`. Unknown or missing IDs fall back cleanly to `"regular"`.
 */
export function createFieldVisualDefinition(
    fieldOrId?: PlayField | FieldId | unknown
): FieldVisualDefinition {
    if (isPlayField(fieldOrId)) {
        const resolvedId = normalizeFieldId(fieldOrId.id);
        switch (resolvedId) {
            case "regular":
                return createRegularFieldVisualDefinition(fieldOrId);
        }
    }

    const resolvedId = normalizeFieldId(fieldOrId);
    switch (resolvedId) {
        case "regular":
            return createRegularFieldVisualDefinition(DEFAULT_PLAY_FIELD);
    }
}
