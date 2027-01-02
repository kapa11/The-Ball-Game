import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
    createFieldVisualDefinition,
    createRegularFieldVisualDefinition,
    DEFAULT_FIELD_VISUAL,
} from "../../../client/src/render/field/createFieldVisualDefinition.ts";
import type { FieldVisualDefinition } from "../../../client/src/render/field/FieldVisualDefinition.ts";
import { Crowd } from "../../../client/src/render/match/Crowd.ts";
import {
    buildCrowdDefines,
    crowdDefines,
    ROWS,
    SEATS,
} from "../../../client/src/render/match/crowdSettings.ts";
import {
    buildMatchSceneShaderUniforms,
    isValidVisualDefinition,
} from "../../../client/src/render/match/matchSceneConfig.ts";
import { PlayerNames } from "../../../client/src/render/match/PlayerNames.ts";
import {
    TRAIL_HEIGHT,
    TRAIL_WIDTH,
    TrailBuffer,
} from "../../../client/src/render/match/TrailBuffer.ts";
import { StadiumEventBus } from "../../../client/src/render/stadium/StadiumEvents.ts";
import { createStadiumMetrics } from "../../../client/src/render/stadium/stadiumMetrics.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { createField } from "../../../shared/game/objects/createField.ts";
import { Field } from "../../../shared/game/objects/Field.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHADER_DIR = path.resolve(
    __dirname,
    "../../../client/src/render/match/shaders"
);

