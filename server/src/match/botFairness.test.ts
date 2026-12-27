import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import type { MaxPlayersOption } from "../../../shared/protocol.ts";
import { MatchManager } from "./MatchManager.ts";

const DT = 1 / 60;
const STUCK_RADIUS = 50;

/** Plays one bot-only match and reports the longest time the ball stayed put. */
function playBotMatch(maxPlayers: MaxPlayersOption, seconds: number, shift: number) {
    let clockMs = 0;
    const manager = new MatchManager({ autoTick: false, now: () => clockMs });
    const { matchId } = manager.createMatch({
        durationSeconds: seconds,
        goalLimit: 99,
        fillWithBots: true,
    });
    const human = { playerId: "human", userId: "u", username: "h", displayName: "H" };
    manager.addPlayer(matchId, human, "RED");
    manager.fillRemainingSlotsWithBots(matchId, maxPlayers);
    manager.startMatch(matchId);

    // No input arrives for the human, so hand their player to the computer as well.
    const match = (manager as any).activeMatches.get(matchId);
    (manager as any).assignEntityToAi(match, human.playerId);
    const game: Game = match.game;
    let index = 0;
    for (const player of game.players.values()) {
        const offset = new Vector2(Math.sin(shift + index), Math.cos(shift * 3 + index));
        player.body.physicsPosition = player.body.physicsPosition.add(offset.scale(15));
        index += 1;
    }

    let anchor = game.ball.physicsPosition;
    let anchoredTicks = 0;
    let longestStuckSeconds = 0;
    let ballLeftPitch = false;
    while (match.status === "PLAYING") {
        clockMs += 1000 / 60;
        manager.tickMatch(matchId, DT);
        const ball = game.ball.physicsPosition;
        ballLeftPitch ||= !Field.isPointInsideArena(ball);
        if (
            game.matchState.state !== GameState.PLAYING ||
            ball.sub(anchor).length() > STUCK_RADIUS
        ) {
            anchor = ball;
            anchoredTicks = 0;
        } else {
            anchoredTicks += 1;
            longestStuckSeconds = Math.max(longestStuckSeconds, anchoredTicks * DT);
        }
    }
    return { longestStuckSeconds, ballLeftPitch };
}

