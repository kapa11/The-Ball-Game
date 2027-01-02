import { Vector2 } from "../../math/Vector2.ts";

const TWO_PI = Math.PI * 2;
const SOLVER_TOL = 1e-14;
const MAX_SOLVER_ITERATIONS = 128;
const ARC_ENDPOINT_ANGLE_EPS = 1e-11;
const NORMAL_EPS = 1e-12;

export interface EllipseClosestPointResult {
    readonly x: number;
    readonly y: number;
    readonly distance: number;
    readonly distanceSq: number;
    /** Parametric angle theta where x = cx + rx * cos(theta), y = cy + ry * sin(theta). */
    readonly angle: number;
}

export interface EllipseClosestPointMutableResult {
    x: number;
    y: number;
    distance: number;
    distanceSq: number;
    angle: number;
}

export interface EllipseArcClosestPointMutableResult
    extends EllipseClosestPointMutableResult {
    isInterior: boolean;
}

/**
 * Normalizes `angle - startAngle` into `[0, 2*PI)`.
 */
export function normalizeAngleDelta(angle: number, startAngle: number): number {
    const raw = (angle - startAngle) % TWO_PI;
    return raw < 0 ? raw + TWO_PI : raw;
}

/**
 * Returns true when parametric `angle` lies strictly inside the open angular
 * interval `(startAngle, startAngle + sweep)`.
 */
export function isAngleStrictlyInsideArc(
    angle: number,
    startAngle: number,
    sweep: number
): boolean {
    if (sweep >= TWO_PI - ARC_ENDPOINT_ANGLE_EPS) {
        return true;
    }
    const delta = normalizeAngleDelta(angle, startAngle);
    return (
        delta > ARC_ENDPOINT_ANGLE_EPS &&
        delta < sweep - ARC_ENDPOINT_ANGLE_EPS
    );
}

/**
 * Overflow- and underflow-safe bisection midpoint on positive bracket `(lo, hi)`.
 * Uses geometric midpoint `sqrt(lo) * sqrt(hi)` when the bracket spans more than
 * a factor of 16 so multi-decade brackets (e.g. `1e-14` to `1`) collapse in a
 * handful of iterations rather than exhausting the iteration budget.
 */
function bisectPositiveBracket(lo: number, hi: number): number {
    if (hi > 16 * lo) {
        const geom = Math.sqrt(lo) * Math.sqrt(hi);
        if (Number.isFinite(geom) && geom > lo && geom < hi) {
            return geom;
        }
    }
    const mid = lo + 0.5 * (hi - lo);
    return mid > lo && mid < hi ? mid : 0.5 * (lo + hi);
}

/**
 * Solves `g(s) = (u / (s + d))^2 + (bv / s)^2 - 1 = 0` on `s in [lo, hi]`
 * where `d = (a^2 - b^2) / a^2 >= 0`, `u > 0`, `bv > 0`.
 *
 * `g` is strictly decreasing on `(0, +inf)` with `g(lo) > 0` and `g(hi) <= 0`.
 *
 * Numerical guarantees:
 * - Tight analytical upper bound when `u < d`: since `u / (s + d) < u / d < 1`,
 *   the root satisfies `s* < bv / sqrt(1 - (u/d)^2)`, bracketing tiny roots
 *   within a few percent on iteration 0 regardless of how small `bv` is.
 * - Strictly relative bracket termination (`hi - lo <= SOLVER_TOL * s`) so tiny
 *   positive roots (`s << 1e-12`) are resolved to full relative precision rather
 *   than stopping early on an absolute tolerance.
 * - Overflow-free derivative using already-normalized terms `termA = u/(s+d)`
 *   and `termB = bv/s`.
 * - Safeguarded Newton with geometric/arithmetic bisection fallback.
 */
