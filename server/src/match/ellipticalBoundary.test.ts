import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { Boundary } from "../../../shared/game/physics/boundary/Boundary.ts";
import { EllipticalArc } from "../../../shared/game/physics/boundary/EllipticalArc.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import {
    closestPointOnEllipse,
    closestPointOnEllipseInto,
    computeEllipseInwardNormal,
    normalizeAngleDelta,
    type EllipseClosestPointMutableResult,
} from "../../../shared/game/physics/geometry/ClosestPointEllipse.ts";

/**
 * Independent high-precision numerical reference for closest point on an
 * axis-aligned elliptical arc `theta in [startAngle, endAngle]` using coarse
 * uniform sampling followed by golden-section refinement around the best grid
 * sample and both endpoints. Used strictly to cross-validate the analytical
 * solver in tests.
 */
function numericalReferenceArcClosestPoint(
    px: number,
    py: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    startAngle: number,
    endAngle: number,
    samples = 4096
): { x: number; y: number; dist: number; angle: number } {
    const distSqAt = (theta: number): number => {
        const ex = cx + rx * Math.cos(theta);
        const ey = cy + ry * Math.sin(theta);
        const dx = px - ex;
        const dy = py - ey;
        return dx * dx + dy * dy;
    };

    const step = (endAngle - startAngle) / samples;
    let bestTheta = startAngle;
    let bestDistSq = distSqAt(startAngle);

    // Collect local minima indices on the dense grid to ensure no narrow minimum is missed.
    const vals = new Float64Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
        const th = startAngle + i * step;
        const dSq = distSqAt(th);
        vals[i] = dSq;
        if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestTheta = th;
        }
    }

    const goldenRefine = (aIn: number, bIn: number): number => {
        const phi = (Math.sqrt(5) - 1) / 2;
        let a = aIn;
        let b = bIn;
        let c = b - phi * (b - a);
        let d = a + phi * (b - a);
        let fc = distSqAt(c);
        let fd = distSqAt(d);
        for (let iter = 0; iter < 80; iter++) {
            if (fc < fd) {
                b = d;
                d = c;
                fd = fc;
                c = b - phi * (b - a);
                fc = distSqAt(c);
            } else {
                a = c;
                c = d;
                fc = fd;
                d = a + phi * (b - a);
                fd = distSqAt(d);
            }
        }
        return 0.5 * (a + b);
    };

    for (let i = 1; i < samples; i++) {
        if (vals[i] <= vals[i - 1] && vals[i] <= vals[i + 1]) {
            const refined = goldenRefine(
                startAngle + (i - 1) * step,
                startAngle + (i + 1) * step
            );
            const dSq = distSqAt(refined);
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestTheta = refined;
            }
        }
    }

    // Also refine immediately adjacent to both endpoints.
    for (const [lo, hi] of [
        [startAngle, Math.min(endAngle, startAngle + step)],
        [Math.max(startAngle, endAngle - step), endAngle],
    ]) {
        const refined = goldenRefine(lo, hi);
        const dSq = distSqAt(refined);
        if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestTheta = refined;
        }
    }

    const ex = cx + rx * Math.cos(bestTheta);
    const ey = cy + ry * Math.sin(bestTheta);
    return { x: ex, y: ey, dist: Math.sqrt(bestDistSq), angle: bestTheta };
}

function assertClose(
    actual: number,
    expected: number,
    tol = 1e-7,
    label = ""
): void {
    assert.ok(
        Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
        `${label} expected ${expected} ± ${tol}, got ${actual}`
    );
}

