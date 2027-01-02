import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
    createEllipticalFieldVisualDefinition,
    DEFAULT_FIELD_VISUAL,
} from "../../../client/src/render/field/createFieldVisualDefinition.ts";
import { Crowd } from "../../../client/src/render/match/Crowd.ts";
import { ROWS } from "../../../client/src/render/match/crowdSettings.ts";
import {
    buildEllipticalCrowdLayout,
    buildEllipticalStructuralRibs,
    computeEllipticalCurvedMarkingGeometry,
    type CubicBezierSegment,
} from "../../../client/src/render/stadium/ellipticalPixiGeometry.ts";
import { createStadiumMetrics } from "../../../client/src/render/stadium/stadiumMetrics.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { SUPPORTED_FIELD_IDS } from "../../../shared/game/objects/PlayField.ts";

function evalCubicBezier(seg: CubicBezierSegment, t: number): { x: number; y: number } {
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    return {
        x:
            mt2 * mt * seg.x0 +
            3 * mt2 * t * seg.cp1x +
            3 * mt * t2 * seg.cp2x +
            t2 * t * seg.x1,
        y:
            mt2 * mt * seg.y0 +
            3 * mt2 * t * seg.cp1y +
            3 * mt * t2 * seg.cp2y +
            t2 * t * seg.y1,
    };
}

function assertClose(actual: number, expected: number, tol: number, label = ""): void {
    assert.ok(
        Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
        `${label} expected ${expected} ± ${tol}, got ${actual}`
    );
}

function makePrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

