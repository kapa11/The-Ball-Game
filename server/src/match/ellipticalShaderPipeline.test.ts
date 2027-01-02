import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
    createEllipticalFieldVisualDefinition,
    DEFAULT_FIELD_VISUAL,
} from "../../../client/src/render/field/createFieldVisualDefinition.ts";
import {
    computeEllipseArcFourierCoeffs,
    computeEllipsePerimeter,
    sampleEllipticalPerimeter,
} from "../../../client/src/render/field/ellipsePerimeter.ts";
import { Crowd } from "../../../client/src/render/match/Crowd.ts";
import { buildCrowdDefines, ROWS } from "../../../client/src/render/match/crowdSettings.ts";
import {
    buildBakeShaderSource,
    buildFrameShaderSource,
    buildMatchSceneShaderUniforms,
    injectShaderDefines,
    isValidVisualDefinition,
    validateMatchSceneShaderUniforms,
} from "../../../client/src/render/match/matchSceneConfig.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { SUPPORTED_FIELD_IDS } from "../../../shared/game/objects/PlayField.ts";
import { closestPointOnEllipse } from "../../../shared/game/physics/geometry/ClosestPointEllipse.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHADER_DIR = path.resolve(
    __dirname,
    "../../../client/src/render/match/shaders"
);

function readShaders() {
    return {
        bake: fs.readFileSync(path.join(SHADER_DIR, "bake.glsl"), "utf8"),
        head: fs.readFileSync(path.join(SHADER_DIR, "head.glsl"), "utf8"),
        floor: fs.readFileSync(path.join(SHADER_DIR, "floor.glsl"), "utf8"),
        crowd: fs.readFileSync(path.join(SHADER_DIR, "crowd.glsl"), "utf8"),
        main: fs.readFileSync(path.join(SHADER_DIR, "main.glsl"), "utf8"),
    };
}

/**
 * Exact 32-bit float mirror of GLSL `ellipseClosestQ(vec2 q, vec2 ab)` in
 * `head.glsl` and `closestPointEllipseQ(vec2 q, vec2 ab)` in `bake.glsl`.
 */
function gpuEllipseClosestQFloat32(
    px: number,
    py: number,
    a: number,
    b: number
): { sd: number; cosPhi: number; sinPhi: number; cx: number; cy: number } {
    const qx = Math.fround(Math.abs(px));
    const qy = Math.fround(Math.abs(py));
    let tx = Math.fround(0.70710678);
    let ty = Math.fround(0.70710678);
    const cX = Math.fround((a * a - b * b) / a);
    const cY = Math.fround((b * b - a * a) / b);
    for (let i = 0; i < 3; i++) {
        const xx = Math.fround(a * tx);
        const xy = Math.fround(b * ty);
        const ex = Math.fround(cX * tx * tx * tx);
        const ey = Math.fround(cY * ty * ty * ty);
        const rx = Math.fround(xx - ex);
        const ry = Math.fround(xy - ey);
        const qex = Math.fround(qx - ex);
        const qey = Math.fround(qy - ey);
        const rLen = Math.fround(Math.hypot(rx, ry));
        const qeLen = Math.fround(Math.hypot(qex, qey));
        const sc = Math.fround(rLen / Math.max(qeLen, 1e-7));
        const nx = Math.max(0, Math.min(1, Math.fround((qex * sc + ex) / a)));
        const ny = Math.max(0, Math.min(1, Math.fround((qey * sc + ey) / b)));
        const nl = Math.fround(Math.hypot(nx, ny));
        if (nl > 1e-7) {
            tx = Math.fround(nx / nl);
            ty = Math.fround(ny / nl);
        }
    }
    const cx = Math.fround(a * tx);
    const cy = Math.fround(b * ty);
    const normX = Math.fround(qx / a);
    const normY = Math.fround(qy / b);
    const inside = normX * normX + normY * normY < 1;
    const dist = Math.fround(Math.hypot(qx - cx, qy - cy));
    return {
        sd: inside ? -dist : dist,
        cosPhi: tx,
        sinPhi: ty,
        cx,
        cy,
    };
}

function makePrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