describe("Stage 5B — ClosestPointEllipse Solver", () => {
    it("handles the circle special case (rx === ry) across center, axes, quadrants, inside, outside, and boundary", () => {
        const center = new Vector2(100, -50);
        const r = 200;

        // Center: any point on circle at distance r
        const atCenter = closestPointOnEllipse(center, center, r, r);
        assertClose(atCenter.distance, r, 1e-12, "circle center dist");

        // All four quadrants, inside, on boundary, and outside
        const angles = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI, -Math.PI / 3];
        for (const ang of angles) {
            for (const scale of [0.25, 1.0, 1.75]) {
                const p = new Vector2(
                    center.x + Math.cos(ang) * r * scale,
                    center.y + Math.sin(ang) * r * scale
                );
                const res = closestPointOnEllipse(p, center, r, r);
                assertClose(res.x, center.x + Math.cos(ang) * r, 1e-10);
                assertClose(res.y, center.y + Math.sin(ang) * r, 1e-10);
                assertClose(res.distance, Math.abs(scale - 1) * r, 1e-10);
            }
        }
    });

    it("solves wide (580x360) and tall (240x500) ellipses accurately across all quadrants, axes, center, boundary, and evolute cusp", () => {
        const cases = [
            { name: "wide Galaxy11", cx: 700, cy: 440, rx: 580, ry: 360 },
            { name: "tall", cx: -120, cy: 85, rx: 240, ry: 500 },
        ];

        for (const c of cases) {
            const center = new Vector2(c.cx, c.cy);
            const major = Math.max(c.rx, c.ry);
            const minor = Math.min(c.rx, c.ry);
            const evoluteCusp = (major * major - minor * minor) / major;

            // Center -> exact minor-axis distance
            const atCenter = closestPointOnEllipse(center, center, c.rx, c.ry);
            assertClose(atCenter.distance, minor, 1e-11, `${c.name} center`);

            // Points on exact boundary
            for (let k = 0; k < 16; k++) {
                const th = (k / 16) * Math.PI * 2;
                const bp = new Vector2(
                    c.cx + c.rx * Math.cos(th),
                    c.cy + c.ry * Math.sin(th)
                );
                const res = closestPointOnEllipse(bp, center, c.rx, c.ry);
                assertClose(res.x, bp.x, 1e-9, `${c.name} boundary x`);
                assertClose(res.y, bp.y, 1e-9, `${c.name} boundary y`);
                assertClose(res.distance, 0, 1e-9, `${c.name} boundary dist`);
            }

            // Comprehensive test grid: all 4 quadrants, major/minor axes, inside/outside,
            // exact evolute cusp, and micro-perturbations around the evolute cusp.
            const offsets: [number, number][] = [
                // 4 quadrants inside & outside
                [140, 90],
                [-140, 90],
                [-140, -90],
                [140, -90],
                [720, 410],
                [-680, 450],
                [-640, -520],
                [590, -490],
                // Major and minor axes (both inside and outside evolute)
                [0, 100],
                [0, -100],
                [0, 700],
                [0, -700],
                [100, 0],
                [-100, 0],
                [700, 0],
                [-700, 0],
                // Evolute cusp & immediate neighborhood on the major axis
                ...(c.rx > c.ry
                    ? ([
                          [evoluteCusp, 0],
                          [-evoluteCusp, 0],
                          [evoluteCusp - 1e-6, 0],
                          [evoluteCusp + 1e-6, 0],
                          [evoluteCusp - 1e-4, 1e-5],
                          [evoluteCusp + 1e-4, -1e-5],
                          [evoluteCusp * 0.5, 1e-6],
                      ] as [number, number][])
                    : ([
                          [0, evoluteCusp],
                          [0, -evoluteCusp],
                          [0, evoluteCusp - 1e-6],
                          [0, evoluteCusp + 1e-6],
                          [1e-5, evoluteCusp - 1e-4],
                          [-1e-5, evoluteCusp + 1e-4],
                          [1e-6, evoluteCusp * 0.5],
                      ] as [number, number][])),
            ];

            for (const [dx, dy] of offsets) {
                const p = new Vector2(c.cx + dx, c.cy + dy);
                const actual = closestPointOnEllipse(p, center, c.rx, c.ry);
                const ref = numericalReferenceArcClosestPoint(
                    p.x,
                    p.y,
                    c.cx,
                    c.cy,
                    c.rx,
                    c.ry,
                    0,
                    Math.PI * 2
                );

                // Must lie on the ellipse to machine precision
                const normEq =
                    ((actual.x - c.cx) / c.rx) ** 2 +
                    ((actual.y - c.cy) / c.ry) ** 2;
                assertClose(normEq, 1, 1e-10, `${c.name} on-ellipse (${dx},${dy})`);

                // Distance must match high-precision numerical reference
                assertClose(
                    actual.distance,
                    ref.dist,
                    1e-7,
                    `${c.name} dist (${dx},${dy})`
                );
            }
        }
    });

    it("remains numerically stable on very small (1e-6) and very large (1e7) ellipses and rejects invalid inputs", () => {
        for (const scale of [1e-6, 1e7]) {
            const rx = 5.8 * scale;
            const ry = 3.6 * scale;
            const center = new Vector2(2 * scale, -3 * scale);
            const p = new Vector2(center.x + 1.5 * scale, center.y - 4.2 * scale);
            const res = closestPointOnEllipse(p, center, rx, ry);
            const ref = numericalReferenceArcClosestPoint(
                p.x,
                p.y,
                center.x,
                center.y,
                rx,
                ry,
                0,
                Math.PI * 2
            );

            assert.ok(Number.isFinite(res.x) && Number.isFinite(res.y));
            assertClose(
                ((res.x - center.x) / rx) ** 2 + ((res.y - center.y) / ry) ** 2,
                1,
                1e-9
            );
            assertClose(res.distance, ref.dist, 1e-6 * scale);

            const n = computeEllipseInwardNormal(
                res.x,
                res.y,
                center.x,
                center.y,
                rx,
                ry
            );
            assert.ok(n !== null);
            assertClose(n.length(), 1, 1e-11);
        }

        const out: EllipseClosestPointMutableResult = {
            x: 0,
            y: 0,
            distance: 0,
            distanceSq: 0,
            angle: 0,
        };
        assert.equal(closestPointOnEllipseInto(NaN, 0, 0, 0, 10, 5, out), false);
        assert.equal(closestPointOnEllipseInto(0, Infinity, 0, 0, 10, 5, out), false);
        assert.equal(closestPointOnEllipseInto(0, 0, 0, 0, 0, 5, out), false);
        assert.equal(closestPointOnEllipseInto(0, 0, 0, 0, 10, -1, out), false);
        assert.throws(() =>
            closestPointOnEllipse(new Vector2(NaN, 0), new Vector2(0, 0), 10, 5)
        );
    });
});