function makeCustomVisual(): FieldVisualDefinition {
    return {
        fieldId: "regular",
        shape: "rounded-rectangle",
        pitch: {
            left: 200,
            right: 1000,
            top: 100,
            bottom: 600,
            width: 800,
            height: 500,
            halfWidth: 400,
            halfHeight: 250,
            centerX: 600,
            centerY: 350,
            cornerRadius: 40,
            cornerInsetAtX: () => 0,
        },
        goals: {
            width: 100,
            halfWidth: 50,
            depth: 45,
            topY: 300,
            bottomY: 400,
            leftLineX: 200,
            rightLineX: 1000,
            leftBackX: 155,
            rightBackX: 1045,
            postRadius: 4,
        },
        markings: {
            centreCircleRadius: 80,
            penaltyAreaDepth: 140,
            penaltyAreaWidth: 320,
            penaltyAreaHalfWidth: 160,
            goalAreaDepth: 48,
            goalAreaWidth: 150,
            goalAreaHalfWidth: 75,
            penaltySpotDistance: 95,
            penaltyArcRadius: 80,
            penaltyArcHalfAngleRad: 0.92,
            mowingStripeWidth: 40,
            dangerRadius: 280,
        },
        webgl: {
            viewWidth: 1280,
            viewHeight: 820,
            bakeTextureWidth: 2048,
            bakeTextureHeight: 1365,
            textureSpanWidth: 1000,
            textureSpanHeight: 666,
            textureHalfSpanX: 500,
            textureHalfSpanY: 333,
            textureClipHalfX: 500,
            textureClipHalfY: 333,
            floorTileWidth: 64,
            floorTileHeight: 64,
            apronFade: [480, 430, 300, 280],
            duskHalfX: 450,
            duskHalfY: 260,
        },
        crowd: {
            bowlHalfX: 350,
            bowlHalfY: 180,
            bowlCornerRadius: 110,
            bowlCornerArcLength: 110 * (Math.PI / 2),
            quarterLength: 350 + 180 + 110 * (Math.PI / 2),
            seats: 284,
            seatSpacing: (4 * (350 + 180 + 110 * (Math.PI / 2))) / 284,
            aisleColumnIndices: [18, 35, 53],
            behindGoalStartX: 290,
            behindGoalSpanX: 140,
            initTeamSplitScaleX: 320,
            genTeamSplitScaleX: 480,
            shotAimHalfWidth: 110,
        },
        pixiStadium: {
            apronPadX: 70,
            apronPadY: 35,
            standInnerGap: 12,
            lowerTierDepthX: 70,
            lowerTierDepthY: 60,
            upperTierDepthX: 80,
            upperTierDepthY: 65,
            outerRimPad: 30,
            towerInsetX: 20,
            towerInsetY: 20,
        },
    };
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

describe("Stage 3 — FieldVisualDefinition & Renderer Decoupling", () => {
    it("maps RegularField to exact baseline pitch, goal, marking, WebGL, crowd, and Pixi stadium values", () => {
        const field = createField("regular");
        const visual = createFieldVisualDefinition(field);

        assert.equal(visual.fieldId, "regular");
        assert.equal(visual.shape, "rounded-rectangle");
        assert.equal(isValidVisualDefinition(visual), true);

        // Exact pitch & goal baseline
        assert.equal(visual.pitch.left, Field.WORLD_MARGIN_X);
        assert.equal(visual.pitch.right, Field.WORLD_MARGIN_X + Field.PITCH_WIDTH);
        assert.equal(visual.pitch.top, Field.WORLD_MARGIN_Y);
        assert.equal(visual.pitch.bottom, Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT);
        assert.equal(visual.pitch.halfWidth, 525);
        assert.equal(visual.pitch.halfHeight, 340);
        assert.equal(visual.pitch.centerX, 645);
        assert.equal(visual.pitch.centerY, 420);
        assert.equal(visual.pitch.cornerRadius, Field.CORNER_RADIUS);
        assert.equal(visual.pitch.cornerInsetAtX(130), Field.cornerInset(130));
        assert.equal(visual.pitch.cornerInsetAtX(645), 0);

        assert.equal(visual.goals.width, Field.GOAL_WIDTH);
        assert.equal(visual.goals.halfWidth, 60);
        assert.equal(visual.goals.depth, Field.GOAL_DEPTH);
        assert.equal(visual.goals.topY, 360);
        assert.equal(visual.goals.bottomY, 480);

        // Invalid/missing field IDs fall back safely to RegularField visual
        const fallback = createFieldVisualDefinition("unknown-shape");
        assert.equal(fallback.fieldId, "regular");
        assert.equal(fallback.pitch.halfWidth, DEFAULT_FIELD_VISUAL.pitch.halfWidth);

        // Uniform config matches exact historical RegularField shader constants
        const uniforms = buildMatchSceneShaderUniforms(visual);
        assert.deepEqual(uniforms.bake.uPitchHalf, [525, 340]);
        assert.equal(uniforms.bake.uCornerRadius, 50);
        assert.deepEqual(uniforms.bake.uGoal, [60, 50]);
        assert.equal(uniforms.bake.uCenterCircleRadius, 91.5);
        assert.deepEqual(uniforms.bake.uPenaltyArea, [165, 201.6]);
        assert.deepEqual(uniforms.bake.uGoalArea, [55, 91.6]);
        assert.deepEqual(uniforms.bake.uPenaltySpot, [110, 91.5]);
        assert.deepEqual(uniforms.bake.uTexHalfSpan, [640, 426.667]);

        assert.deepEqual(uniforms.frame.uPitchHalf, [525, 340]);
        assert.equal(uniforms.frame.uCornerRadius, 50);
        assert.deepEqual(uniforms.frame.uGoal, [60, 50]);
        assert.deepEqual(uniforms.frame.uTexSpan, [1280, 853.333]);
        assert.deepEqual(uniforms.frame.uTexClip, [640, 426]);
        assert.deepEqual(uniforms.frame.uFloorTile, [75, 85]);
        assert.deepEqual(uniforms.frame.uApronFade, [620, 560, 392, 372]);
        assert.deepEqual(uniforms.frame.uDuskHalf, [580, 350]);
        assert.deepEqual(uniforms.frame.uBowl, [465, 238, 140]);
        assert.deepEqual(uniforms.frame.uCrowdGeom, [922.9115, 12.99875]);
        assert.deepEqual(uniforms.frame.uCrowdAisles, [18, 35, 53]);
        assert.deepEqual(uniforms.frame.uEntityRadii, [15, 10]);
    });

    it("GLSL shaders declare all FieldVisualDefinition uniforms and remove hardcoded regular-field geometry", () => {
        const bakeGlsl = fs.readFileSync(path.join(SHADER_DIR, "bake.glsl"), "utf8");
        const headGlsl = fs.readFileSync(path.join(SHADER_DIR, "head.glsl"), "utf8");
        const floorGlsl = fs.readFileSync(path.join(SHADER_DIR, "floor.glsl"), "utf8");
        const crowdGlsl = fs.readFileSync(path.join(SHADER_DIR, "crowd.glsl"), "utf8");
        const mainGlsl = fs.readFileSync(path.join(SHADER_DIR, "main.glsl"), "utf8");

        const uniforms = buildMatchSceneShaderUniforms(DEFAULT_FIELD_VISUAL);
        for (const name of Object.keys(uniforms.bake)) {
            assert.ok(
                bakeGlsl.includes(name),
                `Expected bake.glsl to declare uniform ${name}`
            );
        }
        const frameGlsl = headGlsl + floorGlsl + crowdGlsl + mainGlsl;
        for (const name of Object.keys(uniforms.frame)) {
            assert.ok(
                headGlsl.includes(name),
                `Expected head.glsl to declare uniform ${name}`
            );
            assert.ok(
                frameGlsl.includes(name),
                `Expected FRAME shader sources to reference uniform ${name}`
            );
        }

        // Verify removed hardcoded regular-field dimension literals
        assert.equal(bakeGlsl.includes("vec2(525."), false);
        assert.equal(bakeGlsl.includes("vec2(640, 426.667)"), false);
        assert.equal(crowdGlsl.includes("vec2(465, 238)"), false);
        assert.equal(crowdGlsl.includes("922.9115"), false);
        assert.equal(mainGlsl.includes("vec2(525, 340)"), false);
        assert.equal(mainGlsl.includes("vec2(1280, 853.333)"), false);
        assert.equal(floorGlsl.includes("vec2(75, 85)"), false);
    });

    it("Pixi stadium metrics, TrailBuffer, Crowd, StadiumEventBus, and PlayerNames derive geometry from injected FieldVisualDefinition", () => {
        const custom = makeCustomVisual();

        // 1. Pixi stadium metrics follow custom visual definition
        const metrics = createStadiumMetrics(custom);
        assert.equal(metrics.pitchLeft, 200);
        assert.equal(metrics.pitchRight, 1000);
        assert.equal(metrics.pitchWidth, 800);
        assert.equal(metrics.pitchHeight, 500);
        assert.equal(metrics.pitchCenterX, 600);
        assert.equal(metrics.pitchCenterY, 350);
        assert.equal(metrics.goalTop, 300);
        assert.equal(metrics.goalWidth, 100);
        assert.equal(metrics.goalDepth, 45);
        assert.equal(metrics.apronLeft, 200 - 70);
        assert.equal(metrics.floodlightPositions.length, 4);

        // 2. MatchScene shader uniforms reflect custom visual definition
        const customUniforms = buildMatchSceneShaderUniforms(custom);
        assert.deepEqual(customUniforms.bake.uPitchHalf, [400, 250]);
        assert.deepEqual(customUniforms.frame.uBowl, [350, 180, 110]);
        assert.deepEqual(customUniforms.frame.uTexSpan, [1000, 666]);

        // 3. TrailBuffer maps custom worldSpan cleanly
        const trail = new TrailBuffer({
            width: custom.webgl.textureSpanWidth,
            height: custom.webgl.textureSpanHeight,
        });
        trail.dab(0, 0, 12, 0, 1);
        assert.ok(trail.getActiveRowCount() > 0);
        assert.equal(trail.worldWidth, 1000);
        assert.equal(trail.worldHeight, 666);

        // 4. Crowd constructs and steps cleanly with custom bowl geometry
        let seed = 42;
        const rng = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const crowd = new Crowd(rng, custom);
        crowd.update(1 / 60, { x: 380, y: 0, vx: 220, vy: 0 }, true);
        assert.equal(crowd.dirty, true);

        // 5. StadiumEventBus measures goal proximity against custom visual goals
        const bus = new StadiumEventBus(custom);
        const nearCustomGoalSnap: SimulationSnapshot = {
            players: [],
            ball: { x: custom.goals.rightLineX - 10, y: custom.pitch.centerY, vx: 0, vy: 0 },
            score: { left: 0, right: 0 },
            timer: 1,
            durationSeconds: 300,
            remainingSeconds: 299,
            goalLimit: 5,
            tick: 1,
            phase: GameState.PLAYING,
        };
        bus.processSnapshot(nearCustomGoalSnap, 1 / 60);
        assert.ok(
            bus.getIntensityState().ballGoalProximity > 0.9,
            `Expected high proximity near custom right goal, got ${bus.getIntensityState().ballGoalProximity}`
        );

        // 6. PlayerNames projects coordinates around custom visual center
        const prevDoc = (globalThis as { document?: unknown }).document;
        const { root, makeEl } = makeFakeViewport(1000, 600);
        (globalThis as { document?: unknown }).document = {
            createElement: (tag: string) => makeEl(tag),
        };
        try {
            const names = new PlayerNames(root as unknown as HTMLElement, custom);
            names.setPlayers([
                {
                    playerId: "p1",
                    username: "alpha",
                    displayName: "Alpha",
                    team: "RED",
                    connected: true,
                },
            ]);
            names.update(
                {
                    ...nearCustomGoalSnap,
                    players: [
                        {
                            id: "p1",
                            team: "RED",
                            x: custom.pitch.centerX,
                            y: custom.pitch.centerY,
                            vx: 0,
                            vy: 0,
                        },
                    ],
                },
                "p1",
                1
            );
            const layer = root.children[0] as { children: { style: Record<string, string> }[] };
            const labelTransform = layer.children[0].style.transform;
            // Player at custom pitch center (600, 350) should project to viewport center x=500 (left=500-30=470), y=300+25=325
            assert.equal(labelTransform, "translate(470.0px, 325.0px)");
            names.destroy();
        } finally {
            (globalThis as { document?: unknown }).document = prevDoc;
        }
    });

    it("TrailBuffer preserves circular world-space dabs across non-3:2 aspect ratios and stays byte-identical on RegularField", () => {
        // 1. RegularField default vs explicit RegularField visual span: byte-for-byte identical
        const defaultBuf = new TrailBuffer();
        const regularBuf = new TrailBuffer({
            width: DEFAULT_FIELD_VISUAL.webgl.textureSpanWidth,
            height: DEFAULT_FIELD_VISUAL.webgl.textureSpanHeight,
        });
        for (const [x, y, r, ch, v] of [
            [0, 0, 9, 0, 0.9],
            [240, -140, 20, 1, 0.8],
            [-310, 180, 20, 2, 0.7],
        ] as const) {
            defaultBuf.dab(x, y, r, ch, v);
            regularBuf.dab(x, y, r, ch, v);
        }
        defaultBuf.fade(1 / 60);
        regularBuf.fade(1 / 60);
        assert.deepStrictEqual(regularBuf.bytes, defaultBuf.bytes);

        // 2. Non-3:2 spans: verify stamped pixels form a world-space circle (equal X and Y world radii)
        for (const span of [
            { width: 1600, height: 600 }, // wide 8:3 span
            { width: 800, height: 800 }, // square 1:1 span
        ]) {
            const buf = new TrailBuffer(span);
            const radiusWorld = 60;
            buf.dab(0, 0, radiusWorld, 0, 1);

            let maxWorldX = 0;
            let maxWorldY = 0;
            for (let j = 0; j < TRAIL_HEIGHT; j++) {
                const wy = Math.abs(((j + 0.5) / TRAIL_HEIGHT - 0.5) * span.height);
                for (let i = 0; i < TRAIL_WIDTH; i++) {
                    if (buf.bytes[(j * TRAIL_WIDTH + i) * 4] === 0) continue;
                    const wx = Math.abs(((i + 0.5) / TRAIL_WIDTH - 0.5) * span.width);
                    if (wx > maxWorldX) maxWorldX = wx;
                    if (wy > maxWorldY) maxWorldY = wy;
                }
            }

            const pixelStepX = span.width / TRAIL_WIDTH;
            const pixelStepY = span.height / TRAIL_HEIGHT;
            const tol = Math.max(pixelStepX, pixelStepY) * 1.5;

            assert.ok(
                Math.abs(maxWorldX - radiusWorld) <= tol,
                `Expected horizontal world radius ~${radiusWorld} for ${span.width}x${span.height}, got ${maxWorldX}`
            );
            assert.ok(
                Math.abs(maxWorldY - radiusWorld) <= tol,
                `Expected vertical world radius ~${radiusWorld} for ${span.width}x${span.height}, got ${maxWorldY}`
            );
            assert.ok(
                Math.abs(maxWorldX - maxWorldY) <= tol,
                `Expected circular world-space dab for ${span.width}x${span.height}, got rx=${maxWorldX}, ry=${maxWorldY}`
            );

            // Invalid/zero radius dabs are ignored safely
            buf.clear();
            buf.dab(0, 0, 0, 0, 1);
            buf.dab(0, 0, -5, 0, 1);
            buf.dab(0, 0, NaN, 0, 1);
            assert.equal(buf.getActiveRowCount(), 0);
        }
    });

    it("Crowd and shader defines consistently honour non-default visual.crowd.seats", () => {
        const base = makeCustomVisual();
        const customSeats = 180;
        const custom: FieldVisualDefinition = {
            ...base,
            crowd: {
                ...base.crowd,
                seats: customSeats,
                seatSpacing: (4 * base.crowd.quarterLength) / customSeats,
            },
        };

        // RegularField default shader defines match buildCrowdDefines(SEATS)
        assert.equal(buildCrowdDefines(SEATS), crowdDefines);
        const customDefines = buildCrowdDefines(custom.crowd.seats);
        assert.ok(
            customDefines.includes(`const int SEATS = ${customSeats}, ROWS = ${ROWS};`),
            `Expected custom crowd defines to declare SEATS = ${customSeats}`
        );

        let seed = 1337;
        const rng = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const crowd = new Crowd(rng, custom);

        assert.equal(crowd.seats, customSeats);
        assert.equal(crowd.rows, ROWS);
        assert.equal(crowd.count, customSeats * ROWS);
        assert.equal(crowd.bytes.length, customSeats * ROWS * 4);

        // Step play, goal, and end-of-match celebration across all 180 columns
        crowd.update(0.05, { x: 200, y: 10, vx: 220, vy: 0 }, true);
        crowd.goal(0, 0.8);
        crowd.update(0.25, { x: 400, y: 0, vx: 0, vy: 0 }, false);
        crowd.finish(0, true);
        crowd.celebrate(0.3, false);

        let nonZero = 0;
        for (let i = 0; i < crowd.bytes.length; i++) {
            if (crowd.bytes[i] > 0) nonZero++;
        }
        assert.ok(nonZero > 0, "Expected non-zero crowd texture bytes for custom seat count");
    });

    it("rejects invalid zero, negative, NaN, and infinite FieldVisualDefinition dimensions", () => {
        const regular = createRegularFieldVisualDefinition();
        assert.equal(isValidVisualDefinition(regular), true);

        // cornerRadius = 0 is valid; negative or NaN is invalid
        assert.equal(
            isValidVisualDefinition({
                ...regular,
                pitch: { ...regular.pitch, cornerRadius: 0 },
            }),
            true
        );

        const invalidCases: FieldVisualDefinition[] = [
            { ...regular, pitch: { ...regular.pitch, halfWidth: 0 } },
            { ...regular, pitch: { ...regular.pitch, cornerRadius: -1 } },
            { ...regular, pitch: { ...regular.pitch, cornerRadius: NaN } },
            { ...regular, webgl: { ...regular.webgl, bakeTextureWidth: 0 } },
            { ...regular, webgl: { ...regular.webgl, bakeTextureHeight: -10 } },
            { ...regular, webgl: { ...regular.webgl, bakeTextureWidth: 1024.5 } },
            { ...regular, webgl: { ...regular.webgl, textureHalfSpanX: 0 } },
            { ...regular, webgl: { ...regular.webgl, textureHalfSpanY: Infinity } },
            { ...regular, webgl: { ...regular.webgl, floorTileWidth: 0 } },
            { ...regular, webgl: { ...regular.webgl, floorTileHeight: NaN } },
            { ...regular, crowd: { ...regular.crowd, bowlCornerRadius: 0 } },
            { ...regular, crowd: { ...regular.crowd, bowlCornerRadius: -5 } },
            { ...regular, crowd: { ...regular.crowd, seats: 0 } },
            { ...regular, crowd: { ...regular.crowd, seats: 180.5 } },
            { ...regular, crowd: { ...regular.crowd, seats: Infinity } },
        ];

        for (const candidate of invalidCases) {
            assert.equal(isValidVisualDefinition(candidate), false);
        }
    });
});