function solveOuterShiftedRoot(
    u: number,
    bv: number,
    d: number
): number {
    let lo = bv;
    let hi = Math.hypot(u, bv);

    // Exact analytical tightening when inside the major-axis evolute cusp (`u < d`).
    if (d > 0 && u < d) {
        const ratio = u / d;
        const denom = Math.sqrt((1 - ratio) * (1 + ratio));
        if (denom > 0) {
            const tightHi = bv / denom;
            if (Number.isFinite(tightHi) && tightHi > lo && tightHi < hi) {
                hi = tightHi;
            }
        }
    }

    if (hi <= lo) {
        return lo;
    }

    let s = bisectPositiveBracket(lo, hi);
    for (let iter = 0; iter < MAX_SOLVER_ITERATIONS; iter++) {
        const sPlusD = s + d;
        const termA = u / sPlusD;
        const termB = bv / s;
        const g = termA * termA + termB * termB - 1;

        if (Math.abs(g) <= SOLVER_TOL || hi - lo <= SOLVER_TOL * s) {
            return s;
        }

        if (g > 0) {
            lo = s;
        } else {
            hi = s;
        }

        // Overflow-free derivative: dg/ds = -2 * (termA^2 / (s + d) + termB^2 / s).
        const dg = -2 * ((termA * termA) / sPlusD + (termB * termB) / s);
        let next = NaN;
        if (Number.isFinite(dg) && dg < 0) {
            next = s - g / dg;
        }

        if (Number.isFinite(next) && next > lo && next < hi) {
            s = next;
        } else {
            s = bisectPositiveBracket(lo, hi);
        }
    }

    return bisectPositiveBracket(lo, hi);
}

/**
 * Solves `h(w) = (u / (d - w))^2 + (bv / w)^2 - 1 = 0` on `w in [lo, wStar]`
 * where `d = (a^2 - b^2) / a^2 > 0`, `u > 0`, `bv > 0`, and `h(wStar) < 0`.
 *
 * Yields the unique second local minimum on the opposite side of the major axis
 * when the query point lies strictly inside the ellipse evolute.
 * `h` is strictly decreasing on `(0, wStar]` with `h(lo) > 0` and `h(wStar) < 0`.
 * Uses exact lower-bound tightening (`u < d` always holds inside the evolute),
 * relative bracket tolerance (`hi - lo <= SOLVER_TOL * w`), overflow-free
 * derivative evaluation, and safeguarded Newton with geometric bisection.
 */
function solveEvoluteInnerRoot(
    u: number,
    bv: number,
    d: number,
    wStar: number
): number {
    let lo = bv;
    let hi = wStar;

    // Inside the evolute, `u < d` holds and at `wTight = bv / sqrt(1 - (u/d)^2)`:
    // `h(wTight) = (u/(d - wTight))^2 - (u/d)^2 > 0`, so `wTight < w*`.
    if (u < d) {
        const ratio = u / d;
        const denom = Math.sqrt((1 - ratio) * (1 + ratio));
        if (denom > 0) {
            const tightLo = bv / denom;
            if (Number.isFinite(tightLo) && tightLo > lo && tightLo < hi) {
                lo = tightLo;
            }
        }
    }

    if (hi <= lo) {
        return lo;
    }

    let w = bisectPositiveBracket(lo, hi);
    for (let iter = 0; iter < MAX_SOLVER_ITERATIONS; iter++) {
        const dMinusW = d - w;
        const termA = u / dMinusW;
        const termB = bv / w;
        const h = termA * termA + termB * termB - 1;

        if (Math.abs(h) <= SOLVER_TOL || hi - lo <= SOLVER_TOL * w) {
            return w;
        }

        if (h > 0) {
            lo = w;
        } else {
            hi = w;
        }

        // Overflow-free derivative: dh/dw = 2 * (termA^2 / (d - w) - termB^2 / w).
        const dh = 2 * ((termA * termA) / dMinusW - (termB * termB) / w);
        let next = NaN;
        if (Number.isFinite(dh) && dh < 0) {
            next = w - h / dh;
        }

        if (Number.isFinite(next) && next > lo && next < hi) {
            w = next;
        } else {
            w = bisectPositiveBracket(lo, hi);
        }
    }

    return bisectPositiveBracket(lo, hi);
}

/**
 * Computes Euclidean distance safely without overflowing intermediate squares on
 * very large finite coordinates (`|dx|, |dy| > 1e154`).
 */
function safeDistanceFromDelta(
    dx: number,
    dy: number,
    distSq: number
): number {
    return Number.isFinite(distSq) ? Math.sqrt(distSq) : Math.hypot(dx, dy);
}