describe("Bot matches stay fair and keep moving", () => {
    for (const maxPlayers of [2, 4, 6] as const) {
        it(`never loses the ball or gets stuck for long with ${maxPlayers} players`, () => {
            for (let shift = 1; shift <= 4; shift++) {
                const result = playBotMatch(maxPlayers, 120, shift);
                assert.equal(result.ballLeftPitch, false);
                assert.ok(
                    result.longestStuckSeconds < Game.STUCK_BALL_SECONDS + 1,
                    `Ball stuck for ${result.longestStuckSeconds.toFixed(1)}s (match ${shift})`
                );
            }
        });
    }

    it("gives both teams the last touch equally often, whatever the kick rhythm", () => {
        const game = new Game();
        for (const kickInterval of [1, 2, 22]) {
            let reversed = 0;
            for (let step = 0; step < 2000 * kickInterval; step++) {
                const isReversed = (game as any).nextContactOrderReversed();
                if (step % kickInterval === 0 && isReversed) reversed += 1;
            }
            assert.ok(
                reversed > 900 && reversed < 1100,
                `Reversed ${reversed} of 2000 at interval ${kickInterval}`
            );
        }
    });

    it("lets a player push a ball out of the corner along the wall", () => {
        const game = new Game();
        game.addPlayer("p", "RED");
        // Against the endline, where the corner starts to curve.
        game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Ball.BALL_RADIUS,
            Field.WORLD_MARGIN_Y + Field.CORNER_RADIUS
        );
        const ballStart = game.ball.physicsPosition;
        game.players.get("p")!.body.physicsPosition = ballStart.add(new Vector2(6, 30));
        const inputs: PlayerInputs = new Map([
            ["p", { up: true, down: false, left: false, right: false, kick: false }],
        ]);
        for (let step = 0; step < 60; step++) game.step(DT, inputs);
        assert.ok(game.ball.physicsPosition.x > ballStart.x + STUCK_RADIUS);
    });

    it("brings a ball that got behind a rounded corner back into play", () => {
        const game = new Game();
        game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + 5,
            Field.WORLD_MARGIN_Y + 5
        );
        assert.equal(Field.isPointInsideArena(game.ball.physicsPosition), false);
        game.step(DT, new Map());
        assert.equal(Field.isPointInsideArena(game.ball.physicsPosition), true);
    });

    it("builds the corner walls along the curve that is drawn", () => {
        const r = Field.CORNER_RADIUS;
        const centre = new Vector2(Field.WORLD_MARGIN_X + r, Field.WORLD_MARGIN_Y + r);
        for (let degrees = 1; degrees < 90; degrees++) {
            const angle = (degrees / 180) * Math.PI;
            const outward = new Vector2(-Math.cos(angle), -Math.sin(angle));
            const game = new Game();
            game.ball.physicsPosition = centre;
            game.ball.velocity = outward.scale(Ball.MAX_SPEED);
            let furthest = 0;
            for (let step = 0; step < 10; step++) {
                game.step(DT, new Map());
                const fromCentre = game.ball.physicsPosition.sub(centre);
                if (fromCentre.x < 0 && fromCentre.y < 0) {
                    furthest = Math.max(furthest, fromCentre.length());
                }
            }
            assert.ok(furthest <= r - Ball.BALL_RADIUS + 0.01, `${degrees}: ${furthest}`);
        }
        const drawn = Field.clampToRoundedCorner(
            Field.WORLD_MARGIN_X,
            Field.WORLD_MARGIN_Y,
            Ball.BALL_RADIUS
        );
        const drawnFromCentre = new Vector2(drawn.x, drawn.y).sub(centre).length();
        assert.ok(Math.abs(drawnFromCentre - (r - Ball.BALL_RADIUS)) < 1e-6);
    });

    it("restarts from kick-off when multiple players hold the ball up in one place, not for a single player", () => {
        const game = new Game();
        game.addPlayer("red", "RED");
        game.addPlayer("blue", "BLUE");
        const spot = new Vector2(400, 300);
        const holdBall = (
            seconds: number,
            redDistance: number,
            blueDistance: number
        ) => {
            for (let step = 0; step < seconds / DT; step++) {
                if (game.matchState.state !== GameState.PLAYING) return;
                game.ball.physicsPosition = spot;
                game.ball.velocity = new Vector2();
                game.players.get("red")!.body.physicsPosition = spot.add(
                    new Vector2(-redDistance, 0)
                );
                game.players.get("blue")!.body.physicsPosition = spot.add(
                    new Vector2(blueDistance, 0)
                );
                game.step(DT, new Map());
            }
        };

        holdBall(60, 200, 200);
        assert.equal(game.matchState.state, GameState.PLAYING, "a ball left alone stays");

        // A single player shielding or dribbling near the ball must not trigger a reset.
        holdBall(Game.STUCK_BALL_SECONDS + 5, 30, 200);
        assert.equal(game.matchState.state, GameState.PLAYING, "single player alone must not trigger reset");

        // Backing off resets the stuck timer so intermittent play does not accumulate.
        holdBall(Game.STUCK_BALL_SECONDS - 1, 30, 30);
        assert.equal(game.matchState.state, GameState.PLAYING);
        holdBall(0.2, 200, 200);
        holdBall(Game.STUCK_BALL_SECONDS - 1, 30, 30);
        assert.equal(game.matchState.state, GameState.PLAYING, "timer must reset once congestion clears");

        // Continuous multi-player stalemate resets cleanly to kickoff.
        holdBall(2, 30, 30);
        assert.equal(game.matchState.state, GameState.RESETTING);

        game.step(DT, new Map());
        assert.equal(game.matchState.state, GameState.PLAYING);
        assert.equal(
            game.ball.physicsPosition.x,
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2
        );
        assert.ok(game.players.get("red")!.body.physicsPosition.x < 300);
        assert.equal(game.matchState.scoreLeft + game.matchState.scoreRight, 0);
    });

    it("broadcasts an immediate RESETTING snapshot on stuck-ball kickoff restarts even on non-periodic 30Hz ticks", () => {
        const emitted: SimulationSnapshot[] = [];
        let clockMs = 0;
        const manager = new MatchManager({
            autoTick: false,
            broadcastEveryNTicks: 2,
            now: () => clockMs,
            hooks: {
                onMatchSnapshot: (_matchId, snapshot) => {
                    emitted.push(snapshot);
                },
            },
        });
        const { matchId } = manager.createMatch({ durationSeconds: 300, goalLimit: 5 });
        manager.addPlayer(
            matchId,
            { playerId: "p1", userId: "u1", username: "p1", displayName: "P1" },
            "RED"
        );
        manager.addPlayer(
            matchId,
            { playerId: "p2", userId: "u2", username: "p2", displayName: "P2" },
            "BLUE"
        );
        manager.startMatch(matchId);

        const match = (manager as any).activeMatches.get(matchId);
        const game: Game = match.game;
        const spot = new Vector2(400, 300);
        const totalSteps = Math.ceil((Game.STUCK_BALL_SECONDS + 0.5) / DT);
        // Run one extra tick offset so the RESETTING trigger falls on an odd (non-periodic) tick.
        clockMs += 1000 / 60;
        manager.tickMatch(matchId, DT);

        for (let step = 0; step < totalSteps; step++) {
            game.ball.physicsPosition = spot;
            game.ball.velocity = new Vector2();
            game.players.get("p1")!.body.physicsPosition = spot.add(new Vector2(-25, 0));
            game.players.get("p2")!.body.physicsPosition = spot.add(new Vector2(25, 0));
            clockMs += 1000 / 60;
            manager.tickMatch(matchId, DT);
            if (emitted.some((snap) => snap.phase === GameState.RESETTING)) {
                break;
            }
        }

        const resettingSnap = emitted.find((snap) => snap.phase === GameState.RESETTING);
        assert.ok(
            resettingSnap,
            "MatchManager must immediately broadcast the 1-tick RESETTING snapshot on stuck-ball restart"
        );
    });
});
