import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";

function makeSnapshot(
    overrides: Partial<SimulationSnapshot> & {
        tick: number;
        serverTimeMs: number;
    }
): SimulationSnapshot {
    return {
        players: [
            {
                id: "p1",
                team: "RED",
                x: 300,
                y: 400,
                vx: 100,
                vy: 0,
            },
            {
                id: "p2",
                team: "BLUE",
                x: 900,
                y: 400,
                vx: -100,
                vy: 0,
            },
        ],
        ball: { x: 600, y: 400, vx: 200, vy: 0 },
        score: { left: 0, right: 0 },
        timer: 10,
        durationSeconds: 300,
        remainingSeconds: 290,
        goalLimit: 5,
        phase: GameState.PLAYING,
        ...overrides,
    };
}

describe("M8.2 Client SnapshotInterpolator", () => {
    it("interpolates halfway (t = 0.5) between two buffered snapshots", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });

        // Client clock is at +5000 ms offset relative to server clock (unrelated epochs).
        const s1 = makeSnapshot({
            tick: 10,
            serverTimeMs: 1000,
            players: [
                { id: "p1", team: "RED", x: 300, y: 400, vx: 100, vy: 20 },
            ],
            ball: { x: 500, y: 300, vx: 100, vy: -40 },
        });
        const s2 = makeSnapshot({
            tick: 13,
            serverTimeMs: 1050,
            players: [
                { id: "p1", team: "RED", x: 320, y: 410, vx: 140, vy: 60 },
            ],
            ball: { x: 540, y: 280, vx: 180, vy: 0 },
        });

        interp.push(s1, 6000); // clockGap = 5000
        interp.push(s2, 6050);

        // At localNow = 6125 -> estimatedServer = 1125 -> renderTime = 1025 (halfway between 1000 and 1050)
        const out = interp.sample(6125);
        assert.ok(out);
        assert.equal(out.players.length, 1);
        assert.ok(Math.abs(out.players[0].x - 310) < 1e-6);
        assert.ok(Math.abs(out.players[0].y - 405) < 1e-6);
        assert.ok(Math.abs(out.players[0].vx - 120) < 1e-6);
        assert.ok(Math.abs(out.players[0].vy - 40) < 1e-6);
        assert.ok(Math.abs(out.ball.x - 520) < 1e-6);
        assert.ok(Math.abs(out.ball.y - 290) < 1e-6);
        assert.ok(Math.abs(out.ball.vx - 140) < 1e-6);
        assert.ok(Math.abs(out.ball.vy - -20) < 1e-6);
    });

    it("interpolates accurately at arbitrary timestamps (t = 0.25 and t = 0.8)", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });

        interp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 2000,
                ball: { x: 400, y: 200, vx: 0, vy: 0 },
            }),
            12000 // clockGap = 10000
        );
        interp.push(
            makeSnapshot({
                tick: 4,
                serverTimeMs: 2100,
                ball: { x: 500, y: 300, vx: 0, vy: 0 },
            }),
            12100
        );

        // renderTime = 2025 -> t = 0.25
        const q1 = interp.sample(12125)!;
        assert.ok(Math.abs(q1.ball.x - 425) < 1e-6);
        assert.ok(Math.abs(q1.ball.y - 225) < 1e-6);

        // renderTime = 2080 -> t = 0.8
        const q2 = interp.sample(12180)!;
        assert.ok(Math.abs(q2.ball.x - 480) < 1e-6);
        assert.ok(Math.abs(q2.ball.y - 280) < 1e-6);
    });

    it("rejects duplicate ticks and never mutates received snapshots", () => {
        const interp = new SnapshotInterpolator();
        const s1 = Object.freeze(
            makeSnapshot({
                tick: 5,
                serverTimeMs: 1000,
                ball: Object.freeze({ x: 500, y: 400, vx: 10, vy: 20 }),
            })
        );
        const dup = makeSnapshot({
            tick: 5,
            serverTimeMs: 1050,
            ball: { x: 999, y: 999, vx: 0, vy: 0 },
        });

        assert.equal(interp.push(s1, 1000), true);
        assert.equal(interp.push(dup, 1050), false);
        assert.equal(interp.getBufferedCount(), 1);
        assert.equal(interp.getLastAcceptedTick(), 5);
    });

    it("rejects out-of-order snapshots with lower tick numbers", () => {
        const interp = new SnapshotInterpolator();

        assert.equal(
            interp.push(makeSnapshot({ tick: 10, serverTimeMs: 1000 }), 1000),
            true
        );
        assert.equal(
            interp.push(makeSnapshot({ tick: 15, serverTimeMs: 1080 }), 1080),
            true
        );
        assert.equal(
            interp.push(makeSnapshot({ tick: 12, serverTimeMs: 1040 }), 1090),
            false
        );
        assert.equal(interp.getBufferedCount(), 2);
        assert.equal(interp.getLastAcceptedTick(), 15);
    });

    it("enforces bounded buffer capacity by evicting oldest snapshots", () => {
        const interp = new SnapshotInterpolator({ bufferCapacity: 4 });

        for (let i = 1; i <= 10; i++) {
            interp.push(
                makeSnapshot({ tick: i, serverTimeMs: i * 50 }),
                i * 50
            );
        }

        assert.equal(interp.getBufferedCount(), 4);
        assert.equal(interp.getLastAcceptedTick(), 10);
    });

    it("performs bounded extrapolation when future snapshots are missing and freezes past the limit", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });

        interp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                players: [
                    { id: "p1", team: "RED", x: 400, y: 400, vx: 200, vy: 0 },
                ],
                ball: { x: 500, y: 400, vx: 100, vy: 0 },
            }),
            1000 // clockGap = 0
        );

        // renderTime = 1050 (50 ms overshoot <= 100 ms limit)
        const extrap50 = interp.sample(1150)!;
        assert.ok(Math.abs(extrap50.players[0].x - 410) < 1e-6);
        assert.equal(extrap50.players[0].vx, 200);
        assert.ok(Math.abs(extrap50.ball.x - 505) < 1e-6);
        assert.equal(extrap50.ball.vx, 100);

        // renderTime = 1350 (350 ms overshoot > 100 ms limit) -> frozen at +100 ms, velocity = 0
        const frozen1 = interp.sample(1450)!;
        assert.ok(Math.abs(frozen1.players[0].x - 420) < 1e-6);
        assert.equal(frozen1.players[0].vx, 0);
        assert.ok(Math.abs(frozen1.ball.x - 510) < 1e-6);
        assert.equal(frozen1.ball.vx, 0);

        // Further time passes -> stays frozen at the exact same position
        const frozen2 = interp.sample(2000)!;
        assert.ok(Math.abs(frozen2.players[0].x - 420) < 1e-6);
        assert.ok(Math.abs(frozen2.ball.x - 510) < 1e-6);
    });

    it("never interpolates across phase transitions or large teleports", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            teleportThreshold: 150,
        });

        // Pre-reset snapshot (GOAL_SCORED with ball in right goal)
        interp.push(
            makeSnapshot({
                tick: 10,
                serverTimeMs: 1000,
                phase: GameState.GOAL_SCORED,
                ball: {
                    x: Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 10,
                    y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
                    vx: 0,
                    vy: 0,
                },
                score: { left: 1, right: 0 },
            }),
            1000
        );
        // Post-reset snapshot (PLAYING with ball back at kickoff center)
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        interp.push(
            makeSnapshot({
                tick: 13,
                serverTimeMs: 1050,
                phase: GameState.PLAYING,
                ball: { x: centerX, y: centerY, vx: 0, vy: 0 },
                score: { left: 1, right: 0 },
            }),
            1050
        );

        // Midpoint renderTime = 1025: must snap to A (GOAL_SCORED), NOT blend ball across pitch
        const mid = interp.sample(1125)!;
        assert.equal(mid.phase, GameState.GOAL_SCORED);
        assert.equal(mid.ball.x, Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 10);

        // Once renderTime reaches 1050: snaps cleanly to B (PLAYING at center)
        const after = interp.sample(1150)!;
        assert.equal(after.phase, GameState.PLAYING);
        assert.equal(after.ball.x, centerX);

        // Same-phase teleport (> 150 units) also snaps cleanly
        interp.push(
            makeSnapshot({
                tick: 16,
                serverTimeMs: 1100,
                phase: GameState.PLAYING,
                ball: { x: centerX + 300, y: centerY, vx: 0, vy: 0 },
                score: { left: 1, right: 0 },
            }),
            1100
        );
        const teleportMid = interp.sample(1175)!; // renderTime = 1075 (t = 0.5)
        assert.equal(teleportMid.ball.x, centerX + 300);
    });

    it("handles players joining and leaving cleanly without interpolating from origin", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });

        interp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                players: [
                    { id: "p1", team: "RED", x: 300, y: 400, vx: 0, vy: 0 },
                    { id: "p_left", team: "BLUE", x: 800, y: 400, vx: 0, vy: 0 },
                ],
            }),
            1000
        );
        interp.push(
            makeSnapshot({
                tick: 4,
                serverTimeMs: 1050,
                players: [
                    { id: "p1", team: "RED", x: 320, y: 400, vx: 0, vy: 0 },
                    { id: "p_joined", team: "BLUE", x: 900, y: 350, vx: 0, vy: 0 },
                ],
            }),
            1050
        );

        // renderTime = 1025 (t = 0.5)
        const out = interp.sample(1125)!;
        assert.equal(out.players.length, 2);
        const p1 = out.players.find((p) => p.id === "p1")!;
        const pJoined = out.players.find((p) => p.id === "p_joined")!;
        const pLeft = out.players.find((p) => p.id === "p_left");

        assert.equal(pLeft, undefined, "Departed player must be removed");
        assert.ok(Math.abs(p1.x - 310) < 1e-6);
        assert.equal(pJoined.x, 900, "Newly joined player snaps at spawn position");
        assert.equal(pJoined.y, 350);
    });

    it("resets buffer and tick state cleanly on disconnect / reconnection", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });

        interp.push(makeSnapshot({ tick: 500, serverTimeMs: 10000 }), 10000);
        assert.ok(interp.sample(10100));

        interp.reset();
        assert.equal(interp.getBufferedCount(), 0);
        assert.equal(interp.getLastAcceptedTick(), -1);
        assert.equal(interp.getLastRenderTimeMs(), null);
        assert.equal(interp.sample(10200), null);

        // New match starting at tick 1 is accepted cleanly without old tick rejection
        assert.equal(
            interp.push(makeSnapshot({ tick: 1, serverTimeMs: 50 }), 20000),
            true
        );
        const fresh = interp.sample(20100)!;
        assert.equal(fresh.tick, 1);
    });

    it("recovers smoothly when snapshots resume after a network gap", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });

        interp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                ball: { x: 400, y: 400, vx: 100, vy: 0 },
            }),
            1000
        );

        // Starvation for 400 ms -> frozen
        const frozen = interp.sample(1500)!;
        assert.equal(frozen.ball.vx, 0);

        // Snapshots resume at serverTimeMs = 1500 and 1550
        interp.push(
            makeSnapshot({
                tick: 31,
                serverTimeMs: 1500,
                ball: { x: 500, y: 400, vx: 100, vy: 0 },
            }),
            1500
        );
        interp.push(
            makeSnapshot({
                tick: 34,
                serverTimeMs: 1550,
                ball: { x: 520, y: 400, vx: 100, vy: 0 },
            }),
            1550
        );

        // renderTime = 1525 (halfway between 1500 and 1550)
        const recovered = interp.sample(1625)!;
        assert.ok(Math.abs(recovered.ball.x - 510) < 1e-6);
        assert.equal(recovered.ball.vx, 100);
    });

    it("never moves renderTime backwards under jitter or clock-gap drift", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            clockGapDriftMs: 5, // exaggerated drift to stress monotonic guarantee
        });

        interp.push(makeSnapshot({ tick: 1, serverTimeMs: 1000 }), 1000);
        interp.push(makeSnapshot({ tick: 4, serverTimeMs: 1050 }), 1080); // delayed by 30 ms
        interp.push(makeSnapshot({ tick: 7, serverTimeMs: 1100 }), 1140); // delayed by 40 ms

        const t1 = interp.sample(1130)!.serverTimeMs!;
        // Even if another delayed packet nudges clockGap upward, renderTime must not decrease
        interp.push(makeSnapshot({ tick: 10, serverTimeMs: 1150 }), 1220);
        const t2 = interp.sample(1131)!.serverTimeMs!;

        assert.ok(t2 >= t1, `Expected monotonic renderTime: ${t2} >= ${t1}`);
    });

    it("clamps extrapolated entities inside goal pockets without snapping horizontally onto the pitch", () => {
        const goalTop =
            Field.WORLD_MARGIN_Y + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + Field.GOAL_WIDTH;
        const leftGoalBack = Field.WORLD_MARGIN_X - Field.GOAL_DEPTH;
        const rightGoalBack =
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + Field.GOAL_DEPTH;

        // 1. Ball extrapolating inside the left goal pocket past the upper goal wall
        const leftInterp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });
        leftInterp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                ball: {
                    x: Field.WORLD_MARGIN_X - 25,
                    y: goalTop + Ball.BALL_RADIUS + 5,
                    vx: 0,
                    vy: -250,
                },
            }),
            1000
        );
        const leftOut = leftInterp.sample(1200)!; // 100 ms extrapolation
        assert.equal(
            leftOut.ball.x,
            Field.WORLD_MARGIN_X - 25,
            "Ball must stay horizontally inside the left goal pocket"
        );
        assert.equal(
            leftOut.ball.y,
            goalTop + Ball.BALL_RADIUS,
            "Ball Y must clamp to the upper goal boundary + radius"
        );

        // 2. Ball extrapolating inside the right goal pocket past the lower goal wall
        const rightInterp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });
        rightInterp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                ball: {
                    x: Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 25,
                    y: goalBottom - Ball.BALL_RADIUS - 5,
                    vx: 0,
                    vy: 250,
                },
            }),
            1000
        );
        const rightOut = rightInterp.sample(1200)!;
        assert.equal(
            rightOut.ball.x,
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 25,
            "Ball must stay horizontally inside the right goal pocket"
        );
        assert.equal(
            rightOut.ball.y,
            goalBottom - Ball.BALL_RADIUS,
            "Ball Y must clamp to the lower goal boundary - radius"
        );

        // 3. Player extrapolating diagonally inside the left goal pocket
        const playerGoalInterp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });
        playerGoalInterp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                players: [
                    {
                        id: "p1",
                        team: "RED",
                        x: Field.WORLD_MARGIN_X - 25,
                        y: goalTop + Player.PLAYER_RADIUS + 5,
                        vx: -300,
                        vy: -250,
                    },
                ],
            }),
            1000
        );
        const playerGoalOut = playerGoalInterp.sample(1200)!;
        assert.equal(
            playerGoalOut.players[0].x,
            leftGoalBack + Player.PLAYER_RADIUS,
            "Player X must clamp to left goal back wall + radius"
        );
        assert.equal(
            playerGoalOut.players[0].y,
            goalTop + Player.PLAYER_RADIUS,
            "Player Y must clamp to upper goal wall + radius"
        );

        // 4. Normal pitch-boundary clamping outside goal pockets
        const pitchInterp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });
        pitchInterp.push(
            makeSnapshot({
                tick: 1,
                serverTimeMs: 1000,
                players: [
                    {
                        id: "p1",
                        team: "RED",
                        x: Field.WORLD_MARGIN_X + Player.PLAYER_RADIUS + 5,
                        y: Field.WORLD_MARGIN_Y + Player.PLAYER_RADIUS + 5,
                        vx: -300,
                        vy: -300,
                    },
                ],
                ball: {
                    x: rightGoalBack - Ball.BALL_RADIUS - 5,
                    y: goalTop + Ball.BALL_RADIUS + 5,
                    vx: 300,
                    vy: 0,
                },
            }),
            1000
        );
        const pitchOut = pitchInterp.sample(1200)!;
        assert.equal(
            pitchOut.players[0].x,
            Field.WORLD_MARGIN_X + Player.PLAYER_RADIUS
        );
        assert.equal(
            pitchOut.players[0].y,
            Field.WORLD_MARGIN_Y + Player.PLAYER_RADIUS
        );
        assert.equal(
            pitchOut.ball.x,
            rightGoalBack - Ball.BALL_RADIUS,
            "Ball inside right goal clamps to right goal back wall - radius"
        );
    });

    it("aligns per-player lastProcessedInputSeq with discrete snapshot selection without cross-player leakage", () => {
        const interp = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });

        interp.push(
            makeSnapshot({
                tick: 10,
                serverTimeMs: 1000,
                players: [
                    {
                        id: "p1",
                        team: "RED",
                        x: 300,
                        y: 400,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 4,
                    },
                    {
                        id: "p2",
                        team: "BLUE",
                        x: 800,
                        y: 400,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 12,
                    },
                ],
            }),
            1000
        );
        interp.push(
            makeSnapshot({
                tick: 13,
                serverTimeMs: 1050,
                players: [
                    {
                        id: "p1",
                        team: "RED",
                        x: 320,
                        y: 400,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 6,
                    },
                    {
                        id: "p2",
                        team: "BLUE",
                        x: 780,
                        y: 400,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 15,
                    },
                    {
                        id: "p3_new",
                        team: "RED",
                        x: 250,
                        y: 350,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 2,
                    },
                ],
            }),
            1050
        );

        // t < 1 (renderTime = 1025, t = 0.5): existing players use A's ack, new player falls back to B's ack
        const mid = interp.sample(1125)!;
        assert.equal(mid.players.find((p) => p.id === "p1")?.lastProcessedInputSeq, 4);
        assert.equal(mid.players.find((p) => p.id === "p2")?.lastProcessedInputSeq, 12);
        assert.equal(mid.players.find((p) => p.id === "p3_new")?.lastProcessedInputSeq, 2);

        // t >= 1 (renderTime = 1050): all players use B's ack, no cross-player leakage
        const atB = interp.sample(1150)!;
        assert.equal(atB.players.find((p) => p.id === "p1")?.lastProcessedInputSeq, 6);
        assert.equal(atB.players.find((p) => p.id === "p2")?.lastProcessedInputSeq, 15);
        assert.equal(atB.players.find((p) => p.id === "p3_new")?.lastProcessedInputSeq, 2);
    });
});