/**
 * Computes all local-minimum stationary points of Euclidean distance from
 * `(lx, ly)` to the axis-aligned origin-centered ellipse `(x/rx)^2 + (y/ry)^2 = 1`.
 *
 * By quartic stationary-point theory (degree-4 Weierstrass polynomial in
 * `tan(theta/2)`), any non-circular ellipse has at most **2** local minima for
 * any query point:
 * - Always 1 global minimum (`t > -b^2`).
 * - Optionally 1 additional local minimum (`-a^2 < t < -b^2`) when the query
 *   point lies strictly inside the ellipse evolute (or on an axis inside the
 *   evolute).
 *
 * Writes up to 2 points into module-private flat scratch arrays (`outX`, `outY`,
 * `outAngle`) and returns the candidate count (`1` or `2`). Performs zero heap
 * allocations and works in scale-invariant normalized coordinates.
 */
function findEllipseLocalMinima(
    lx: number,
    ly: number,
    rx: number,
    ry: number,
    includeSecondary: boolean,
    outX: Float64Array,
    outY: Float64Array,
    outAngle: Float64Array
): number {
    // Circle special case (rx === ry): closed form, no iteration required.
    if (rx === ry) {
        const len = Math.hypot(lx, ly);
        if (len === 0) {
            outX[0] = rx;
            outY[0] = 0;
            outAngle[0] = 0;
            return 1;
        }
        const cosT = lx / len;
        const sinT = ly / len;
        outX[0] = rx * cosT;
        outY[0] = ry * sinT;
        outAngle[0] = Math.atan2(sinT, cosT);
        return 1;
    }

    // Orient so a > b > 0 by swapping axes when tall (ry > rx).
    const swapped = ry > rx;
    const a = swapped ? ry : rx;
    const b = swapped ? rx : ry;
    const qx = swapped ? ly : lx;
    const qy = swapped ? lx : ly;

    // Scale-invariant normalization by major semi-axis `a`.
    // Compute `d = (a^2 - b^2) / a^2 = ((a - b) / a) * (1 + b / a)` to avoid
    // catastrophic cancellation on nearly circular ellipses (`a ≈ b`).
    const invA = 1 / a;
    const nb = b * invA; // in (0, 1]
    const d = ((a - b) * invA) * (1 + nb);

    // Subnormal near-circle guard (only if `a - b` underflows relative to `a`).
    if (d <= 0) {
        const len = Math.hypot(lx, ly);
        if (len === 0) {
            outX[0] = rx;
            outY[0] = 0;
            outAngle[0] = 0;
            return 1;
        }
        const cosT = lx / len;
        const sinT = ly / len;
        outX[0] = rx * cosT;
        outY[0] = ry * sinT;
        outAngle[0] = Math.atan2(sinT, cosT);
        return 1;
    }

    const nu = Math.abs(qx) * invA;
    const nv = Math.abs(qy) * invA;
    const bv = nb * nv;
    const sx = qx < 0 ? -1 : 1;
    const sy = qy < 0 ? -1 : 1;

    let count = 0;

    // Push candidate from unit-circle parametric coordinates `(cosC, sinC)` in
    // canonical (major, minor) frame so `wx = rx * cos(theta)`, `wy = ry * sin(theta)`
    // never suffer extra `b/a * a` rounding or `0/0` angle division on tiny axes.
    const pushUnitCandidate = (cosC: number, sinC: number): void => {
        if (swapped) {
            outX[count] = rx * sinC;
            outY[count] = ry * cosC;
            outAngle[count] = Math.atan2(cosC, sinC);
        } else {
            outX[count] = rx * cosC;
            outY[count] = ry * sinC;
            outAngle[count] = Math.atan2(sinC, cosC);
        }
        count += 1;
    };

    // Case 1: Exact center `(0, 0)` -> both minor-axis vertices are exact global minima.
    if (nu === 0 && nv === 0) {
        pushUnitCandidate(0, 1);
        pushUnitCandidate(0, -1);
        return count;
    }

    // Case 2: Exact minor axis (`qx === 0`, `qy !== 0`).
    // Closer minor-axis vertex is the global minimum; opposite vertex is also a
    // strict local minimum whenever `nv < d / nb` (strictly inside the evolute).
    if (nu === 0) {
        pushUnitCandidate(0, sy);
        if (includeSecondary && nv < d / nb) {
            pushUnitCandidate(0, -sy);
        }
        return count;
    }

    // Case 3: Exact major axis (`qy === 0`, or subnormal `bv === 0` underflow).
    // Inside the evolute cusp (`nu < d`), two symmetric off-axis global minima exist.
    // Outside or at the cusp (`nu >= d`), the major-axis vertex `(sx, 0)` is the unique minimum.
    if (nv === 0 || bv === 0) {
        if (nu < d) {
            const cosC = sx * (nu / d);
            const sinC = Math.sqrt(Math.max(0, (1 - cosC) * (1 + cosC)));
            pushUnitCandidate(cosC, sinC);
            if (includeSecondary) {
                pushUnitCandidate(cosC, -sinC);
            }
        } else {
            pushUnitCandidate(sx, 0);
        }
        return count;
    }

    // Case 4: General quadrant interior (`nu > 0 && bv > 0`).
    // 4a. Unique global minimum in the same quadrant (`t > -b^2` -> `s = t + b^2 > 0`).
    // Notice `cosC = sx * nu / (s + d)` and `sinC = sy * bv / s` satisfy
    // `cosC^2 + sinC^2 = 1` directly without squaring `nb` (no underflow).
    const s = solveOuterShiftedRoot(nu, bv, d);
    const cos1 = sx * (nu / (s + d));
    const sin1 = sy * (bv / s);
    pushUnitCandidate(cos1, sin1);

    if (!includeSecondary) {
        return count;
    }

    // 4b. Check evolute condition for the possible second local minimum on the
    // opposite side of the major axis (`-a^2 < t < -b^2` -> `w = -(t + b^2) in (0, d)`).
    // Compute `cbrt(x)^2` rather than `cbrt(x^2)` to avoid underflow/overflow.
    const u13 = Math.cbrt(nu);
    const bv13 = Math.cbrt(bv);
    const u23 = u13 * u13;
    const bv23 = bv13 * bv13;
    const sum23 = u23 + bv23;
    const wStar = d * (bv23 / sum23);

    if (wStar > bv && wStar < d) {
        const termAStar = nu / (d - wStar);
        const termBStar = bv / wStar;
        const hAtStar = termAStar * termAStar + termBStar * termBStar - 1;
        if (hAtStar < 0) {
            const w = solveEvoluteInnerRoot(nu, bv, d, wStar);
            const cos2 = sx * (nu / (d - w));
            const sin2 = -sy * (bv / w);
            pushUnitCandidate(cos2, sin2);
        }
    }

    return count;
}

