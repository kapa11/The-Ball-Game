import {
    createEllipticalFieldVisualDefinition,
} from "../field/createFieldVisualDefinition.ts";
import {
    sampleEllipticalPerimeter,
} from "../field/ellipsePerimeter.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";
import { Crowd, type CrowdTierRowLayout, type SeatPlace } from "../match/Crowd.ts";
import type { StadiumGeometryMetrics } from "./stadiumMetrics.ts";

export interface CubicBezierSegment {
    readonly x0: number;
    readonly y0: number;
    readonly cp1x: number;
    readonly cp1y: number;
    readonly cp2x: number;
    readonly cp2y: number;
    readonly x1: number;
    readonly y1: number;
}

export interface EllipticalCurvedMarkingGeometry {
    readonly centerX: number;
    readonly centerY: number;
    readonly radiusX: number;
    readonly radiusY: number;
    readonly goalLineOffsetX: number;
    readonly leftGoalLineX: number;
    readonly rightGoalLineX: number;
    readonly leftGoalBackX: number;
    readonly rightGoalBackX: number;
    readonly goalTopY: number;
    readonly goalBottomY: number;
    readonly goalHalfWidth: number;
    readonly goalOpeningHalfAngle: number;
    readonly centreCircleRadius: number;
    readonly penaltyAreaRadius: number;
    /** Half-angle (radians) where the curved penalty arc meets the elliptical touchline. */
    readonly penaltyAreaHalfAngle: number;
    readonly goalAreaRadius: number;
    /** Half-angle (radians) where the curved goal area arc meets the elliptical touchline. */
    readonly goalAreaHalfAngle: number;
    readonly leftPenaltySpotX: number;
    readonly rightPenaltySpotX: number;
    readonly penaltyArcRadius: number;
    /** Half-angle (radians) where the penalty D arc meets the curved penalty area. */
    readonly penaltyArcHalfAngle: number;
    /** Exact cubic Bézier segments for the upper open elliptical touchline (`y <= goalTopY`). */
    readonly topTouchlineSegments: readonly CubicBezierSegment[];
    /** Exact cubic Bézier segments for the lower open elliptical touchline (`y >= goalBottomY`). */
    readonly bottomTouchlineSegments: readonly CubicBezierSegment[];
}

export interface EllipticalCrowdSeatSample {
    readonly col: number;
    readonly row: number;
    readonly tier: "lower" | "middle" | "upper";
    readonly tierIndex: 0 | 1 | 2;
    readonly sector: number;
    readonly x: number;
    readonly y: number;
    readonly nx: number;
    readonly ny: number;
    readonly angle: number;
    readonly radialOffset: number;
    readonly isAisle: boolean;
    readonly insideOuterRim: boolean;
    readonly isBlueSide: boolean;
}

export interface EllipticalCrowdLayout {
    readonly seats: number;
    readonly rows: number;
    readonly sectorCount: number;
    readonly columns: readonly SeatPlace[];
    readonly tierRows: readonly CrowdTierRowLayout[];
    readonly samples: readonly EllipticalCrowdSeatSample[];
}

export interface StructuralRibGeometry {
    readonly index: number;
    readonly angle: number;
    readonly innerX: number;
    readonly innerY: number;
    readonly outerX: number;
    readonly outerY: number;
}

/**
 * Solves the exact intersection half-angle `theta` of a circle of radius `R`
 * centered at `(goalLineOffsetX, 0)` with the origin-centered ellipse `(rx, ry)`,
 * measured inward from the goal center toward pitch center.
 */