describe("Stage 5B — EllipticalArc Restricted Minimization & Contact Normals", () => {
    const CX = 700;
    const CY = 440;
    const RX = 580;
    const RY = 360;
    const GOAL_HALF_Y = 60;
    const ALPHA = Math.asin(GOAL_HALF_Y / RY);

    // Lower arc (y > CY in Y-down world space) and upper arc (y < CY)
    const lowerArc = new EllipticalArc(
        new Vector2(CX, CY),
        RX,
        RY,
        ALPHA,
        Math.PI - ALPHA
    );
    const upperArc = new EllipticalArc(
        new Vector2(CX, CY),
        RX,
        RY,
        Math.PI + ALPHA,
        Math.PI * 2 - ALPHA
    );

    it("computes exact restricted-arc minima even when the full-ellipse closest point lies OUTSIDE the arc", () => {
        // 1. Inside evolute, slightly ABOVE major axis: full-ellipse global min is on
        //    the UPPER arc, yet the LOWER arc has a strict INTERIOR local minimum much
        //    closer (~361 u) than either endpoint (~477 u / ~675 u).
        const pEvolute = new Vector2(CX + 100, CY - 10);
        const lowerClosest = lowerArc.closestPoint(pEvolute);
        const lowerRef = numericalReferenceArcClosestPoint(
            pEvolute.x,
            pEvolute.y,
            CX,
            CY,
            RX,
            RY,
            ALPHA,
            Math.PI - ALPHA
        );
        // Verify analytical optimality (P - E) orthogonal to ellipse tangent (-rx*sin, ry*cos)
        const thLower = Math.atan2(
            (lowerClosest.y - CY) / RY,
            (lowerClosest.x - CX) / RX
        );
        const tangentDot =
            (pEvolute.x - lowerClosest.x) * (-RX * Math.sin(thLower)) +
            (pEvolute.y - lowerClosest.y) * (RY * Math.cos(thLower));
        assertClose(tangentDot, 0, 1e-7, "evolute restricted optimality");
        // Golden-section on D(theta) has O(sqrt(eps)) ~ 1e-5 coordinate floor;
        // verify coordinate agreement within 1e-4 and distance <= reference.
        assertClose(lowerClosest.x, lowerRef.x, 1e-4, "evolute restricted x");
        assertClose(lowerClosest.y, lowerRef.y, 1e-4, "evolute restricted y");
        assertClose(
            lowerClosest.sub(pEvolute).length(),
            lowerRef.dist,
            1e-9,
            "evolute restricted dist"
        );
        assert.ok(
            lowerClosest.sub(pEvolute).length() <
                Math.min(
                    lowerArc.startPoint.sub(pEvolute).length(),
                    lowerArc.endPoint.sub(pEvolute).length()
                ) -
                    50,
            "must find the true interior local minimum rather than snapping to an endpoint"
        );

        // 2. Minor-axis point slightly above center queried against LOWER arc:
        //    global min is (CX, CY - 360) outside arc; true lower-arc min is (CX, CY + 360) (dist 370 vs endpoints ~576).
        const pMinorAxis = new Vector2(CX, CY - 10);
        const minorClosest = lowerArc.closestPoint(pMinorAxis);
        assertClose(minorClosest.x, CX, 1e-9);
        assertClose(minorClosest.y, CY + RY, 1e-9);

        // 3. Major-axis point inside evolute queried against lower & upper arcs:
        //    each arc finds its own symmetric interior minimum.
        const pMajorAxis = new Vector2(CX + 180, CY);
        const lowerMaj = lowerArc.closestPoint(pMajorAxis);
        const upperMaj = upperArc.closestPoint(pMajorAxis);
        assertClose(lowerMaj.x, upperMaj.x, 1e-9);
        assertClose(lowerMaj.y - CY, -(upperMaj.y - CY), 1e-9);
        assert.ok(lowerMaj.y > CY + 100 && upperMaj.y < CY - 100);

        // 4. Tall ellipse restricted right arc queried from slightly left of minor axis (inside evolute):
        const tallRightArc = new EllipticalArc(
            new Vector2(0, 0),
            240,
            500,
            -Math.PI / 2 + 0.2,
            Math.PI / 2 - 0.2
        );
        const pTall = new Vector2(-10, 90);
        const tallClosest = tallRightArc.closestPoint(pTall);
        const tallRef = numericalReferenceArcClosestPoint(
            pTall.x,
            pTall.y,
            0,
            0,
            240,
            500,
            -Math.PI / 2 + 0.2,
            Math.PI / 2 - 0.2
        );
        // Also verify tall ellipse restricted minimum matches optimality and numerical reference
        assertClose(tallClosest.x, tallRef.x, 1e-4, "tall restricted x");
        assertClose(tallClosest.y, tallRef.y, 1e-4, "tall restricted y");
        assertClose(
            tallClosest.sub(pTall).length(),
            tallRef.dist,
            1e-9,
            "tall restricted dist"
        );

        // 5. Dense cross-check across 80+ points against high-precision numerical reference
        const testArcs = [
            lowerArc,
            upperArc,
            tallRightArc,
            new EllipticalArc(new Vector2(0, 0), 300, 180, 0.3, 1.4),
            new EllipticalArc(new Vector2(50, -30), 200, 200, -1.0, 1.2), // open circular arc
        ];
        for (const arc of testArcs) {
            const sampleOffsets: [number, number][] = [
                [0, 0],
                [arc.radiusX * 0.25, -arc.radiusY * 0.05],
                [-arc.radiusX * 0.25, arc.radiusY * 0.05],
                [arc.radiusX * 1.15, 0],
                [-arc.radiusX * 1.15, 0],
                [0, arc.radiusY * 1.15],
                [0, -arc.radiusY * 1.15],
                [arc.radiusX * 0.98, arc.radiusY * 0.12],
                [-arc.radiusX * 0.98, -arc.radiusY * 0.12],
                [arc.radiusX * 0.6, arc.radiusY * 0.6],
                [-arc.radiusX * 0.6, -arc.radiusY * 0.6],
            ];
            for (const [ox, oy] of sampleOffsets) {
                const q = new Vector2(arc.center.x + ox, arc.center.y + oy);
                const actual = arc.closestPoint(q);
                const ref = numericalReferenceArcClosestPoint(
                    q.x,
                    q.y,
                    arc.center.x,
                    arc.center.y,
                    arc.radiusX,
                    arc.radiusY,
                    arc.startAngle,
                    arc.endAngle
                );
                assertClose(
                    actual.sub(q).length(),
                    ref.dist,
                    1e-6,
                    `restricted arc dist (${ox.toFixed(1)},${oy.toFixed(1)})`
                );
            }
        }
    });

    it("computes exact analytical inward normals for interior contacts, exact-boundary contacts, and crossed walls", () => {
        const radius = Ball.BALL_RADIUS;
        const interiorAngles = [
            ALPHA + 0.25,
            Math.PI * 0.5,
            Math.PI - ALPHA - 0.3,
        ];

        for (const theta of interiorAngles) {
            const wallPt = lowerArc.pointAtAngle(theta);
            const expectedNormal = computeEllipseInwardNormal(
                wallPt.x,
                wallPt.y,
                CX,
                CY,
                RX,
                RY
            )!;
            assert.ok(expectedNormal !== null);

            // 1. Inside contact (distance = 4 from wall -> penetration = 6)
            const insidePos = wallPt.add(expectedNormal.scale(4));
            const cIn = lowerArc.computeContact(insidePos, radius);
            assert.ok(cIn !== null);
            assertClose(cIn.closestPoint.x, wallPt.x, 1e-6);
            assertClose(cIn.closestPoint.y, wallPt.y, 1e-6);
            assertClose(cIn.normal.x, expectedNormal.x, 1e-9);
            assertClose(cIn.normal.y, expectedNormal.y, 1e-9);
            assertClose(cIn.normal.length(), 1, 1e-12);
            assertClose(cIn.penetration, radius - 4, 1e-6);

            // 2. Exact boundary contact (dist === 0 -> penetration = radius)
            const cExact = lowerArc.computeContact(wallPt, radius);
            assert.ok(cExact !== null);
            assertClose(cExact.normal.x, expectedNormal.x, 1e-9);
            assertClose(cExact.normal.y, expectedNormal.y, 1e-9);
            assertClose(cExact.penetration, radius, 1e-9);

            // 3. Crossed boundary contact (center 3 units outside wall -> flipped inward, penetration = radius + 3)
            const crossedPos = wallPt.sub(expectedNormal.scale(3));
            const cCrossed = lowerArc.computeContact(crossedPos, radius);
            assert.ok(cCrossed !== null);
            assertClose(cCrossed.normal.x, expectedNormal.x, 1e-9);
            assertClose(cCrossed.normal.y, expectedNormal.y, 1e-9);
            assertClose(cCrossed.penetration, radius + 3, 1e-6);
        }
    });

    it("preserves strictly radial normals at open arc endpoints so future goalposts never pull the ball out of goal openings", () => {
        const radius = Ball.BALL_RADIUS;
        // Right top goalpost = upperArc.endPoint = (CX + 571.888, CY - 60)
        const post = upperArc.endPoint;
        // Ball slightly PAST goalLineX entering the goal mouth, grazing the goalpost
        const ballPos = new Vector2(post.x + 3, post.y + 7);
        const contact = upperArc.computeContact(ballPos, radius);
        assert.ok(contact !== null);

        assertClose(contact.closestPoint.x, post.x, 1e-9);
        assertClose(contact.closestPoint.y, post.y, 1e-9);

        const expectedRadial = ballPos.sub(post).normalize();
        assertClose(contact.normal.x, expectedRadial.x, 1e-9);
        assertClose(contact.normal.y, expectedRadial.y, 1e-9);
        // Critical: normal.x > 0 (deflects INTO the goal mouth, NOT pulled backward out!)
        assert.ok(contact.normal.x > 0);
        assert.ok(contact.normal.y > 0);
        assertClose(contact.penetration, radius - Math.hypot(3, 7), 1e-9);

        // Also test startPoint endpoint radial deflection on lowerArc (right bottom post)
        const lowerPost = lowerArc.startPoint;
        const lowerBallPos = new Vector2(lowerPost.x + 2.5, lowerPost.y - 6.5);
        const lowerContact = lowerArc.computeContact(lowerBallPos, radius);
        assert.ok(lowerContact !== null);
        const expectedLowerRadial = lowerBallPos.sub(lowerPost).normalize();
        assertClose(lowerContact.normal.x, expectedLowerRadial.x, 1e-9);
        assertClose(lowerContact.normal.y, expectedLowerRadial.y, 1e-9);
        assert.ok(lowerContact.normal.x > 0);
        assert.ok(lowerContact.normal.y < 0);
    });

    it("rejects invalid constructor arguments and handles non-finite contact queries safely", () => {
        const origin = new Vector2(0, 0);
        assert.throws(() => new EllipticalArc(new Vector2(NaN, 0), 100, 50, 0, 1));
        assert.throws(() => new EllipticalArc(origin, 0, 50, 0, 1));
        assert.throws(() => new EllipticalArc(origin, 100, -10, 0, 1));
        assert.throws(() => new EllipticalArc(origin, Infinity, 50, 0, 1));
        assert.throws(() => new EllipticalArc(origin, 100, 50, 1, 1)); // zero sweep
        assert.throws(() => new EllipticalArc(origin, 100, 50, 2, 1)); // reversed
        assert.throws(() => new EllipticalArc(origin, 100, 50, 0, Math.PI * 2 + 0.1)); // > 2*PI
        assert.throws(() => new EllipticalArc(origin, 100, 50, NaN, 1));

        // Non-finite positions and invalid radii return null cleanly
        assert.equal(lowerArc.computeContact(new Vector2(NaN, CY), 10), null);
        assert.equal(lowerArc.computeContact(new Vector2(CX, Infinity), 10), null);
        assert.equal(lowerArc.computeContact(lowerArc.startPoint, 0), null);
        assert.equal(lowerArc.computeContact(lowerArc.startPoint, -5), null);
        assert.equal(lowerArc.computeContact(lowerArc.startPoint, NaN), null);
    });

    it("has zero false-negative broad-phase rejections along the entire inward offset curve including near poles", () => {
        // Test full closed ellipse at player radius (15) where naive `(rx - r, ry - r)`
        // protrudes outside the true inward offset curve near the poles and would fail!
        const fullEllipse = new EllipticalArc(
            new Vector2(CX, CY),
            RX,
            RY,
            0,
            Math.PI * 2
        );
        const radius = Player.PLAYER_RADIUS;
        const eps = 1e-4;

        for (let i = 0; i < 1000; i++) {
            const theta = (i / 1000) * Math.PI * 2;
            const wallPt = fullEllipse.pointAtAngle(theta);
            const inward = computeEllipseInwardNormal(
                wallPt.x,
                wallPt.y,
                CX,
                CY,
                RX,
                RY
            )!;
            // Point at distance `radius - eps` strictly inside the ellipse -> MUST contact!
            const probe = wallPt.add(inward.scale(radius - eps));
            const contact = fullEllipse.computeContact(probe, radius);
            assert.ok(
                contact !== null,
                `Broad-phase false negative at theta=${theta.toFixed(4)}`
            );
            assertClose(contact.penetration, eps, 1e-3);
        }

        // Explicitly confirm a diagonal point (theta = PI/4) where naive shrunk-ellipse
        // rejection `(dx/(rx-r))^2 + (dy/(ry-r))^2 < 1` WOULD falsely reject a real contact,
        // while our proven Cauchy-Schwarz broad phase STILL detects it!
        const diagTheta = Math.PI / 4;
        const diagWall = fullEllipse.pointAtAngle(diagTheta);
        const diagInward = computeEllipseInwardNormal(
            diagWall.x,
            diagWall.y,
            CX,
            CY,
            RX,
            RY
        )!;
        const trickyProbe = diagWall.add(diagInward.scale(radius - 0.3));
        const naiveVal =
            ((trickyProbe.x - CX) / (RX - radius)) ** 2 +
            ((trickyProbe.y - CY) / (RY - radius)) ** 2;
        assert.ok(
            naiveVal < 1,
            `Expected diagonal probe to sit inside naive shrunk ellipse (got ${naiveVal})`
        );
        const trickyContact = fullEllipse.computeContact(trickyProbe, radius);
        assert.ok(
            trickyContact !== null,
            "Conservative Cauchy-Schwarz broad phase must NOT falsely reject diagonal contact"
        );
        assertClose(trickyContact.penetration, 0.3, 1e-6);
    });
});

