import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import { InputTransmitter } from "../../../client/src/input/InputTransmitter.ts";
import { LocalBallShadow } from "../../../client/src/network/LocalBallShadow.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

const NEUTRAL: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

function makeSnapshot(
    overrides: Partial<SimulationSnapshot> & {
        tick: number;
        serverTimeMs?: number;
    }
): SimulationSnapshot {
    return {
        players: [
            { id: "p1", team: "RED", x: 300, y: 400, vx: 0, vy: 0 },
            { id: "p2", team: "BLUE", x: 900, y: 400, vx: 0, vy: 0 },
        ],
        ball: {
            x: Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2,
            y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
            vx: 0,
            vy: 0,
        },
        score: { left: 0, right: 0 },
        timer: 10,
        durationSeconds: 300,
        remainingSeconds: 290,
        goalLimit: 5,
        phase: GameState.PLAYING,
        serverTimeMs: 1_000,
        ...overrides,
    };
}

function makeIdentity(index: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000070${index}`,
        userId: `11111111-1111-4111-8111-11111111070${index}`,
        username: `ballshadow_${index}`,
        displayName: `BallShadow ${index}`,
    };
}

describe("M8.6.5 LocalBallShadow", () => {
    it("predicts forward from fresh authoritative ball state using shared Ball + Field boundary physics", () => {
        const shadow = new LocalBallShadow();
        const startX = Field.WORLD_MARGIN_X + 400;
        const startY = Field.WORLD_MARGIN_Y + 18; // close to top pitch wall to exercise boundary rebound
        const startVx = 240;
        const startVy = -300;

        // Reference shared physics stepping
        const refBall = new Ball();
        const refField = new Field();
        refBall.physicsPosition = new Vector2(startX, startY);
        refBall.velocity = new Vector2(startVx, startVy);

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                serverTimeMs: 1_000,
                ball: { x: startX, y: startY, vx: startVx, vy: startVy },
            }),
            2_000
        );

        // Advance 4 fixed 1/60s steps (~66.67 ms <= 100 ms maxPredictionMs)
        for (let step = 1; step <= 4; step++) {
            refBall.update(1 / 60);
            CollisionSystem.resolveBallBoundaryCollision(
                refBall,
                refField.boundary,
                Game.WALL_RESTITUTION
            );
            shadow.update(1 / 60, 2_000 + step * (1000 / 60), null);
        }

        const sim = shadow.getSimulatedState()!;
        const rendered = shadow.getRenderedState()!;

        assert.ok(Math.abs(sim.x - refBall.physicsPosition.x) < 1e-6);
        assert.ok(Math.abs(sim.y - refBall.physicsPosition.y) < 1e-6);
        assert.ok(Math.abs(sim.vx - refBall.velocity.x) < 1e-6);
        assert.ok(Math.abs(sim.vy - refBall.velocity.y) < 1e-6);
        // Confirm top-wall rebound actually occurred (vy flipped positive)
        assert.ok(sim.vy > 0, `Expected top-wall bounce vy > 0, got ${sim.vy}`);
        assert.ok(
            Math.abs(rendered.x - sim.x) < 1e-6
        );
        assert.ok(
            Math.abs(rendered.y - sim.y) < 1e-6
        );
    });

    it("A. advances by snapshot-relative elapsed time without mid-frame over-advance and matches across 60 Hz, 60.5 Hz, 120 Hz, and variable frame rates", () => {
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // 1. Mid-frame snapshot arrival regression:
        //    rAF runs at 1016.67 ms with dt = 1/60, but snapshot arrived at 1015.0 ms (only 1.67 ms earlier).
        const midFrameShadow = new LocalBallShadow();
        midFrameShadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 2,
                ball: { x: 500, y: centerY, vx: 300, vy: 0 },
            }),
            1_015.0
        );
        midFrameShadow.update(1 / 60, 1_016.67, null);
        const afterMidFrame = midFrameShadow.getRenderedState()!;
        // Exact 1.67 ms at ~300 u/s is ~0.50 units (NOT 5.0 units from a full 16.67 ms over-advance!).
        const expectedMidDelta = (300 - Ball.DECELERATION * 0.00167) * 0.00167;
        assert.ok(
            Math.abs(afterMidFrame.x - (500 + expectedMidDelta)) < 0.05,
            `Mid-frame snapshot must advance by ~1.67 ms (~${expectedMidDelta.toFixed(2)} u), got ${(afterMidFrame.x - 500).toFixed(2)} u`
        );

        // 2. Compare 60 Hz (16.67 ms), 60.5 Hz (16.5 ms), 120 Hz (8.33 ms), and variable frame rates
        //    across a 30 Hz authoritative snapshot stream over 100 ms (3 snapshots, 6 physics ticks).
        const runAtFrameSchedule = (frameDtsMs: number[]) => {
            const shadow = new LocalBallShadow();
            const refBall = new Ball();
            const refField = new Field();
            refBall.physicsPosition = new Vector2(400, centerY);
            refBall.velocity = new Vector2(360, 0);

            // Precompute 30 Hz authoritative snapshots at t = 0, 33.33, 66.67, 100 ms (ticks 0, 2, 4, 6)
            const snapshots: Array<{ recvAtMs: number; snap: SimulationSnapshot }> = [
                {
                    recvAtMs: 1_000,
                    snap: makeSnapshot({
                        tick: 1,
                        ball: {
                            x: refBall.physicsPosition.x,
                            y: refBall.physicsPosition.y,
                            vx: refBall.velocity.x,
                            vy: refBall.velocity.y,
                        },
                    }),
                },
            ];
            for (let tick = 1; tick <= 6; tick++) {
                refBall.update(1 / 60);
                CollisionSystem.resolveBallBoundaryCollision(
                    refBall,
                    refField.boundary,
                    Game.WALL_RESTITUTION
                );
                if (tick % 2 === 0) {
                    snapshots.push({
                        recvAtMs: 1_000 + tick * (1000 / 60),
                        snap: makeSnapshot({
                            tick: 1 + tick,
                            ball: {
                                x: refBall.physicsPosition.x,
                                y: refBall.physicsPosition.y,
                                vx: refBall.velocity.x,
                                vy: refBall.velocity.y,
                            },
                        }),
                    });
                }
            }

            let nextSnap = 0;
            let nowMs = 1_000;
            shadow.syncFromAuthoritativeSnapshot(
                snapshots[nextSnap++].snap,
                1_000
            );

            let maxVisualErr = 0;
            let idx = 0;
            while (nowMs < 1_100 - 1e-6) {
                const rawStepMs = frameDtsMs[idx % frameDtsMs.length];
                idx += 1;
                const stepMs = Math.min(rawStepMs, 1_100 - nowMs);
                nowMs += stepMs;

                while (
                    nextSnap < snapshots.length &&
                    snapshots[nextSnap].recvAtMs <= nowMs + 1e-6
                ) {
                    const pkt = snapshots[nextSnap++];
                    shadow.syncFromAuthoritativeSnapshot(
                        pkt.snap,
                        pkt.recvAtMs
                    );
                    const off = shadow.getVisualOffset();
                    maxVisualErr = Math.max(
                        maxVisualErr,
                        Math.hypot(off.x, off.y)
                    );
                }

                shadow.update(stepMs / 1000, nowMs, null);
            }

            return {
                finalX: shadow.getSimulatedState()!.x,
                renderedX: shadow.getRenderedState()!.x,
                maxVisualErr,
            };
        };

        const r60 = runAtFrameSchedule([1000 / 60]);
        const r605 = runAtFrameSchedule([16.5]);
        const r120 = runAtFrameSchedule([1000 / 120]);
        const rVar = runAtFrameSchedule([7.2, 19.4, 11.1, 16.5, 8.9, 14.3]);

        // Equal simulated advancement at t = 100 ms regardless of display refresh rate
        assert.ok(Math.abs(r605.finalX - r60.finalX) < 1e-4);
        assert.ok(Math.abs(r120.finalX - r60.finalX) < 1e-4);
        assert.ok(Math.abs(rVar.finalX - r60.finalX) < 1e-4);

        // No half-speed judder: visual correction errors on 30 Hz syncs stay tiny (< 3 units)
        assert.ok(
            r605.maxVisualErr < 3,
            `60.5 Hz must not suffer half-speed judder, maxVisualErr=${r605.maxVisualErr}`
        );
        assert.ok(
            r120.maxVisualErr < 3,
            `120 Hz must stay smooth across 30 Hz syncs, maxVisualErr=${r120.maxVisualErr}`
        );
        assert.ok(
            rVar.maxVisualErr < 3,
            `Variable frame rate must stay smooth across 30 Hz syncs, maxVisualErr=${rVar.maxVisualErr}`
        );
    });

    it("B. separates authoritative visualOffset from local contactOffset (audit remote-kick regression, oblique contact, center overlap)", () => {
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // 1. Exact audit regression scenario:
        //    Ball at x=500 -> remote kick moves authoritative ball to x=560 (vx=450),
        //    leaving visualOffset = -60. Local player at x=485 touches baseX (~500) during blend.
        const shadow = new LocalBallShadow();
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 500, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                ball: { x: 560, y: centerY, vx: 450, vy: 0 },
            }),
            1_033.33
        );
        assert.equal(shadow.getVisualOffset().x, -60);
        const beforeContactX = shadow.getRenderedState()!.x;
        assert.equal(beforeContactX, 500);

        // Next frame (2 ms later so baseX is still ~500 while local player is at x=485)
        shadow.update(0.002, 1_035.33, { x: 485, y: centerY });
        const afterContactX = shadow.getRenderedState()!.x;

        // Must NOT teleport +25 units toward 535: visualOffset (~-57.9) stays intact,
        // and only ~10 units of contact de-penetration apply (total ~510, NOT >= 535!).
        assert.ok(
            afterContactX < 515,
            `Single-frame teleport detected during blend: before=${beforeContactX}, after=${afterContactX}`
        );
        assert.ok(
            afterContactX >= 485 + Player.PLAYER_RADIUS + Ball.BALL_RADIUS - 0.1,
            `Expected clean local de-penetration to >= 510, got ${afterContactX}`
        );
        assert.ok(
            shadow.getVisualOffset().x < -50,
            `Authoritative visualOffset must not be clamped away by contact push, got ${shadow.getVisualOffset().x}`
        );
        assert.ok(
            Math.hypot(shadow.getContactOffset().x, shadow.getContactOffset().y) <=
                Player.PLAYER_RADIUS + Ball.BALL_RADIUS + 1e-6
        );

        // 2. Oblique / diagonal approach: player at (-12, -9) from ball -> dist=15, overlap=10 along (0.8, 0.6)
        const diagShadow = new LocalBallShadow();
        diagShadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        diagShadow.update(1 / 60, 1_016.67, { x: 600 - 12, y: centerY - 9 });
        const diagRendered = diagShadow.getRenderedState()!;
        assert.ok(Math.abs(diagRendered.x - 608) < 1e-5);
        assert.ok(Math.abs(diagRendered.y - (centerY + 6)) < 1e-5);

        // 3. Exact center overlap (dx = 0, dy = 0): must remain finite with zero NaN
        diagShadow.update(1 / 60, 1_033.33, { x: 600, y: centerY });
        const centerRendered = diagShadow.getRenderedState()!;
        assert.ok(Number.isFinite(centerRendered.x));
        assert.ok(Number.isFinite(centerRendered.y));
    });

    it("D. ignores NaN and Infinity in both localPlayerPos and authoritative snapshot fields", () => {
        const shadow = new LocalBallShadow();
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Invalid initial snapshot fields are rejected cleanly
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: Number.NaN, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        assert.equal(shadow.isActive(), false);

        // Valid baseline
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 2,
                ball: { x: 500, y: centerY, vx: 120, vy: 0 },
            }),
            1_000
        );
        assert.equal(shadow.isActive(), true);

        // Non-finite localPlayerPos values must not contaminate position or offsets
        const badPositions = [
            { x: Number.NaN, y: centerY },
            { x: 500, y: Number.NaN },
            { x: Number.POSITIVE_INFINITY, y: centerY },
            { x: 500, y: Number.NEGATIVE_INFINITY },
        ];
        for (let i = 0; i < badPositions.length; i++) {
            shadow.update(
                1 / 60,
                1_000 + (i + 1) * (1000 / 60),
                badPositions[i]
            );
            const r = shadow.getRenderedState()!;
            const s = shadow.getSimulatedState()!;
            assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y));
            assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y));
            assert.ok(
                Number.isFinite(shadow.getVisualOffset().x) &&
                    Number.isFinite(shadow.getContactOffset().x)
            );
        }

        // Subsequent invalid authoritative snapshots (Infinity vx, NaN recvAt) are ignored
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 4,
                ball: { x: 510, y: centerY, vx: Number.POSITIVE_INFINITY, vy: 0 },
            }),
            1_080
        );
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 5,
                ball: { x: 510, y: centerY, vx: 0, vy: 0 },
            }),
            Number.NaN
        );
        assert.equal(shadow.getLastSyncedTick(), 2);
    });

    it("C. handles remote player kick reversing ball velocity smoothly in an end-to-end 30 Hz match without affecting LocalPlayerPredictor", () => {
        const oneWayMs = 20;
        let simMs = 1_000;
        const downlink: Array<{
            deliverAtMs: number;
            snapshot: SimulationSnapshot;
        }> = [];

        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => simMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => {
                    downlink.push({
                        deliverAtMs: simMs + oneWayMs,
                        snapshot: snap,
                    });
                },
            },
        });

        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Ball rolling right toward remote player p2, who kicks it sharply left
        const game = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(match.matchId)!.game;
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        game.players.get(p1.playerId)!.body.physicsPosition = new Vector2(
            centerX - 200,
            centerY
        );
        game.players.get(p2.playerId)!.body.physicsPosition = new Vector2(
            centerX + 30,
            centerY
        );
        game.ball.physicsPosition = new Vector2(centerX, centerY);
        game.ball.velocity = new Vector2(180, 0);

        const predictor = new LocalPlayerPredictor();
        const interpolator = new SnapshotInterpolator();
        const ballShadow = new LocalBallShadow();

        const initSnap = mm.getCurrentSnapshot(match.matchId)!;
        predictor.syncFromAuthoritativeSnapshot(initSnap, p1.playerId, simMs + oneWayMs);
        interpolator.push(initSnap, simMs + oneWayMs);
        ballShadow.syncFromAuthoritativeSnapshot(initSnap, simMs + oneWayMs);

        let sawReversal = false;
        let maxSingleFrameJump = 0;
        let prevBallX = initSnap.ball.x;

        for (let step = 1; step <= 30; step++) {
            simMs += 16.67;

            // Remote player p2 kicks the ball at step 5
            if (step === 5) {
                mm.updatePlayerInput(
                    p2.playerId,
                    { ...NEUTRAL, left: true, kick: true },
                    1
                );
            }

            while (
                downlink.length > 0 &&
                downlink[0].deliverAtMs <= simMs + 1e-6
            ) {
                const pkt = downlink.shift()!;
                predictor.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    p1.playerId,
                    pkt.deliverAtMs
                );
                interpolator.push(pkt.snapshot, pkt.deliverAtMs);
                ballShadow.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    pkt.deliverAtMs
                );
            }

            predictor.update(1 / 60, NEUTRAL, 0, simMs);
            ballShadow.update(1 / 60, simMs, predictor.getRenderedPosition());
            assert.equal(mm.advanceMatchClock(match.matchId), 1);

            const rendered = ballShadow.composeSnapshot(
                predictor.composeSnapshot(interpolator.sample(simMs))
            )!;
            if (rendered.ball.vx < -50) {
                sawReversal = true;
            }
            const frameJump = Math.abs(rendered.ball.x - prevBallX);
            maxSingleFrameJump = Math.max(maxSingleFrameJump, frameJump);
            prevBallX = rendered.ball.x;
        }

        assert.equal(sawReversal, true, "Expected remote kick to reverse ball velocity leftward");
        assert.equal(ballShadow.getMetrics().hardSnapCount, 0);
        assert.equal(predictor.getMetrics(simMs).hardSnapCount, 0);
        assert.ok(
            maxSingleFrameJump < 20,
            `Expected smooth remote-kick correction without teleport, maxJump=${maxSingleFrameJump}`
        );
    });

    it("blends smoothly on authoritative correction and sudden velocity reversals, and hard-snaps on large jumps", () => {
        const shadow = new LocalBallShadow();
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Initial ball moving left at -180
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: -180, vy: 0 },
            }),
            1_000
        );
        // Advance 2 ticks (~33.33 ms): ball moves left to ~594
        shadow.update(1 / 60, 1_016.67, null);
        shadow.update(1 / 60, 1_033.33, null);
        const beforeKickX = shadow.getRenderedState()!.x;
        assert.ok(beforeKickX < 600);

        // Sudden velocity reversal: remote player kicked ball right (+420) to x=612
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                ball: { x: 612, y: centerY, vx: 420, vy: 0 },
            }),
            1_033.33
        );

        // Immediately adopts new authoritative velocity while smoothing the ~18-unit position delta
        const simAfterKick = shadow.getSimulatedState()!;
        assert.equal(simAfterKick.vx, 420);
        const offsetAfterKick = shadow.getVisualOffset();
        assert.ok(
            Math.abs(offsetAfterKick.x - (beforeKickX - 612)) < 1e-5,
            "Visual offset must preserve continuity from last rendered position"
        );
        assert.equal(shadow.getMetrics().hardSnapCount, 0);

        // Visual offset decays monotonically toward 0 over subsequent frames
        let prevMag = Math.hypot(offsetAfterKick.x, offsetAfterKick.y);
        for (let i = 1; i <= 20; i++) {
            shadow.update(1 / 60, 1_033.33 + i * (1000 / 60), null);
            const mag = Math.hypot(
                shadow.getVisualOffset().x,
                shadow.getVisualOffset().y
            );
            assert.ok(mag <= prevMag + 1e-9);
            prevMag = mag;
        }
        assert.ok(prevMag < 1.0, `Expected offset < 1.0, got ${prevMag}`);

        // Large jump (> 120 world units) triggers an immediate hard snap (no cross-pitch trailing)
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                ball: { x: 950, y: centerY, vx: 0, vy: 0 },
            }),
            1_400
        );
        assert.equal(shadow.getVisualOffset().x, 0);
        assert.equal(shadow.getRenderedState()!.x, 950);
        assert.equal(shadow.getMetrics().hardSnapCount, 1);
        assert.equal(shadow.getMetrics().largeOffsetSnapCount, 1);
    });

    it("de-penetrates visually against the local player without altering ball velocity or ratcheting past maxContactPush under high RTT", () => {
        const shadow = new LocalBallShadow();
        const ballX = 600;
        const ballY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        const minDist = Player.PLAYER_RADIUS + Ball.BALL_RADIUS; // 25

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: ballX, y: ballY, vx: 0, vy: 0 },
            }),
            1_000
        );

        // Local player runs into the stationary ball (10 units overlap)
        shadow.update(1 / 60, 1_016.67, { x: ballX - 15, y: ballY });
        const rendered1 = shadow.getRenderedState()!;
        assert.ok(
            Math.abs(rendered1.x - (ballX - 15 + minDist)) < 1e-6,
            "Visual ball should be pushed cleanly to the front edge of the local player"
        );
        // Simulated ball physics state and velocity remain untouched (no speculative kick)
        assert.equal(shadow.getSimulatedState()!.x, ballX);
        assert.equal(shadow.getSimulatedState()!.vx, 0);
        assert.equal(shadow.getMetrics().contactDePenetrationFrames, 1);

        // High-RTT anti-ratchet check: 5 stagnant snapshots arrive where server ball
        // stays at x=600 while local player keeps moving forward through x=600.
        // Total visual displacement from x=600 MUST stay <= maxContactPush (25).
        for (let i = 1; i <= 5; i++) {
            shadow.syncFromAuthoritativeSnapshot(
                makeSnapshot({
                    tick: 1 + i * 2,
                    ball: { x: ballX, y: ballY, vx: 0, vy: 0 },
                }),
                1_000 + i * 33.33
            );
            const playerX = ballX - 10 + i * 8;
            shadow.update(1 / 60, 1_000 + i * 33.33 + 16.67, {
                x: playerX,
                y: ballY,
            });
            const rendered = shadow.getRenderedState()!;
            const distFromAuth = Math.hypot(
                rendered.x - ballX,
                rendered.y - ballY
            );
            assert.ok(
                distFromAuth <= minDist + 1e-5,
                `Contact displacement must never ratchet past ${minDist}, got ${distFromAuth}`
            );
        }

        // Player moves away before next snapshot -> contact offset decays smoothly back toward auth ball
        const beforeAwayX = shadow.getRenderedState()!.x;
        const beforeDist = Math.abs(beforeAwayX - ballX);
        assert.ok(beforeDist > 0.5, `Expected non-zero displacement before release, got ${beforeDist}`);
        shadow.update(1 / 60, 1_200, { x: ballX - 100, y: ballY });
        const afterAway1X = shadow.getRenderedState()!.x;
        const afterDist = Math.abs(afterAway1X - ballX);
        assert.ok(
            afterDist < beforeDist && afterDist > 0,
            `Expected smooth decay back toward ${ballX} (not instant snap), before=${beforeAwayX}, after=${afterAway1X}`
        );
    });

    it("freezes cleanly on missing or stale snapshots past maxPredictionMs and resumes when fresh snapshots arrive", () => {
        const shadow = new LocalBallShadow({ maxPredictionMs: 100 });
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 500, y: centerY, vx: 200, vy: 0 },
            }),
            1_000
        );

        // 6 ticks = 100 ms (within cap)
        for (let i = 1; i <= 6; i++) {
            shadow.update(1 / 60, 1_000 + i * (1000 / 60), null);
        }
        const atCap = shadow.getRenderedState()!;
        assert.ok(atCap.x > 515 && atCap.vx > 0);
        assert.equal(shadow.getMetrics().staleFreezeFrames, 0);

        // Network stall: 150 ms and 300 ms past latest snapshot -> frozen, vx=0, position does not drift
        // Also verify a local player walking into a stale frozen ball does NOT push it around.
        shadow.update(1 / 60, 1_150, { x: atCap.x - 5, y: centerY });
        const frozen1 = shadow.getRenderedState()!;
        assert.equal(frozen1.vx, 0);
        assert.equal(frozen1.vy, 0);
        assert.ok(Math.abs(frozen1.x - atCap.x) < 1e-6);

        shadow.update(1 / 60, 1_300, { x: atCap.x - 5, y: centerY });
        const frozen2 = shadow.getRenderedState()!;
        assert.equal(frozen2.vx, 0);
        assert.ok(Math.abs(frozen2.x - atCap.x) < 1e-6);
        assert.equal(shadow.getMetrics().staleFreezeFrames, 2);

        // Fresh snapshot arrives -> unfreezes cleanly
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 15,
                ball: { x: 540, y: centerY, vx: 150, vy: 0 },
            }),
            1_320
        );
        shadow.update(1 / 60, 1_336.67, null);
        assert.ok(shadow.getRenderedState()!.vx > 0);
    });

    it("hard-snaps cleanly across GOAL_SCORED, RESETTING, kickoff PLAYING, and FINISHED transitions", () => {
        const shadow = new LocalBallShadow();
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        const goalBallX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 25;

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                phase: GameState.PLAYING,
                ball: { x: Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - 5, y: centerY, vx: 300, vy: 0 },
            }),
            1_000
        );
        shadow.update(1 / 60, 1_016.67, null);

        // Goal scored: ball inside right goal pocket with zero velocity -> hard snap, stays in goal
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                phase: GameState.GOAL_SCORED,
                score: { left: 1, right: 0 },
                ball: { x: goalBallX, y: centerY, vx: 0, vy: 0 },
            }),
            1_033.33
        );
        assert.equal(shadow.getRenderedState()!.x, goalBallX);
        assert.equal(shadow.getVisualOffset().x, 0);
        assert.equal(shadow.getMetrics().hardSnapCount, 1);

        // Updates during GOAL_SCORED do not advance or apply contact push
        shadow.update(1 / 60, 1_050, { x: goalBallX - 5, y: centerY });
        assert.equal(shadow.getRenderedState()!.x, goalBallX);

        // RESETTING -> PLAYING snaps ball cleanly to kickoff center with zero offset
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 243,
                phase: GameState.RESETTING,
                score: { left: 1, right: 0 },
                ball: { x: centerX, y: centerY, vx: 0, vy: 0 },
            }),
            5_033.33
        );
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 245,
                phase: GameState.PLAYING,
                score: { left: 1, right: 0 },
                ball: { x: centerX, y: centerY, vx: 0, vy: 0 },
            }),
            5_066.67
        );
        assert.equal(shadow.getRenderedState()!.x, centerX);
        assert.equal(shadow.getRenderedState()!.y, centerY);
        assert.equal(shadow.getVisualOffset().x, 0);

        // Phase-boundary consistency: if the delayed interpolated display is still
        // showing GOAL_SCORED (for 75 ms) while the shadow already received kickoff
        // PLAYING, composeSnapshot keeps the visible GOAL_SCORED ball until the
        // displayed phase exits GOAL_SCORED.
        const stillShowingGoal = makeSnapshot({
            tick: 241,
            phase: GameState.GOAL_SCORED,
            score: { left: 1, right: 0 },
            ball: { x: goalBallX, y: centerY, vx: 0, vy: 0 },
        });
        assert.equal(shadow.composeSnapshot(stillShowingGoal), stillShowingGoal);

        const finishedDisplay = makeSnapshot({
            tick: 500,
            phase: GameState.FINISHED,
            score: { left: 5, right: 2 },
            ball: { x: goalBallX, y: centerY, vx: 0, vy: 0 },
        });
        assert.equal(shadow.composeSnapshot(finishedDisplay), finishedDisplay);
    });

    it("never mutates authoritative or base snapshots, rejects stale ticks, and resets cleanly on disconnect", () => {
        const shadow = new LocalBallShadow();
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        const authSnap = Object.freeze(
            makeSnapshot({
                tick: 5,
                ball: Object.freeze({ x: 500, y: centerY, vx: 120, vy: 0 }),
            })
        );
        const baseSnap = Object.freeze(
            makeSnapshot({
                tick: 3,
                ball: Object.freeze({ x: 480, y: centerY, vx: 120, vy: 0 }),
            })
        );

        // Before initialization: composeSnapshot returns baseSnapshot unchanged
        assert.equal(shadow.composeSnapshot(baseSnap), baseSnap);

        shadow.syncFromAuthoritativeSnapshot(authSnap, 1_000);

        // With null localPlayerPos, proximity blend stays at 0 (pass-through baseSnapshot)
        shadow.update(1 / 60, 1_016.67, null);
        assert.equal(shadow.getShadowBlendAlpha(), 0);
        assert.equal(shadow.composeSnapshot(baseSnap), baseSnap);

        // Duplicate and out-of-order ticks are ignored
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 5,
                ball: { x: 999, y: centerY, vx: 0, vy: 0 },
            }),
            1_020
        );
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 4,
                ball: { x: 999, y: centerY, vx: 0, vy: 0 },
            }),
            1_025
        );
        assert.equal(shadow.getLastSyncedTick(), 5);
        assert.ok(shadow.getSimulatedState()!.x < 510);

        // Mid-range localPlayerPos (dist ~160): 0 < alpha < 1 blended overlay without mutation
        shadow.update(1 / 60, 1_033.33, { x: 342, y: centerY });
        const midAlpha = shadow.getShadowBlendAlpha();
        assert.ok(midAlpha > 0 && midAlpha < 1, `Expected 0 < alpha < 1, got ${midAlpha}`);
        const blended = shadow.composeSnapshot(baseSnap)!;
        assert.notEqual(blended, baseSnap);
        assert.equal(baseSnap.ball.x, 480, "Base snapshot must never be mutated");
        assert.equal(authSnap.ball.x, 500, "Authoritative snapshot must never be mutated");
        assert.ok(
            blended.ball.x > baseSnap.ball.x &&
                blended.ball.x < shadow.getRenderedState()!.x,
            "Blended ball should lie strictly between baseSnapshot and shadow"
        );

        // Close-range localPlayerPos (after reset so alpha initializes to 1.0 directly)
        shadow.reset();
        shadow.syncFromAuthoritativeSnapshot(authSnap, 1_000);
        shadow.update(1 / 60, 1_016.67, { x: 460, y: centerY });
        assert.equal(shadow.getShadowBlendAlpha(), 1);
        const composed = shadow.composeSnapshot(baseSnap)!;
        assert.notEqual(composed, baseSnap);
        assert.equal(baseSnap.ball.x, 480, "Base snapshot must never be mutated");
        assert.equal(authSnap.ball.x, 500, "Authoritative snapshot must never be mutated");
        assert.ok(composed.ball.x > 500);
        assert.deepEqual(composed.players, baseSnap.players);

        // Disconnect reset restores pass-through behavior and accepts fresh tick 1
        shadow.reset();
        assert.equal(shadow.isActive(), false);
        assert.equal(shadow.getShadowBlendAlpha(), 0);
        assert.equal(shadow.composeSnapshot(baseSnap), baseSnap);
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            2_000
        );
        assert.equal(shadow.getLastSyncedTick(), 1);
    });

    it("integrates with 30 Hz MatchManager + LocalPlayerPredictor + SnapshotInterpolator without breaking reconciliation and reduces local player-ball overlap", () => {
        const oneWayMs = 20; // 40 ms RTT
        let simMs = 1_000;

        const downlink: Array<{
            deliverAtMs: number;
            snapshot: SimulationSnapshot;
        }> = [];
        const uplink: Array<{
            deliverAtMs: number;
            input: PlayerInput;
            seq: number;
        }> = [];

        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => simMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => {
                    downlink.push({
                        deliverAtMs: simMs + oneWayMs,
                        snapshot: snap,
                    });
                },
            },
        });

        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Place p1 near the stationary center ball so p1 runs directly into and dribbles the ball.
        const game = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(match.matchId)!.game;
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        game.players.get(p1.playerId)!.body.physicsPosition = new Vector2(
            centerX - 60,
            centerY
        );
        game.ball.physicsPosition = new Vector2(centerX, centerY);
        game.ball.velocity = new Vector2(0, 0);

        const transmitter = new InputTransmitter(
            (input, seq) => {
                uplink.push({
                    deliverAtMs: simMs + oneWayMs,
                    input: { ...input },
                    seq,
                });
                return true;
            },
            { heartbeatIntervalMs: 100 }
        );
        const predictor = new LocalPlayerPredictor();
        const interpolator = new SnapshotInterpolator();
        const ballShadow = new LocalBallShadow();

        const initialSnap = mm.getCurrentSnapshot(match.matchId)!;
        const initialRecvAtMs = simMs + oneWayMs;
        predictor.syncFromAuthoritativeSnapshot(
            initialSnap,
            p1.playerId,
            initialRecvAtMs
        );
        interpolator.push(initialSnap, initialRecvAtMs);
        ballShadow.syncFromAuthoritativeSnapshot(initialSnap, initialRecvAtMs);

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const minDist = Player.PLAYER_RADIUS + Ball.BALL_RADIUS; // 25

        let maxOverlapWithoutShadow = 0;
        let maxOverlapWithShadow = 0;

        for (let step = 1; step <= 45; step++) {
            simMs += 16.67;

            while (uplink.length > 0 && uplink[0].deliverAtMs <= simMs + 1e-6) {
                const pkt = uplink.shift()!;
                mm.updatePlayerInput(p1.playerId, pkt.input, pkt.seq);
            }

            while (
                downlink.length > 0 &&
                downlink[0].deliverAtMs <= simMs + 1e-6
            ) {
                const pkt = downlink.shift()!;
                predictor.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    p1.playerId,
                    pkt.deliverAtMs
                );
                interpolator.push(pkt.snapshot, pkt.deliverAtMs);
                ballShadow.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    pkt.deliverAtMs
                );
            }

            transmitter.sendIfNeeded(moveRight, simMs);
            predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), simMs);
            ballShadow.update(1 / 60, simMs, predictor.getRenderedPosition());
            assert.equal(mm.advanceMatchClock(match.matchId), 1);

            const interpolated = interpolator.sample(simMs)!;
            const interpRemote = {
                ...interpolated.players.find((p) => p.id === p2.playerId)!,
            };
            const interpBallX = interpolated.ball.x;
            const interpBallY = interpolated.ball.y;

            const playerComposed = predictor.composeSnapshot(interpolated)!;
            const finalRendered = ballShadow.composeSnapshot(playerComposed)!;

            const localPos = finalRendered.players.find(
                (p) => p.id === p1.playerId
            )!;
            const remotePos = finalRendered.players.find(
                (p) => p.id === p2.playerId
            )!;

            // Remote player remains strictly authoritative/interpolated
            assert.equal(remotePos.x, interpRemote.x);
            assert.equal(remotePos.y, interpRemote.y);

            const distWithout = Math.hypot(
                interpBallX - localPos.x,
                interpBallY - localPos.y
            );
            const distWith = Math.hypot(
                finalRendered.ball.x - localPos.x,
                finalRendered.ball.y - localPos.y
            );
            maxOverlapWithoutShadow = Math.max(
                maxOverlapWithoutShadow,
                Math.max(0, minDist - distWithout)
            );
            maxOverlapWithShadow = Math.max(
                maxOverlapWithShadow,
                Math.max(0, minDist - distWith)
            );
        }

        // Confirm the baseline interpolated-only ball genuinely suffered deep overlap,
        // while LocalBallShadow eliminated/dramatically reduced it without hard snaps.
        assert.ok(
            maxOverlapWithoutShadow > 10,
            `Expected significant overlap without ball shadow (>10 units), got ${maxOverlapWithoutShadow}`
        );
        assert.ok(
            maxOverlapWithShadow < 1e-4,
            `Expected LocalBallShadow to eliminate local player-ball overlap, got ${maxOverlapWithShadow}`
        );
        assert.equal(predictor.getMetrics(simMs).hardSnapCount, 0);
        assert.equal(ballShadow.getMetrics().hardSnapCount, 0);
        assert.equal(
            ballShadow.getMetrics().shadowBlendAlpha,
            1,
            "Close local dribbling must keep shadowBlendAlpha at 1.0"
        );
        assert.ok(
            game.ball.physicsPosition.x > centerX + 20,
            "Authoritative server ball must have been pushed forward normally"
        );
    });

    it("Approach D (1): renders pure interpolated ball when remote player kicks at a distance (>= 220 units), eliminating ghost touches", () => {
        const oneWayMs = 20;
        let simMs = 1_000;
        const downlink: Array<{
            deliverAtMs: number;
            snapshot: SimulationSnapshot;
        }> = [];

        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => simMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => {
                    downlink.push({
                        deliverAtMs: simMs + oneWayMs,
                        snapshot: snap,
                    });
                },
            },
        });

        const p1 = makeIdentity(1); // Local player (far away)
        const p2 = makeIdentity(2); // Remote player kicking the ball
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        const game = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(match.matchId)!.game;
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Place local player p1 320 units left of ball; remote player p2 approaches and kicks rightward
        game.players.get(p1.playerId)!.body.physicsPosition = new Vector2(
            centerX - 320,
            centerY
        );
        game.players.get(p2.playerId)!.body.physicsPosition = new Vector2(
            centerX - 55,
            centerY
        );
        game.ball.physicsPosition = new Vector2(centerX, centerY);
        game.ball.velocity = new Vector2(0, 0);

        const predictor = new LocalPlayerPredictor();
        const interpolator = new SnapshotInterpolator();
        const ballShadow = new LocalBallShadow();

        const initSnap = mm.getCurrentSnapshot(match.matchId)!;
        predictor.syncFromAuthoritativeSnapshot(
            initSnap,
            p1.playerId,
            simMs + oneWayMs
        );
        interpolator.push(initSnap, simMs + oneWayMs);
        ballShadow.syncFromAuthoritativeSnapshot(initSnap, simMs + oneWayMs);

        let sawBallMoveOnDisplay = false;
        let p2ReachedBallBeforeBallMoved = true;

        for (let step = 1; step <= 45; step++) {
            simMs += 16.67;

            // Remote player p2 sprints right into the ball and kicks it away from p1
            mm.updatePlayerInput(
                p2.playerId,
                { ...NEUTRAL, right: true, kick: step === 16 },
                step
            );

            while (
                downlink.length > 0 &&
                downlink[0].deliverAtMs <= simMs + 1e-6
            ) {
                const pkt = downlink.shift()!;
                predictor.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    p1.playerId,
                    pkt.deliverAtMs
                );
                interpolator.push(pkt.snapshot, pkt.deliverAtMs);
                ballShadow.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    pkt.deliverAtMs
                );
            }

            predictor.update(1 / 60, NEUTRAL, 0, simMs);
            ballShadow.update(1 / 60, simMs, predictor.getRenderedPosition());
            assert.equal(mm.advanceMatchClock(match.matchId), 1);

            const interpolated = interpolator.sample(simMs)!;
            const playerComposed = predictor.composeSnapshot(interpolated)!;
            const rendered = ballShadow.composeSnapshot(playerComposed)!;

            // Distance is always >= 320 >= 220 -> alpha must remain 0 and ball matches interpolated verbatim
            assert.equal(ballShadow.getShadowBlendAlpha(), 0);
            assert.equal(ballShadow.getMetrics().shadowBlendAlpha, 0);
            assert.equal(rendered.ball.x, interpolated.ball.x);
            assert.equal(rendered.ball.y, interpolated.ball.y);
            assert.equal(rendered.ball.vx, interpolated.ball.vx);
            assert.equal(rendered.ball.vy, interpolated.ball.vy);

            const displayedP2 = rendered.players.find(
                (p) => p.id === p2.playerId
            )!;
            if (!sawBallMoveOnDisplay && rendered.ball.x > centerX + 1) {
                sawBallMoveOnDisplay = true;
                // On the first frame the displayed ball moves, the displayed remote player
                // must actually be within kick/contact reach (no 75 ms ghost-touch gap).
                const gap = Math.hypot(
                    rendered.ball.x - displayedP2.x,
                    rendered.ball.y - displayedP2.y
                );
                if (
                    gap >
                    Player.PLAYER_RADIUS +
                        Ball.BALL_RADIUS +
                        Player.KICK_RANGE +
                        10
                ) {
                    p2ReachedBallBeforeBallMoved = false;
                }
            }
        }

        assert.equal(sawBallMoveOnDisplay, true, "Expected ball to move after remote player hit it");
        assert.equal(
            p2ReachedBallBeforeBallMoved,
            true,
            "Remote player must visually reach the ball before it moves (no ghost touch)"
        );
    });

    it("Approach D (2): transitions shadowBlendAlpha smoothly with C1 smoothstep and enforces blendMaxRatePerSec slew limit", () => {
        const shadow = new LocalBallShadow({
            blendInnerRadius: 100,
            blendOuterRadius: 220,
            blendMaxRatePerSec: 4.0,
        });
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );

        // Start far away (dist = 300 >= 220) -> initializes at alpha = 0
        shadow.update(1 / 60, 1_016.67, { x: 300, y: centerY });
        assert.equal(shadow.getShadowBlendAlpha(), 0);

        // Gradually approach from dist = 240 down to dist = 80 over 40 frames (667 ms)
        let prevAlpha = 0;
        const dt = 1 / 60;
        const maxStep = 4.0 * dt + 1e-9;
        for (let i = 1; i <= 40; i++) {
            const dist = 240 - i * 4; // 236 -> 80
            shadow.update(dt, 1_016.67 + i * (1000 / 60), {
                x: 600 - dist,
                y: centerY,
            });
            const alpha = shadow.getShadowBlendAlpha();
            assert.ok(alpha >= prevAlpha - 1e-9, "Alpha must increase monotonically while approaching");
            assert.ok(
                alpha - prevAlpha <= maxStep,
                `Alpha delta ${alpha - prevAlpha} exceeded slew cap ${maxStep}`
            );
            prevAlpha = alpha;
        }
        assert.equal(shadow.getShadowBlendAlpha(), 1);

        // Instantaneous jump far away (dist = 50 -> 400): slew limiter must prevent instant drop!
        shadow.update(dt, 2_000, { x: 200, y: centerY });
        const afterOneFrame = shadow.getShadowBlendAlpha();
        assert.ok(
            Math.abs(afterOneFrame - (1 - 4.0 * dt)) < 1e-6,
            `Expected single-frame slew step to ${1 - 4.0 * dt}, got ${afterOneFrame}`
        );

        // Full 1 -> 0 transition takes 250 ms (15 frames at 60 Hz)
        for (let i = 2; i <= 15; i++) {
            shadow.update(dt, 2_000 + (i - 1) * (1000 / 60), {
                x: 200,
                y: centerY,
            });
        }
        assert.equal(shadow.getShadowBlendAlpha(), 0);

        // Instantaneous jump close (dist = 400 -> 50): slew limiter must ramp 0 -> 1 over 250 ms
        for (let i = 1; i <= 15; i++) {
            const before = shadow.getShadowBlendAlpha();
            shadow.update(dt, 2_300 + i * (1000 / 60), {
                x: 550,
                y: centerY,
            });
            const after = shadow.getShadowBlendAlpha();
            assert.ok(after - before <= maxStep);
            if (i < 15) {
                assert.ok(after < 1, `Expected alpha < 1 at frame ${i}, got ${after}`);
            }
        }
        assert.equal(shadow.getShadowBlendAlpha(), 1);
    });

    it("Approach D (4): fast incoming shot (500-600 u/s) reaches alpha=1 before contact with monotonic motion and zero penetration", () => {
        for (const shotSpeed of [500, 600]) {
            const shadow = new LocalBallShadow();
            const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
            const localX = 350;
            const ballStartX = localX + 280; // dist = 280 > 220
            const interpDelaySec = 0.075;
            const dt = 1 / 60;
            const minDist = Player.PLAYER_RADIUS + Ball.BALL_RADIUS;

            let nowMs = 1_000;
            const history: Array<{ tMs: number; x: number; vx: number }> = [];

            // Simulate ball traveling left toward stationary local player
            const ball = new Ball();
            ball.physicsPosition = new Vector2(ballStartX, centerY);
            ball.velocity = new Vector2(-shotSpeed, 0);

            const snap0 = makeSnapshot({
                tick: 1,
                ball: { x: ballStartX, y: centerY, vx: -shotSpeed, vy: 0 },
            });
            shadow.syncFromAuthoritativeSnapshot(snap0, nowMs);
            shadow.update(dt, nowMs, { x: localX, y: centerY });
            assert.equal(shadow.getShadowBlendAlpha(), 0);
            history.push({ tMs: nowMs, x: ballStartX, vx: -shotSpeed });

            let prevRenderedX = ballStartX;
            let alphaAtContact: number | null = null;
            let maxOverlap = 0;
            let sawBackwardMotion = false;
            let maxFrameStep = 0;

            for (let tick = 2; tick <= 45; tick++) {
                nowMs += 1000 / 60;
                ball.update(dt);
                history.push({
                    tMs: nowMs,
                    x: ball.physicsPosition.x,
                    vx: ball.velocity.x,
                });

                // 30 Hz authoritative snapshots (every 2 ticks)
                if (tick % 2 === 1) {
                    shadow.syncFromAuthoritativeSnapshot(
                        makeSnapshot({
                            tick,
                            ball: {
                                x: ball.physicsPosition.x,
                                y: centerY,
                                vx: ball.velocity.x,
                                vy: 0,
                            },
                        }),
                        nowMs
                    );
                }

                // Interpolated ball lags by 75 ms
                const delayedTimeMs = nowMs - interpDelaySec * 1000;
                let delayed = history[0];
                for (const h of history) {
                    if (h.tMs <= delayedTimeMs + 1e-6) {
                        delayed = h;
                    }
                }

                shadow.update(dt, nowMs, { x: localX, y: centerY });
                const baseSnap = makeSnapshot({
                    tick: Math.max(1, tick - 4),
                    ball: {
                        x: delayed.x,
                        y: centerY,
                        vx: delayed.vx,
                        vy: 0,
                    },
                });
                const composed = shadow.composeSnapshot(baseSnap)!;

                const simDist = Math.abs(ball.physicsPosition.x - localX);
                if (simDist <= minDist && alphaAtContact === null) {
                    alphaAtContact = shadow.getShadowBlendAlpha();
                }

                // Before contact, rendered ball must move monotonically leftward (no backward reversal)
                if (simDist > minDist) {
                    if (composed.ball.x > prevRenderedX + 1e-6) {
                        sawBackwardMotion = true;
                    }
                    maxFrameStep = Math.max(
                        maxFrameStep,
                        Math.abs(composed.ball.x - prevRenderedX)
                    );
                }

                const renderedDist = Math.hypot(
                    composed.ball.x - localX,
                    composed.ball.y - centerY
                );
                if (simDist <= minDist + 2) {
                    maxOverlap = Math.max(maxOverlap, Math.max(0, minDist - renderedDist));
                }

                prevRenderedX = composed.ball.x;
                if (ball.physicsPosition.x < localX - 5) {
                    break;
                }
            }

            assert.equal(
                sawBackwardMotion,
                false,
                `Fast shot (${shotSpeed} u/s) must never move backward during blend`
            );
            assert.equal(
                alphaAtContact,
                1,
                `Fast shot (${shotSpeed} u/s) must reach alpha=1 before contact, got ${alphaAtContact}`
            );
            assert.ok(
                maxOverlap < 1e-4,
                `Fast shot (${shotSpeed} u/s) must have zero visual overlap at contact, got ${maxOverlap}`
            );
            assert.ok(
                maxFrameStep < 18,
                `Fast shot (${shotSpeed} u/s) frame step must stay smooth, got ${maxFrameStep}`
            );
            assert.equal(shadow.getMetrics().hardSnapCount, 0);
        }
    });

    it("Approach D (5 & 6): handles remote kick and abrupt 90/180-degree direction changes while 0 < alpha < 1 smoothly", () => {
        const shadow = new LocalBallShadow();
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        const localPos = { x: 440, y: centerY }; // 160 units left of x=600 -> targetAlpha = 0.5
        const dt = 1 / 60;

        let nowMs = 1_000;
        let authX = 600;
        let authY = centerY;
        let authVx = 300;
        let authVy = 0;

        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: authX, y: authY, vx: authVx, vy: authVy },
            }),
            nowMs
        );
        shadow.update(dt, nowMs, localPos);
        assert.ok(
            Math.abs(shadow.getShadowBlendAlpha() - 0.5) < 0.05,
            `Expected initial mid-blend alpha ~0.5, got ${shadow.getShadowBlendAlpha()}`
        );

        const trail: Array<{ x: number; y: number; vx: number; vy: number }> = [
            { x: authX, y: authY, vx: authVx, vy: authVy },
        ];
        let prevOutX = authX;
        let prevOutY = authY;
        let maxJump = 0;

        for (let tick = 2; tick <= 36; tick++) {
            nowMs += 1000 / 60;

            // Abrupt 90-degree turn at tick 10, then abrupt 180-degree reversal at tick 20
            if (tick === 10) {
                authVx = 0;
                authVy = 320;
            } else if (tick === 20) {
                authVx = 0;
                authVy = -360;
            }

            authX += authVx * dt;
            authY += authVy * dt;
            trail.push({ x: authX, y: authY, vx: authVx, vy: authVy });

            if (tick % 2 === 1) {
                shadow.syncFromAuthoritativeSnapshot(
                    makeSnapshot({
                        tick,
                        ball: { x: authX, y: authY, vx: authVx, vy: authVy },
                    }),
                    nowMs
                );
            }

            shadow.update(dt, nowMs, localPos);
            const delayed = trail[Math.max(0, trail.length - 5)]; // ~75 ms behind
            const composed = shadow.composeSnapshot(
                makeSnapshot({
                    tick: Math.max(1, tick - 4),
                    ball: { ...delayed },
                })
            )!;

            assert.ok(Number.isFinite(composed.ball.x));
            assert.ok(Number.isFinite(composed.ball.y));
            assert.ok(Number.isFinite(composed.ball.vx));
            assert.ok(Number.isFinite(composed.ball.vy));

            const jump = Math.hypot(
                composed.ball.x - prevOutX,
                composed.ball.y - prevOutY
            );
            maxJump = Math.max(maxJump, jump);
            prevOutX = composed.ball.x;
            prevOutY = composed.ball.y;
        }

        assert.equal(shadow.getMetrics().hardSnapCount, 0);
        assert.ok(
            maxJump < 16,
            `Expected smooth per-frame motion during 90/180-deg reversals in transition zone, maxJump=${maxJump}`
        );
    });

    it("Approach D (7): maintains frame-rate independence across 60 Hz, 120 Hz, and variable frame times", () => {
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        function runScenario(frameDtsMs: number[]): {
            alpha: number;
            ballX: number;
            ballVx: number;
        } {
            const shadow = new LocalBallShadow();
            let nowMs = 1_000;
            const totalDurationMs = 300; // 300 ms exact
            let elapsedMs = 0;

            // Ball moving left at -120 u/s from x=600; local player starts at x=360 (dist=240)
            // and approaches rightward at +200 u/s (closing speed 320 u/s -> dist ~144 at 300 ms).
            const snap0 = makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: -120, vy: 0 },
            });
            shadow.syncFromAuthoritativeSnapshot(snap0, nowMs);
            // Initialize alpha at dist=240 (alpha=0)
            shadow.update(1 / 60, nowMs, { x: 360, y: centerY });

            let idx = 0;
            let lastSnapTick = 1;
            let lastComposed = snap0;

            while (elapsedMs < totalDurationMs - 1e-6) {
                const stepMs = Math.min(
                    frameDtsMs[idx % frameDtsMs.length],
                    totalDurationMs - elapsedMs
                );
                idx++;
                elapsedMs += stepMs;
                nowMs = 1_000 + elapsedMs;

                // Deliver authoritative snapshots every 33.33 ms
                const nextSnapTick = 1 + Math.floor(elapsedMs / (1000 / 30)) * 2;
                if (nextSnapTick > lastSnapTick) {
                    lastSnapTick = nextSnapTick;
                    const tSec = (nextSnapTick - 1) / 60;
                    shadow.syncFromAuthoritativeSnapshot(
                        makeSnapshot({
                            tick: nextSnapTick,
                            ball: {
                                x: 600 - 120 * tSec,
                                y: centerY,
                                vx: -120,
                                vy: 0,
                            },
                        }),
                        1_000 + tSec * 1000
                    );
                }

                const localX = 360 + 200 * (elapsedMs / 1000);
                shadow.update(stepMs / 1000, nowMs, { x: localX, y: centerY });

                // Delayed interpolated ball at t - 75 ms
                const delayedSec = Math.max(0, elapsedMs / 1000 - 0.075);
                lastComposed = shadow.composeSnapshot(
                    makeSnapshot({
                        tick: 1,
                        ball: {
                            x: 600 - 120 * delayedSec,
                            y: centerY,
                            vx: -120,
                            vy: 0,
                        },
                    })
                )!;
            }

            return {
                alpha: shadow.getShadowBlendAlpha(),
                ballX: lastComposed.ball.x,
                ballVx: lastComposed.ball.vx,
            };
        }

        const r60 = runScenario([1000 / 60]);
        const r120 = runScenario([1000 / 120]);
        const rVar = runScenario([8, 25, 11, 22, 17, 13, 29, 9]);

        assert.ok(
            r60.alpha > 0.2 && r60.alpha < 0.9,
            `Expected mid-ramp alpha for comparison, got ${r60.alpha}`
        );
        assert.ok(
            Math.abs(r60.alpha - r120.alpha) < 0.05,
            `60 Hz (${r60.alpha}) vs 120 Hz (${r120.alpha}) alpha diverged`
        );
        assert.ok(
            Math.abs(r60.alpha - rVar.alpha) < 0.08,
            `60 Hz (${r60.alpha}) vs variable Hz (${rVar.alpha}) alpha diverged`
        );
        assert.ok(
            Math.abs(r60.ballX - r120.ballX) < 1.5,
            `60 Hz (${r60.ballX}) vs 120 Hz (${r120.ballX}) ball position diverged`
        );
        assert.ok(
            Math.abs(r60.ballX - rVar.ballX) < 2.0,
            `60 Hz (${r60.ballX}) vs variable Hz (${rVar.ballX}) ball position diverged`
        );
    });

    it("Approach D (8): handles invalid NaN/Infinity options, localPlayerPos, nowMs, and dtSec safely", () => {
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Invalid constructor blend options fall back safely without NaN
        const sInvalidOpts = new LocalBallShadow({
            blendInnerRadius: Number.NaN,
            blendOuterRadius: Number.POSITIVE_INFINITY,
            blendMaxRatePerSec: -5,
        });
        sInvalidOpts.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        sInvalidOpts.update(1 / 60, 1_016.67, { x: 550, y: centerY });
        assert.equal(sInvalidOpts.getShadowBlendAlpha(), 1);

        // Inverted and equal radii (outer <= inner) behave as a clean step without 0/0 NaN
        const sInverted = new LocalBallShadow({
            blendInnerRadius: 150,
            blendOuterRadius: 80,
            blendMaxRatePerSec: 0,
        });
        sInverted.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        sInverted.update(1 / 60, 1_016.67, { x: 460, y: centerY }); // dist=140 <= 150
        assert.equal(sInverted.getShadowBlendAlpha(), 1);
        sInverted.reset();
        sInverted.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        sInverted.update(1 / 60, 1_016.67, { x: 440, y: centerY }); // dist=160 > 150
        assert.equal(sInverted.getShadowBlendAlpha(), 0);

        // Invalid runtime inputs (NaN / Infinity localPlayerPos, dtSec, nowMs)
        const shadow = new LocalBallShadow();
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 100, vy: 0 },
            }),
            1_000
        );
        shadow.update(1 / 60, 1_016.67, { x: 440, y: centerY }); // dist~160 -> alpha ~0.5
        const validAlpha = shadow.getShadowBlendAlpha();
        assert.ok(validAlpha > 0 && validAlpha < 1);

        // Non-finite localPlayerPos holds previous valid alpha unchanged
        shadow.update(1 / 60, 1_033.33, { x: Number.NaN, y: centerY });
        assert.equal(shadow.getShadowBlendAlpha(), validAlpha);
        shadow.update(1 / 60, 1_050, { x: Number.POSITIVE_INFINITY, y: centerY });
        assert.equal(shadow.getShadowBlendAlpha(), validAlpha);
        shadow.update(1 / 60, 1_066.67, { x: 440, y: Number.NEGATIVE_INFINITY });
        assert.equal(shadow.getShadowBlendAlpha(), validAlpha);

        // Non-finite dtSec and nowMs never produce NaN
        shadow.update(Number.NaN, 1_083.33, { x: 550, y: centerY });
        shadow.update(Number.POSITIVE_INFINITY, 1_100, { x: 550, y: centerY });
        shadow.update(-0.5, 1_116.67, { x: 550, y: centerY });
        shadow.update(1 / 60, Number.NaN, { x: 440, y: centerY });
        assert.ok(Number.isFinite(shadow.getShadowBlendAlpha()));
        assert.ok(
            shadow.getShadowBlendAlpha() >= 0 &&
                shadow.getShadowBlendAlpha() <= 1
        );

        const composed = shadow.composeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 580, y: centerY, vx: 100, vy: 0 },
            })
        )!;
        assert.ok(Number.isFinite(composed.ball.x));
        assert.ok(Number.isFinite(composed.ball.y));
        assert.ok(Number.isFinite(composed.ball.vx));
        assert.ok(Number.isFinite(composed.ball.vy));
    });

    it("Approach D (9): preserves close-range goal continuity, resets cleanly on RESETTING/FINISHED/reset, and guards cross-pitch teleports", () => {
        const shadow = new LocalBallShadow();
        const centerX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        const pitchRight = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
        const goalBallX = pitchRight + 12;

        // Close-range local player scores a goal (alpha = 1.0)
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                phase: GameState.PLAYING,
                ball: { x: pitchRight - 15, y: centerY, vx: 350, vy: 0 },
            }),
            1_000
        );
        shadow.update(1 / 60, 1_016.67, { x: pitchRight - 45, y: centerY });
        assert.equal(shadow.getShadowBlendAlpha(), 1);

        // Authoritative GOAL_SCORED arrives while display is still 75 ms behind in PLAYING
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                phase: GameState.GOAL_SCORED,
                score: { left: 1, right: 0 },
                ball: { x: goalBallX, y: centerY, vx: 0, vy: 0 },
            }),
            1_033.33
        );
        shadow.update(1 / 60, 1_050, { x: pitchRight - 45, y: centerY });
        assert.equal(
            shadow.getShadowBlendAlpha(),
            1,
            "Close-range GOAL_SCORED must keep alpha=1 to avoid rewinding 75 ms out of the net"
        );
        const stillPlayingDisplay = makeSnapshot({
            tick: 1,
            phase: GameState.PLAYING,
            ball: { x: pitchRight - 35, y: centerY, vx: 350, vy: 0 },
        });
        const composedGoal = shadow.composeSnapshot(stillPlayingDisplay)!;
        assert.equal(
            composedGoal.ball.x,
            goalBallX,
            "Ball must stay cleanly in the net without jumping backward"
        );

        // RESETTING resets alpha to 0 and returns baseSnapshot while display shows RESETTING
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 120,
                phase: GameState.RESETTING,
                score: { left: 1, right: 0 },
                ball: { x: centerX, y: centerY, vx: 0, vy: 0 },
            }),
            3_000
        );
        assert.equal(shadow.getShadowBlendAlpha(), 0);
        const resettingDisplay = makeSnapshot({
            tick: 118,
            phase: GameState.RESETTING,
            score: { left: 1, right: 0 },
            ball: { x: centerX, y: centerY, vx: 0, vy: 0 },
        });
        assert.equal(shadow.composeSnapshot(resettingDisplay), resettingDisplay);

        // Cross-pitch teleport guard while 0 < alpha < 1: must NOT place ball mid-pitch
        shadow.reset();
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                phase: GameState.PLAYING,
                ball: { x: 900, y: centerY, vx: 0, vy: 0 },
            }),
            4_000
        );
        // localPos at 740 -> dist=160 -> alpha=0.5
        shadow.update(1 / 60, 4_016.67, { x: 740, y: centerY });
        assert.ok(Math.abs(shadow.getShadowBlendAlpha() - 0.5) < 1e-6);

        // baseSnapshot still at x=200 (700 units away > maxVisualOffset=120)
        const teleportBase = makeSnapshot({
            tick: 1,
            phase: GameState.PLAYING,
            ball: { x: 200, y: centerY, vx: 0, vy: 0 },
        });
        const guarded = shadow.composeSnapshot(teleportBase)!;
        assert.ok(
            guarded.ball.x === 900 || guarded.ball.x === 200,
            `Cross-pitch discrepancy must snap to one timeline, not average mid-pitch (got ${guarded.ball.x})`
        );

        // Stale snapshot recovery while 0 < alpha < 1
        shadow.update(1 / 60, 4_250, { x: 740, y: centerY }); // > 100 ms stale -> frozen
        assert.equal(shadow.getMetrics().staleFreezeFrames, 1);
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                phase: GameState.PLAYING,
                ball: { x: 910, y: centerY, vx: 60, vy: 0 },
            }),
            4_270
        );
        shadow.update(1 / 60, 4_286.67, { x: 740, y: centerY });
        const recovered = shadow.composeSnapshot(
            makeSnapshot({
                tick: 8,
                phase: GameState.PLAYING,
                ball: { x: 904, y: centerY, vx: 60, vy: 0 },
            })
        )!;
        assert.ok(recovered.ball.vx > 0 && Number.isFinite(recovered.ball.x));
    });

    it("Approach D (audit regression): avoids alpha=0.5 goalpost-corner clamping discontinuity and preserves slew limiting when maxVisualOffset=0", () => {
        const pitchRight = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - Ball.BALL_RADIUS;
        const goalTop =
            Field.WORLD_MARGIN_Y +
            (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2 +
            Ball.BALL_RADIUS;
        const goalBottom =
            Field.WORLD_MARGIN_Y +
            (Field.PITCH_HEIGHT + Field.GOAL_WIDTH) / 2 -
            Ball.BALL_RADIUS;

        // Audit finding #1: baseBall on pitch above goalpost, shadow inside right goal pocket.
        // Sweep alpha smoothly across 0.5 -> output must remain continuous (no jump at 0.5)
        // and inside valid pitch/goal bounds.
        const shadow = new LocalBallShadow({
            blendInnerRadius: 100,
            blendOuterRadius: 220,
            blendMaxRatePerSec: 4.0,
        });
        const shadowBallX = pitchRight + 30;
        const shadowBallY = goalTop + 5;
        shadow.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                phase: GameState.PLAYING,
                ball: { x: shadowBallX, y: shadowBallY, vx: 0, vy: 0 },
            }),
            1_000
        );

        // Start around alpha ~0.42 (dist ~166) and step smoothly past alpha ~0.58 (dist ~154)
        const baseSnap = makeSnapshot({
            tick: 1,
            phase: GameState.PLAYING,
            ball: { x: pitchRight - 10, y: goalTop - 15, vx: 0, vy: 0 },
        });
        let prevX: number | null = null;
        let prevY: number | null = null;
        let maxStepAcrossHalf = 0;

        for (let i = 0; i <= 12; i++) {
            const dist = 172 - i * 2; // crosses dist=160 (alpha=0.5)
            shadow.update(1 / 60, 1_000 + i * (1000 / 60), {
                x: shadowBallX - dist,
                y: shadowBallY,
            });
            const out = shadow.composeSnapshot(baseSnap)!.ball;
            // Must always lie in valid goal pocket if x > pitchRight
            if (out.x > pitchRight) {
                assert.ok(
                    out.y >= goalTop - 1e-6 && out.y <= goalBottom + 1e-6,
                    `Goal-pocket ball y=${out.y} escaped [${goalTop}, ${goalBottom}]`
                );
            }
            if (prevX !== null && prevY !== null) {
                maxStepAcrossHalf = Math.max(
                    maxStepAcrossHalf,
                    Math.hypot(out.x - prevX, out.y - prevY)
                );
            }
            prevX = out.x;
            prevY = out.y;
        }
        assert.ok(
            maxStepAcrossHalf < 3.5,
            `Expected continuous clamping across alpha=0.5 near goalpost corner, maxStep=${maxStepAcrossHalf}`
        );

        // Audit finding #2: maxVisualOffset=0 must NOT reset blendAlphaInitialized on every snapshot
        const sZeroMax = new LocalBallShadow({
            maxVisualOffset: 0,
            blendMaxRatePerSec: 4.0,
        });
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        sZeroMax.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                ball: { x: 600, y: centerY, vx: 0, vy: 0 },
            }),
            1_000
        );
        // Initialize far (alpha=0)
        sZeroMax.update(1 / 60, 1_016.67, { x: 300, y: centerY });
        assert.equal(sZeroMax.getShadowBlendAlpha(), 0);

        // New snapshot with 5-unit error triggers visualOffset snap (maxVisualOffset=0),
        // then local player jumps close -> slew limiter MUST still apply!
        sZeroMax.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                ball: { x: 605, y: centerY, vx: 0, vy: 0 },
            }),
            1_033.33
        );
        sZeroMax.update(1 / 60, 1_050, { x: 560, y: centerY });
        assert.ok(
            sZeroMax.getShadowBlendAlpha() <= 4.0 * (1 / 60) + 1e-6,
            `Slew limit must remain active with maxVisualOffset=0, got ${sZeroMax.getShadowBlendAlpha()}`
        );
    });
});