describe("Stage 5F-A — PixiJS Fallback Elliptical Arena Geometry & Parity", () => {
    const field = new EllipticalField();
    const ellVisual = createEllipticalFieldVisualDefinition(field);
    const ellMetrics = createStadiumMetrics(ellVisual);

    it("computes exact elliptical pitch perimeter Bézier arcs and aligns all four goalposts with EllipticalField", () => {
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular", "elliptical"]);

        const g = computeEllipticalCurvedMarkingGeometry(ellVisual);

        assert.equal(g.centerX, field.center.x);
        assert.equal(g.centerY, field.center.y);
        assert.equal(g.radiusX, field.radiusX);
        assert.equal(g.radiusY, field.radiusY);
        assertClose(g.leftGoalLineX, field.leftGoal.lineX, 1e-12, "leftGoalLineX");
        assertClose(g.rightGoalLineX, field.rightGoal.lineX, 1e-12, "rightGoalLineX");
        assertClose(g.leftGoalBackX, field.leftGoal.backX, 1e-12, "leftGoalBackX");
        assertClose(g.rightGoalBackX, field.rightGoal.backX, 1e-12, "rightGoalBackX");
        assert.equal(g.goalTopY, field.leftGoal.topY);
        assert.equal(g.goalBottomY, field.leftGoal.bottomY);

        // Top open touchline connects left-top goalpost to right-top goalpost
        const topSegs = g.topTouchlineSegments;
        const botSegs = g.bottomTouchlineSegments;
        assert.equal(topSegs.length, 4);
        assert.equal(botSegs.length, 4);

        assertClose(topSegs[0].x0, g.leftGoalLineX, 1e-9, "top arc start x");
        assertClose(topSegs[0].y0, g.goalTopY, 1e-9, "top arc start y");
        assertClose(topSegs[topSegs.length - 1].x1, g.rightGoalLineX, 1e-9, "top arc end x");
        assertClose(topSegs[topSegs.length - 1].y1, g.goalTopY, 1e-9, "top arc end y");

        // Bottom open touchline connects right-bottom goalpost to left-bottom goalpost
        assertClose(botSegs[0].x0, g.rightGoalLineX, 1e-9, "bottom arc start x");
        assertClose(botSegs[0].y0, g.goalBottomY, 1e-9, "bottom arc start y");
        assertClose(botSegs[botSegs.length - 1].x1, g.leftGoalLineX, 1e-9, "bottom arc end x");
        assertClose(botSegs[botSegs.length - 1].y1, g.goalBottomY, 1e-9, "bottom arc end y");

        // Every point along both open cubic-Bézier touchlines lies on the exact ellipse
        // (normalized radial error < 1e-4, ~0.05 world units) and never crosses the goal mouth.
        for (const segs of [topSegs, botSegs]) {
            for (const seg of segs) {
                for (let step = 0; step <= 10; step++) {
                    const pt = evalCubicBezier(seg, step / 10);
                    const nx = (pt.x - g.centerX) / g.radiusX;
                    const ny = (pt.y - g.centerY) / g.radiusY;
                    const radialDist = Math.hypot(nx, ny);
                    assertClose(radialDist, 1, 1e-4, "bezier point on pitch ellipse");
                    assert.ok(
                        Math.abs(pt.y - g.centerY) >= g.goalHalfWidth - 1e-6,
                        "touchline arc must remain outside open goal mouth"
                    );
                }
            }
        }
    });

    it("computes exact curved penalty area, curved goal area, and penalty D arc intersections", () => {
        const g = computeEllipticalCurvedMarkingGeometry(ellVisual);

        // 1. Curved penalty area arc endpoints lie simultaneously on the penalty circle
        //    AND the playing ellipse.
        const penEndX = g.rightGoalLineX - Math.cos(g.penaltyAreaHalfAngle) * g.penaltyAreaRadius;
        const penEndY = g.centerY - Math.sin(g.penaltyAreaHalfAngle) * g.penaltyAreaRadius;
        assertClose(
            Math.hypot(penEndX - g.rightGoalLineX, penEndY - g.centerY),
            g.penaltyAreaRadius,
            1e-9,
            "penalty arc radius"
        );
        assertClose(
            ((penEndX - g.centerX) / g.radiusX) ** 2 +
                ((penEndY - g.centerY) / g.radiusY) ** 2,
            1,
            1e-9,
            "penalty arc meets playing ellipse"
        );

        // 2. Curved goal area arc endpoints lie simultaneously on the goal-area circle
        //    AND the playing ellipse.
        const goalEndX = g.rightGoalLineX - Math.cos(g.goalAreaHalfAngle) * g.goalAreaRadius;
        const goalEndY = g.centerY - Math.sin(g.goalAreaHalfAngle) * g.goalAreaRadius;
        assertClose(
            Math.hypot(goalEndX - g.rightGoalLineX, goalEndY - g.centerY),
            g.goalAreaRadius,
            1e-9,
            "goal area arc radius"
        );
        assertClose(
            ((goalEndX - g.centerX) / g.radiusX) ** 2 +
                ((goalEndY - g.centerY) / g.radiusY) ** 2,
            1,
            1e-9,
            "goal area arc meets playing ellipse"
        );

        // 3. Penalty D arc endpoints lie simultaneously on the penalty-arc circle
        //    (centered at penalty spot) AND the curved penalty area circle (centered at goal line).
        assert.ok(g.penaltyArcHalfAngle > 0 && g.penaltyArcHalfAngle < Math.PI / 2);
        const dEndX = g.rightPenaltySpotX - Math.cos(g.penaltyArcHalfAngle) * g.penaltyArcRadius;
        const dEndY = g.centerY - Math.sin(g.penaltyArcHalfAngle) * g.penaltyArcRadius;
        assertClose(
            Math.hypot(dEndX - g.rightPenaltySpotX, dEndY - g.centerY),
            g.penaltyArcRadius,
            1e-9,
            "penalty D radius"
        );
        assertClose(
            Math.hypot(dEndX - g.rightGoalLineX, dEndY - g.centerY),
            g.penaltyAreaRadius,
            1e-9,
            "penalty D meets curved penalty area"
        );

        // 4. Midpoint of the penalty D lies strictly outside the curved penalty area
        const dTipX = g.rightPenaltySpotX - g.penaltyArcRadius;
        assert.ok(g.rightGoalLineX - dTipX > g.penaltyAreaRadius);
    });

    it("derives elliptical stadium rings, 3 tiers, 16 radial aisles, 16 structural ribs, and 8 perimeter lights from Stage 5D metrics", () => {
        const ell = ellMetrics.elliptical!;
        assert.equal(ellMetrics.shape, "ellipse");
        assert.ok(ell);

        // Independent stadium ring progression (not a uniform scale of pitch)
        assert.equal(ell.pitchRadiusX, 580);
        assert.equal(ell.pitchRadiusY, 360);
        assert.equal(ell.apronRadiusX, 675);
        assert.equal(ell.apronRadiusY, 435);
        assert.equal(ell.standInnerRadiusX, 705);
        assert.equal(ell.standInnerRadiusY, 460);
        assert.equal(ell.standOuterRadiusX, 915);
        assert.equal(ell.standOuterRadiusY, 665);

        // 3 seating tiers with 2 concourse walkway gaps
        assert.equal(ell.tiers.length, 3);
        assert.equal(ell.tiers[0].name, "lower");
        assert.equal(ell.tiers[1].name, "middle");
        assert.equal(ell.tiers[2].name, "upper");
        assert.equal(ell.tiers[0].walkwayAfter, 12);
        assert.equal(ell.tiers[1].walkwayAfter, 12);
        assert.equal(ell.tiers[2].walkwayAfter, 0);

        // 16 radial aisles & 16 staggered structural ribs
        assert.equal(ell.radialAisles.length, 16);
        const ribs = buildEllipticalStructuralRibs(ellMetrics);
        assert.equal(ribs.length, 16);
        for (let i = 0; i < ribs.length; i++) {
            const rib = ribs[i];
            const innerDist = Math.hypot(
                rib.innerX - ellMetrics.pitchCenterX,
                rib.innerY - ellMetrics.pitchCenterY
            );
            const outerDist = Math.hypot(
                rib.outerX - ellMetrics.pitchCenterX,
                rib.outerY - ellMetrics.pitchCenterY
            );
            assert.ok(outerDist > innerDist + 50, `rib ${i} must project outward`);
            // Rib angles are strictly distinct from radial aisle angles (phase 0 vs phase 0.5)
            for (const aisle of ell.radialAisles) {
                let diff = Math.abs(rib.angle - aisle.angle);
                if (diff > Math.PI) diff = Math.PI * 2 - diff;
                assert.ok(diff > 0.08, `rib ${i} should sit cleanly between radial aisles`);
            }
        }

        // 8 perimeter lighting nodes aiming inward toward pitch center
        assert.equal(ell.perimeterLighting.length, 8);
        assert.equal(ellMetrics.floodlightPositions.length, 8);
        for (const light of ell.perimeterLighting) {
            const dx = ellMetrics.pitchCenterX - light.x;
            const dy = ellMetrics.pitchCenterY - light.y;
            const len = Math.hypot(dx, dy);
            assertClose(light.aimX, dx / len, 1e-12, "light aimX");
            assertClose(light.aimY, dy / len, 1e-12, "light aimY");
        }
    });

    it("matches CPU Crowd.ts elliptical seat coordinates, 304x24 grid, 16 radial aisles, outward normals, and determinism", () => {
        const cpuCrowd = new Crowd(makePrng(20260503), ellVisual);
        const cpuCols = cpuCrowd.getSeatColumns();
        const cpuRows = cpuCrowd.getTierRowLayouts();

        const layoutA = buildEllipticalCrowdLayout(ellMetrics, ellVisual);
        const layoutB = buildEllipticalCrowdLayout(ellMetrics, ellVisual);

        assert.equal(layoutA.seats, 304);
        assert.equal(layoutA.rows, ROWS);
        assert.equal(layoutA.sectorCount, 16);
        assert.equal(layoutA.samples.length, 304 * ROWS);

        // Strict determinism across independent invocations
        assert.deepStrictEqual(layoutA.samples, layoutB.samples);

        // Exact 1-to-1 coordinate, normal, tier, and aisle parity with Crowd.ts
        let aisleSampleCount = 0;
        let visibleLower = 0;
        let visibleMiddle = 0;
        let visibleUpper = 0;

        for (const sample of layoutA.samples) {
            const cpuCol = cpuCols[sample.col];
            const cpuRow = cpuRows[sample.row];

            assert.equal(sample.tier, cpuRow.tier);
            assert.equal(sample.radialOffset, cpuRow.radialOffset);
            assert.equal(sample.isAisle, cpuCol.isAisle);

            // World y-down conversion from Crowd.ts centered y-up coordinates
            const expectedX =
                ellMetrics.pitchCenterX + cpuCol.x + cpuCol.nx * cpuRow.radialOffset;
            const expectedY =
                ellMetrics.pitchCenterY - (cpuCol.y + cpuCol.ny * cpuRow.radialOffset);
            assertClose(sample.x, expectedX, 1e-9, `seat (${sample.col},${sample.row}) x`);
            assertClose(sample.y, expectedY, 1e-9, `seat (${sample.col},${sample.row}) y`);
            assertClose(sample.nx, cpuCol.nx, 1e-12, "normal x");
            assertClose(sample.ny, -cpuCol.ny, 1e-12, "normal y");
            assertClose(Math.hypot(sample.nx, sample.ny), 1, 1e-12, "unit normal");

            if (sample.isAisle) {
                aisleSampleCount += 1;
            } else if (sample.insideOuterRim) {
                if (sample.tier === "lower") visibleLower += 1;
                else if (sample.tier === "middle") visibleMiddle += 1;
                else visibleUpper += 1;
            }
        }

        // Exactly 16 radial aisle columns x 24 rows = 384 aisle cells
        assert.equal(aisleSampleCount, 16 * ROWS);
        // All 3 seating tiers have visible spectator seats inside the outer stadium canopy
        assert.equal(visibleLower, (304 - 16) * 4);
        assert.equal(visibleMiddle, (304 - 16) * 5);
        assert.ok(visibleUpper > 500, `Expected visible upper tier seats, got ${visibleUpper}`);
    });

    it("preserves RegularField Pixi stadium metrics and lighting unchanged", () => {
        const regMetrics = createStadiumMetrics(DEFAULT_FIELD_VISUAL);
        assert.equal(regMetrics.shape, "rounded-rectangle");
        assert.equal(regMetrics.elliptical, undefined);
        assert.equal(regMetrics.pitchLeft, 120);
        assert.equal(regMetrics.pitchRight, 1170);
        assert.equal(regMetrics.pitchTop, 80);
        assert.equal(regMetrics.pitchBottom, 760);
        assert.equal(regMetrics.floodlightPositions.length, 4);
        assert.equal(regMetrics.goalLeftLineX, 120);
        assert.equal(regMetrics.goalRightLineX, 1170);
    });
});