describe("Stage 5B — CollisionSystem Integration with EllipticalArc", () => {
    const CX = 700;
    const CY = 440;
    const RX = 580;
    const RY = 360;
    const GOAL_HALF_Y = 60;
    const ALPHA = Math.asin(GOAL_HALF_Y / RY);

    function createTwoArcBoundary(): Boundary {
        const boundary = new Boundary();
        boundary.addShape(
            new EllipticalArc(new Vector2(CX, CY), RX, RY, ALPHA, Math.PI - ALPHA)
        );
        boundary.addShape(
            new EllipticalArc(
                new Vector2(CX, CY),
                RX,
                RY,
                Math.PI + ALPHA,
                Math.PI * 2 - ALPHA
            )
        );
        return boundary;
    }

    it("reflects a ball off the curved arc interior using exact ellipse normals via unmodified CollisionSystem", () => {
        const boundary = createTwoArcBoundary();
        const ball = new Ball();
        const theta = Math.PI * 0.35;
        const wallPt = new Vector2(
            CX + RX * Math.cos(theta),
            CY + RY * Math.sin(theta)
        );
        const inward = computeEllipseInwardNormal(
            wallPt.x,
            wallPt.y,
            CX,
            CY,
            RX,
            RY
        )!;

        // Place ball overlapping curved wall by 4 units, moving outward along -inward
        ball.physicsPosition = wallPt.add(inward.scale(ball.radius - 4));
        ball.velocity = inward.scale(-200);

        const restitution = 0.55;
        CollisionSystem.resolveBallBoundaryCollision(ball, boundary, restitution);

        // Ball de-penetrated cleanly to exact radius from wall
        assertClose(ball.physicsPosition.sub(wallPt).length(), ball.radius, 1e-6);
        // Velocity reflected inward with exact restitution
        assertClose(ball.velocity.dot(inward), 200 * restitution, 1e-6);
        assert.ok(Number.isFinite(ball.physicsPosition.x) && Number.isFinite(ball.velocity.x));
    });

    it("prevents high-speed ball tunneling through curved arcs and allows clean passage through open goal mouths", () => {
        const boundary = createTwoArcBoundary();

        // 1. Max-speed ball (660 u/s) fired directly at the curved upper-right wall
        const ball = new Ball();
        const theta = Math.PI * 2 - 0.55;
        const wallPt = new Vector2(
            CX + RX * Math.cos(theta),
            CY + RY * Math.sin(theta)
        );
        const inward = computeEllipseInwardNormal(
            wallPt.x,
            wallPt.y,
            CX,
            CY,
            RX,
            RY
        )!;
        ball.physicsPosition = wallPt.add(inward.scale(30));
        ball.velocity = inward.scale(-Ball.MAX_SPEED);

        for (let step = 0; step < 10; step++) {
            CollisionSystem.advanceBallWithBoundaries(ball, boundary, 1 / 60, 0.55);
            const normEq =
                ((ball.physicsPosition.x - CX) / RX) ** 2 +
                ((ball.physicsPosition.y - CY) / RY) ** 2;
            assert.ok(
                normEq < 1,
                `Ball tunneled outside ellipse at step ${step}: normEq=${normEq}`
            );
        }

        // 2. Ball fired straight through the open right goal mouth passes freely
        const goalBall = new Ball();
        goalBall.physicsPosition = new Vector2(CX + RX - 40, CY);
        goalBall.velocity = new Vector2(400, 0);
        for (let step = 0; step < 15; step++) {
            CollisionSystem.advanceBallWithBoundaries(goalBall, boundary, 1 / 60, 0.55);
        }
        assert.ok(
            goalBall.physicsPosition.x > CX + RX + 20,
            "Ball should pass cleanly through the open arc goal mouth"
        );
        assertClose(goalBall.physicsPosition.y, CY, 1e-6);

        // 3. Ball grazing the upper-right arc endpoint deflects radially INTO the opening (vx remains > 0)
        const grazeBall = new Ball();
        const post = new Vector2(
            CX + RX * Math.cos(Math.PI * 2 - ALPHA),
            CY + RY * Math.sin(Math.PI * 2 - ALPHA)
        );
        grazeBall.physicsPosition = new Vector2(post.x + 2, post.y + 8);
        grazeBall.velocity = new Vector2(260, -40);
        CollisionSystem.resolveBallBoundaryCollision(grazeBall, boundary, 0.55);
        assert.ok(
            grazeBall.velocity.x > 0,
            "Goalpost endpoint graze must not yank the ball back out of the goal opening"
        );

        // 4. Player collision with EllipticalArc resolves cleanly without NaN
        const player = new Player();
        player.physicsPosition = new Vector2(CX, CY + RY - 5);
        player.velocity = new Vector2(0, 180);
        CollisionSystem.resolveBodyBoundaryCollision(player, boundary, 0.25);
        assertClose(player.physicsPosition.y, CY + RY - player.radius, 1e-6);
        assert.ok(player.velocity.y <= 0);
    });
});

