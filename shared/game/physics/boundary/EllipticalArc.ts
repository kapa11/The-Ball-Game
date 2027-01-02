import { Vector2 } from "../../math/Vector2.ts";
import {
    closestPointOnEllipticalArcInto,
    computeEllipseInwardNormal,
    isAngleStrictlyInsideArc,
    type EllipseArcClosestPointMutableResult,
} from "../geometry/ClosestPointEllipse.ts";
import { BoundaryShape, type BoundaryContact } from "./BoundaryShape.ts";

const TWO_PI = Math.PI * 2;
/**
 * Full-turn angular tolerance:
 * - Sweeps in `(2*PI, 2*PI + FULL_TURN_UPPER_TOL]` are accepted and clamped to
 *   `2*PI` so callers passing `startAngle + Math.PI * 2` do not spuriously fail
 *   due to floating-point rounding.
 * - Sweeps in `[2*PI - FULL_TURN_CLOSED_TOL, 2*PI]` are treated as closed full
 *   ellipses (`isClosed = true`, no seam endpoints, `endPoint` equals `startPoint`).
 */
const FULL_TURN_UPPER_TOL = 1e-9;
const FULL_TURN_CLOSED_TOL = 1e-11;
const ENDPOINT_REL_EPS = 1e-9;
const BROAD_PHASE_REL_EPS = 1e-9;
const NORMAL_EPS = 1e-12;

export type EllipticalArcNormalDirection = "inward" | "outward";

// Reusable scalar scratch output for zero-allocation hot-path contact queries.
const contactScratch: EllipseArcClosestPointMutableResult = {
    x: 0,
    y: 0,
    distance: 0,
    distanceSq: 0,
    angle: 0,
    isInterior: true,
};

/**
 * Axis-aligned elliptical boundary arc extending `BoundaryShape`.
 *
 * Parameterization (Y-down world coordinates):
 *   x(theta) = center.x + radiusX * cos(theta)
 *   y(theta) = center.y + radiusY * sin(theta)
 *   for theta in [startAngle, endAngle], with 0 < endAngle - startAngle <= 2*PI.
 *
 * Integrates directly with `CollisionSystem` without approximation:
 * - Interior arc contacts use the exact analytical ellipse normal (inward by
 *   default), correcting crossed-wall bodies back into the playable arena.
 * - Open arc endpoints preserve strictly radial collision deflection so future
 *   goalpost junctions deflect naturally without pulling the ball out of the
 *   goal mouth.
 */
export class EllipticalArc extends BoundaryShape {
    readonly center: Vector2;
    readonly radiusX: number;
    readonly radiusY: number;
    readonly startAngle: number;
    readonly endAngle: number;
    readonly sweep: number;
    readonly isClosed: boolean;
    readonly normalDirection: EllipticalArcNormalDirection;

    readonly startPoint: Vector2;
    readonly endPoint: Vector2;

    /** Tight world-space AABB of this arc (cached for O(1) broad-phase reject). */
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;

    private readonly invRx: number;
    private readonly invRy: number;
    private readonly minAxis: number;
    private readonly endpointEpsSq: number;
    private readonly normalScaleX: number;
    private readonly normalScaleY: number;
    private readonly normalSign: 1 | -1;

    constructor(
        center: Vector2,
        radiusX: number,
        radiusY: number,
        startAngle: number,
        endAngle: number,
        normalDirection: EllipticalArcNormalDirection = "inward"
    ) {
        super();

        if (
            !Number.isFinite(center.x) ||
            !Number.isFinite(center.y)
        ) {
            throw new RangeError("EllipticalArc center must have finite coordinates");
        }
        if (
            !Number.isFinite(radiusX) ||
            radiusX <= 0 ||
            !Number.isFinite(radiusY) ||
            radiusY <= 0
        ) {
            throw new RangeError("EllipticalArc radii must be positive finite numbers");
        }
        if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) {
            throw new RangeError("EllipticalArc angles must be finite radians");
        }

        const sweep = endAngle - startAngle;
        if (
            !Number.isFinite(sweep) ||
            sweep <= 0 ||
            sweep > TWO_PI + FULL_TURN_UPPER_TOL
        ) {
            throw new RangeError(
                "EllipticalArc requires 0 < endAngle - startAngle <= 2*PI"
            );
        }

