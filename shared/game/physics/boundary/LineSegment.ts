import { Vector2 } from "../../math/Vector2.ts";
import { closestPointOnLineSegment } from "../geometry/ClosestPoint.ts";
import { BoundaryShape, type BoundaryContact } from "./BoundaryShape.ts";

const NORMAL_EPSILON = 1e-9;

function resolveSegmentInwardNormal(
    start: Vector2,
    end: Vector2,
    inwardNormal?: Vector2
): Vector2 | null {
    if (
        inwardNormal === undefined ||
        !Number.isFinite(inwardNormal.x) ||
        !Number.isFinite(inwardNormal.y)
    ) {
        return null;
    }

    const sx = end.x - start.x;
    const sy = end.y - start.y;
    const segLenSq = sx * sx + sy * sy;

    if (Number.isFinite(segLenSq) && segLenSq > 0) {
        // Orthogonally project the supplied normal perpendicular to the segment
        // direction so exact-boundary (dist === 0) and near-boundary interior
        // contacts always share the exact same unit normal direction.
        const along = (inwardNormal.x * sx + inwardNormal.y * sy) / segLenSq;
        const ox = inwardNormal.x - along * sx;
        const oy = inwardNormal.y - along * sy;
        const oLen = Math.hypot(ox, oy);
        if (!Number.isFinite(oLen) || oLen <= NORMAL_EPSILON) {
            return null;
        }
        return new Vector2(ox / oLen, oy / oLen);
    }

    // Degenerate zero-length segment: no segment axis to project against;
    // normalize directly if non-zero and finite.
    const len = Math.hypot(inwardNormal.x, inwardNormal.y);
    if (!Number.isFinite(len) || len <= NORMAL_EPSILON) {
        return null;
    }
    return new Vector2(inwardNormal.x / len, inwardNormal.y / len);
}

export class LineSegment extends BoundaryShape {
    readonly start: Vector2;
    readonly end: Vector2;
    readonly inwardNormal: Vector2 | null;

    constructor(start: Vector2, end: Vector2, inwardNormal?: Vector2) {
        super();

        this.start = start;
        this.end = end;
        this.inwardNormal = resolveSegmentInwardNormal(
            start,
            end,
            inwardNormal
        );
    }

    closestPoint(point: Vector2): Vector2 {
        return closestPointOnLineSegment(point, this);
    }

    /**
     * Scalar fast-path contact query: performs zero allocations when the body
     * does not overlap the segment. Handles degenerate zero-length segments
     * cleanly, preserves radial endpoint deflection (e.g. goalposts), and uses
     * the orthogonally projected unit `inwardNormal` (when supplied) to keep
     * exact-boundary and crossed-interior contacts oriented strictly toward the
     * playable interior within `radius` (deeper arena escapes require
     * field-level containment).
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

        const ax = this.start.x;
        const ay = this.start.y;
        const sx = this.end.x - ax;
        const sy = this.end.y - ay;
        const lengthSq = sx * sx + sy * sy;

        let cx: number;
        let cy: number;
        let isInterior = false;

        if (!Number.isFinite(lengthSq) || lengthSq === 0) {
            cx = ax;
            cy = ay;
        } else {
            let t = ((px - ax) * sx + (py - ay) * sy) / lengthSq;
            if (!Number.isFinite(t)) {
                return null;
            }
            if (t <= 0) {
                t = 0;
            } else if (t >= 1) {
                t = 1;
            } else {
                isInterior = true;
            }
            cx = ax + sx * t;
            cy = ay + sy * t;
        }

        const dx = px - cx;
        const dy = py - cy;
        const distSq = dx * dx + dy * dy;

        if (!Number.isFinite(distSq) || distSq > radius * radius) {
            return null;
        }

        const inward = this.inwardNormal;

        if (distSq === 0) {
            if (inward === null) {
                return null;
            }
            return {
                closestPoint: new Vector2(cx, cy),
                normal: new Vector2(inward.x, inward.y),
                penetration: radius,
            };
        }

        const dist = Math.sqrt(distSq);
        const invDist = 1 / dist;
        let nx = dx * invDist;
        let ny = dy * invDist;
        let penetration = radius - dist;

        // For interior-span contacts on an oriented wall, if the body's center
        // has crossed past the boundary line, flip the normal inward and add
        // `dist` to penetration so the body is pushed back into the arena.
        // Open endpoints stay radial so goalposts deflect cleanly.
        if (
            isInterior &&
            inward !== null &&
            nx * inward.x + ny * inward.y < 0
        ) {
            nx = -nx;
            ny = -ny;
            penetration = radius + dist;
        }

        return {
            closestPoint: new Vector2(cx, cy),
            normal: new Vector2(nx, ny),
            penetration,
        };
    }
}
