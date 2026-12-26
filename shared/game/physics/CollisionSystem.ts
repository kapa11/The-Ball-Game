import { Ball } from "../objects/Ball.ts";
import { Boundary } from "./boundary/Boundary.ts";
import { LineSegment } from "./boundary/LineSegment.ts";
import { Collision } from "./Collision.ts";
import { closestPointOnLineSegment } from "./geometry/ClosestPoint.ts";
import { PhysicsBody } from "./PhysicsBody.ts";

export class CollisionSystem {

    /**
     * Maximum distance the ball may advance in a single continuous sub-step
     * (75% of Ball.BALL_RADIUS = 7.5 units, i.e. 450 u/s at 60 Hz) so normal
     * single kicks (400 u/s) execute in one exact step while stacked/high-speed
     * shots automatically sub-step and can never cross a wall segment (10 units).
     */
    static readonly MAX_BALL_SUBSTEP_DISTANCE = Ball.BALL_RADIUS * 0.75;
    private static readonly MAX_BALL_SUBSTEPS = 16;

    static resolveBodyCollision(bodyA: PhysicsBody, bodyB: PhysicsBody, restitution: number): void {

        const distanceVector = bodyB.physicsPosition.sub(bodyA.physicsPosition);

        const distanceSquared = distanceVector.lengthSq();

        const radiusSum = bodyA.radius + bodyB.radius;

        if (distanceSquared > radiusSum * radiusSum) {
            return;
        }

        const distance = Math.sqrt(distanceSquared);

        if (distance === 0) {
                return;
            }

        const normal = distanceVector.normalize();

        // De-penetration
            const overlap = radiusSum - distance;
            const correction = normal.scale(overlap / 2);

            bodyA.physicsPosition =
                bodyA.physicsPosition.sub(correction);

            bodyB.physicsPosition =
                bodyB.physicsPosition.add(correction);

            // Collision resolution
            const relativeVelocity =
                bodyB.velocity.sub(bodyA.velocity);

            const velocityAlongNormal =
                relativeVelocity.dot(normal);

            if (velocityAlongNormal > 0) {
                return;
            }

            const impulseMagnitude = -(1 + restitution) * velocityAlongNormal / ((1 / bodyA.mass) + (1 / bodyB.mass));

            const impulse = normal.scale(impulseMagnitude);
            bodyA.velocity = bodyA.velocity.sub(impulse.scale(1 / bodyA.mass));
            bodyB.velocity = bodyB.velocity.add(impulse.scale(1 / bodyB.mass));

            if (bodyA instanceof Ball) {
                bodyA.clampSpeed();
            }
            if (bodyB instanceof Ball) {
                bodyB.clampSpeed();
            }
    }

    static resolveBodyBoundaryCollision(body: PhysicsBody, boundary: Boundary, restitution: number): void {
        for (const shape of boundary.shapes) {

            let collision: Collision | null = null;

            if (shape instanceof LineSegment) {
                collision = this.checkLineSegmentCollision(body, shape);
            }

            if (collision !== null) {
                this.resolveBoundaryCollision(body, collision, restitution);
            }
        }
    }

    static resolveBallBoundaryCollision(ball: Ball, boundary: Boundary, restitution: number): void {
        this.resolveBodyBoundaryCollision(ball, boundary, restitution);
        ball.clampSpeed();
    }

    /**
     * Advances `ball` across `dt` using bounded sub-steps (`<= MAX_BALL_SUBSTEP_DISTANCE`)
     * with boundary resolution at each sub-step so fast balls cannot cross a
     * wall segment in a single tick. Optional `shouldStop` callback halts
     * remaining sub-steps immediately (e.g. when a goal is scored mid-step).
     */
    static advanceBallWithBoundaries(
        ball: Ball,
        boundary: Boundary,
        dt: number,
        restitution: number,
        shouldStop?: () => boolean
    ): void {
        ball.clampSpeed();
        const stepDistance = ball.velocity.length() * Math.max(0, dt);
        const subSteps = Math.max(
            1,
            Math.min(
                CollisionSystem.MAX_BALL_SUBSTEPS,
                Math.ceil(stepDistance / CollisionSystem.MAX_BALL_SUBSTEP_DISTANCE)
            )
        );
        const subDt = dt / subSteps;

        for (let i = 0; i < subSteps; i++) {
            ball.update(subDt);
            this.resolveBallBoundaryCollision(ball, boundary, restitution);
            if (shouldStop?.()) {
                return;
            }
        }
    }

    private static checkLineSegmentCollision(body: PhysicsBody, segment: LineSegment): Collision | null {

        const closestPoint = closestPointOnLineSegment(body.physicsPosition, segment);

        const distanceVector = body.physicsPosition.sub(closestPoint);

        const distanceSquared = distanceVector.lengthSq();

        if (distanceSquared > body.radius * body.radius) {
            return null;
        }

        const distance = Math.sqrt(distanceSquared);

        if (distance === 0) {
            return null;
        }

        const normal = distanceVector.normalize();

        const penetration = body.radius - distance;

        return new Collision(segment, closestPoint, normal, penetration);
    }

    private static resolveBoundaryCollision(body: PhysicsBody, collision: Collision, restitution: number): void {

        // De-penetration
        body.physicsPosition = body.physicsPosition.add(collision.normal.scale(collision.penetration));

        // Collision response
        const velocityAlongNormal = body.velocity.dot(collision.normal);

        if (velocityAlongNormal < 0) {
            body.velocity = body.velocity.sub(collision.normal.scale((1 + restitution) * velocityAlongNormal));
        }
    }

    static applyKick(player: PhysicsBody, ball: PhysicsBody, impulseMagnitude: number): void {
        const kickDirection = ball.physicsPosition.sub(player.physicsPosition).normalize();

        const impulse = kickDirection.scale(impulseMagnitude);

        ball.velocity = ball.velocity.add(impulse.scale(1 / ball.mass));

        if (ball instanceof Ball) {
            ball.clampSpeed();
        }
    }
}