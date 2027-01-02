import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
    createEllipticalFieldVisualDefinition,
    createFieldVisualDefinition,
    DEFAULT_FIELD_VISUAL,
} from "../../../client/src/render/field/createFieldVisualDefinition.ts";
import {
    computeEllipseArcFourierCoeffs,
    computeEllipsePerimeter,
    sampleEllipticalPerimeter,
} from "../../../client/src/render/field/ellipsePerimeter.ts";
import type { FieldVisualDefinition } from "../../../client/src/render/field/FieldVisualDefinition.ts";
import { Crowd } from "../../../client/src/render/match/Crowd.ts";
import { ROWS } from "../../../client/src/render/match/crowdSettings.ts";
import {
    buildMatchSceneShaderUniforms,
    isValidVisualDefinition,
} from "../../../client/src/render/match/matchSceneConfig.ts";
import { PlayerNames } from "../../../client/src/render/match/PlayerNames.ts";
import { StadiumEventBus } from "../../../client/src/render/stadium/StadiumEvents.ts";
import { createStadiumMetrics } from "../../../client/src/render/stadium/stadiumMetrics.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { SUPPORTED_FIELD_IDS } from "../../../shared/game/objects/PlayField.ts";

function makePrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function assertClose(
    actual: number,
    expected: number,
    tol = 1e-9,
    label = ""
): void {
    assert.ok(
        Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
        `${label} expected ${expected} ± ${tol}, got ${actual}`
    );
}

function makeFakeViewport(width: number, height: number) {
    const children: unknown[] = [];
    const makeEl = (tag: string) => {
        const attrs = new Map<string, string>();
        const el = {
            tagName: tag.toUpperCase(),
            className: "",
            textContent: "",
            hidden: false,
            offsetWidth: 60,
            clientWidth: width,
            clientHeight: height,
            dataset: {} as Record<string, string>,
            style: {} as Record<string, string>,
            children: [] as unknown[],
            setAttribute(name: string, val: string) {
                attrs.set(name, val);
            },
            toggleAttribute(name: string, force?: boolean) {
                if (force) attrs.set(name, "");
                else attrs.delete(name);
            },
            appendChild(child: unknown) {
                this.children.push(child);
                return child;
            },
            remove() {},
        };
        return el;
    };
    const root = makeEl("div");
    root.children = children;
    return { root, makeEl };
}