/**
 * Returns true when local candidate `B = (bx, by)` is strictly closer to local
 * query point `L = (lx, ly)` than `A = (ax, ay)`, without overflow or
 * catastrophic cancellation even when `|L| ~ 1e160 >> |A|, |B|`.
 *
 * Uses the exact algebraic identity:
 *   ||L - B||^2 - ||L - A||^2 = (||B||^2 - ||A||^2) - 2 * L . (B - A)
 */
function isLocalCandidateCloser(
    lx: number,
    ly: number,
    bx: number,
    by: number,
    ax: number,
    ay: number
): boolean {
    const dxB = lx - bx;
    const dyB = ly - by;
    const dxA = lx - ax;
    const dyA = ly - ay;
    const dSqB = dxB * dxB + dyB * dyB;
    const dSqA = dxA * dxA + dyA * dyA;

    // Fast path when coordinates are in normal range and not dominated by
    // precision-losing `|L| >> |A|, |B|` subtraction.
    const maxL = Math.max(Math.abs(lx), Math.abs(ly));
    const maxAB = Math.max(
        Math.abs(ax),
        Math.abs(ay),
        Math.abs(bx),
        Math.abs(by)
    );
    if (
        Number.isFinite(dSqA) &&
        Number.isFinite(dSqB) &&
        maxL <= 1e6 * (1 + maxAB)
    ) {
        return dSqB < dSqA;
    }

    // Overflow- and cancellation-free scaled comparison for huge `|L|`.
    const scale = maxL > 0 ? maxL : 1;
    const dotTerm =
        2 * ((lx / scale) * (bx - ax) + (ly / scale) * (by - ay));
    const normDiffTerm =
        ((bx * bx + by * by) - (ax * ax + ay * ay)) / scale;
    return normDiffTerm - dotTerm < 0;
}

