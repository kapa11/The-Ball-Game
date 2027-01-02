/**
 * Pure elliptical perimeter, arc-length parameterization, outward normal,
 * and Fourier approximation utilities shared by `FieldVisualDefinition`,
 * `Crowd`, `stadiumMetrics`, and upcoming Stage 5E/5F renderers.
 *
 * Uses parametric ellipse coordinates:
 *   x(phi) = rx * cos(phi)
 *   y(phi) = ry * sin(phi)
 */

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const QUADRANT_SAMPLES = 256;

export interface EllipticalPerimeterPoint {
    readonly x: number;
    readonly y: number;
    /** Exact unit outward normal at `(x, y)` on the ellipse. */
    readonly nx: number;
    readonly ny: number;
    /** Parametric angle `phi` in `[0, 2*PI)`. */
    readonly angle: number;
    /** Arc-length distance measured counterclockwise from `(rx, 0)`. */
    readonly arcLength: number;
    /** Local curvature `kappa(phi) = rx * ry / (rx^2 sin^2 + ry^2 cos^2)^(3/2)`. */
    readonly curvature: number;
}

/**
 * Evaluates differential arc-length speed `ds/dphi` for ellipse `(rx, ry)`.
 */
function ellipseSpeed(rx: number, ry: number, phi: number): number {
    const s = Math.sin(phi);
    const c = Math.cos(phi);
    return Math.hypot(rx * s, ry * c);
}

/**
 * Builds a cumulative arc-length lookup table over the first quadrant
 * `phi in [0, PI/2]` using composite Simpson integration (`N = 256` intervals,
 * accurate to `< 1e-13` relative error for stadium aspect ratios).
 */
function buildQuadrantArcTable(rx: number, ry: number): Float64Array {
    const table = new Float64Array(QUADRANT_SAMPLES + 1);
    const step = HALF_PI / QUADRANT_SAMPLES;
    let accum = 0;

    for (let i = 0; i < QUADRANT_SAMPLES; i++) {
        const a = i * step;
        const m = a + 0.5 * step;
        const b = (i + 1) * step;
        const seg =
            (step / 6) *
            (ellipseSpeed(rx, ry, a) +
                4 * ellipseSpeed(rx, ry, m) +
                ellipseSpeed(rx, ry, b));
        accum += seg;
        table[i + 1] = accum;
    }

    return table;
}

/**
 * Computes the full perimeter of an axis-aligned ellipse `(rx, ry)` in world units.
 */
export function computeEllipsePerimeter(rx: number, ry: number): number {
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
        return 0;
    }
    if (rx === ry) {
        return TWO_PI * rx;
    }
    const table = buildQuadrantArcTable(rx, ry);
    return 4 * table[QUADRANT_SAMPLES];
}

/**
 * Computes the 2-term Fourier arc-length approximation coefficients `[c2, c4]`
 * such that:
 *   `s(phi) ≈ (P / (2*PI)) * (phi + c2 * sin(2*phi) + c4 * sin(4*phi))`
 *
 * Matches the exact cumulative arc length to `< 0.15%` for stadium aspect ratios
 * and enables CPU (`Crowd.ts`) / GPU (`crowd.glsl`) seat-column parity.
 */
export function computeEllipseArcFourierCoeffs(
    rx: number,
    ry: number
): readonly [number, number] {
    if (
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        rx <= 0 ||
        ry <= 0 ||
        rx === ry
    ) {
        return [0, 0];
    }

    const table = buildQuadrantArcTable(rx, ry);
    const quarterLen = table[QUADRANT_SAMPLES];
    if (quarterLen <= 0) {
        return [0, 0];
    }

    // `delta(phi) = (2*PI / P) * s(phi) - phi = (PI / (2*Q)) * s(phi) - phi`
    // is odd and PI-periodic, so its sine Fourier coefficients on [0, PI/2] are:
    //   c_{2k} = (4 / PI) * integral_0^{PI/2} delta(phi) * sin(2k * phi) dphi
    const scale = HALF_PI / quarterLen;
    const step = HALF_PI / QUADRANT_SAMPLES;
    let sum2 = 0;
    let sum4 = 0;

    for (let i = 0; i <= QUADRANT_SAMPLES; i++) {
        const phi = i * step;
        const delta = table[i] * scale - phi;
        const weight = i === 0 || i === QUADRANT_SAMPLES ? 0.5 : 1;
        sum2 += weight * delta * Math.sin(2 * phi);
        sum4 += weight * delta * Math.sin(4 * phi);
    }

    const factor = (4 / Math.PI) * step;
    return [sum2 * factor, sum4 * factor];
}