describe("Stage 5D — EllipticalField Visual Definition & Alignment", () => {
    const field = new EllipticalField();
    const ellVisual = createEllipticalFieldVisualDefinition(field);

    it("preserves RegularField compatibility and resolves both supported field IDs", () => {
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular", "elliptical"]);
        assert.equal(DEFAULT_FIELD_VISUAL.fieldId, "regular");
        assert.equal(DEFAULT_FIELD_VISUAL.shape, "rounded-rectangle");
        assert.equal(DEFAULT_FIELD_VISUAL.elliptical, undefined);
        assert.equal(isValidVisualDefinition(DEFAULT_FIELD_VISUAL), true);

        // Unknown string IDs safely fall back to RegularField
        const fallback = createFieldVisualDefinition("unsupported-arena");
        assert.equal(fallback.fieldId, "regular");
        assert.equal(fallback.shape, "rounded-rectangle");

        // Supported string ID "elliptical" resolves to the elliptical visual definition
        const viaId = createFieldVisualDefinition("elliptical");
        assert.equal(viaId.fieldId, "elliptical");
        assert.equal(viaId.shape, "ellipse");

        // Passing an EllipticalField instance resolves to the elliptical visual definition
        const viaFactory = createFieldVisualDefinition(field);
        assert.equal(viaFactory.fieldId, "elliptical");
        assert.equal(viaFactory.shape, "ellipse");
    });

    it("aligns visual pitch, Y=80..800 bounds, and chord goal coordinates with authoritative EllipticalField", () => {
        assert.equal(isValidVisualDefinition(ellVisual), true);
        assert.equal(ellVisual.fieldId, "elliptical");
        assert.equal(ellVisual.shape, "ellipse");
        assert.ok(ellVisual.elliptical);

        // Authoritative playing ellipse dimensions
        assert.equal(ellVisual.pitch.centerX, field.center.x);
        assert.equal(ellVisual.pitch.centerY, field.center.y);
        assert.equal(ellVisual.pitch.halfWidth, field.radiusX);
        assert.equal(ellVisual.pitch.halfHeight, field.radiusY);
        assert.equal(ellVisual.pitch.left, 120);
        assert.equal(ellVisual.pitch.right, 1280);
        assert.equal(ellVisual.pitch.top, 80);
        assert.equal(ellVisual.pitch.bottom, 800);
        assert.equal(ellVisual.pitch.width, 1160);
        assert.equal(ellVisual.pitch.height, 720);
        assert.equal(ellVisual.pitch.cornerRadius, 0);

        // Exact elliptical vertical inset along X
        assertClose(ellVisual.pitch.cornerInsetAtX(700), 0, 1e-12);
        const dx = 290; // half of radiusX -> y = ry * sqrt(3)/2
        assertClose(
            ellVisual.pitch.cornerInsetAtX(700 + dx),
            360 * (1 - Math.sqrt(0.75)),
            1e-9
        );
        assertClose(ellVisual.pitch.cornerInsetAtX(120), 360, 1e-12);

        // Exact chord goal alignment
        assertClose(ellVisual.goals.leftLineX, field.leftGoal.lineX, 1e-12);
        assertClose(ellVisual.goals.rightLineX, field.rightGoal.lineX, 1e-12);
        assertClose(ellVisual.goals.leftBackX, field.leftGoal.backX, 1e-12);
        assertClose(ellVisual.goals.rightBackX, field.rightGoal.backX, 1e-12);
        assert.equal(ellVisual.goals.topY, field.leftGoal.topY);
        assert.equal(ellVisual.goals.bottomY, field.leftGoal.bottomY);
        assert.equal(ellVisual.goals.width, field.leftGoal.width);
        assert.equal(ellVisual.goals.depth, field.leftGoal.depth);
        assertClose(
            ellVisual.elliptical.goalLineOffsetX,
            field.goalLineOffsetX,
            1e-12
        );
        assertClose(
            ellVisual.elliptical.goalOpeningHalfAngle,
            field.goalOpeningHalfAngle,
            1e-12
        );

        // Independently configured stadium rings strictly enclose pitch & goal pockets
        const ell = ellVisual.elliptical;
        assert.ok(ell.apronRadiusX > ell.goalLineOffsetX + ellVisual.goals.depth);
        assert.ok(ell.bowlRadiusX > ell.apronRadiusX);
        assert.ok(ell.outerRimRadiusX > ell.bowlRadiusX);
        assert.ok(ell.apronRadiusY > ell.pitchRadiusY);
        assert.ok(ell.bowlRadiusY > ell.apronRadiusY);
        assert.ok(ell.outerRimRadiusY > ell.bowlRadiusY);
        // Non-uniform aspect ratios confirm stadium is NOT a naive uniform scale of the pitch
        const pitchRatio = ell.pitchRadiusX / ell.pitchRadiusY;
        const bowlRatio = ell.bowlRadiusX / ell.bowlRadiusY;
        assert.notEqual(Number(pitchRatio.toFixed(3)), Number(bowlRatio.toFixed(3)));

        // MatchScene shader uniforms carry elliptical block without altering RegularField keys
        const uniforms = buildMatchSceneShaderUniforms(ellVisual);
        assert.equal(uniforms.shape, "ellipse");
        assert.ok(uniforms.elliptical);
        assertClose(uniforms.elliptical.goalLineOffsetX, field.goalLineOffsetX, 1e-12);
        assert.deepEqual(uniforms.elliptical.pitchRadii, [580, 360]);
        assert.deepEqual(uniforms.elliptical.bowlRadii, [ell.bowlRadiusX, ell.bowlRadiusY]);
    });

    it("computes uniform elliptical arc-length seat spacing, exact outward normals, and accurate Fourier arc coefficients", () => {
        const ell = ellVisual.elliptical!;
        const seats = ellVisual.crowd.seats;
        const points = sampleEllipticalPerimeter(
            ell.bowlRadiusX,
            ell.bowlRadiusY,
            seats,
            0.5
        );
        assert.equal(points.length, seats);

        // Check every point lies on the inner bowl ellipse with unit outward normal
        const chordLengths: number[] = [];
        for (let i = 0; i < points.length; i++) {
            const p = points[i];
            const next = points[(i + 1) % points.length];
            const normEq =
                (p.x / ell.bowlRadiusX) ** 2 + (p.y / ell.bowlRadiusY) ** 2;
            assertClose(normEq, 1, 1e-10, `seat ${i} on bowl ellipse`);
            assertClose(Math.hypot(p.nx, p.ny), 1, 1e-12, `seat ${i} unit normal`);
            assert.ok(p.x * p.nx + p.y * p.ny > 0, `seat ${i} outward normal`);

            // Verify normal matches exact analytical gradient (x/rx^2, y/ry^2)
            const gx = p.x / (ell.bowlRadiusX * ell.bowlRadiusX);
            const gy = p.y / (ell.bowlRadiusY * ell.bowlRadiusY);
            const gLen = Math.hypot(gx, gy);
            assertClose(p.nx, gx / gLen, 1e-12);
            assertClose(p.ny, gy / gLen, 1e-12);

            chordLengths.push(Math.hypot(next.x - p.x, next.y - p.y));
        }

        // Arc-length spacing must stay nearly constant around the entire oval
        const expectedSpacing =
            computeEllipsePerimeter(ell.bowlRadiusX, ell.bowlRadiusY) / seats;
        const minChord = Math.min(...chordLengths);
        const maxChord = Math.max(...chordLengths);
        assert.ok(
            (maxChord - minChord) / expectedSpacing < 0.01,
            `Expected uniform arc-length spacing (~${expectedSpacing.toFixed(2)}), got [${minChord.toFixed(2)}, ${maxChord.toFixed(2)}]`
        );

        // Verify 2-term Fourier approximation matches exact arc length to < 0.2%
        const [c2, c4] = computeEllipseArcFourierCoeffs(
            ell.bowlRadiusX,
            ell.bowlRadiusY
        );
        const P = ell.bowlPerimeter;
        for (const p of points) {
            const approxS =
                (P / (Math.PI * 2)) *
                (p.angle + c2 * Math.sin(2 * p.angle) + c4 * Math.sin(4 * p.angle));
            const relErr = Math.abs(approxS - p.arcLength) / P;
            assert.ok(
                relErr < 0.002,
                `Fourier arc error ${(relErr * 100).toFixed(4)}% exceeded 0.2% at angle ${p.angle}`
            );
        }
    });

    it("places elliptical Crowd spectators continuously with radial aisle gaps, 3 seating tiers, and deterministic PRNG replay", () => {
        const crowdA = new Crowd(makePrng(2027), ellVisual);
        const crowdB = new Crowd(makePrng(2027), ellVisual);

        assert.equal(crowdA.seats, ellVisual.crowd.seats);
        assert.equal(crowdA.rows, ROWS);
        assert.deepStrictEqual(crowdA.bytes, crowdB.bytes);

        // Verify 3 distinct seating tiers with increasing radial offsets and walkway gaps
        const tierRows = crowdA.getTierRowLayouts();
        assert.equal(tierRows.length, ROWS);
        const lowerRows = tierRows.filter((r) => r.tier === "lower");
        const middleRows = tierRows.filter((r) => r.tier === "middle");
        const upperRows = tierRows.filter((r) => r.tier === "upper");
        assert.equal(lowerRows.length, 4);
        assert.equal(middleRows.length, 5);
        assert.equal(upperRows.length, 15);
        for (let i = 1; i < tierRows.length; i++) {
            assert.ok(tierRows[i].radialOffset > tierRows[i - 1].radialOffset);
        }
        // Walkway gap between lower/middle and middle/upper exceeds single row spacing (13)
        const lowerToMidGap =
            middleRows[0].radialOffset -
            lowerRows[lowerRows.length - 1].radialOffset;
        const midToUpperGap =
            upperRows[0].radialOffset -
            middleRows[middleRows.length - 1].radialOffset;
        assertClose(lowerToMidGap, 25, 1e-6);
        assertClose(midToUpperGap, 25, 1e-6);

        // Verify radial aisle columns exist and interrupt spectator seating across all rows
        const columns = crowdA.getSeatColumns();
        assert.equal(columns.length, crowdA.seats);
        const aisleCols = columns
            .map((col, idx) => (col.isAisle ? idx : -1))
            .filter((idx) => idx >= 0);
        assert.equal(aisleCols.length, ellVisual.elliptical!.radialAisleCount);

        // Step live play, goal celebration, and end-of-match celebration
        for (const crowd of [crowdA, crowdB]) {
            crowd.excitement = 0.75;
            crowd.update(0.05, { x: 450, y: 15, vx: 260, vy: 0 }, true);
            crowd.goal(0, 0.9);
            crowd.update(0.3, { x: 580, y: 0, vx: 0, vy: 0 }, false);
            crowd.finish(0, true);
            crowd.celebrate(0.4, false);
        }

        // Strict determinism across identical PRNG seeds
        assert.deepStrictEqual(crowdA.bytes, crowdB.bytes);

        // Aisle columns remain cleanly unlit (life/rise/joy = 0) across every row,
        // while non-aisle spectator columns are visibly active.
        let activeSpectators = 0;
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < crowdA.seats; c++) {
                const o = (r * crowdA.seats + c) * 4;
                if (columns[c].isAisle) {
                    assert.equal(crowdA.bytes[o], 0, `aisle life nonzero at r=${r}, c=${c}`);
                    assert.equal(crowdA.bytes[o + 2], 0, `aisle rise nonzero at r=${r}, c=${c}`);
                    assert.equal(crowdA.bytes[o + 3], 0, `aisle joy nonzero at r=${r}, c=${c}`);
                } else if (crowdA.bytes[o] > 0) {
                    activeSpectators += 1;
                }
            }
        }
        assert.ok(activeSpectators > 1000, "Expected populated elliptical spectator columns");
    });

    it("computes shape-aware stadiumMetrics with elliptical rings, radial aisles, perimeter lighting, and goal-line positions", () => {
        const metrics = createStadiumMetrics(ellVisual);
        const ell = ellVisual.elliptical!;

        assert.equal(metrics.shape, "ellipse");
        assert.ok(metrics.elliptical);
        assert.equal(metrics.pitchCenterX, 700);
        assert.equal(metrics.pitchCenterY, 440);
        assert.equal(metrics.pitchTop, 80);
        assert.equal(metrics.pitchBottom, 800);
        assertClose(metrics.goalLeftLineX, field.leftGoal.lineX, 1e-12);
        assertClose(metrics.goalRightLineX, field.rightGoal.lineX, 1e-12);
        assertClose(metrics.goalLeftBackX, field.leftGoal.backX, 1e-12);
        assertClose(metrics.goalRightBackX, field.rightGoal.backX, 1e-12);

        // Bounds strictly enclose the outer stadium rim + outerRimPad
        assert.equal(
            metrics.worldLeft,
            700 - ell.outerRimRadiusX - ellVisual.pixiStadium.outerRimPad
        );
        assert.equal(
            metrics.worldRight,
            700 + ell.outerRimRadiusX + ellVisual.pixiStadium.outerRimPad
        );
        assert.equal(
            metrics.worldTop,
            440 - ell.outerRimRadiusY - ellVisual.pixiStadium.outerRimPad
        );
        assert.equal(
            metrics.worldBottom,
            440 + ell.outerRimRadiusY + ellVisual.pixiStadium.outerRimPad
        );

        // Radial aisles start on the inner bowl ellipse and project strictly outward
        const aisles = metrics.elliptical.radialAisles;
        assert.equal(aisles.length, ell.radialAisleCount);
        for (const aisle of aisles) {
            const innerNorm =
                ((aisle.innerX - 700) / ell.bowlRadiusX) ** 2 +
                ((aisle.innerY - 440) / ell.bowlRadiusY) ** 2;
            assertClose(innerNorm, 1, 1e-10, `aisle ${aisle.index} inner ring`);
            const dx = aisle.outerX - aisle.innerX;
            const dy = aisle.outerY - aisle.innerY;
            const len = Math.hypot(dx, dy);
            assert.ok(len > 100);
            assertClose(dx / len, aisle.nx, 1e-12);
            assertClose(dy / len, aisle.ny, 1e-12);
        }

        // Perimeter lighting nodes sit around the elliptical rim and aim inward toward pitch center
        const lights = metrics.elliptical.perimeterLighting;
        assert.equal(lights.length, ell.perimeterLightCount);
        assert.equal(metrics.floodlightPositions.length, ell.perimeterLightCount);
        for (const light of lights) {
            assertClose(Math.hypot(light.aimX, light.aimY), 1, 1e-12);
            const toCenterX = 700 - light.x;
            const toCenterY = 440 - light.y;
            const dist = Math.hypot(toCenterX, toCenterY);
            assertClose(light.aimX, toCenterX / dist, 1e-12);
            assertClose(light.aimY, toCenterY / dist, 1e-12);
        }
    });

    it("supports PlayerNames viewport projection and StadiumEventBus goal-line proximity on EllipticalField", () => {
        // 1. StadiumEventBus measures proximity against chord goal line (1271.888), not pole (1280)
        const bus = new StadiumEventBus(ellVisual);
        const nearRightGoalSnap: SimulationSnapshot = {
            players: [
                {
                    id: "p1",
                    team: "RED",
                    x: ellVisual.pitch.centerX,
                    y: ellVisual.pitch.centerY,
                    vx: 0,
                    vy: 0,
                },
            ],
            ball: {
                x: ellVisual.goals.rightLineX - 8,
                y: ellVisual.pitch.centerY,
                vx: 0,
                vy: 0,
            },
            score: { left: 0, right: 0 },
            timer: 1,
            durationSeconds: 300,
            remainingSeconds: 299,
            goalLimit: 5,
            tick: 1,
            phase: GameState.PLAYING,
        };
        bus.processSnapshot(nearRightGoalSnap, 1 / 60);
        assert.ok(bus.getIntensityState().ballGoalProximity > 0.95);

        // 2. PlayerNames centers correctly on EllipticalField (700, 440)
        const prevDoc = (globalThis as { document?: unknown }).document;
        const { root, makeEl } = makeFakeViewport(1200, 700);
        (globalThis as { document?: unknown }).document = {
            createElement: (tag: string) => makeEl(tag),
        };
        try {
            const names = new PlayerNames(
                root as unknown as HTMLElement,
                ellVisual
            );
            names.setPlayers([
                {
                    playerId: "p1",
                    username: "galaxy",
                    displayName: "Galaxy",
                    team: "RED",
                    connected: true,
                },
            ]);
            names.update(nearRightGoalSnap, "p1", 1);
            const layer = root.children[0] as {
                children: { style: Record<string, string> }[];
            };
            // Player at (700, 440) projects to viewport center x=600 (left=570), y=350+25=375
            assert.equal(layer.children[0].style.transform, "translate(570.0px, 375.0px)");
            names.destroy();
        } finally {
            (globalThis as { document?: unknown }).document = prevDoc;
        }
    });

    it("rejects invalid elliptical visual definitions", () => {
        const ell = ellVisual.elliptical!;
        const invalidEllipticalCases: FieldVisualDefinition[] = [
            // Missing elliptical block when shape === "ellipse"
            { ...ellVisual, elliptical: undefined },
            // Apron fails to clear goal pocket depth
            {
                ...ellVisual,
                elliptical: {
                    ...ell,
                    apronRadiusX: ell.goalLineOffsetX + ellVisual.goals.depth - 1,
                },
            },
            // Bowl not larger than apron
            {
                ...ellVisual,
                elliptical: { ...ell, bowlRadiusX: ell.apronRadiusX },
            },
            // Outer rim not larger than bowl
            {
                ...ellVisual,
                elliptical: { ...ell, outerRimRadiusY: ell.bowlRadiusY },
            },
            // Goal area radius >= penalty area radius
            {
                ...ellVisual,
                elliptical: {
                    ...ell,
                    curvedGoalAreaRadius: ell.curvedPenaltyAreaRadius,
                },
            },
            // Non-positive aisle / lighting counts
            { ...ellVisual, elliptical: { ...ell, radialAisleCount: 0 } },
            { ...ellVisual, elliptical: { ...ell, radialAisleWidth: -2 } },
            { ...ellVisual, elliptical: { ...ell, perimeterLightCount: 0 } },
            // Overlapping tiers
            {
                ...ellVisual,
                elliptical: {
                    ...ell,
                    tiers: [
                        ell.tiers[0],
                        { ...ell.tiers[1], innerOffset: ell.tiers[0].outerOffset - 5 },
                        ell.tiers[2],
                    ],
                },
            },
            // Invalid goal line X ordering
            {
                ...ellVisual,
                goals: { ...ellVisual.goals, leftLineX: ellVisual.pitch.centerX + 10 },
            },
            // Non-finite perimeter
            { ...ellVisual, elliptical: { ...ell, bowlPerimeter: NaN } },
        ];

        for (const bad of invalidEllipticalCases) {
            assert.equal(isValidVisualDefinition(bad), false);
        }
    });
});
