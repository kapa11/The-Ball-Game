import {
    DEFAULT_PLAY_FIELD,
    normalizeFieldId,
} from "../../../../shared/game/objects/createField.ts";
import { EllipticalField } from "../../../../shared/game/objects/EllipticalField.ts";
import { RegularField } from "../../../../shared/game/objects/Field.ts";
import type {
    FieldId,
    PlayField,
} from "../../../../shared/game/objects/PlayField.ts";
import { SEATS, SEAT_SPACING } from "../match/crowdSettings.ts";
import {
    computeEllipseArcFourierCoeffs,
    computeEllipsePerimeter,
} from "./ellipsePerimeter.ts";
import type {
    EllipticalSeatingTierVisual,
    FieldVisualDefinition,
} from "./FieldVisualDefinition.ts";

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

const ELLIPTICAL_CROWD_SEATS = 304;
const ELLIPTICAL_RADIAL_AISLE_COUNT = 16;
const ELLIPTICAL_PERIMETER_LIGHT_COUNT = 8;

/**
 * Builds the client-side visual definition for `EllipticalField`, inspired by
 * the futuristic enclosed oval arena of the Samsung Galaxy11 commercial.
 *
 * Pitch semi-axes, center, and chord goal coordinates are sourced directly from
 * the authoritative `EllipticalField`, while stadium apron, bowl, tiers, radial
 * aisles, and Galaxy11 lighting/palette geometry are configured independently.
 */