function assertPointOnEllipse(
    x: number,
    y: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    tol = 1e-10,
    label = ""
): void {
    assert.ok(
        Number.isFinite(x) && Number.isFinite(y),
        `${label} non-finite point (${x}, ${y})`
    );
    const normEq = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
    assertClose(normEq, 1, tol, `${label} on-ellipse`);
}

function assertPointOnPermittedArc(
    pt: Vector2,
    arc: EllipticalArc,
    tol = 1e-9,
    label = ""
): void {
    assertPointOnEllipse(
        pt.x,
        pt.y,
        arc.center.x,
        arc.center.y,
        arc.radiusX,
        arc.radiusY,
        tol,
        label
    );
    if (arc.isClosed) {
        return;
    }
    const maxAxis = Math.max(arc.radiusX, arc.radiusY);
    const eps = maxAxis * 1e-9;
    const atStart = pt.sub(arc.startPoint).length() <= eps;
    const atEnd = pt.sub(arc.endPoint).length() <= eps;
    if (atStart || atEnd) {
        return;
    }
    const theta = Math.atan2(
        (pt.y - arc.center.y) / arc.radiusY,
        (pt.x - arc.center.x) / arc.radiusX
    );
    const delta = normalizeAngleDelta(theta, arc.startAngle);
    assert.ok(
        delta >= -1e-9 && delta <= arc.sweep + 1e-9,
        `${label} angle delta ${delta} outside permitted arc sweep [0, ${arc.sweep}]`
    );
}

