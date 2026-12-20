import { Ball } from "../objects/Ball.ts";
import { Boundary } from "./boundary/Boundary.ts";
import { LineSegment } from "./boundary/LineSegment.ts";
import { Collision } from "./Collision.ts";
import { closestPointOnLineSegment } from "./geometry/ClosestPoint.ts";
import { PhysicsBody } from "./PhysicsBody.ts";

export class CollisionSystem {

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
    }
}