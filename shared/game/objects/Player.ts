import { Vector2 } from "../math/Vector2.ts"
import type { PlayerInput } from "../../protocol.ts"
import { PhysicsBody } from "../physics/PhysicsBody.ts";

export class Player extends PhysicsBody {

    static readonly ACCELERATION = 900;
    static readonly MAX_SPEED = 200;
    static readonly DECELERATION = 1200;
    static readonly PLAYER_RADIUS = 15;
    static readonly MASS = 80;

    readonly radius = Player.PLAYER_RADIUS;
    readonly mass = Player.MASS;

    static readonly KICK_IMPULSE = 400;
    static readonly KICK_RANGE = 5;

    acceleration = new Vector2();

    constructor() {
        super();
    }

    update(dt: number, input: PlayerInput) {

        const direction = new Vector2();
        
        if (input.up) direction.y--;
        if (input.down) direction.y++;
        if (input.left) direction.x--;
        if (input.right) direction.x++;

        if(direction.lengthSq()==0){
            const speed = this.velocity.length();
            const newSpeed = Math.max(0, speed - Player.DECELERATION * dt);
            this.velocity = this.velocity.normalize().scale(newSpeed);
        }
        else{
            this.acceleration = direction.normalize().scale(Player.ACCELERATION);
            this.velocity = this.velocity.add(this.acceleration.scale(dt));
        }

        const speed = this.velocity.length();
        if (speed > Player.MAX_SPEED) {
            this.velocity = this.velocity.normalize().scale(Player.MAX_SPEED);
        }

        this.physicsPosition = this.physicsPosition.add(this.velocity.scale(dt));
    }
}