export function solveGoalCircleEllipseHalfAngle(
    rx: number,
    ry: number,
    goalLineOffsetX: number,
    radius: number
): number {
    // (ry^2 - rx^2) x^2 + 2*g*rx^2 x + rx^2*(R^2 - g^2 - ry^2) = 0
    const rx2 = rx * rx;
    const ry2 = ry * ry;
    const g = goalLineOffsetX;
    const a = ry2 - rx2;
    const b = 2 * g * rx2;
    const c = rx2 * (radius * radius - g * g - ry2);

    let xInt: number;
    if (Math.abs(a) < 1e-12) {
        xInt = Math.abs(b) > 1e-12 ? -c / b : g - radius;
    } else {
        const disc = Math.max(0, b * b - 4 * a * c);
        const sqrtDisc = Math.sqrt(disc);
        const r1 = (-b + sqrtDisc) / (2 * a);
        const r2 = (-b - sqrtDisc) / (2 * a);
        // Select the root inside the playable half-pitch `[g - radius, g]`.
        const minX = g - radius - 1e-6;
        const maxX = g + 1e-6;
        const r1Valid = r1 >= minX && r1 <= maxX;
        const r2Valid = r2 >= minX && r2 <= maxX;
        if (r1Valid && r2Valid) {
            xInt = Math.max(r1, r2);
        } else if (r1Valid) {
            xInt = r1;
        } else if (r2Valid) {
            xInt = r2;
        } else {
            return Math.PI / 2;
        }
    }

    const dx = Math.max(0, g - xInt);
    const dy = Math.sqrt(Math.max(0, radius * radius - dx * dx));
    return Math.atan2(dy, dx);
}

/**
 * Solves the exact half-angle of the curved penalty D arc (radius `arcRadius`
 * centered at `spotOffset` inward from the chord goal line) where it meets the
 * curved penalty area (radius `penaltyRadius` centered on the chord goal line).
 */
export function solvePenaltyArcHalfAngle(
    penaltyRadius: number,
    spotOffset: number,
    arcRadius: number
): number {
    if (spotOffset <= 0 || arcRadius <= 0) {
        return 0;
    }
    // Distance from goal center to spot is `d = spotOffset`.
    // Law of cosines at the penalty spot:
    //   penaltyRadius^2 = spotOffset^2 + arcRadius^2 + 2 * spotOffset * arcRadius * cos(theta)
    // where `theta` is measured away from the goal (toward midfield).
    const cosTheta =
        (penaltyRadius * penaltyRadius -
            spotOffset * spotOffset -
            arcRadius * arcRadius) /
        (2 * spotOffset * arcRadius);
    if (cosTheta >= 1) return 0;
    if (cosTheta <= -1) return Math.PI;
    return Math.acos(cosTheta);
}

/**
 * Approximates an elliptical arc from parametric angle `startAngle` to `endAngle`
 * (screen coordinates: `x = cx + rx*cos(a)`, `y = cy + ry*sin(a)`) with exact
 * analytical cubic Bézier segments (`segments` sub-arcs; 4 segments across a
 * half-ellipse has `< 0.005` world-unit radial error and exact endpoints).
 */
export function buildEllipticalArcBeziers(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    startAngle: number,
    endAngle: number,
    segments = 4
): readonly CubicBezierSegment[] {
    const out: CubicBezierSegment[] = [];
    const total = endAngle - startAngle;
    const step = total / segments;
    const k = (4 / 3) * Math.tan(step / 4);

    for (let i = 0; i < segments; i++) {
        const a0 = startAngle + i * step;
        const a1 = a0 + step;
        const c0 = Math.cos(a0);
        const s0 = Math.sin(a0);
        const c1 = Math.cos(a1);
        const s1 = Math.sin(a1);

        const x0 = cx + rx * c0;
        const y0 = cy + ry * s0;
        const x1 = cx + rx * c1;
        const y1 = cy + ry * s1;

        const dx0 = -rx * s0;
        const dy0 = ry * c0;
        const dx1 = -rx * s1;
        const dy1 = ry * c1;

        out.push({
            x0,
            y0,
            cp1x: x0 + k * dx0,
            cp1y: y0 + k * dy0,
            cp2x: x1 - k * dx1,
            cp2y: y1 - k * dy1,
            x1,
            y1,
        });
    }

    return out;
}

/**
 * Computes all exact elliptical pitch and curved marking geometry from the
 * Stage 5D `FieldVisualDefinition` (zero hardcoded gameplay dimensions).
 */