// Reusable scratch buffers for scalar hot paths (single-threaded JS execution).
const scratchCandX = new Float64Array(2);
const scratchCandY = new Float64Array(2);
const scratchCandAngle = new Float64Array(2);

/**
 * Computes the exact closest point on the complete axis-aligned ellipse centered
 * at `(cx, cy)` with semi-axes `(rx, ry)` to query point `(px, py)`, writing into
 * `out` without heap allocations. Returns `false` if any input is non-finite or
 * semi-axes are non-positive.
 */
export function closestPointOnEllipseInto(
    px: number,
    py: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    out: EllipseClosestPointMutableResult
): boolean {
    if (
        !Number.isFinite(px) ||
        !Number.isFinite(py) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        rx <= 0 ||
        ry <= 0
    ) {
        return false;
    }

    const lx = px - cx;
    const ly = py - cy;
    // Candidate 0 (`t > -b^2`) is mathematically guaranteed to be the global
    // minimum on the complete ellipse; no secondary local minimum check needed.
    findEllipseLocalMinima(
        lx,
        ly,
        rx,
        ry,
        false,
        scratchCandX,
        scratchCandY,
        scratchCandAngle
    );

    const dx = lx - scratchCandX[0];
    const dy = ly - scratchCandY[0];
    const dSq = dx * dx + dy * dy;

    out.x = cx + scratchCandX[0];
    out.y = cy + scratchCandY[0];
    out.distanceSq = dSq;
    out.distance = safeDistanceFromDelta(dx, dy, dSq);
    out.angle = scratchCandAngle[0];
    return true;
}

/**
 * Computes the exact closest point on the complete axis-aligned ellipse centered
 * at `center` with semi-axes `(rx, ry)` to `point`.
 */
export function closestPointOnEllipse(
    point: Vector2,
    center: Vector2,
    rx: number,
    ry: number
): EllipseClosestPointResult {
    const out: EllipseClosestPointMutableResult = {
        x: NaN,
        y: NaN,
        distance: NaN,
        distanceSq: NaN,
        angle: NaN,
    };
    const ok = closestPointOnEllipseInto(
        point.x,
        point.y,
        center.x,
        center.y,
        rx,
        ry,
        out
    );
    if (!ok) {
        throw new RangeError(
            "closestPointOnEllipse requires finite coordinates and positive semi-axes"
        );
    }
    return out;
}

/**
 * Computes the exact closest point on a restricted axis-aligned elliptical arc
 * spanning parametric angles `[startAngle, startAngle + sweep]` (with precomputed
 * endpoints `(startX, startY)` and `(endX, endY)`), writing into `out` with
 * zero heap allocations.
 *
 * Correctness guarantee:
 * Evaluates ALL local-minimum stationary points of the complete ellipse (at most
 * 2, including the second interior minimum inside the evolute and both
 * axis-symmetric minima) that fall strictly within `(startAngle, startAngle + sweep)`,
 * together with both arc endpoints (for open arcs), and selects the minimum
 * Euclidean distance candidate (using overflow-safe comparison for large
 * finite coordinates).
 */