        this.center = new Vector2(center.x, center.y);
        this.radiusX = radiusX;
        this.radiusY = radiusY;
        this.startAngle = startAngle;
        this.endAngle = endAngle;
        this.sweep = Math.min(sweep, TWO_PI);
        this.isClosed = this.sweep >= TWO_PI - FULL_TURN_CLOSED_TOL;
        this.normalDirection = normalDirection;
        this.normalSign = normalDirection === "inward" ? 1 : -1;

        this.invRx = 1 / radiusX;
        this.invRy = 1 / radiusY;
        this.minAxis = radiusX < radiusY ? radiusX : radiusY;

        // Dimensionless gradient scales for overflow-safe normal computation.
        const maxAxis = radiusX >= radiusY ? radiusX : radiusY;
        const endpointTol = maxAxis * ENDPOINT_REL_EPS;
        this.endpointEpsSq = endpointTol * endpointTol;
        this.normalScaleX = (maxAxis / radiusX) * this.invRx;
        this.normalScaleY = (maxAxis / radiusY) * this.invRy;

        const sx = center.x + radiusX * Math.cos(startAngle);
        const sy = center.y + radiusY * Math.sin(startAngle);
        const ex = this.isClosed
            ? sx
            : center.x + radiusX * Math.cos(endAngle);
        const ey = this.isClosed
            ? sy
            : center.y + radiusY * Math.sin(endAngle);
        this.startPoint = new Vector2(sx, sy);
        this.endPoint = new Vector2(ex, ey);

        // Compute exact tight AABB of the arc by combining endpoints and any
        // cardinal extremes (0, PI/2, PI, 3*PI/2) contained in the angular span.
        let minX = sx < ex ? sx : ex;
        let maxX = sx > ex ? sx : ex;
        let minY = sy < ey ? sy : ey;
        let maxY = sy > ey ? sy : ey;

        if (this.isClosed || isAngleStrictlyInsideArc(0, startAngle, this.sweep)) {
            const px = center.x + radiusX;
            if (px > maxX) maxX = px;
        }
        if (
            this.isClosed ||
            isAngleStrictlyInsideArc(Math.PI * 0.5, startAngle, this.sweep)
        ) {
            const py = center.y + radiusY;
            if (py > maxY) maxY = py;
        }
        if (
            this.isClosed ||
            isAngleStrictlyInsideArc(Math.PI, startAngle, this.sweep)
        ) {
            const px = center.x - radiusX;
            if (px < minX) minX = px;
        }
        if (
            this.isClosed ||
            isAngleStrictlyInsideArc(Math.PI * 1.5, startAngle, this.sweep)
        ) {
            const py = center.y - radiusY;
            if (py < minY) minY = py;
        }