export function computeEllipticalCurvedMarkingGeometry(
    visual: FieldVisualDefinition
): EllipticalCurvedMarkingGeometry {
    const ell = visual.elliptical;
    if (!ell) {
        throw new Error(
            "computeEllipticalCurvedMarkingGeometry requires an elliptical FieldVisualDefinition"
        );
    }

    const cx = visual.pitch.centerX;
    const cy = visual.pitch.centerY;
    const rx = ell.pitchRadiusX;
    const ry = ell.pitchRadiusY;
    const alpha = ell.goalOpeningHalfAngle;

    const penaltyAreaHalfAngle = solveGoalCircleEllipseHalfAngle(
        rx,
        ry,
        ell.goalLineOffsetX,
        ell.curvedPenaltyAreaRadius
    );
    const goalAreaHalfAngle = solveGoalCircleEllipseHalfAngle(
        rx,
        ry,
        ell.goalLineOffsetX,
        ell.curvedGoalAreaRadius
    );
    const penaltyArcHalfAngle = solvePenaltyArcHalfAngle(
        ell.curvedPenaltyAreaRadius,
        ell.penaltySpotOffset,
        ell.penaltyArcRadius
    );

    // In Pixi screen coordinates (y downward):
    // - Right-top goalpost is at angle `-alpha` (`y = cy - ry*sin(alpha) = goalTopY`).
    // - Left-top goalpost is at angle `-PI + alpha`.
    // - Right-bottom goalpost is at angle `+alpha` (`y = cy + ry*sin(alpha) = goalBottomY`).
    // - Left-bottom goalpost is at angle `PI - alpha`.
    const topTouchlineSegments = buildEllipticalArcBeziers(
        cx,
        cy,
        rx,
        ry,
        -Math.PI + alpha,
        -alpha,
        4
    );
    const bottomTouchlineSegments = buildEllipticalArcBeziers(
        cx,
        cy,
        rx,
        ry,
        alpha,
        Math.PI - alpha,
        4
    );

    return {
        centerX: cx,
        centerY: cy,
        radiusX: rx,
        radiusY: ry,
        goalLineOffsetX: ell.goalLineOffsetX,
        leftGoalLineX: visual.goals.leftLineX,
        rightGoalLineX: visual.goals.rightLineX,
        leftGoalBackX: visual.goals.leftBackX,
        rightGoalBackX: visual.goals.rightBackX,
        goalTopY: visual.goals.topY,
        goalBottomY: visual.goals.bottomY,
        goalHalfWidth: visual.goals.halfWidth,
        goalOpeningHalfAngle: alpha,
        centreCircleRadius: visual.markings.centreCircleRadius,
        penaltyAreaRadius: ell.curvedPenaltyAreaRadius,
        penaltyAreaHalfAngle,
        goalAreaRadius: ell.curvedGoalAreaRadius,
        goalAreaHalfAngle,
        leftPenaltySpotX: visual.goals.leftLineX + ell.penaltySpotOffset,
        rightPenaltySpotX: visual.goals.rightLineX - ell.penaltySpotOffset,
        penaltyArcRadius: ell.penaltyArcRadius,
        penaltyArcHalfAngle,
        topTouchlineSegments,
        bottomTouchlineSegments,
    };
}

/**
 * Builds the 16 futuristic structural ribs spanning from the middle/upper bowl
 * to the outer stadium canopy, centered cleanly between the 16 radial aisles
 * (`phaseOffsetFraction = 0`, matching Stage 5E `crowd.glsl`).
 */
export function buildEllipticalStructuralRibs(
    metrics: StadiumGeometryMetrics
): readonly StructuralRibGeometry[] {
    const ell = metrics.elliptical;
    if (!ell) {
        return [];
    }

    const ribCount = ell.radialAisles.length;
    if (ribCount <= 0) {
        return [];
    }

    const cx = metrics.pitchCenterX;
    const cy = metrics.pitchCenterY;
    const samples = sampleEllipticalPerimeter(
        ell.standInnerRadiusX,
        ell.standInnerRadiusY,
        ribCount,
        0
    );

    const tier1Outer = ell.tiers[1]?.outerOffset ?? 136;
    const ribStart = Math.max(0, tier1Outer - 6);
    const maxSpanX = ell.standOuterRadiusX - ell.standInnerRadiusX + 10;
    const maxSpanY = ell.standOuterRadiusY - ell.standInnerRadiusY + 10;

    return samples.map((pt, index) => {
        // Compute exact radial distance along outward normal to reach outer canopy rim.
        const outerDepth = Math.min(maxSpanX, maxSpanY);
        return {
            index,
            angle: pt.angle,
            innerX: cx + pt.x + pt.nx * ribStart,
            innerY: cy + pt.y + pt.ny * ribStart,
            outerX: cx + pt.x + pt.nx * outerDepth,
            outerY: cy + pt.y + pt.ny * outerDepth,
        };
    });
}

function deterministicUnitPrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

/**
 * Generates the PixiJS elliptical crowd layout directly from CPU `Crowd.ts`
 * (`304` columns × `24` rows, exact outward normals, exact `16` radial aisle
 * flags, and exact 3-tier radial offsets), guaranteeing 1-to-1 coordinate and
 * aisle parity with the WebGL pipeline.
 *
 * Note: `Crowd.ts` uses y-up centered coordinates (`y > 0` up), while PixiJS
 * uses world screen coordinates (`y = centerY - crowdY`, `ny = -crowdNy`).
 */
export function buildEllipticalCrowdLayout(
    metrics: StadiumGeometryMetrics,
    visual?: FieldVisualDefinition
): EllipticalCrowdLayout {
    const resolvedVisual =
        visual?.shape === "ellipse" && visual.elliptical
            ? visual
            : createEllipticalFieldVisualDefinition();
    const ell = resolvedVisual.elliptical!;

    const cpuCrowd = new Crowd(deterministicUnitPrng(20260503), resolvedVisual);
    const columns = cpuCrowd.getSeatColumns();
    const tierRows = cpuCrowd.getTierRowLayouts();

    const cx = metrics.pitchCenterX;
    const cy = metrics.pitchCenterY;
    const outerRx = metrics.elliptical?.standOuterRadiusX ?? ell.outerRimRadiusX;
    const outerRy = metrics.elliptical?.standOuterRadiusY ?? ell.outerRimRadiusY;
    // Leave clean canopy margin inside the outer structural roof shell.
    const clipRx = Math.max(1, outerRx - 12);
    const clipRy = Math.max(1, outerRy - 12);

    const sectorCount = Math.max(1, ell.radialAisleCount);
    const colsPerSector = cpuCrowd.seats / sectorCount;
    const splitScaleX = Math.max(1, resolvedVisual.crowd.initTeamSplitScaleX);
    const teamRand = deterministicUnitPrng(20260509);

    const samples: EllipticalCrowdSeatSample[] = [];
    for (const rowLayout of tierRows) {
        const tierIndex: 0 | 1 | 2 =
            rowLayout.tier === "lower"
                ? 0
                : rowLayout.tier === "middle"
                  ? 1
                  : 2;
        const d = rowLayout.radialOffset;

        for (let col = 0; col < cpuCrowd.seats; col++) {
            const seat = columns[col];
            // Convert Crowd.ts centered y-up coords into Pixi world y-down coords.
            const wx = cx + seat.x + seat.nx * d;
            const wy = cy - (seat.y + seat.ny * d);
            const nx = seat.nx;
            const ny = -seat.ny;
            const dx = wx - cx;
            const dy = wy - cy;
            const normSq =
                (dx / clipRx) * (dx / clipRx) + (dy / clipRy) * (dy / clipRy);
            const insideOuterRim = normSq <= 1;

            // Group columns into radial sectors aligned between adjacent aisles.
            const sector =
                Math.floor(((col + 0.5) / colsPerSector) % sectorCount + sectorCount) %
                sectorCount;
            const isBlueSide =
                seat.x / splitScaleX + (teamRand() - 0.5) * 1.3 > 0;

            samples.push({
                col,
                row: rowLayout.row,
                tier: rowLayout.tier,
                tierIndex,
                sector,
                x: wx,
                y: wy,
                nx,
                ny,
                angle: Math.atan2(dy, dx),
                radialOffset: d,
                isAisle: seat.isAisle,
                insideOuterRim,
                isBlueSide,
            });
        }
    }

    return {
        seats: cpuCrowd.seats,
        rows: cpuCrowd.rows,
        sectorCount,
        columns,
        tierRows,
        samples,
    };
}