export function closestPointOnEllipticalArcInto(
    px: number,
    py: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    startAngle: number,
    sweep: number,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    isClosed: boolean,
    out: EllipseArcClosestPointMutableResult
): boolean {
    if (
        !Number.isFinite(px) ||
        !Number.isFinite(py) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        rx <= 0 ||
        ry <= 0
    ) {
        return false;
    }

    const lx = px - cx;
    const ly = py - cy;

    // Special case: circle center query on an open circular arc — every point on
    // the arc is equidistant at distance `rx`; pick the interior arc midpoint so
    // the returned closest point is always on the permitted arc interval.
    if (rx === ry && lx === 0 && ly === 0) {
        const midAngle = startAngle + 0.5 * sweep;
        out.x = cx + rx * Math.cos(midAngle);
        out.y = cy + ry * Math.sin(midAngle);
        out.distance = rx;
        out.distanceSq = rx * rx;
        out.angle = midAngle;
        out.isInterior = true;
        return true;
    }

    // For a closed full ellipse, the global minimum (`cand0`) is always on the
    // curve and strictly optimal.
    if (isClosed) {
        findEllipseLocalMinima(
            lx,
            ly,
            rx,
            ry,
            false,
            scratchCandX,
            scratchCandY,
            scratchCandAngle
        );
        const dx = lx - scratchCandX[0];
        const dy = ly - scratchCandY[0];
        const dSq = dx * dx + dy * dy;
        out.x = cx + scratchCandX[0];
        out.y = cy + scratchCandY[0];
        out.distanceSq = dSq;
        out.distance = safeDistanceFromDelta(dx, dy, dSq);
        out.angle = scratchCandAngle[0];
        out.isInterior = true;
        return true;
    }

    let hasBest = false;
    let bestLocalX = 0;
    let bestLocalY = 0;
    let bestAngle = startAngle;
    let bestIsInterior = false;

    const considerLocalCandidate = (
        candLocalX: number,
        candLocalY: number,
        candAngle: number,
        isInterior: boolean
    ): void => {
        if (
            !hasBest ||
            isLocalCandidateCloser(
                lx,
                ly,
                candLocalX,
                candLocalY,
                bestLocalX,
                bestLocalY
            )
        ) {
            hasBest = true;
            bestLocalX = candLocalX;
            bestLocalY = candLocalY;
            bestAngle = candAngle;
            bestIsInterior = isInterior;
        }
    };

    // 1. Evaluate open arc endpoints first (guarantees radial endpoint behavior
    // when a stationary point coincides with an endpoint within epsilon).
    considerLocalCandidate(startX - cx, startY - cy, startAngle, false);
    considerLocalCandidate(endX - cx, endY - cy, startAngle + sweep, false);

    // 2. Evaluate all stationary local-minimum candidates on the full ellipse
    // whose parametric angle falls strictly inside `(startAngle, startAngle + sweep)`.
    // If candidate 0 (the unique global minimum of the complete ellipse) lies
    // strictly inside the arc, it is mathematically guaranteed to beat candidate 1
    // (the secondary evolute minimum), so we skip candidate 1 in that case.
    const count = findEllipseLocalMinima(
        lx,
        ly,
        rx,
        ry,
        true,
        scratchCandX,
        scratchCandY,
        scratchCandAngle
    );

    const cand0Inside = isAngleStrictlyInsideArc(
        scratchCandAngle[0],
        startAngle,
        sweep
    );
    if (cand0Inside) {
        considerLocalCandidate(
            scratchCandX[0],
            scratchCandY[0],
            scratchCandAngle[0],
            true
        );
    } else if (
        count > 1 &&
        isAngleStrictlyInsideArc(scratchCandAngle[1], startAngle, sweep)
    ) {
        considerLocalCandidate(
            scratchCandX[1],
            scratchCandY[1],
            scratchCandAngle[1],
            true
        );
    }

    const bestX = cx + bestLocalX;
    const bestY = cy + bestLocalY;
    const dx = px - bestX;
    const dy = py - bestY;
    const dSq = dx * dx + dy * dy;

    out.x = bestX;
    out.y = bestY;
    out.distanceSq = dSq;
    out.distance = safeDistanceFromDelta(dx, dy, dSq);
    out.angle = bestAngle;
    out.isInterior = bestIsInterior;
    return true;
}

/**
 * Computes the exact unit inward normal of the axis-aligned ellipse
 * `((x - cx) / rx)^2 + ((y - cy) / ry)^2 = 1` at `(x, y)`.
 *
 * Scales components cleanly to avoid overflow/underflow on extreme axis sizes.
 * Returns `null` if inputs are non-finite or the point lies at the center.
 */
export function computeEllipseInwardNormal(
    x: number,
    y: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number
): Vector2 | null {
    if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        rx <= 0 ||
        ry <= 0
    ) {
        return null;
    }

    // Scale gradient `(-dx / rx^2, -dy / ry^2)` by `max(rx, ry)` to stay dimensionless:
    // `gx = -(dx / rx) * (scale / rx)`, `gy = -(dy / ry) * (scale / ry)`.
    const scale = rx >= ry ? rx : ry;
    const gx = -((x - cx) / rx) * (scale / rx);
    const gy = -((y - cy) / ry) * (scale / ry);
    const len = Math.hypot(gx, gy);
    if (!Number.isFinite(len) || len <= NORMAL_EPS) {
        return null;
    }
    return new Vector2(gx / len, gy / len);
}
