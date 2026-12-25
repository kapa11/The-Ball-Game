import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";

const NEUTRAL: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

function makeSnapshot(
    overrides: Partial<SimulationSnapshot> = {}
): SimulationSnapshot {
    return {
        players: [
            {
                id: "local-1",
                team: "RED",
                x: Field.WORLD_MARGIN_X + 200,
                y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
                vx: 0,
                vy: 0,
                lastProcessedInputSeq: 0,
            },
            {
                id: "remote-2",
                team: "BLUE",
                x: Field.WORLD_MARGIN_X + 800,
                y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
                vx: 0,
                vy: 0,
                lastProcessedInputSeq: 0,
            },
        ],
        ball: {
            x: Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2,
            y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
            vx: 0,
            vy: 0,
        },
        score: { left: 0, right: 0 },
        timer: 1,
        durationSeconds: 300,
        remainingSeconds: 299,
        goalLimit: 5,
        tick: 1,
        serverTimeMs: 1000,
        phase: GameState.PLAYING,
        ...overrides,
    };
}

describe("M8.4 Client-Side Local Player Prediction", () => {
    it("predicts immediate local movement matching shared Player.update() physics", () => {
        const predictor = new LocalPlayerPredictor();
        const initial = makeSnapshot();
        predictor.syncFromAuthoritativeSnapshot(initial, "local-1");

        const refPlayer = new Player();
        refPlayer.physicsPosition = new Vector2(
            initial.players[0].x,
            initial.players[0].y
        );
        const refField = new Field();

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };

        // 10 ticks of acceleration
        for (let i = 0; i < 10; i++) {
            assert.equal(predictor.update(1 / 60, moveRight), 1);
            refPlayer.update(1 / 60, moveRight);
            CollisionSystem.resolveBodyBoundaryCollision(
                refPlayer,
                refField.boundary,
                Game.PLAYER_WALL_RESTITUTION
            );
        }

        const state = predictor.getPredictedState()!;
        assert.ok(state.x > initial.players[0].x, "Local player moved immediately");
        assert.ok(Math.abs(state.x - refPlayer.physicsPosition.x) < 1e-9);
        assert.ok(Math.abs(state.y - refPlayer.physicsPosition.y) < 1e-9);
        assert.ok(Math.abs(state.vx - refPlayer.velocity.x) < 1e-9);
        assert.ok(Math.abs(state.vy - refPlayer.velocity.y) < 1e-9);
    });

    it("enforces acceleration, MAX_SPEED clamping, deceleration, and diagonal normalization", () => {
        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(makeSnapshot(), "local-1");

        // Hold diagonal (up + right) for 1 second -> reaches MAX_SPEED with equal |vx| === |vy|
        const diag: PlayerInput = { ...NEUTRAL, up: true, right: true };
        for (let i = 0; i < 60; i++) {
            predictor.update(1 / 60, diag);
        }

        const atMax = predictor.getPredictedState()!;
        const speed = Math.hypot(atMax.vx, atMax.vy);
        assert.ok(
            Math.abs(speed - Player.MAX_SPEED) < 1e-6,
            `Expected diagonal speed ${Player.MAX_SPEED}, got ${speed}`
        );
        assert.ok(
            Math.abs(atMax.vx - -atMax.vy) < 1e-6,
            "Diagonal components must be normalized equally"
        );

        // Release keys -> decelerates cleanly to 0
        for (let i = 0; i < 30; i++) {
            predictor.update(1 / 60, NEUTRAL);
        }
        const stopped = predictor.getPredictedState()!;
        assert.equal(stopped.vx, 0);
        assert.equal(stopped.vy, 0);
    });

    it("produces identical results across different frame rates via fixed 1/60s accumulator", () => {
        const p60 = new LocalPlayerPredictor();
        const p120 = new LocalPlayerPredictor();
        const p30 = new LocalPlayerPredictor();
        const snap = makeSnapshot();

        p60.syncFromAuthoritativeSnapshot(snap, "local-1");
        p120.syncFromAuthoritativeSnapshot(snap, "local-1");
        p30.syncFromAuthoritativeSnapshot(snap, "local-1");

        const input: PlayerInput = { ...NEUTRAL, right: true, down: true };

        // Simulate 0.5 seconds at 60 Hz, 120 Hz, and 30 Hz (exact multiples of 1/60)
        for (let i = 0; i < 30; i++) p60.update(1 / 60, input);
        for (let i = 0; i < 60; i++) p120.update(1 / 120, input);
        for (let i = 0; i < 15; i++) p30.update(1 / 30, input);

        const s60 = p60.getPredictedState()!;
        const s120 = p120.getPredictedState()!;
        const s30 = p30.getPredictedState()!;

        assert.ok(Math.abs(s60.x - s120.x) < 1e-6);
        assert.ok(Math.abs(s60.y - s120.y) < 1e-6);
        assert.ok(Math.abs(s60.x - s30.x) < 1e-6);
        assert.ok(Math.abs(s60.y - s30.y) < 1e-6);
    });

    it("respects pitch boundaries and allows entering goal pockets without escaping", () => {
        const predictor = new LocalPlayerPredictor();
        const goalCentreY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Place near top-left pitch corner (outside goal mouth) and run up-left
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                players: [
                    {
                        id: "local-1",
                        team: "RED",
                        x: Field.WORLD_MARGIN_X + 30,
                        y: Field.WORLD_MARGIN_Y + 30,
                        vx: 0,
                        vy: 0,
                    },
                ],
            }),
            "local-1"
        );
        for (let i = 0; i < 60; i++) {
            predictor.update(1 / 60, { ...NEUTRAL, left: true, up: true });
        }
        const corner = predictor.getPredictedState()!;
        assert.ok(
            corner.x >= Field.WORLD_MARGIN_X + Player.PLAYER_RADIUS - 0.5,
            `Player escaped left pitch wall: ${corner.x}`
        );
        assert.ok(
            corner.y >= Field.WORLD_MARGIN_Y + Player.PLAYER_RADIUS - 0.5,
            `Player escaped top pitch wall: ${corner.y}`
        );

        // Place inside left goal mouth and run left into goal pocket
        predictor.reset();
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                players: [
                    {
                        id: "local-1",
                        team: "RED",
                        x: Field.WORLD_MARGIN_X + 10,
                        y: goalCentreY,
                        vx: 0,
                        vy: 0,
                    },
                ],
            }),
            "local-1"
        );
        for (let i = 0; i < 60; i++) {
            predictor.update(1 / 60, { ...NEUTRAL, left: true });
        }
        const inGoal = predictor.getPredictedState()!;
        assert.ok(
            inGoal.x < Field.WORLD_MARGIN_X,
            "Player should be able to enter left goal pocket"
        );
        assert.ok(
            inGoal.x >=
                Field.WORLD_MARGIN_X - Field.GOAL_DEPTH + Player.PLAYER_RADIUS - 0.5,
            "Player must stop at left goal back wall"
        );
    });

    it("caps catch-up steps on browser stalls and prevents unbounded bursts", () => {
        const predictor = new LocalPlayerPredictor({ maxStepsPerUpdate: 5 });
        predictor.syncFromAuthoritativeSnapshot(makeSnapshot(), "local-1");

        // 0.5s browser stall (~30 ticks worth) -> capped at 5 steps
        const steps = predictor.update(0.5, { ...NEUTRAL, right: true });
        assert.equal(steps, 5);

        // Next normal 1/60s frame runs cleanly as 1 step (no lingering debt burst)
        const nextSteps = predictor.update(1 / 60, { ...NEUTRAL, right: true });
        assert.equal(nextSteps, 1);
    });

    it("resets cleanly, snaps on phase changes, and does not predict outside PLAYING", () => {
        const predictor = new LocalPlayerPredictor();
        const snap = makeSnapshot({ tick: 1 });
        predictor.syncFromAuthoritativeSnapshot(snap, "local-1");

        for (let i = 0; i < 30; i++) {
            predictor.update(1 / 60, { ...NEUTRAL, right: true }, 1, 1000 + i * 17);
        }
        assert.ok(predictor.getPredictedState()!.x > snap.players[0].x + 50);

        // GOAL_SCORED phase snaps to authoritative coordinates, clears history, and halts prediction
        const goalSnap = makeSnapshot({ tick: 2, phase: GameState.GOAL_SCORED });
        predictor.syncFromAuthoritativeSnapshot(goalSnap, "local-1");
        assert.equal(predictor.getPredictedState()!.x, goalSnap.players[0].x);
        assert.equal(predictor.getPendingInputCount(), 0);
        assert.equal(predictor.update(1 / 60, { ...NEUTRAL, right: true }, 2, 2000), 0);

        // Reset clears initialization cleanly
        predictor.reset();
        assert.equal(predictor.isInitialized(), false);
        assert.equal(predictor.getPredictedState(), null);
    });

    it("composes predicted local player with interpolated remote players and ball without mutating snapshots", () => {
        const interpolator = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });
        const predictor = new LocalPlayerPredictor();

        const s1 = Object.freeze(
            makeSnapshot({
                tick: 10,
                serverTimeMs: 1000,
                players: [
                    Object.freeze({
                        id: "local-1",
                        team: "RED",
                        x: 300,
                        y: 400,
                        vx: 0,
                        vy: 0,
                    }),
                    Object.freeze({
                        id: "remote-2",
                        team: "BLUE",
                        x: 800,
                        y: 400,
                        vx: -100,
                        vy: 0,
                    }),
                ],
                ball: Object.freeze({ x: 315, y: 400, vx: 100, vy: 0 }),
            })
        );
        const s2 = Object.freeze(
            makeSnapshot({
                tick: 13,
                serverTimeMs: 1050,
                players: [
                    Object.freeze({
                        id: "local-1",
                        team: "RED",
                        x: 300,
                        y: 400,
                        vx: 0,
                        vy: 0,
                    }),
                    Object.freeze({
                        id: "remote-2",
                        team: "BLUE",
                        x: 780,
                        y: 400,
                        vx: -100,
                        vy: 0,
                    }),
                ],
                ball: Object.freeze({ x: 355, y: 400, vx: 100, vy: 0 }),
            })
        );

        predictor.syncFromAuthoritativeSnapshot(s1, "local-1");
        interpolator.push(s1, 1000);
        interpolator.push(s2, 1050);

        // Predict local movement + kick=true (kick must NOT move ball!)
        for (let i = 0; i < 6; i++) {
            predictor.update(1 / 60, { ...NEUTRAL, right: true, kick: true });
        }

        // Interpolate halfway between s1 and s2 (t = 0.5)
        const interp = interpolator.sample(1125)!;
        const interpRemoteX = interp.players.find((p) => p.id === "remote-2")!.x;
        const interpBallX = interp.ball.x;

        const composed = predictor.composeSnapshot(interp)!;
        const localOut = composed.players.find((p) => p.id === "local-1")!;
        const remoteOut = composed.players.find((p) => p.id === "remote-2")!;

        // Local player uses predicted coordinates (> 300)
        assert.ok(localOut.x > 300);
        assert.equal(localOut.x, predictor.getPredictedState()!.x);

        // Remote player and ball remain strictly at interpolated coordinates (untouched by prediction/kick)
        assert.equal(remoteOut.x, interpRemoteX);
        assert.equal(remoteOut.x, 790);
        assert.equal(composed.ball.x, interpBallX);
        assert.equal(composed.ball.x, 335);

        // Original interpolated snapshot was NOT mutated
        assert.equal(
            interp.players.find((p) => p.id === "local-1")!.x,
            300
        );
    });

    it("keeps local player visible even when temporarily absent from the interpolated snapshot", () => {
        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(makeSnapshot(), "local-1");
        predictor.update(1 / 60, { ...NEUTRAL, right: true });

        // Interpolated snapshot only has remote-2 (e.g. pre-join buffered frame)
        const interpWithoutLocal = makeSnapshot({
            players: [
                {
                    id: "remote-2",
                    team: "BLUE",
                    x: 800,
                    y: 400,
                    vx: 0,
                    vy: 0,
                },
            ],
        });

        const composed = predictor.composeSnapshot(interpWithoutLocal)!;
        assert.equal(composed.players.length, 2);
        const localOut = composed.players.find((p) => p.id === "local-1");
        assert.ok(localOut);
        assert.equal(localOut.x, predictor.getPredictedState()!.x);
    });
});
