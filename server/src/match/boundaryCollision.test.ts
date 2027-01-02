import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { Boundary } from "../../../shared/game/physics/boundary/Boundary.ts";
import { BoundaryShape } from "../../../shared/game/physics/boundary/BoundaryShape.ts";
import { LineSegment } from "../../../shared/game/physics/boundary/LineSegment.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import { closestPointOnLineSegment } from "../../../shared/game/physics/geometry/ClosestPoint.ts";

/**
 * Test-only polymorphic curved BoundaryShape (interior of a circle centered at
 * `center` with radius `wallRadius`) verifying CollisionSystem operates purely
 * through the BoundaryShape contract without `instanceof LineSegment`.
 */
class TestCircularWall extends BoundaryShape {
    readonly center: Vector2;
    readonly wallRadius: number;

    constructor(center: Vector2, wallRadius: number) {
        super();
        this.center = center;
        this.wallRadius = wallRadius;
    }

    closestPoint(point: Vector2): Vector2 {
        const dx = point.x - this.center.x;
        const dy = point.y - this.center.y;
        const dist = Math.hypot(dx, dy);
        if (dist === 0) {
            return new Vector2(this.center.x + this.wallRadius, this.center.y);
        }
        return new Vector2(
            this.center.x + (dx / dist) * this.wallRadius,
            this.center.y + (dy / dist) * this.wallRadius
        );
    }

    protected override inwardNormalAt(closestPoint: Vector2): Vector2 | null {
        return this.center.sub(closestPoint).normalize();
    }
}

/**
 * Test-only open circular arc spanning [startAngle, endAngle] (e.g. a curved
 * upper wall ending at a goal mouth), exercising `isInteriorContact()` so open
 * arc endpoints deflect radially while interior contacts push strictly inward.
 */
class TestOpenCircularArc extends BoundaryShape {
    readonly center: Vector2;
    readonly wallRadius: number;
    readonly startAngle: number;
    readonly endAngle: number;
    private readonly startPoint: Vector2;
    private readonly endPoint: Vector2;

    constructor(
        center: Vector2,
        wallRadius: number,
        startAngle: number,
        endAngle: number
    ) {
        super();
        this.center = center;
        this.wallRadius = wallRadius;
        this.startAngle = startAngle;
        this.endAngle = endAngle;
        this.startPoint = new Vector2(
            center.x + Math.cos(startAngle) * wallRadius,
            center.y + Math.sin(startAngle) * wallRadius
        );
        this.endPoint = new Vector2(
            center.x + Math.cos(endAngle) * wallRadius,
            center.y + Math.sin(endAngle) * wallRadius
        );
    }

    closestPoint(point: Vector2): Vector2 {
        const angle = Math.atan2(
            point.y - this.center.y,
            point.x - this.center.x
        );
        if (angle >= this.startAngle && angle <= this.endAngle) {
            return new Vector2(
                this.center.x + Math.cos(angle) * this.wallRadius,
                this.center.y + Math.sin(angle) * this.wallRadius
            );
        }
        const dStart = point.sub(this.startPoint).lengthSq();
        const dEnd = point.sub(this.endPoint).lengthSq();
        return dStart <= dEnd
            ? new Vector2(this.startPoint.x, this.startPoint.y)
            : new Vector2(this.endPoint.x, this.endPoint.y);
    }

    protected override inwardNormalAt(closestPoint: Vector2): Vector2 | null {
        return this.center.sub(closestPoint).normalize();
    }

    protected override isInteriorContact(closestPoint: Vector2): boolean {
        const epsSq = 1e-12;
        return (
            closestPoint.sub(this.startPoint).lengthSq() > epsSq &&
            closestPoint.sub(this.endPoint).lengthSq() > epsSq
        );
    }
}

/**
 * Test-only BoundaryShape returning a caller-supplied inward normal so tests
 * can verify `BoundaryShape.computeContact()`'s validation/normalization of
 * zero-length, non-finite, and non-unit normals.
 */
class TestConfigurableNormalShape extends BoundaryShape {
    private readonly fixedClosest: Vector2;
    private readonly suppliedInward: Vector2 | null;

    constructor(fixedClosest: Vector2, suppliedInward: Vector2 | null) {
        super();
        this.fixedClosest = fixedClosest;
        this.suppliedInward = suppliedInward;
    }

    closestPoint(): Vector2 {
        return new Vector2(this.fixedClosest.x, this.fixedClosest.y);
    }