/**
 * Inverts a first-quadrant cumulative arc-length table for `s in [0, Q]` to
 * find the corresponding parametric angle `phi in [0, PI/2]`.
 */
function invertQuadrantArcTable(table: Float64Array, targetS: number): number {
    const qLen = table[QUADRANT_SAMPLES];
    if (targetS <= 0) return 0;
    if (targetS >= qLen) return HALF_PI;

    let lo = 0;
    let hi = QUADRANT_SAMPLES;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (table[mid] <= targetS) {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    const s0 = table[lo];
    const s1 = table[hi];
    const frac = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    return ((lo + frac) / QUADRANT_SAMPLES) * HALF_PI;
}

/**
 * Evaluates a point, exact unit outward normal, and curvature at parametric
 * angle `phi` on the origin-centered ellipse `(rx, ry)`.
 */
export function evaluateEllipsePoint(
    rx: number,
    ry: number,
    phi: number,
    arcLength: number
): EllipticalPerimeterPoint {
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const x = rx * cos;
    const y = ry * sin;

    // Outward normal is proportional to `(cos / rx, sin / ry)`.
    const gx = cos / rx;
    const gy = sin / ry;
    const gLen = Math.hypot(gx, gy) || 1;
    const nx = gx / gLen;
    const ny = gy / gLen;

    const speed = Math.hypot(rx * sin, ry * cos);
    const curvature =
        speed > 0 ? (rx * ry) / (speed * speed * speed) : 0;

    return {
        x,
        y,
        nx,
        ny,
        angle: phi,
        arcLength,
        curvature,
    };
}

/**
 * Samples `count` points around the full perimeter of ellipse `(rx, ry)` at
 * uniform elliptical arc-length spacing.
 *
 * `phaseOffsetFraction` (in `[0, 1)`) shifts the first sample along the first
 * cell (e.g. `0.5` places each sample at the midpoint of its seat column).
 */
export function sampleEllipticalPerimeter(
    rx: number,
    ry: number,
    count: number,
    phaseOffsetFraction = 0.5
): EllipticalPerimeterPoint[] {
    if (
        !Number.isSafeInteger(count) ||
        count <= 0 ||
        !Number.isFinite(rx) ||
        !Number.isFinite(ry) ||
        rx <= 0 ||
        ry <= 0
    ) {
        return [];
    }

    const table = buildQuadrantArcTable(rx, ry);
    const quarterLen = table[QUADRANT_SAMPLES];
    const perimeter = 4 * quarterLen;
    const spacing = perimeter / count;

    const points: EllipticalPerimeterPoint[] = new Array(count);
    for (let i = 0; i < count; i++) {
        const rawS = (i + phaseOffsetFraction) * spacing;
        const s = ((rawS % perimeter) + perimeter) % perimeter;
        const quadrant = Math.min(3, Math.floor(s / quarterLen));
        const localS = s - quadrant * quarterLen;

        let phi: number;
        if (quadrant === 0) {
            phi = invertQuadrantArcTable(table, localS);
        } else if (quadrant === 1) {
            phi = Math.PI - invertQuadrantArcTable(table, quarterLen - localS);
        } else if (quadrant === 2) {
            phi = Math.PI + invertQuadrantArcTable(table, localS);
        } else {
            phi = TWO_PI - invertQuadrantArcTable(table, quarterLen - localS);
        }

        points[i] = evaluateEllipsePoint(rx, ry, phi, s);
    }

    return points;
}
