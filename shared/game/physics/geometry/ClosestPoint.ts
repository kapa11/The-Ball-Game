import { Vector2 } from "../../math/Vector2.ts";
import { LineSegment } from "../boundary/LineSegment.ts";

/**
 * Returns the closest point on `segment` to `point`.
 * Handles degenerate zero-length segments safely without producing NaN/Infinity.
 */
export function closestPointOnLineSegment(
    point: Vector2,
    segment: LineSegment
): Vector2 {
    const ax = segment.start.x;
    const ay = segment.start.y;
    const sx = segment.end.x - ax;
    const sy = segment.end.y - ay;
    const lengthSq = sx * sx + sy * sy;

    if (!Number.isFinite(lengthSq) || lengthSq === 0) {
        return new Vector2(ax, ay);
    }

    const px = point.x - ax;
    const py = point.y - ay;
    let t = (px * sx + py * sy) / lengthSq;

    if (!Number.isFinite(t)) {
        return new Vector2(ax, ay);
    }
    if (t < 0) {
        t = 0;
    } else if (t > 1) {
        t = 1;
    }

    return new Vector2(ax + sx * t, ay + sy * t);
}
