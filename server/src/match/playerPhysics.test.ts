import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Game } from "../../../shared/game/Game.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";

const NEUTRAL: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

function stepGame(
    game: Game,
    inputs: PlayerInputs,
    steps: number,
    dt = 1 / 60
) {
    let snap = game.update(dt, inputs);
    for (let i = 1; i < steps; i++) {
        snap = game.update(dt, inputs);
    }
    return snap;
}

describe("Player Physics, Goal Accessibility & Wall Bouncing", () => {
    const left = Field.WORLD_MARGIN_X;
    const right = left + Field.PITCH_WIDTH;
    const top = Field.WORLD_MARGIN_Y;
    const bottom = top + Field.PITCH_HEIGHT;
    const centreY = top + Field.PITCH_HEIGHT / 2;
    const goalTop = top + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
    const goalBottom = goalTop + Field.GOAL_WIDTH;
    const leftGoalBack = left - Field.GOAL_DEPTH;
    const rightGoalBack = right + Field.GOAL_DEPTH;

    it("allows players to enter and exit both LEFT and RIGHT goal areas", () => {
        const game = new Game();
        game.addPlayer("p1", "RED");
        game.addPlayer("p2", "BLUE");

        const p1 = game.players.get("p1")!.body;
        const p2 = game.players.get("p2")!.body;

        // Place p1 near left goal opening and p2 near right goal opening
        p1.physicsPosition = new Vector2(left + 20, centreY);
        p2.physicsPosition = new Vector2(right - 20, centreY);

        const inputs: PlayerInputs = new Map([
            ["p1", { ...NEUTRAL, left: true }],
            ["p2", { ...NEUTRAL, right: true }],
        ]);

        // Move into both goals
        stepGame(game, inputs, 30);

        // Both players should be behind their respective goal lines
        assert.ok(
            p1.physicsPosition.x < left,
            `Expected p1 inside left goal (x=${p1.physicsPosition.x} < ${left})`
        );
        assert.ok(
            p2.physicsPosition.x > right,
            `Expected p2 inside right goal (x=${p2.physicsPosition.x} > ${right})`
        );

        // Now reverse direction to exit both goals back onto the pitch
        inputs.set("p1", { ...NEUTRAL, right: true });
        inputs.set("p2", { ...NEUTRAL, left: true });
        stepGame(game, inputs, 40);

        assert.ok(
            p1.physicsPosition.x > left + Player.PLAYER_RADIUS,
            `Expected p1 back on pitch (x=${p1.physicsPosition.x})`
        );
        assert.ok(
            p2.physicsPosition.x < right - Player.PLAYER_RADIUS,
            `Expected p2 back on pitch (x=${p2.physicsPosition.x})`
        );
    });

    it("collides players with goal side walls and back walls without escaping", () => {
        const game = new Game();
        game.addPlayer("p1", "RED");
        const p1 = game.players.get("p1")!.body;

        // Drive deep into left goal back wall
        p1.physicsPosition = new Vector2(left - 20, centreY);
        const inputs: PlayerInputs = new Map([
            ["p1", { ...NEUTRAL, left: true }],
        ]);
        stepGame(game, inputs, 45);

        assert.ok(
            p1.physicsPosition.x >= leftGoalBack + Player.PLAYER_RADIUS - 0.5,
            `Player escaped left goal back wall (x=${p1.physicsPosition.x})`
        );

        // Drive into left goal top side wall
        inputs.set("p1", { ...NEUTRAL, up: true });
        stepGame(game, inputs, 45);
        assert.ok(
            p1.physicsPosition.y >= goalTop + Player.PLAYER_RADIUS - 0.5,
            `Player escaped left goal top wall (y=${p1.physicsPosition.y})`
        );

        // Drive into left goal bottom side wall
        inputs.set("p1", { ...NEUTRAL, down: true });
        stepGame(game, inputs, 60);
        assert.ok(
            p1.physicsPosition.y <= goalBottom - Player.PLAYER_RADIUS + 0.5,
            `Player escaped left goal bottom wall (y=${p1.physicsPosition.y})`
        );

        // Symmetric check on right goal back wall
        p1.physicsPosition = new Vector2(right + 20, centreY);
        p1.velocity = new Vector2();
        inputs.set("p1", { ...NEUTRAL, right: true });
        stepGame(game, inputs, 45);
        assert.ok(
            p1.physicsPosition.x <= rightGoalBack - Player.PLAYER_RADIUS + 0.5,
            `Player escaped right goal back wall (x=${p1.physicsPosition.x})`
        );
    });

    it("bounces players off walls with PLAYER_WALL_RESTITUTION lower than ball WALL_RESTITUTION", () => {
        assert.ok(
            Game.PLAYER_WALL_RESTITUTION > 0 &&
                Game.PLAYER_WALL_RESTITUTION < Game.WALL_RESTITUTION,
            "PLAYER_WALL_RESTITUTION must be positive and strictly less than WALL_RESTITUTION"
        );

        const game = new Game();
        game.addPlayer("p1", "RED");
        const p1 = game.players.get("p1")!.body;

        // Place player just below the top boundary moving upward at -200 px/s
        p1.physicsPosition = new Vector2(left + 300, top + Player.PLAYER_RADIUS + 1);
        p1.velocity = new Vector2(0, -200);

        const inputs: PlayerInputs = new Map([["p1", NEUTRAL]]);
        game.update(1 / 60, inputs);

        // Velocity y should reverse (positive) with reduced magnitude (~25% of pre-impact speed)
        assert.ok(
            p1.velocity.y > 0,
            `Expected player to bounce downward after hitting top wall (vy=${p1.velocity.y})`
        );
        assert.ok(
            p1.velocity.y < 200 * Game.WALL_RESTITUTION,
            `Expected player bounce (${p1.velocity.y}) to be less bouncy than ball restitution`
        );
        assert.ok(
            p1.physicsPosition.y >= top + Player.PLAYER_RADIUS - 0.01,
            "Player must remain inside top boundary"
        );
    });

    it("keeps players contained inside outer pitch boundaries", () => {
        const game = new Game();
        game.addPlayer("p1", "RED");
        const p1 = game.players.get("p1")!.body;

        // Drive into top-left corner (outside goal opening)
        p1.physicsPosition = new Vector2(left + 30, top + 30);
        const inputs: PlayerInputs = new Map([
            ["p1", { ...NEUTRAL, left: true, up: true }],
        ]);
        stepGame(game, inputs, 45);

        assert.ok(p1.physicsPosition.x >= left + Player.PLAYER_RADIUS - 0.5);
        assert.ok(p1.physicsPosition.y >= top + Player.PLAYER_RADIUS - 0.5);

        // Drive into bottom-right corner
        p1.physicsPosition = new Vector2(right - 30, bottom - 30);
        p1.velocity = new Vector2();
        inputs.set("p1", { ...NEUTRAL, right: true, down: true });
        stepGame(game, inputs, 45);

        assert.ok(p1.physicsPosition.x <= right - Player.PLAYER_RADIUS + 0.5);
        assert.ok(p1.physicsPosition.y <= bottom - Player.PLAYER_RADIUS + 0.5);
    });

    it("preserves existing ball goal detection, ball-wall bounce, and player-player collision", () => {
        const game = new Game();
        game.addPlayer("p1", "RED");
        game.addPlayer("p2", "BLUE");

        // 1. Ball-wall bounce at top boundary
        game.ball.physicsPosition = new Vector2(left + 400, top + game.ball.radius + 1);
        game.ball.velocity = new Vector2(0, -300);
        const inputs: PlayerInputs = new Map([
            ["p1", NEUTRAL],
            ["p2", NEUTRAL],
        ]);
        game.update(1 / 60, inputs);
        assert.ok(game.ball.velocity.y > 100, "Ball should bounce off top wall");

        // 2. Player-player elastic collision
        const p1 = game.players.get("p1")!.body;
        const p2 = game.players.get("p2")!.body;
        p1.physicsPosition = new Vector2(left + 500, centreY);
        p2.physicsPosition = new Vector2(left + 500 + Player.PLAYER_RADIUS * 2 - 2, centreY);
        p1.velocity = new Vector2(150, 0);
        p2.velocity = new Vector2(-150, 0);
        game.update(1 / 60, inputs);
        assert.ok(p1.velocity.x < 0 && p2.velocity.x > 0, "Players should rebound off each other");

        // 3. Ball goal detection in right goal -> RED (scoreLeft) increments
        game.ball.physicsPosition = new Vector2(right + game.ball.radius + 5, centreY);
        game.ball.velocity = new Vector2(50, 0);
        const snap = game.update(1 / 60, inputs);
        assert.equal(snap.phase, "GOAL_SCORED");
        assert.equal(snap.score.left, 1);
        assert.equal(snap.score.right, 0);
    });

    it("enforces conservative physics tuning constants and deterministic movement/ball envelopes", () => {
        // Authoritative shared physics constants
        assert.equal(Player.MAX_SPEED, 190);
        assert.equal(Player.ACCELERATION, 780);
        assert.equal(Player.DECELERATION, 1000);
        assert.equal(Player.KICK_IMPULSE, 360);
        assert.equal(Ball.DECELERATION, 100);
        assert.equal(Ball.MAX_SPEED, 660);
        assert.equal(Game.WALL_RESTITUTION, 0.55);

        const dt = 1 / 60;

        // 1. Time to reach max speed (~0.25 s = 15 ticks at 60 Hz)
        const p = new Player();
        let ticksToMax = 0;
        while (p.velocity.length() < Player.MAX_SPEED - 1e-6 && ticksToMax < 120) {
            p.update(dt, { ...NEUTRAL, right: true });
            ticksToMax += 1;
        }
        assert.equal(ticksToMax, 15);
        assert.ok(Math.abs(p.velocity.length() - 190) < 1e-6);

        // 2. Time to stop from max speed (~0.20 s = 12 ticks at 60 Hz)
        let ticksToStop = 0;
        while (p.velocity.length() > 1e-6 && ticksToStop < 120) {
            p.update(dt, NEUTRAL);
            ticksToStop += 1;
        }
        assert.equal(ticksToStop, 12);
        assert.equal(p.velocity.length(), 0);

        // 3. Stationary kick impulse = 360 u/s, unobstructed roll ~645 u (~61% of pitch)
        const ball = new Ball();
        const kicker = new Player();
        kicker.physicsPosition = new Vector2(0, 0);
        ball.physicsPosition = new Vector2(
            Player.PLAYER_RADIUS + Ball.BALL_RADIUS + 2,
            0
        );
        CollisionSystem.applyKick(kicker, ball, Player.KICK_IMPULSE);
        assert.ok(Math.abs(ball.velocity.length() - 360) < 1e-6);

        const startX = ball.physicsPosition.x;
        let rollTicks = 0;
        while (ball.velocity.length() > 1e-6 && rollTicks < 1000) {
            ball.update(dt);
            rollTicks += 1;
        }
        const rollDistance = ball.physicsPosition.x - startX;
        assert.equal(rollTicks, 216); // 3.60 s
        assert.ok(
            rollDistance > 630 && rollDistance < 660,
            `Expected stationary kick roll ~645 u, got ${rollDistance.toFixed(1)}`
        );

        // 4. Wall restitution reduces rebound speed to ~55%
        const wallGame = new Game();
        wallGame.ball.physicsPosition = new Vector2(
            right - Ball.BALL_RADIUS - 2,
            top + 100
        );
        wallGame.ball.velocity = new Vector2(Player.KICK_IMPULSE, 0);
        wallGame.step(dt, new Map());
        assert.ok(
            wallGame.ball.velocity.x < -190 && wallGame.ball.velocity.x > -205,
            `Expected ~55% wall rebound (-197 u/s), got ${wallGame.ball.velocity.x.toFixed(1)}`
        );
    });
});
