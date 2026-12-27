import { PhysicsBody } from "../physics/PhysicsBody.ts";
import { Vector2 } from "../math/Vector2.ts";

export class Ball extends PhysicsBody{

    static readonly BALL_RADIUS = 10;
    static readonly MASS = 1;
    static readonly MAX_SPEED = 660;

    readonly radius = Ball.BALL_RADIUS;
    readonly mass = Ball.MASS;
    constructor() {
        super();
    }
    //static readonly FRICTION = 0.4; if keeping exponential decel
    static readonly DECELERATION = 100;
    static readonly EPSILON = 0.5;

    clampSpeed(): void {
        const speed = this.velocity.length();
        if (!Number.isFinite(speed)) {
            this.velocity = new Vector2();
            return;
        }
        if (speed > Ball.MAX_SPEED) {
            this.velocity = this.velocity.scale(Ball.MAX_SPEED / speed);
        }
    }

    update(dt: number) {
        //this.velocity = this.velocity.scale(1 - Ball.FRICTION * dt); exponential deceleration

        this.clampSpeed();
        const speed = this.velocity.length();
        const newSpeed = Math.max(0, speed - Ball.DECELERATION * dt); //linear deceleration
        this.velocity =
            speed > 0 ? this.velocity.scale(newSpeed / speed) : new Vector2();

        /*if (this.velocity.lengthSq() < Ball.EPSILON * Ball.EPSILON) { //to tackle floating point residues
            this.velocity = new Vector2();
        }*/ //If keeping exponential decel

        this.physicsPosition = this.physicsPosition.add(this.velocity.scale(dt));

    }
}