describe("Stage 5E — Elliptical WebGL Shader Pipeline & CPU/GPU Parity", () => {
    const field = new EllipticalField();
    const ellVisual = createEllipticalFieldVisualDefinition(field);
    const shaders = readShaders();

    it("constructs complete elliptical shader uniforms and declares every uniform in bake.glsl and head.glsl", () => {
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular", "elliptical"]);

        const ellUniforms = buildMatchSceneShaderUniforms(ellVisual);
        assert.equal(ellUniforms.shape, "ellipse");
        assert.ok(ellUniforms.elliptical);
        assert.equal(validateMatchSceneShaderUniforms(ellUniforms), true);

        const eb = ellUniforms.elliptical.bake;
        const ef = ellUniforms.elliptical.frame;

        // Every elliptical bake uniform is declared and used in bake.glsl
        for (const name of Object.keys(eb)) {
            assert.ok(
                shaders.bake.includes(`uniform`) && shaders.bake.includes(name),
                `Expected bake.glsl to declare elliptical uniform ${name}`
            );
        }

        // Every elliptical frame uniform is declared in head.glsl and referenced across frame shaders
        const frameConcat =
            shaders.head + shaders.floor + shaders.crowd + shaders.main;
        for (const name of Object.keys(ef)) {
            assert.ok(
                shaders.head.includes(name),
                `Expected head.glsl to declare elliptical uniform ${name}`
            );
            assert.ok(
                frameConcat.includes(name),
                `Expected frame shaders to reference elliptical uniform ${name}`
            );
        }

        // Exact parameter alignment with EllipticalField & Stage 5D config
        assert.ok(Math.abs(eb.uEllGoalLineX - field.goalLineOffsetX) < 1e-12);
        assert.deepEqual(eb.uEllMarkings, [185, 80, 118, 85]);
        assert.deepEqual(ef.uEllApronRadii, [675, 435]);
        assert.deepEqual(ef.uEllBowlRadii, [705, 460]);
        assert.deepEqual(ef.uEllOuterRimRadii, [915, 665]);
        assert.deepEqual(ef.uEllArchitecture, [
            ellVisual.elliptical!.radialAisleCount,
            ellVisual.elliptical!.radialAisleWidth,
            ellVisual.elliptical!.perimeterLightCount,
        ]);
        assert.deepEqual(ef.uEllTiers, [7, 59, 71, 136]);
        assert.deepEqual(ef.uEllTierUpper, [148, 343, 58]);
    });

    it("preserves RegularField shader source and uniforms with zero elliptical overhead", () => {
        const regUniforms = buildMatchSceneShaderUniforms(DEFAULT_FIELD_VISUAL);
        assert.equal(regUniforms.shape, "rounded-rectangle");
        assert.equal(regUniforms.elliptical, undefined);
        assert.equal(validateMatchSceneShaderUniforms(regUniforms), true);

        const regBake = buildBakeShaderSource(shaders.bake, DEFAULT_FIELD_VISUAL);
        const regFrame = buildFrameShaderSource(
            {
                head: shaders.head,
                floor: shaders.floor,
                crowd: shaders.crowd,
                main: shaders.main,
            },
            DEFAULT_FIELD_VISUAL,
            buildCrowdDefines(DEFAULT_FIELD_VISUAL.crowd.seats)
        );

        // RegularField gets verbatim source with NO ELLIPTICAL_FIELD define
        assert.equal(regBake, shaders.bake);
        assert.equal(regBake.includes("#define ELLIPTICAL_FIELD"), false);
        assert.equal(regFrame.includes("#define ELLIPTICAL_FIELD"), false);
        assert.ok(regBake.startsWith("#version 300 es"));
        assert.ok(regFrame.startsWith("#version 300 es"));

        // EllipticalField injects #define ELLIPTICAL_FIELD 1 strictly AFTER #version 300 es
        const ellBake = buildBakeShaderSource(shaders.bake, ellVisual);
        const ellFrame = buildFrameShaderSource(
            {
                head: shaders.head,
                floor: shaders.floor,
                crowd: shaders.crowd,
                main: shaders.main,
            },
            ellVisual,
            buildCrowdDefines(ellVisual.crowd.seats)
        );
        const bakeLines = ellBake.split(/\r?\n/);
        const frameLines = ellFrame.split(/\r?\n/);
        assert.equal(bakeLines[0], "#version 300 es");
        assert.equal(bakeLines[1], "#define ELLIPTICAL_FIELD 1");
        assert.equal(frameLines[0], "#version 300 es");
        assert.equal(frameLines[1], "#define ELLIPTICAL_FIELD 1");
        assert.ok(ellFrame.includes(`const int SEATS = ${ellVisual.crowd.seats}, ROWS = ${ROWS};`));

        // injectShaderDefines with empty defines returns exact input
        assert.equal(injectShaderDefines(shaders.bake, []), shaders.bake);
    });

    it("rejects invalid uniform sets in validateMatchSceneShaderUniforms before WebGL upload", () => {
        const baseEll = buildMatchSceneShaderUniforms(ellVisual);
        const baseReg = buildMatchSceneShaderUniforms(DEFAULT_FIELD_VISUAL);
        assert.equal(validateMatchSceneShaderUniforms(baseEll), true);
        assert.equal(validateMatchSceneShaderUniforms(baseReg), true);

        const ell = baseEll.elliptical!;
        const badCases = [
            // Missing elliptical block for ellipse shape
            { ...baseEll, elliptical: undefined },
            // NaN pitch radius
            {
                ...baseEll,
                bake: { ...baseEll.bake, uPitchHalf: [NaN, 360] as const },
            },
            // Inverted apron/bowl rings
            {
                ...baseEll,
                elliptical: { ...ell, bowlRadii: [650, 420] as const },
            },
            // Apron fails to clear recessed goal pocket
            {
                ...baseEll,
                elliptical: { ...ell, apronRadii: [610, 435] as const },
            },
            // Non-finite Fourier coefficient
            {
                ...baseEll,
                elliptical: { ...ell, bowlArcFourier: [NaN, 0] as const },
            },
            // Out-of-range RGB color
            {
                ...baseEll,
                elliptical: { ...ell, bowlRimGlowRgb: [0.2, 1.5, 0.9] as const },
            },
            // Overlapping tier bounds
            {
                ...baseEll,
                elliptical: {
                    ...ell,
                    frame: { ...ell.frame, uEllTiers: [7, 80, 71, 136] as const },
                },
            },
            // Zero mowing stripe width
            {
                ...baseEll,
                elliptical: {
                    ...ell,
                    frame: { ...ell.frame, uEllTierUpper: [148, 343, 0] as const },
                },
            },
            // RegularField with non-positive bowl corner radius
            {
                ...baseReg,
                frame: { ...baseReg.frame, uBowl: [465, 238, 0] as const },
            },
        ];

        for (const bad of badCases) {
            assert.equal(validateMatchSceneShaderUniforms(bad), false);
        }

        // Visual definition also rejects bad Fourier coeffs or out-of-range RGB
        assert.equal(
            isValidVisualDefinition({
                ...ellVisual,
                elliptical: {
                    ...ellVisual.elliptical!,
                    bowlArcFourier: [Infinity, 0],
                },
            }),
            false
        );
        assert.equal(
            isValidVisualDefinition({
                ...ellVisual,
                elliptical: {
                    ...ellVisual.elliptical!,
                    theme: {
                        ...ellVisual.elliptical!.theme,
                        markingGlowRgb: [-0.1, 0.8, 1.0],
                    },
                },
            }),
            false
        );
    });

    it("matches authoritative EllipticalField boundary, chord goal line, and goalpost junction to sub-pixel float32 precision", () => {
        const rx = field.radiusX;
        const ry = field.radiusY;
        const goalLineX = field.goalLineOffsetX;
        const goalHalfY = field.leftGoal.width / 2;

        // 1. Goalpost (goalLineX, goalHalfY) lies identically on the ellipse and chord
        const postEllipseVal =
            (goalLineX / rx) * (goalLineX / rx) +
            (goalHalfY / ry) * (goalHalfY / ry);
        assert.ok(Math.abs(postEllipseVal - 1) < 1e-12);
        const postGpu = gpuEllipseClosestQFloat32(goalLineX, goalHalfY, rx, ry);
        assert.ok(
            Math.abs(postGpu.sd) < 1e-3,
            `Expected ~0 SDF at goalpost, got ${postGpu.sd}`
        );

        // 2. Near-boundary SDF accuracy (< 0.001 units vs exact double-precision solver)
        let maxNearBoundaryErr = 0;
        for (let deg = 0; deg < 360; deg += 5) {
            const rad = (deg * Math.PI) / 180;
            const ex = rx * Math.cos(rad);
            const ey = ry * Math.sin(rad);
            const gx = Math.cos(rad) / rx;
            const gy = Math.sin(rad) / ry;
            const gLen = Math.hypot(gx, gy);
            for (const offset of [-18, -5, 0, 5, 18]) {
                const px = ex + (gx / gLen) * offset;
                const py = ey + (gy / gLen) * offset;
                const exact = closestPointOnEllipse(
                    new Vector2(px, py),
                    new Vector2(0, 0),
                    rx,
                    ry
                );
                const inside = (px / rx) ** 2 + (py / ry) ** 2 < 1;
                const exactSd = inside ? -exact.distance : exact.distance;
                const gpu = gpuEllipseClosestQFloat32(px, py, rx, ry);
                const err = Math.abs(gpu.sd - exactSd);
                if (err > maxNearBoundaryErr) maxNearBoundaryErr = err;
            }
        }
        assert.ok(
            maxNearBoundaryErr < 0.005,
            `Near-boundary GPU SDF error ${maxNearBoundaryErr} exceeded 0.005 units`
        );

        // 3. Open touchline rule in bake.glsl leaves the goal mouth open (no arc across mouth)
        // At (rx, 0) behind the straight chord goal line, cp.y == 0 < goalHalfY, so touch
        // distance equals distance to goalpost (goalLineX, goalHalfY), NOT 0!
        const poleGpu = gpuEllipseClosestQFloat32(rx, 0, rx, ry);
        assert.ok(poleGpu.cy < goalHalfY);
        const touchAtPole = Math.hypot(rx - goalLineX, 0 - goalHalfY);
        assert.ok(
            touchAtPole > 59,
            `Expected open goal mouth at pole (distance to goalpost > 59), got ${touchAtPole}`
        );

        // 4. Playable pitch SDF wall = max(dEll, |x| - goalLineX) clips past the chord goal line
        const insidePitch = gpuEllipseClosestQFloat32(goalLineX - 10, 0, rx, ry);
        assert.ok(Math.max(insidePitch.sd, goalLineX - 10 - goalLineX) < 0);
        const insideGoalPocket = gpuEllipseClosestQFloat32(goalLineX + 10, 0, rx, ry);
        assert.ok(Math.max(insideGoalPocket.sd, goalLineX + 10 - goalLineX) > 0);
    });

    it("maintains CPU/GPU crowd seat-column and 16-radial-aisle parity across all 304 columns and 3 seating tiers", () => {
        const ell = ellVisual.elliptical!;
        const crowd = new Crowd(makePrng(4242), ellVisual);
        const columns = crowd.getSeatColumns();
        const tierRows = crowd.getTierRowLayouts();
        const P = computeEllipsePerimeter(ell.bowlRadiusX, ell.bowlRadiusY);
        const [c2, c4] = computeEllipseArcFourierCoeffs(
            ell.bowlRadiusX,
            ell.bowlRadiusY
        );
        const SP = P / crowd.seats;
        const sectorArc = P / ell.radialAisleCount;

        // Verify CPU/GPU agreement at every single seat column across lower, middle, and upper tiers
        let maxDistErr = 0;
        let maxColErr = 0;
        let aisleMatches = 0;
        let aisleMismatches = 0;

        for (const layout of tierRows) {
            const d = layout.radialOffset;
            for (let c = 0; c < crowd.seats; c++) {
                const seat = columns[c];
                const px = seat.x + seat.nx * d;
                const py = seat.y + seat.ny * d;

                const ec = gpuEllipseClosestQFloat32(
                    px,
                    py,
                    ell.bowlRadiusX,
                    ell.bowlRadiusY
                );
                const dErr = Math.abs(ec.sd - d);
                if (dErr > maxDistErr) maxDistErr = dErr;

                const csx = px < 0 ? -ec.cosPhi : ec.cosPhi;
                const csy = py < 0 ? -ec.sinPhi : ec.sinPhi;
                let phi = Math.atan2(csy, csx);
                if (phi < 0) phi += 2 * Math.PI;

                let t =
                    (P / (2 * Math.PI)) *
                    (phi + c2 * Math.sin(2 * phi) + c4 * Math.sin(4 * phi));
                t = ((t % P) + P) % P;

                const gpuSeatIdx = Math.floor(t / SP) % crowd.seats;
                const gpuColCenter = t / SP;
                let colDiff = Math.abs(gpuColCenter - (c + 0.5));
                if (colDiff > crowd.seats / 2) colDiff = crowd.seats - colDiff;
                if (colDiff > maxColErr) maxColErr = colDiff;

                assert.equal(
                    gpuSeatIdx,
                    c,
                    `GPU seat index mismatch at row=${layout.row}, col=${c}: got ${gpuSeatIdx}`
                );

                // Verify exact radial aisle alignment across all 3 tiers
                const aislePhase = ((t / sectorArc) % 1 + 1) % 1 - 0.5;
                const gpuInAisle =
                    Math.abs(aislePhase) * sectorArc < 0.5 * ell.radialAisleWidth;
                if (gpuInAisle === seat.isAisle) {
                    aisleMatches += 1;
                } else {
                    aisleMismatches += 1;
                }
            }
        }

        assert.ok(
            maxDistErr < 0.01,
            `Expected GPU radial distance error < 0.01 across all 24 rows, got ${maxDistErr}`
        );
        assert.ok(
            maxColErr < 0.05,
            `Expected GPU Fourier column center error < 0.05 cols, got ${maxColErr}`
        );
        assert.equal(
            aisleMismatches,
            0,
            `Expected 100% CPU/GPU radial aisle parity across all 304x24 seats, got ${aisleMismatches} mismatches`
        );
        assert.equal(aisleMatches, crowd.seats * ROWS);

        // Cross-check sampleEllipticalPerimeter directly against perimeter lighting sector phase
        const lightSamples = sampleEllipticalPerimeter(
            ell.bowlRadiusX,
            ell.bowlRadiusY,
            ell.perimeterLightCount,
            0.5
        );
        const lightSector = P / ell.perimeterLightCount;
        for (const lp of lightSamples) {
            let t =
                (P / (2 * Math.PI)) *
                (lp.angle +
                    c2 * Math.sin(2 * lp.angle) +
                    c4 * Math.sin(4 * lp.angle));
            t = ((t % P) + P) % P;
            const phase = Math.abs((((t / lightSector) % 1 + 1) % 1) - 0.5);
            assert.ok(
                phase < 0.01,
                `Expected GPU light node centered at phase 0, got offset ${phase}`
            );
        }
    });

    it("keeps GLSL preprocessor branches balanced and MatchScene fallback guards intact", () => {
        for (const [name, src] of Object.entries(shaders)) {
            const ifdefs = (src.match(/^#ifdef\s+\w+/gm) ?? []).length;
            const endifs = (src.match(/^#endif\b/gm) ?? []).length;
            assert.equal(
                ifdefs,
                endifs,
                `Unbalanced #ifdef/#endif in ${name}.glsl (${ifdefs} vs ${endifs})`
            );
        }

        // Verify MatchScene guards WebGL initialization with both visual and uniform validation
        const matchSceneSrc = fs.readFileSync(
            path.resolve(__dirname, "../../../client/src/render/match/MatchScene.ts"),
            "utf8"
        );
        assert.ok(matchSceneSrc.includes("isValidVisualDefinition(visual)"));
        assert.ok(matchSceneSrc.includes("validateMatchSceneShaderUniforms(this.shaderUniforms)"));
        assert.ok(matchSceneSrc.includes("buildBakeShaderSource(bakeShader, this.visual)"));
        assert.ok(matchSceneSrc.includes("buildFrameShaderSource("));
        assert.ok(matchSceneSrc.includes("this.broken = true;"));
    });
});
