import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

function makePlayer(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000010${n}`,
        userId: `00000000-0000-4000-8000-00000000020${n}`,
        username: `timing_p${n}`,
        displayName: `Timing Player ${n}`,
    };
}

describe("M8.1a Server Monotonic Clock, Tick Counter & Fixed-Timestep Accumulator", () => {
    it("increments tick exactly once per simulation step and resets for a new match", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
            now: () => 1_700_000_000_000,
        });

        const m1 = mm.createMatch();
        mm.addPlayer(m1.matchId, makePlayer(1), "RED");
        mm.addPlayer(m1.matchId, makePlayer(2), "BLUE");

        // Before starting, getCurrentSnapshot reports tick 0
        assert.equal(mm.getCurrentSnapshot(m1.matchId)?.tick, 0);

        mm.startMatch(m1.matchId);
        assert.equal(mm.getCurrentSnapshot(m1.matchId)?.tick, 0);

        monoMs += 16.67;
        const s1 = mm.tickMatch(m1.matchId, 1 / 60);
        monoMs += 16.67;
        const s2 = mm.tickMatch(m1.matchId, 1 / 60);
        monoMs += 16.67;
        const s3 = mm.tickMatch(m1.matchId, 1 / 60);

        assert.equal(s1?.tick, 1);
        assert.equal(s2?.tick, 2);
        assert.equal(s3?.tick, 3);
        assert.equal(mm.getCurrentSnapshot(m1.matchId)?.tick, 3);

        // End match 1 and start match 2: tick resets to 0 -> first step is 1
        mm.completeMatch(m1.matchId);

        const m2 = mm.createMatch();
        mm.addPlayer(m2.matchId, makePlayer(1), "RED");
        mm.addPlayer(m2.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m2.matchId);
        assert.equal(mm.getCurrentSnapshot(m2.matchId)?.tick, 0);

        monoMs += 16.67;
        const m2s1 = mm.tickMatch(m2.matchId, 1 / 60);
        assert.equal(m2s1?.tick, 1);
    });

    it("does not increment tick on immediate kick/goal broadcasts or getCurrentSnapshot calls", () => {
        let monoMs = 5_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
            broadcastIntervalMs: 50,
            hooks: {
                onMatchSnapshot: (_matchId, snap) => broadcasts.push(snap),
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Kick input triggers an immediate out-of-band broadcast on tick 1
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            1
        );

        monoMs += 20;
        const steps = mm.advanceMatchClock(match.matchId);
        assert.equal(steps, 1);
        assert.equal(broadcasts.length, 1);
        assert.equal(broadcasts[0].tick, 1);

        // Calling getCurrentSnapshot repeatedly never increments tick
        assert.equal(mm.getCurrentSnapshot(match.matchId)?.tick, 1);
        assert.equal(mm.getCurrentSnapshot(match.matchId)?.tick, 1);
        assert.equal(mm.getMatchTimingTelemetry(match.matchId)?.tick, 1);
    });

    it("separates monotonic simulation timing from wall-clock Date records (immune to NTP jumps)", () => {
        let wallMs = 1_750_000_000_000;
        let monoMs = 10_000;

        const mm = new MatchManager({
            autoTick: false,
            now: () => wallMs,
            monotonicNow: () => monoMs,
            staleInputTimeoutMs: 750,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = mm.createMatch({ durationSeconds: 60, goalLimit: 5 });
        assert.equal(new Date(created.createdAt).getTime(), wallMs);

        mm.addPlayer(created.matchId, p1, "RED");
        mm.addPlayer(created.matchId, p2, "BLUE");

        wallMs += 5_000;
        monoMs += 5_000;
        const started = mm.startMatch(created.matchId);
        assert.equal(new Date(started.startedAt!).getTime(), wallMs);

        // Send input at monoMs = 15_000
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: false },
            1
        );

        // Simulate a massive backward NTP wall-clock jump (-60 seconds) while monotonic advances +500 ms
        wallMs -= 60_000;
        monoMs += 500;

        const snapBeforeTimeout = mm.tickMatch(created.matchId, 1 / 60);
        assert.ok(snapBeforeTimeout);
        // Elapsed time is 0.5s from monotonic clock, unaffected by backward wall-clock jump
        assert.ok(Math.abs(snapBeforeTimeout.timer - 0.5) < 1e-6);
        assert.equal(snapBeforeTimeout.serverTimeMs, monoMs);
        // Input is still fresh (500 ms < 750 ms) so player accelerated right
        const p1State1 = snapBeforeTimeout.players.find(
            (p) => p.id === p1.playerId
        );
        assert.ok(p1State1 && p1State1.vx > 0);

        // Advance monotonic past 750 ms stale-input timeout (total +800 ms since input)
        monoMs += 300;
        const snapAfterTimeout = mm.tickMatch(created.matchId, 1 / 60);
        assert.ok(snapAfterTimeout);
        const p1State2 = snapAfterTimeout.players.find(
            (p) => p.id === p1.playerId
        );
        // Directional input was neutralized, so player decelerated instead of accelerating further
        assert.ok(p1State2 && p1State2.vx < p1State1.vx);
    });

    it("executes bounded catch-up on delayed callbacks and processes latched kick only once", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            maxCatchUpSteps: 5,
            broadcastIntervalMs: 50,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: true },
            1
        );

        // Simulate a 52 ms callback delay at 60 Hz (3 full 16.6667 ms steps = 50 ms, 2 ms remainder)
        monoMs += 52;
        const steps = mm.advanceMatchClock(match.matchId);
        assert.equal(steps, 3);

        const telemetry = mm.getMatchTimingTelemetry(match.matchId);
        assert.ok(telemetry);
        assert.equal(telemetry.tick, 3);
        assert.equal(telemetry.totalSteps, 3);
        assert.equal(telemetry.catchUpSteps, 2);
        assert.equal(telemetry.droppedSteps, 0);

        // Kick fired on step 1 only (1 immediate broadcast; steps 2 & 3 had kick=false,
        // and lastBroadcastTime was updated on step 1 so no duplicate broadcast occurred).
        assert.equal(broadcasts.length, 1);
        assert.equal(broadcasts[0].tick, 1);
    });

    it("caps catch-up bursts and discards excess accumulated steps to prevent spiral of death", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            maxCatchUpSteps: 5,
            monotonicNow: () => monoMs,
        });

        const match = mm.createMatch();
        mm.addPlayer(match.matchId, makePlayer(1), "RED");
        mm.addPlayer(match.matchId, makePlayer(2), "BLUE");
        mm.startMatch(match.matchId);

        // Simulate a severe 500 ms event-loop stall (~30 steps worth of elapsed time)
        monoMs += 500;
        const steps = mm.advanceMatchClock(match.matchId);
        assert.equal(steps, 5, "Must execute at most maxCatchUpSteps=5 steps");

        const telemetry = mm.getMatchTimingTelemetry(match.matchId);
        assert.ok(telemetry);
        assert.equal(telemetry.tick, 5);
        assert.equal(telemetry.catchUpSteps, 4);
        assert.ok(
            telemetry.droppedSteps >= 24,
            `Expected ~25 dropped steps, got ${telemetry.droppedSteps}`
        );

        // Next normal ~16.7 ms callback executes cleanly (1 step, no leftover debt burst)
        monoMs += 17;
        const nextSteps = mm.advanceMatchClock(match.matchId);
        assert.equal(nextSteps, 1);
        assert.equal(mm.getMatchTimingTelemetry(match.matchId)?.tick, 6);
    });

    it("maintains independent timing state across multiple concurrent matches", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            maxCatchUpSteps: 5,
            monotonicNow: () => monoMs,
        });

        const m1 = mm.createMatch();
        mm.addPlayer(m1.matchId, makePlayer(1), "RED");
        mm.addPlayer(m1.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m1.matchId);

        // Advance match 1 by 3 steps (51 ms > 3 * 16.667 ms)
        monoMs += 51;
        assert.equal(mm.advanceMatchClock(m1.matchId), 3);

        // Start match 2 later at monoMs = 1050
        const m2 = mm.createMatch();
        mm.addPlayer(m2.matchId, makePlayer(3), "RED");
        mm.addPlayer(m2.matchId, makePlayer(4), "BLUE");
        mm.startMatch(m2.matchId);

        // Stall 200 ms, advance only match 1 -> match 1 drops steps, match 2 untouched
        monoMs += 200;
        assert.equal(mm.advanceMatchClock(m1.matchId), 5);

        const t1 = mm.getMatchTimingTelemetry(m1.matchId)!;
        const t2 = mm.getMatchTimingTelemetry(m2.matchId)!;

        assert.equal(t1.tick, 8);
        assert.ok(t1.droppedSteps > 0);
        assert.equal(t2.tick, 0);
        assert.equal(t2.droppedSteps, 0);

        // Advancing match 2 now runs its own independent accumulator
        assert.equal(mm.advanceMatchClock(m2.matchId), 5);
        assert.equal(mm.getMatchTimingTelemetry(m2.matchId)!.tick, 5);
        assert.equal(mm.getMatchTimingTelemetry(m1.matchId)!.tick, 8);
    });

    it("preserves match duration, goal pause, and reset transitions under the accumulator loop", () => {
        let monoMs = 1_000;
        let completedCount = 0;
        const phasesSeen: GameState[] = [];

        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            maxCatchUpSteps: 5,
            goalPauseDurationSeconds: 0.05, // 3 ticks at 60 Hz
            monotonicNow: () => monoMs,
            hooks: {
                onMatchCompleted: () => {
                    completedCount += 1;
                },
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch({ durationSeconds: 10, goalLimit: 2 });
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Score a goal by placing the ball past the right goal line on the underlying game
        // (via direct headless Game check for goal->reset transition + accumulator duration check)
        const game = new Game({
            matchDuration: 10,
            goalLimit: 2,
            goalPauseDuration: 0.05,
        });
        game.addPlayer(p1.playerId, "RED");
        game.addPlayer(p2.playerId, "BLUE");
        game.ball.physicsPosition.x =
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20;
        game.ball.physicsPosition.y =
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        const neutral = new Map();
        const afterGoal = game.update(1 / 60, neutral);
        phasesSeen.push(afterGoal.phase);
        assert.equal(afterGoal.phase, GameState.GOAL_SCORED);
        assert.equal(afterGoal.score.left, 1);

        // 3 ticks of goal pause -> RESETTING -> next tick -> PLAYING
        for (let i = 0; i < 4; i++) {
            const s = game.update(1 / 60, neutral);
            phasesSeen.push(s.phase);
        }
        assert.ok(phasesSeen.includes(GameState.RESETTING));
        assert.equal(phasesSeen[phasesSeen.length - 1], GameState.PLAYING);

        // Now verify MatchManager completes at exact 10s duration via advanceMatchClock
        monoMs += 9_950;
        mm.advanceMatchClock(match.matchId);
        assert.equal(completedCount, 0);

        monoMs += 60; // total elapsed = 10.01s >= 10s
        mm.advanceMatchClock(match.matchId);
        assert.equal(completedCount, 1);
        assert.equal(mm.getMatchSummary(match.matchId)?.status, "COMPLETED");
    });
});