        this.minX = minX;
        this.maxX = maxX;
        this.minY = minY;
        this.maxY = maxY;
    }

    /** Evaluates the point on the ellipse at parametric angle `theta`. */
    pointAtAngle(theta: number): Vector2 {
        return new Vector2(
            this.center.x + this.radiusX * Math.cos(theta),
            this.center.y + this.radiusY * Math.sin(theta)
        );
    }

    closestPoint(point: Vector2): Vector2 {
        const ok = closestPointOnEllipticalArcInto(
            point.x,
            point.y,
            this.center.x,
            this.center.y,
            this.radiusX,
            this.radiusY,
            this.startAngle,
            this.sweep,
            this.startPoint.x,
            this.startPoint.y,
            this.endPoint.x,
            this.endPoint.y,
            this.isClosed,
            contactScratch
        );
        if (!ok) {
            return new Vector2(NaN, NaN);
        }
        return new Vector2(contactScratch.x, contactScratch.y);
    }

    protected override inwardNormalAt(closestPoint: Vector2): Vector2 | null {
        const inward = computeEllipseInwardNormal(
            closestPoint.x,
            closestPoint.y,
            this.center.x,
            this.center.y,
            this.radiusX,
            this.radiusY
        );
        if (inward === null) {
            return null;
        }
        return this.normalSign === 1
            ? inward
            : new Vector2(-inward.x, -inward.y);
    }

    protected override isInteriorContact(closestPoint: Vector2): boolean {
        if (this.isClosed) {
            return true;
        }
        const dsx = closestPoint.x - this.startPoint.x;
        const dsy = closestPoint.y - this.startPoint.y;
        if (dsx * dsx + dsy * dsy <= this.endpointEpsSq) {
            return false;
        }
        const dex = closestPoint.x - this.endPoint.x;
        const dey = closestPoint.y - this.endPoint.y;
        if (dex * dex + dey * dey <= this.endpointEpsSq) {
            return false;
        }
        return true;
    }

    /**
     * Zero-allocation scalar fast-path circle-vs-arc contact query.
     *
     * Broad-phase rejection (100% mathematically proven conservative):
     * 1. Tight arc AABB expanded by `radius`: rejects all points outside the
     *    arc's bounding box in 4 scalar comparisons.
     * 2. Cauchy-Schwarz inner-ellipse norm bound:
     *    For `F(p) = sqrt((lx/rx)^2 + (ly/ry)^2)`, `|1 - F(p)| <= dist(p, E) / min(rx, ry)`
     *    for every point `E` on the ellipse. Hence when `radius < min(rx, ry)`
     *    and `(lx/rx)^2 + (ly/ry)^2 < (1 - radius / min(rx, ry))^2`, every point
     *    on the ellipse is guaranteed strictly farther than `radius` away.
     *    (Unlike naive `(rx - radius, ry - radius)`, which protrudes outside the
     *    true parallel offset curve near the poles and can produce false negatives.)
     */
    override computeContact(
        position: Vector2,
        radius: number
    ): BoundaryContact | null {
        const px = position.x;
        const py = position.y;
        if (
            !Number.isFinite(px) ||
            !Number.isFinite(py) ||
            !Number.isFinite(radius) ||
            radius <= 0
        ) {
            return null;
        }

        // Broad phase 1: exact tight arc AABB expanded by radius.
        if (
            px < this.minX - radius ||
            px > this.maxX + radius ||
            py < this.minY - radius ||
            py > this.maxY + radius
        ) {
            return null;
        }

        const cx = this.center.x;
        const cy = this.center.y;

        // Broad phase 2: proven conservative Cauchy-Schwarz inner bound with a
        // small relative safety pad so IEEE-754 rounding near exact minor-axis
        // tangency (`dist === radius`) can never reject a genuine contact.
        const paddedRadius = radius * (1 + BROAD_PHASE_REL_EPS);
        if (paddedRadius < this.minAxis) {
            const nxNorm = (px - cx) * this.invRx;
            const nyNorm = (py - cy) * this.invRy;
            const margin = 1 - paddedRadius / this.minAxis;
            if (nxNorm * nxNorm + nyNorm * nyNorm < margin * margin) {
                return null;
            }
        }

        const ok = closestPointOnEllipticalArcInto(
            px,
            py,
            cx,
            cy,
            this.radiusX,
            this.radiusY,
            this.startAngle,
            this.sweep,
            this.startPoint.x,
            this.startPoint.y,
            this.endPoint.x,
            this.endPoint.y,
            this.isClosed,
            contactScratch
        );
        if (!ok) {
            return null;
        }

        const dist = contactScratch.distance;
        if (!Number.isFinite(dist) || dist > radius) {
            return null;
        }

        const closestX = contactScratch.x;
        const closestY = contactScratch.y;
        const isInterior = contactScratch.isInterior;

        // Exact analytical unit normal at the closest ellipse point.
        const gx = -this.normalSign * (closestX - cx) * this.normalScaleX;
        const gy = -this.normalSign * (closestY - cy) * this.normalScaleY;
        const gLen = Math.hypot(gx, gy);
        const hasValidNormal = Number.isFinite(gLen) && gLen > NORMAL_EPS;
        const inX = hasValidNormal ? gx / gLen : 0;
        const inY = hasValidNormal ? gy / gLen : 0;

        if (dist === 0) {
            if (!hasValidNormal) {
                return null;
            }
            return {
                closestPoint: new Vector2(closestX, closestY),
                normal: new Vector2(inX, inY),
                penetration: radius,
            };
        }

        const dx = px - closestX;
        const dy = py - closestY;

        // For interior arc contacts, use the exact analytical unit ellipse normal
        // directly (guaranteed collinear with `P - E` at any stationary point and
        // completely free of subtraction noise when `dist` is near zero).
        // For open endpoints, preserve strictly radial deflection so future
        // goalposts do not pull the ball away from the goal opening.
        if (isInterior && hasValidNormal) {
            const crossed = dx * inX + dy * inY < 0;
            return {
                closestPoint: new Vector2(closestX, closestY),
                normal: new Vector2(inX, inY),
                penetration: crossed ? radius + dist : radius - dist,
            };
        }

        const invDist = 1 / dist;
        return {
            closestPoint: new Vector2(closestX, closestY),
            normal: new Vector2(dx * invDist, dy * invDist),
            penetration: radius - dist,
        };
    }
}
