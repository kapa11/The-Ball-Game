import { Vector2 } from "../../math/Vector2.ts";

export interface BoundaryContact {
    readonly closestPoint: Vector2;
    readonly normal: Vector2;
    readonly penetration: number;
}

const NORMAL_EPSILON = 1e-9;

function normalizeInwardNormal(v: Vector2 | null): Vector2 | null {
    if (v === null || !Number.isFinite(v.x) || !Number.isFinite(v.y)) {
        return null;
    }
    const len = Math.hypot(v.x, v.y);
    if (!Number.isFinite(len) || len <= NORMAL_EPSILON) {
        return null;
    }
    return new Vector2(v.x / len, v.y / len);
}

/**
 * Polymorphic base contract for physical boundary primitives (straight segments
 * and future curved boundaries such as circular or elliptical arcs).
 *
 * Every boundary shape must support closest-point queries via `closestPoint()`
 * and circle-vs-shape contact computation via `computeContact()`. Shapes with a
 * known playable interior can supply an inward normal via `inwardNormalAt()`
 * (and indicate open endpoints via `isInteriorContact()`) so interior contacts
 * stay oriented inward even when a body's center lies directly on or slightly
 * past the boundary, while open endpoints deflect radially.
 */
export abstract class BoundaryShape {
    abstract closestPoint(point: Vector2): Vector2;

    /**
     * Computes a local circle-vs-shape collision contact for a body centered at
     * `position` with `radius`, or `null` when there is no overlap.
     *
     * Contract & penetration limitations:
     * - Local boundary shapes only detect overlaps within their collision radius
     *   (`distance(position, closestPoint) <= radius`, recovering crossed-wall
     *   interior contacts up to `2 * radius` total penetration).
     * - Arbitrarily deep escapes or teleportation farther than `radius` outside
     *   the arena cannot be resolved reliably by individual open primitives and
     *   must be handled by field-level global containment (future `PlayField`
     *   implementations).
     */
    computeContact(position: Vector2, radius: number): BoundaryContact | null {
        if (
            !Number.isFinite(position.x) ||
            !Number.isFinite(position.y) ||
            !Number.isFinite(radius) ||
            radius <= 0
        ) {
            return null;
        }

        const closest = this.closestPoint(position);
        if (!Number.isFinite(closest.x) || !Number.isFinite(closest.y)) {
            return null;
        }

        const dx = position.x - closest.x;
        const dy = position.y - closest.y;
        const distSq = dx * dx + dy * dy;

        if (!Number.isFinite(distSq) || distSq > radius * radius) {
            return null;
        }

        const inward = normalizeInwardNormal(
            this.inwardNormalAt(closest, position)
        );

        if (distSq === 0) {
            if (inward === null) {
                return null;
            }
            return {
                closestPoint: closest,
                normal: inward,
                penetration: radius,
            };
        }

        const dist = Math.sqrt(distSq);
        const invDist = 1 / dist;
        let nx = dx * invDist;
        let ny = dy * invDist;
        let penetration = radius - dist;

        // Flip crossed-wall vectors strictly for interior contacts; open
        // endpoints (e.g. goalpost tips) stay radial so passing bodies are not
        // pulled back out of goal mouths.
        if (
            inward !== null &&
            this.isInteriorContact(closest) &&
            nx * inward.x + ny * inward.y < 0
        ) {
            nx = -nx;
            ny = -ny;
            penetration = radius + dist;
        }

        return {
            closestPoint: closest,
            normal: new Vector2(nx, ny),
            penetration,
        };
    }

    /**
     * Optional normal pointing toward the playable interior at `closestPoint`.
     * Validated and normalized to unit length by `computeContact()`; invalid,
     * zero-length, or non-finite vectors are ignored cleanly. Unoriented
     * two-sided shapes return `null`.
     */
    protected inwardNormalAt(
        _closestPoint: Vector2,
        _queryPosition: Vector2
    ): Vector2 | null {
        return null;
    }

    /**
     * Returns `true` when `closestPoint` lies strictly in the interior of this
     * boundary rather than on an open endpoint (e.g., where an open segment or
     * curved arc meets a goal mouth). Defaults to `true` for closed shapes;
     * open curved boundaries (e.g., `CircularArc`, `EllipticalArc`) should
     * override this to return `false` at their endpoints so endpoint contacts
     * preserve radial deflection.
     */
    protected isInteriorContact(_closestPoint: Vector2): boolean {
        return true;
    }
}