describe("Stage 5B — Adversarial Mathematical & Numerical Audit Regressions", () => {
    const CX = 700;
    const CY = 440;
    const RX = 580;
    const RY = 360;
    const ALPHA = Math.asin(60 / RY);
    const lowerArc = new EllipticalArc(
        new Vector2(CX, CY),
        RX,
        RY,
        ALPHA,
        Math.PI - ALPHA
    );

    it("solves small-y sweeps near the major axis on 580x360 with full precision (no premature termination)", () => {
        // Test sub-picometer offsets down to 1e-15 at origin (where 0 ± 1e-15 is
        // distinct in IEEE-754) and 1e-12..1e-6 at non-zero center (700, 440).
        const configs: Array<{ cx: number; cy: number; tinyYs: number[] }> = [
            {
                cx: 0,
                cy: 0,
                tinyYs: [1e-15, 1e-12, 1e-10, 1e-8, 1e-6, -1e-15, -1e-12, -1e-10, -1e-8, -1e-6],
            },
            {
                cx: CX,
                cy: CY,
                tinyYs: [1e-12, 1e-10, 1e-8, 1e-6, -1e-12, -1e-10, -1e-8, -1e-6],
            },
        ];
        const testXs = [100, -100, 250, 356, 357, 500];

        for (const { cx, cy, tinyYs } of configs) {
            for (const dx of testXs) {
                for (const dy of tinyYs) {
                    const p = new Vector2(cx + dx, cy + dy);
                    const res = closestPointOnEllipse(p, new Vector2(cx, cy), RX, RY);

                    assertPointOnEllipse(res.x, res.y, cx, cy, RX, RY, 1e-10, `small-y (${dx},${dy})`);

                    // Same-quadrant sign preservation for global closest point
                    assert.ok(
                        dx > 0 ? res.x >= cx : res.x <= cx,
                        `wrong x quadrant for (${dx}, ${dy})`
                    );
                    assert.ok(
                        dy > 0 ? res.y >= cy : res.y <= cy,
                        `wrong y quadrant for (${dx}, ${dy}): got y=${res.y} vs cy=${cy}`
                    );

                    // First-order optimality: (P - E) orthogonal to ellipse tangent (-rx*sin, ry*cos)
                    const tangentDot =
                        (p.x - res.x) * (-RX * Math.sin(res.angle)) +
                        (p.y - res.y) * (RY * Math.cos(res.angle));
                    assertClose(tangentDot, 0, 1e-6, `optimality (${dx},${dy})`);
                }
            }
        }
    });

    it("resolves restricted lower-arc queries for tiny negative y (inside evolute, global min outside arc)", () => {
        for (const dy of [-1e-15, -1e-12, -1e-10, -1e-8, -1e-5, -10]) {
            const p = new Vector2(CX + 100, CY + dy);
            const pt = lowerArc.closestPoint(p);

            assertPointOnPermittedArc(pt, lowerArc, 1e-10, `lowerArc small -y (${dy})`);
            // Must land on the true lower-arc interior minimum near (CX + 162.67, CY + 345.45)
            assert.ok(
                pt.y > CY + 300,
                `expected lower-arc interior minimum near CY+345 for dy=${dy}, got y=${pt.y}`
            );
            const ref = numericalReferenceArcClosestPoint(
                p.x,
                p.y,
                CX,
                CY,
                RX,
                RY,
                ALPHA,
                Math.PI - ALPHA
            );
            assertClose(pt.sub(p).length(), ref.dist, 1e-8, `lowerArc dist (${dy})`);
        }
    });

    it("handles extremely eccentric wide and tall ellipses without misclassifying genuinely off-axis points", () => {
        const cases: Array<{
            name: string;
            rx: number;
            ry: number;
            px: number;
            py: number;
        }> = [
            { name: "wide 1000x1e-6", rx: 1000, ry: 1e-6, px: 500, py: 1e-6 },
            { name: "wide 1000x1e-10", rx: 1000, ry: 1e-10, px: 500, py: 1e-10 },
            { name: "wide 1000x1e-13 off-axis 5*ry", rx: 1000, ry: 1e-13, px: 500, py: 5e-13 },
            { name: "wide 1000x1e-10 near pole", rx: 1000, ry: 1e-10, px: 999.9, py: 2e-10 },
            { name: "tall 1e-6x1000", rx: 1e-6, ry: 1000, px: 1e-6, py: 500 },
            { name: "tall 1e-10x1000", rx: 1e-10, ry: 1000, px: 1e-10, py: 500 },
            { name: "tall 1e-13x1000 off-axis 5*rx", rx: 1e-13, ry: 1000, px: 5e-13, py: 500 },
        ];

        for (const c of cases) {
            const center = new Vector2(0, 0);
            const p = new Vector2(c.px, c.py);
            const res = closestPointOnEllipse(p, center, c.rx, c.ry);

            assertPointOnEllipse(res.x, res.y, 0, 0, c.rx, c.ry, 1e-9, c.name);
            assert.ok(Number.isFinite(res.distance) && res.distance >= 0, c.name);
            // Distance must be strictly smaller than querying the wrong minor-axis sign
            const flippedSign = new Vector2(
                c.rx > c.ry ? res.x : -res.x,
                c.rx > c.ry ? -res.y : res.y
            );
            assert.ok(
                res.distance <= p.sub(flippedSign).length() + 1e-15,
                `${c.name} returned wrong-side sign`
            );
        }
    });

    it("preserves accuracy on nearly circular ellipses (rx ≈ ry)", () => {
        for (const delta of [1e-12, 1e-14]) {
            const rx = 580;
            const ry = 580 - delta;
            const center = new Vector2(10, -20);
            const p = new Vector2(center.x + 120, center.y - 85);
            const res = closestPointOnEllipse(p, center, rx, ry);

            assertPointOnEllipse(res.x, res.y, center.x, center.y, rx, ry, 1e-11, `near-circle ${delta}`);
            const ref = numericalReferenceArcClosestPoint(
                p.x,
                p.y,
                center.x,
                center.y,
                rx,
                ry,
                0,
                Math.PI * 2
            );
            assertClose(res.distance, ref.dist, 1e-8, `near-circle dist ${delta}`);
        }
    });

    it("handles points immediately inside and outside the evolute astroid away from the cusp", () => {
        // Evolute parametric curve for (RX, RY):
        // x_ev(t) = ((RX^2 - RY^2) / RX) * cos^3(t)
        // y_ev(t) = -((RX^2 - RY^2) / RY) * sin^3(t)
        const dSq = RX * RX - RY * RY;
        const xc = dSq / RX;
        const yc = dSq / RY;

        for (const t of [0.35, 0.75, 1.15]) {
            const ex = xc * Math.cos(t) ** 3;
            const ey = -yc * Math.sin(t) ** 3; // upper half so lowerArc tests the 2nd local minimum transition!
            for (const scale of [1 - 1e-6, 1 - 1e-9, 1, 1 + 1e-9, 1 + 1e-6]) {
                const p = new Vector2(CX + ex * scale, CY + ey * scale);

                const full = closestPointOnEllipse(p, new Vector2(CX, CY), RX, RY);
                assertPointOnEllipse(full.x, full.y, CX, CY, RX, RY, 1e-10, `evolute full t=${t} s=${scale}`);

                const arcPt = lowerArc.closestPoint(p);
                assertPointOnPermittedArc(arcPt, lowerArc, 1e-10, `evolute arc t=${t} s=${scale}`);

                const ref = numericalReferenceArcClosestPoint(
                    p.x,
                    p.y,
                    CX,
                    CY,
                    RX,
                    RY,
                    ALPHA,
                    Math.PI - ALPHA
                );
                assertClose(
                    arcPt.sub(p).length(),
                    ref.dist,
                    1e-7,
                    `evolute arc dist t=${t} s=${scale}`
                );
            }
        }
    });

    it("handles very large finite coordinates (~1e160) without Infinity distance overflow", () => {
        const huge = new Vector2(1e160, 1e160);
        const center = new Vector2(0, 0);
        const full = closestPointOnEllipse(huge, center, RX, RY);

        assertPointOnEllipse(full.x, full.y, 0, 0, RX, RY, 1e-10, "huge full");
        assert.ok(Number.isFinite(full.distance), `expected finite distance, got ${full.distance}`);
        assertClose(full.distance / Math.hypot(1e160, 1e160), 1, 1e-12);

        // Restricted open arc in Q1 vs Q3: huge Q1 query must pick Q1 interior, NOT startPoint by Infinity tie!
        const rightHalf = new EllipticalArc(center, RX, RY, -Math.PI / 2, Math.PI / 2);
        const arcPt = rightHalf.closestPoint(huge);
        assertPointOnPermittedArc(arcPt, rightHalf, 1e-10, "huge arc");
        assert.ok(arcPt.x > 0 && arcPt.y > 0, `expected Q1 point, got (${arcPt.x}, ${arcPt.y})`);
        // Verify it matches the full-ellipse Q1 closest point rather than snapping to startPoint (0, -RY)
        assertClose(arcPt.x, full.x, 1e-6);
        assertClose(arcPt.y, full.y, 1e-6);
    });

    it("handles closed-ellipse seam contacts (theta = 0 / 2*PI), outward normals, and wrapped open arcs", () => {
        // 1. Closed full ellipse seam at theta = 0 (right pole)
        const closed = new EllipticalArc(new Vector2(CX, CY), RX, RY, 0, Math.PI * 2);
        assert.equal(closed.isClosed, true);
        assert.equal(closed.startPoint.x, closed.endPoint.x);
        assert.equal(closed.startPoint.y, closed.endPoint.y);

        // Body center 3 units OUTSIDE the right pole seam -> must still flip INWARD (interior, not radial!)
        const seamCrossed = closed.computeContact(new Vector2(CX + RX + 3, CY), 10);
        assert.ok(seamCrossed !== null);
        assertClose(seamCrossed.normal.x, -1, 1e-12);
        assertClose(seamCrossed.normal.y, 0, 1e-12);
        assertClose(seamCrossed.penetration, 13, 1e-9);

        // 2. Outward normals (`normalDirection = "outward"`)
        const outwardArc = new EllipticalArc(
            new Vector2(CX, CY),
            RX,
            RY,
            0,
            Math.PI * 2,
            "outward"
        );
        const pole = new Vector2(CX + RX, CY);
        const cExactOut = outwardArc.computeContact(pole, 10);
        assert.ok(cExactOut !== null);
        assertClose(cExactOut.normal.x, 1, 1e-12);
        assertClose(cExactOut.normal.y, 0, 1e-12);
        assertClose(cExactOut.penetration, 10, 1e-9);

        // Body 3 units INSIDE an outward-facing wall -> crossed relative to outward normal -> pushed OUTWARD with penetration 13
        const cCrossedOut = outwardArc.computeContact(new Vector2(CX + RX - 3, CY), 10);
        assert.ok(cCrossedOut !== null);
        assertClose(cCrossedOut.normal.x, 1, 1e-12);
        assertClose(cCrossedOut.normal.y, 0, 1e-12);
        assertClose(cCrossedOut.penetration, 13, 1e-9);

        // 3. Wrapped open arc crossing theta = 0 (`startAngle = 1.5*PI`, `endAngle = 2.5*PI`)
        const wrapped = new EllipticalArc(
            new Vector2(CX, CY),
            RX,
            RY,
            1.5 * Math.PI,
            2.5 * Math.PI
        );
        assert.equal(wrapped.isClosed, false);
        assertClose(wrapped.maxX, CX + RX, 1e-9);
        assertClose(wrapped.minX, CX, 1e-9);
        assertClose(wrapped.minY, CY - RY, 1e-9);
        assertClose(wrapped.maxY, CY + RY, 1e-9);

        // Interior contact across theta = 0 seam
        const wrappedInterior = wrapped.computeContact(new Vector2(CX + RX + 2, CY), 10);
        assert.ok(wrappedInterior !== null);
        assertClose(wrappedInterior.normal.x, -1, 1e-12);
        assertClose(wrappedInterior.normal.y, 0, 1e-12);
        assertClose(wrappedInterior.penetration, 12, 1e-9);

        // Open endpoint contact at startPoint (CX, CY - RY) stays radial
        const epPos = new Vector2(CX - 3, CY - RY - 4);
        const wrappedEp = wrapped.computeContact(epPos, 10);
        assert.ok(wrappedEp !== null);
        const expectedRad = epPos.sub(wrapped.startPoint).normalize();
        assertClose(wrappedEp.normal.x, expectedRad.x, 1e-9);
        assertClose(wrappedEp.normal.y, expectedRad.y, 1e-9);
        assertClose(wrappedEp.penetration, 5, 1e-9);
    });

    it("never rejects exact minor-axis tangencies due to broad-phase floating-point rounding", () => {
        const closed = new EllipticalArc(new Vector2(CX, CY), RX, RY, 0, Math.PI * 2);
        // Binary-exact radii test exact `eps === 0` tangency (no input-construction ULP drift);
        // non-binary radius `123.456` tests sub-nanometer positive penetrations `1e-12` and `1e-9`.
        const cases: Array<{ radius: number; epsList: number[] }> = [
            { radius: Ball.BALL_RADIUS, epsList: [0, 1e-12, 1e-9] },
            { radius: Player.PLAYER_RADIUS, epsList: [0, 1e-12, 1e-9] },
            { radius: 0.5, epsList: [0, 1e-12, 1e-9] },
            { radius: 123.5, epsList: [0, 1e-12, 1e-9] },
            { radius: 123.456, epsList: [1e-12, 1e-9] },
        ];
        for (const { radius, epsList } of cases) {
            for (const eps of epsList) {
                // Bottom minor-axis vertex (CX, CY + RY)
                const posBottom = new Vector2(CX, CY + RY - radius + eps);
                const cBottom = closed.computeContact(posBottom, radius);
                assert.ok(
                    cBottom !== null,
                    `false negative at bottom minor-axis tangency r=${radius}, eps=${eps}`
                );
                assertClose(cBottom.normal.x, 0, 1e-12);
                assertClose(cBottom.normal.y, -1, 1e-12);
                assertClose(cBottom.penetration, eps, 1e-9);

                // Top minor-axis vertex (CX, CY - RY)
                const posTop = new Vector2(CX, CY - RY + radius - eps);
                const cTop = closed.computeContact(posTop, radius);
                assert.ok(
                    cTop !== null,
                    `false negative at top minor-axis tangency r=${radius}, eps=${eps}`
                );
                assertClose(cTop.normal.x, 0, 1e-12);
                assertClose(cTop.normal.y, 1, 1e-12);
                assertClose(cTop.penetration, eps, 1e-9);
            }
        }
    });
});