    protected override inwardNormalAt(): Vector2 | null {
        return this.suppliedInward;
    }
}

describe("Stage 1 — Polymorphic BoundaryShape & CollisionSystem", () => {
    it("computes accurate closest points on horizontal, vertical, and diagonal line segments", () => {
        const horiz = new LineSegment(new Vector2(10, 20), new Vector2(110, 20));
        const mid = horiz.closestPoint(new Vector2(60, 50));
        assert.equal(mid.x, 60);
        assert.equal(mid.y, 20);

        const beforeStart = horiz.closestPoint(new Vector2(-25, 30));
        assert.equal(beforeStart.x, 10);
        assert.equal(beforeStart.y, 20);

        const pastEnd = horiz.closestPoint(new Vector2(200, -10));
        assert.equal(pastEnd.x, 110);
        assert.equal(pastEnd.y, 20);

        const diag = new LineSegment(new Vector2(0, 0), new Vector2(100, 100));
        const onDiag = diag.closestPoint(new Vector2(0, 100));
        assert.ok(Math.abs(onDiag.x - 50) < 1e-9);
        assert.ok(Math.abs(onDiag.y - 50) < 1e-9);

        // Standalone helper remains consistent with LineSegment.closestPoint().
        const helperPt = closestPointOnLineSegment(new Vector2(0, 100), diag);
        assert.ok(Math.abs(helperPt.x - 50) < 1e-9);
        assert.ok(Math.abs(helperPt.y - 50) < 1e-9);
    });

    it("handles degenerate zero-length segments safely without NaN or Infinity", () => {
        const degen = new LineSegment(new Vector2(42, 84), new Vector2(42, 84));
        const cp = degen.closestPoint(new Vector2(50, 90));
        assert.equal(cp.x, 42);
        assert.equal(cp.y, 84);

        const cpCoincident = closestPointOnLineSegment(new Vector2(42, 84), degen);
        assert.equal(cpCoincident.x, 42);
        assert.equal(cpCoincident.y, 84);

        // Off-center overlap resolves radially without NaN.
        const ball = new Ball();
        ball.physicsPosition = new Vector2(47, 84);
        ball.velocity = new Vector2(-100, 0);
        const boundary = new Boundary();
        boundary.addShape(degen);
        CollisionSystem.resolveBallBoundaryCollision(ball, boundary, 0.55);
        assert.ok(Number.isFinite(ball.physicsPosition.x) && Number.isFinite(ball.physicsPosition.y));
        assert.ok(Number.isFinite(ball.velocity.x) && Number.isFinite(ball.velocity.y));
        assert.ok(Math.abs(ball.physicsPosition.x - (42 + Ball.BALL_RADIUS)) < 1e-6);
        assert.ok(ball.velocity.x > 0);

        // Exact center coincidence on unoriented zero-length segment returns null safely.
        assert.equal(degen.computeContact(new Vector2(42, 84), Ball.BALL_RADIUS), null);

        // Exact center coincidence on oriented zero-length segment pushes along inwardNormal.
        const orientedDegen = new LineSegment(
            new Vector2(42, 84),
            new Vector2(42, 84),
            new Vector2(0, 5)
        );
        const contact = orientedDegen.computeContact(new Vector2(42, 84), 10);
        assert.ok(contact !== null);
        assert.equal(contact.normal.x, 0);
        assert.equal(contact.normal.y, 1);
        assert.equal(contact.penetration, 10);
    });

    it("handles normal orientation, exact boundary contact, shallow and deep penetration without pushing bodies outside", () => {
        // Top wall at y = 0, playable interior is y > 0 -> inwardNormal = (0, +1).
        const topWall = new LineSegment(
            new Vector2(0, 0),
            new Vector2(200, 0),
            new Vector2(0, 3) // non-unit input normalized automatically
        );
        assert.ok(topWall.inwardNormal !== null);
        assert.equal(topWall.inwardNormal.x, 0);
        assert.equal(topWall.inwardNormal.y, 1);

        // 1. Exact tangent touch (dist === radius): penetration === 0, normal points inward, velocity reflects.
        const tangentBall = new Ball();
        tangentBall.physicsPosition = new Vector2(100, Ball.BALL_RADIUS);
        tangentBall.velocity = new Vector2(0, -200);
        const b = new Boundary();
        b.addShape(topWall);
        CollisionSystem.resolveBallBoundaryCollision(tangentBall, b, Game.WALL_RESTITUTION);
        assert.ok(Math.abs(tangentBall.physicsPosition.y - Ball.BALL_RADIUS) < 1e-6);
        assert.ok(Math.abs(tangentBall.velocity.y - 200 * Game.WALL_RESTITUTION) < 1e-6);

        // 2. Shallow penetration (center at y = 6, radius = 10 -> penetration = 4, resolved to y = 10).
        const shallow = topWall.computeContact(new Vector2(100, 6), 10);
        assert.ok(shallow !== null);
        assert.equal(shallow.normal.x, 0);
        assert.equal(shallow.normal.y, 1);
        assert.ok(Math.abs(shallow.penetration - 4) < 1e-9);

        // 3. Exact center on boundary (dist === 0 -> pushed strictly inward by radius).
        const onLineBall = new Ball();
        onLineBall.physicsPosition = new Vector2(100, 0);
        onLineBall.velocity = new Vector2(0, -100);
        CollisionSystem.resolveBallBoundaryCollision(onLineBall, b, Game.WALL_RESTITUTION);
        assert.ok(Math.abs(onLineBall.physicsPosition.y - Ball.BALL_RADIUS) < 1e-6);
        assert.ok(onLineBall.velocity.y > 0);

        // 4. Deep penetration where center crossed past the wall (y = -4, radius = 10):
        //    must push strictly INWARD to y = +10 (penetration = 14), never outward to y = -10.
        const deepBall = new Ball();
        deepBall.physicsPosition = new Vector2(100, -4);
        deepBall.velocity = new Vector2(0, -150);
        CollisionSystem.resolveBallBoundaryCollision(deepBall, b, Game.WALL_RESTITUTION);
        assert.ok(
            Math.abs(deepBall.physicsPosition.y - Ball.BALL_RADIUS) < 1e-6,
            `Expected deep penetration to resolve inward to y=${Ball.BALL_RADIUS}, got ${deepBall.physicsPosition.y}`
        );
        assert.ok(deepBall.velocity.y > 0);

        // 5. Open endpoint (goalpost) deflection remains radial so balls clipping a post enter the goal mouth.
        const leftUpperWall = new LineSegment(
            new Vector2(120, 130),
            new Vector2(120, 360),
            new Vector2(1, 0)
        );
        const postContact = leftUpperWall.computeContact(new Vector2(115, 366), 10);
        assert.ok(postContact !== null);
        assert.ok(
            postContact.normal.x < 0 && postContact.normal.y > 0,
            `Expected radial goalpost deflection into goal mouth, got (${postContact.normal.x}, ${postContact.normal.y})`
        );
    });

    it("resolves multiple simultaneous boundary contacts cleanly in a 90-degree corner", () => {
        const boundary = new Boundary();
        boundary.addShape(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(0, 1))
        );
        boundary.addShape(
            new LineSegment(new Vector2(0, 0), new Vector2(0, 200), new Vector2(1, 0))
        );

        const ball = new Ball();
        ball.physicsPosition = new Vector2(4, 4);
        ball.velocity = new Vector2(-180, -140);

        CollisionSystem.resolveBallBoundaryCollision(ball, boundary, Game.WALL_RESTITUTION);

        assert.ok(
            ball.physicsPosition.x >= Ball.BALL_RADIUS - 1e-6 &&
                ball.physicsPosition.y >= Ball.BALL_RADIUS - 1e-6,
            `Expected ball de-penetrated from both corner walls, got (${ball.physicsPosition.x}, ${ball.physicsPosition.y})`
        );
        assert.ok(ball.velocity.x > 0 && ball.velocity.y > 0);
    });

    it("supports polymorphic non-LineSegment BoundaryShapes and composite boundaries via CollisionSystem", () => {
        const center = new Vector2(500, 500);
        const arenaRadius = 200;
        const boundary = new Boundary();
        boundary.addShape(new TestCircularWall(center, arenaRadius));
        // Mix a straight obstacle segment inside the same composite Boundary.
        boundary.addShape(
            new LineSegment(new Vector2(500, 420), new Vector2(500, 580))
        );

        // 1. Shallow collision with curved wall pushes ball inward and reflects radial velocity.
        const ball = new Ball();
        ball.physicsPosition = new Vector2(500 + 195, 500);
        ball.velocity = new Vector2(200, 0);
        CollisionSystem.resolveBallBoundaryCollision(ball, boundary, Game.WALL_RESTITUTION);
        assert.ok(
            Math.abs(ball.physicsPosition.x - (500 + arenaRadius - Ball.BALL_RADIUS)) < 1e-6
        );
        assert.ok(ball.velocity.x < 0);

        // 2. Deep penetration past curved wall (center outside circle) pushes strictly back inside.
        ball.physicsPosition = new Vector2(500 + 204, 500);
        ball.velocity = new Vector2(120, 0);
        CollisionSystem.resolveBallBoundaryCollision(ball, boundary, Game.WALL_RESTITUTION);
        assert.ok(
            Math.abs(ball.physicsPosition.x - (500 + arenaRadius - Ball.BALL_RADIUS)) < 1e-6,
            `Expected curved wall deep penetration to push inward, got x=${ball.physicsPosition.x}`
        );
        assert.ok(ball.velocity.x < 0);

        // 3. Ball sub-stepping works transparently against polymorphic curved walls with no tunneling.
        ball.physicsPosition = new Vector2(500 + 180, 500);
        ball.velocity = new Vector2(Ball.MAX_SPEED, 0);
        CollisionSystem.advanceBallWithBoundaries(
            ball,
            boundary,
            1 / 60,
            Game.WALL_RESTITUTION
        );
        const distFromCenter = ball.physicsPosition.sub(center).length();
        assert.ok(
            distFromCenter <= arenaRadius - Ball.BALL_RADIUS + 1e-4,
            `High-speed ball tunneled past curved wall (dist=${distFromCenter})`
        );
        assert.ok(ball.velocity.x < 0);
    });

    it("preserves ball sub-stepping shouldStop halt callback and RegularField 44-segment collision behaviour", () => {
        // 1. RegularField keeps its exact 44 LineSegment shapes untouched.
        const field = new Field();
        assert.equal(field.boundary.shapes.length, 44);
        assert.ok(field.boundary.shapes.every((s) => s instanceof LineSegment));

        // 2. High-speed shot toward top wall bounces identically inside RegularField.
        const ball = new Ball();
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        ball.physicsPosition = new Vector2(centerX, Field.WORLD_MARGIN_Y + 14);
        ball.velocity = new Vector2(0, -Ball.MAX_SPEED);
        CollisionSystem.advanceBallWithBoundaries(
            ball,
            field.boundary,
            1 / 60,
            Game.WALL_RESTITUTION
        );
        assert.ok(ball.physicsPosition.y >= Field.WORLD_MARGIN_Y + Ball.BALL_RADIUS - 1e-4);
        assert.ok(ball.velocity.y > 0);

        // 3. Player boundary collision on RegularField keeps player inside rounded corners.
        //    Corner arc center is (left + 50, top + 50) with radius 50; placing player at
        //    (left + 20, top + 20) puts center inside the arc (dist ~42.4) while overlapping it.
        const player = new Player();
        player.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + 20,
            Field.WORLD_MARGIN_Y + 20
        );
        player.velocity = new Vector2(-150, -150);
        CollisionSystem.resolveBodyBoundaryCollision(
            player,
            field.boundary,
            Game.PLAYER_WALL_RESTITUTION
        );
        assert.ok(Field.isPointInsideArena(player.physicsPosition));
        assert.ok(
            player.velocity.x + player.velocity.y > 0,
            `Expected inward rebound from top-left rounded corner, got (${player.velocity.x}, ${player.velocity.y})`
        );

        // 4. shouldStop halts remaining sub-steps immediately.
        const stopBall = new Ball();
        stopBall.physicsPosition = new Vector2(centerX, Field.WORLD_MARGIN_Y + 200);
        stopBall.velocity = new Vector2(Ball.MAX_SPEED, 0);
        let calls = 0;
        CollisionSystem.advanceBallWithBoundaries(
            stopBall,
            field.boundary,
            1 / 60,
            Game.WALL_RESTITUTION,
            () => {
                calls += 1;
                return true;
            }
        );
        assert.equal(calls, 1);
    });

    it("handles unoriented segments symmetrically from both sides and returns null on exact coincidence", () => {
        const wall = new LineSegment(new Vector2(0, 100), new Vector2(200, 100));
        assert.equal(wall.inwardNormal, null);

        // Contact from below (y > 100) -> normal points +Y.
        const fromBelow = wall.computeContact(new Vector2(100, 106), 10);
        assert.ok(fromBelow !== null);
        assert.equal(fromBelow.normal.x, 0);
        assert.equal(fromBelow.normal.y, 1);
        assert.ok(Math.abs(fromBelow.penetration - 4) < 1e-9);

        // Contact from above (y < 100) -> normal points -Y.
        const fromAbove = wall.computeContact(new Vector2(100, 94), 10);
        assert.ok(fromAbove !== null);
        assert.equal(fromAbove.normal.x, 0);
        assert.equal(fromAbove.normal.y, -1);
        assert.ok(Math.abs(fromAbove.penetration - 4) < 1e-9);

        // Exact center on an unoriented segment cannot pick an arbitrary side -> returns null.
        assert.equal(wall.computeContact(new Vector2(100, 100), 10), null);
    });

    it("handles exact boundary contact on a curved shape and exact restitution magnitude", () => {
        const center = new Vector2(500, 500);
        const arenaRadius = 200;
        const boundary = new Boundary();
        boundary.addShape(new TestCircularWall(center, arenaRadius));

        // 1. Exact boundary contact (dist === 0, center directly on curved wall at x = 700).
        const onCurve = new Ball();
        onCurve.physicsPosition = new Vector2(500 + arenaRadius, 500);
        onCurve.velocity = new Vector2(200, 0);
        CollisionSystem.resolveBallBoundaryCollision(
            onCurve,
            boundary,
            Game.WALL_RESTITUTION
        );
        assert.ok(
            Math.abs(onCurve.physicsPosition.x - (500 + arenaRadius - Ball.BALL_RADIUS)) < 1e-6
        );
        assert.ok(
            Math.abs(onCurve.velocity.x - -200 * Game.WALL_RESTITUTION) < 1e-6,
            `Expected exact restitution velocity ${-200 * Game.WALL_RESTITUTION}, got ${onCurve.velocity.x}`
        );

        // 2. Deep penetration on curved wall (x = 704) also preserves exact restitution magnitude.
        const deep = new Ball();
        deep.physicsPosition = new Vector2(500 + arenaRadius + 4, 500);
        deep.velocity = new Vector2(160, 0);
        CollisionSystem.resolveBallBoundaryCollision(
            deep,
            boundary,
            Game.WALL_RESTITUTION
        );
        assert.ok(
            Math.abs(deep.physicsPosition.x - (500 + arenaRadius - Ball.BALL_RADIUS)) < 1e-6
        );
        assert.ok(
            Math.abs(deep.velocity.x - -160 * Game.WALL_RESTITUTION) < 1e-6
        );
    });

    it("preserves radial deflection at open curved arc endpoints while correcting crossed interior contacts inward", () => {
        // Upper curved wall ending at an open right-side goalpost at angle = -0.3 rad.
        const center = new Vector2(500, 500);
        const radius = 200;
        const endAngle = -0.3;
        const postX = center.x + Math.cos(endAngle) * radius; // ~691.07
        const postY = center.y + Math.sin(endAngle) * radius; // ~440.90
        const arc = new TestOpenCircularArc(center, radius, -Math.PI + 0.3, endAngle);

        // 1. Interior crossed-wall contact (top apex at angle = -PI/2, y = 300; ball center at y = 296):
        //    must push strictly INWARD (+Y to y = 310) with penetration = 14.
        const interiorContact = arc.computeContact(new Vector2(500, 296), 10);
        assert.ok(interiorContact !== null);
        assert.ok(Math.abs(interiorContact.normal.x) < 1e-9);
        assert.ok(Math.abs(interiorContact.normal.y - 1) < 1e-9);
        assert.ok(Math.abs(interiorContact.penetration - 14) < 1e-9);

        // 2. Ball passing the open goalpost endpoint into the right goal mouth (x > postX, y > postY):
        //    dot(pos - post, inwardNormal) < 0, YET endpoint must stay radial into the goal mouth
        //    (normal.x > 0, normal.y > 0, penetration < radius) rather than yanking the ball backward!
        const ballInMouth = new Vector2(postX + 4, postY + 5);
        const endpointContact = arc.computeContact(ballInMouth, 10);
        assert.ok(endpointContact !== null);
        assert.ok(
            endpointContact.normal.x > 0 && endpointContact.normal.y > 0,
            `Expected radial deflection into goal mouth, got (${endpointContact.normal.x}, ${endpointContact.normal.y})`
        );
        assert.ok(
            Math.abs(endpointContact.penetration - (10 - Math.hypot(4, 5))) < 1e-9,
            `Expected radial penetration ${10 - Math.hypot(4, 5)}, got ${endpointContact.penetration}`
        );
    });

    it("de-penetrates overlapping bodies that are already moving away from a wall without altering their velocity", () => {
        const boundary = new Boundary();
        boundary.addShape(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(0, 1))
        );

        const ball = new Ball();
        ball.physicsPosition = new Vector2(100, 6); // 4 u overlap with top wall
        ball.velocity = new Vector2(45, 120); // already moving away (+Y)

        CollisionSystem.resolveBallBoundaryCollision(
            ball,
            boundary,
            Game.WALL_RESTITUTION
        );

        // Position is cleanly de-penetrated to y = 10, while velocity is completely unchanged.
        assert.ok(Math.abs(ball.physicsPosition.y - Ball.BALL_RADIUS) < 1e-6);
        assert.equal(ball.velocity.x, 45);
        assert.equal(ball.velocity.y, 120);
    });

    it("validates/projects inward normals and safely rejects invalid normals, non-finite inputs, and invalid radii", () => {
        // 1. Off-perpendicular inwardNormal on horizontal LineSegment is orthogonally projected
        //    to exact (0, 1) -> zero discontinuity between dist === 0 and dist = 1e-6.
        const tilted = new LineSegment(
            new Vector2(0, 0),
            new Vector2(200, 0),
            new Vector2(3, 2)
        );
        assert.ok(tilted.inwardNormal !== null);
        assert.ok(Math.abs(tilted.inwardNormal.x) < 1e-9);
        assert.ok(Math.abs(tilted.inwardNormal.y - 1) < 1e-9);

        const atZero = tilted.computeContact(new Vector2(100, 0), 10);
        const nearWall = tilted.computeContact(new Vector2(100, 1e-6), 10);
        assert.ok(atZero !== null && nearWall !== null);
        assert.ok(Math.abs(atZero.normal.x - nearWall.normal.x) < 1e-9);
        assert.ok(Math.abs(atZero.normal.y - nearWall.normal.y) < 1e-9);

        // 2. Zero, non-finite, and collinear/parallel inward normals on LineSegment are rejected cleanly.
        assert.equal(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(0, 0)).inwardNormal,
            null
        );
        assert.equal(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(NaN, 1)).inwardNormal,
            null
        );
        assert.equal(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(Infinity, 1)).inwardNormal,
            null
        );
        assert.equal(
            new LineSegment(new Vector2(0, 0), new Vector2(200, 0), new Vector2(5, 0)).inwardNormal,
            null
        );

        // 3. Base BoundaryShape normalizes non-unit inward normals and rejects zero/non-finite normals.
        const nonUnit = new TestConfigurableNormalShape(
            new Vector2(50, 50),
            new Vector2(0, 7)
        );
        const nonUnitContact = nonUnit.computeContact(new Vector2(50, 50), 10);
        assert.ok(nonUnitContact !== null);
        assert.ok(Math.abs(nonUnitContact.normal.x) < 1e-9);
        assert.ok(Math.abs(nonUnitContact.normal.y - 1) < 1e-9);

        const zeroNormalShape = new TestConfigurableNormalShape(
            new Vector2(50, 50),
            new Vector2(0, 0)
        );
        assert.equal(zeroNormalShape.computeContact(new Vector2(50, 50), 10), null);

        const nanNormalShape = new TestConfigurableNormalShape(
            new Vector2(50, 50),
            new Vector2(NaN, 1)
        );
        assert.equal(nanNormalShape.computeContact(new Vector2(50, 50), 10), null);

        // 4. Non-finite positions and invalid radii (<= 0 or NaN) safely return null on both shapes.
        const shapes: BoundaryShape[] = [
            tilted,
            new TestCircularWall(new Vector2(0, 0), 100),
        ];
        for (const shape of shapes) {
            assert.equal(shape.computeContact(new Vector2(NaN, 0), 10), null);
            assert.equal(shape.computeContact(new Vector2(0, Infinity), 10), null);
            assert.equal(shape.computeContact(new Vector2(0, 0), 0), null);
            assert.equal(shape.computeContact(new Vector2(0, 0), -5), null);
            assert.equal(shape.computeContact(new Vector2(0, 0), NaN), null);
        }
    });
});