export function createEllipticalFieldVisualDefinition(
    field: EllipticalField = new EllipticalField()
): FieldVisualDefinition {
    const rx = field.radiusX;
    const ry = field.radiusY;
    const centerX = field.center.x;
    const centerY = field.center.y;
    const left = centerX - rx;
    const right = centerX + rx;
    const top = centerY - ry;
    const bottom = centerY + ry;
    const width = rx * 2;
    const height = ry * 2;

    const leftGoal = field.leftGoal;
    const rightGoal = field.rightGoal;
    const goalWidth = leftGoal.width;
    const goalHalfWidth = goalWidth / 2;
    const goalDepth = leftGoal.depth;
    const goalLineOffsetX = field.goalLineOffsetX;

    // Exact vertical inset pushed inward by the ellipse at world X.
    const cornerInsetAtX = (x: number): number => {
        const dx = Math.abs(x - centerX);
        if (dx >= rx) return ry;
        const t = dx / rx;
        return ry * (1 - Math.sqrt(Math.max(0, 1 - t * t)));
    };

    // Independently proportioned stadium rings around the 580x360 playing ellipse:
    // apron clears the recessed 55-unit goal pockets cleanly; bowl encloses the
    // arena as one continuous futuristic oval amphitheatre.
    const apronRadiusX = 675;
    const apronRadiusY = 435;
    const bowlRadiusX = 705;
    const bowlRadiusY = 460;
    const outerRimRadiusX = 915;
    const outerRimRadiusY = 665;

    const bowlPerimeter = computeEllipsePerimeter(bowlRadiusX, bowlRadiusY);
    const quarterLength = bowlPerimeter / 4;
    const seatSpacing = bowlPerimeter / ELLIPTICAL_CROWD_SEATS;
    const bowlArcFourier = computeEllipseArcFourierCoeffs(
        bowlRadiusX,
        bowlRadiusY
    );

    // Three distinct tiers matching crowdSettings.ts row/walkway rhythm:
    // lower (4 rows * 13 = 52), walkway (12), middle (5 rows * 13 = 65),
    // walkway (12), upper (15 rows * 13 = 195).
    const tiers: readonly [
        EllipticalSeatingTierVisual,
        EllipticalSeatingTierVisual,
        EllipticalSeatingTierVisual,
    ] = Object.freeze([
        Object.freeze({
            name: "lower" as const,
            innerOffset: 7,
            outerOffset: 59,
            rowCount: 4,
            walkwayAfter: 12,
        }),
        Object.freeze({
            name: "middle" as const,
            innerOffset: 71,
            outerOffset: 136,
            rowCount: 5,
            walkwayAfter: 12,
        }),
        Object.freeze({
            name: "upper" as const,
            innerOffset: 148,
            outerOffset: 343,
            rowCount: 15,
            walkwayAfter: 0,
        }),
    ]);

    // Curved markings harmonious with an oval playing surface.
    const curvedPenaltyAreaRadius = 185;
    const curvedGoalAreaRadius = 80;
    const penaltySpotOffset = 118;
    const penaltyArcRadius = 85;

    // 4 radial aisles per quadrant -> quadrant column indices for 76 cols/quadrant.
    const quadrantCols = ELLIPTICAL_CROWD_SEATS / 4; // 76
    const aisleStep = quadrantCols / (ELLIPTICAL_RADIAL_AISLE_COUNT / 4); // 19

    return Object.freeze({
        fieldId: field.id,
        shape: "ellipse",
        pitch: Object.freeze({
            left,
            right,
            top,
            bottom,
            width,
            height,
            halfWidth: rx,
            halfHeight: ry,
            centerX,
            centerY,
            cornerRadius: 0,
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
            postRadius: EllipticalField.GOAL_POST_RADIUS,
        }),
        markings: Object.freeze({
            centreCircleRadius: 95,
            penaltyAreaDepth: curvedPenaltyAreaRadius,
            penaltyAreaWidth: curvedPenaltyAreaRadius * 2,
            penaltyAreaHalfWidth: curvedPenaltyAreaRadius,
            goalAreaDepth: curvedGoalAreaRadius,
            goalAreaWidth: curvedGoalAreaRadius * 2,
            goalAreaHalfWidth: curvedGoalAreaRadius,
            penaltySpotDistance: penaltySpotOffset,
            penaltyArcRadius,
            penaltyArcHalfAngleRad: 0.85,
            mowingStripeWidth: 58,
            dangerRadius: 360,
        }),
        webgl: Object.freeze({
            viewWidth: 1760,
            viewHeight: 1080,
            bakeTextureWidth: 2560,
            bakeTextureHeight: 1600,
            textureSpanWidth: 1440,
            textureSpanHeight: 900,
            textureHalfSpanX: 720,
            textureHalfSpanY: 450,
            textureClipHalfX: 720,
            textureClipHalfY: 449,
            floorTileWidth: 72,
            floorTileHeight: 72,
            apronFade: Object.freeze([690, 625, 450, 405] as const),
            duskHalfX: 650,
            duskHalfY: 400,
        }),
        crowd: Object.freeze({
            bowlHalfX: bowlRadiusX,
            bowlHalfY: bowlRadiusY,
            bowlCornerRadius: 0,
            bowlCornerArcLength: 0,
            quarterLength,
            seats: ELLIPTICAL_CROWD_SEATS,
            seatSpacing,
            aisleColumnIndices: Object.freeze([
                aisleStep,
                aisleStep * 2,
                aisleStep * 3,
            ] as const),
            behindGoalStartX: 460,
            behindGoalSpanX: 245,
            initTeamSplitScaleX: 480,
            genTeamSplitScaleX: 700,
            shotAimHalfWidth: 130,
        }),
        pixiStadium: Object.freeze({
            apronPadX: apronRadiusX - rx,
            apronPadY: apronRadiusY - ry,
            standInnerGap: bowlRadiusX - apronRadiusX,
            lowerTierDepthX: 95,
            lowerTierDepthY: 95,
            upperTierDepthX: 115,
            upperTierDepthY: 110,
            outerRimPad: 40,
            towerInsetX: 24,
            towerInsetY: 24,
        }),
        elliptical: Object.freeze({
            pitchRadiusX: rx,
            pitchRadiusY: ry,
            goalLineOffsetX,
            goalOpeningHalfAngle: field.goalOpeningHalfAngle,
            curvedPenaltyAreaRadius,
            curvedGoalAreaRadius,
            penaltySpotOffset,
            penaltyArcRadius,
            apronRadiusX,
            apronRadiusY,
            bowlRadiusX,
            bowlRadiusY,
            outerRimRadiusX,
            outerRimRadiusY,
            bowlPerimeter,
            bowlArcFourier: Object.freeze([
                bowlArcFourier[0],
                bowlArcFourier[1],
            ] as const),
            tiers,
            radialAisleCount: ELLIPTICAL_RADIAL_AISLE_COUNT,
            radialAisleWidth: seatSpacing,
            perimeterLightCount: ELLIPTICAL_PERIMETER_LIGHT_COUNT,
            theme: Object.freeze({
                markingGlowRgb: Object.freeze([0.14, 0.88, 1.0] as const),
                boundaryEdgeRgb: Object.freeze([0.84, 0.92, 0.98] as const),
                bowlRimGlowRgb: Object.freeze([0.22, 0.78, 0.96] as const),
                surfaceHex: 0x16262e,
                stripeHex: 0x1c303a,
                apronHex: 0x0f1a20,
                rimAccentHex: 0x38bdf8,
            }),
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
        if (fieldOrId instanceof EllipticalField) {
            return createEllipticalFieldVisualDefinition(fieldOrId);
        }
        const resolvedId = normalizeFieldId(fieldOrId.id);
        switch (resolvedId) {
            case "regular":
                return createRegularFieldVisualDefinition(fieldOrId);
            case "elliptical":
                return createEllipticalFieldVisualDefinition();
        }
    }

    const resolvedId = normalizeFieldId(fieldOrId);
    switch (resolvedId) {
        case "regular":
            return createRegularFieldVisualDefinition(DEFAULT_PLAY_FIELD);
        case "elliptical":
            return createEllipticalFieldVisualDefinition();
    }
}
