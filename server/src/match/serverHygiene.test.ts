import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

function makePlayer(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000090${n}`,
        userId: `00000000-0000-4000-8000-000000000a0${n}`,
        username: `hygiene_p${n}`,
        displayName: `Hygiene Player ${n}`,
    };
}

function getUnderlyingGame(mm: MatchManager, matchId: string): Game {
    return (
        mm as unknown as { activeMatches: Map<string, { game: Game }> }
    ).activeMatches.get(matchId)!.game;
}

describe("M8.6.3 Server Performance Hygiene — Lazy Snapshots & Tick-Aligned 20 Hz Cadence", () => {
    it("constructs snapshots lazily only on broadcast ticks (20/60 ticks, not every 60 Hz physics tick)", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            broadcastIntervalMs: 50, // every 3rd tick at 60 Hz = exact 20 Hz
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        const game = getUnderlyingGame(mm, m.matchId);
        let getSnapshotCalls = 0;
        const originalGetSnapshot = game.getSnapshot.bind(game);
        game.getSnapshot = (...args) => {
            getSnapshotCalls += 1;
            return originalGetSnapshot(...args);
        };

        // Drive 30 single-tick callbacks at 60 Hz (16.67 ms > 1000/60 avoids 1-ULP test underflow)
        for (let i = 0; i < 30; i++) {
            monoMs += 16.67;
            assert.equal(mm.advanceMatchClock(m.matchId), 1);
        }

        // Exact 10 broadcasts over 30 ticks -> exactly 10 lazy getSnapshot() calls (0 wasted on non-broadcast ticks)
        assert.equal(broadcasts.length, 10);
        assert.equal(getSnapshotCalls, 10);
        assert.deepEqual(
            broadcasts.map((s) => s.tick),
            [1, 4, 7, 10, 13, 16, 19, 22, 25, 28]
        );
    });

    it("maintains exact every-3rd-tick 20 Hz cadence without 66.7 ms wall-clock slips", () => {
        let monoMs = 10_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            broadcastIntervalMs: 50,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        // Simulate timer jitter where tick 1 fires at +17.5 ms (leaving 0.833 ms remainder),
        // then ticks 2..10 each fire +16.6 ms later -> every 3-tick span is only 49.8 ms (< 50 ms!).
        // Old wall-clock threshold (`nowMs - lastBroadcastTime >= 50`) slipped to 66.4 ms on every window.
        const deltas = [
            17.5, // tick 1 (rem 0.833 ms)
            16.6, 16.6, 16.6, // ticks 2..4 (tick 4 is 49.8 ms after tick 1)
            16.6, 16.6, 16.6, // ticks 5..7 (tick 7 is 49.8 ms after tick 4)
            16.6, 16.6, 16.6, // ticks 8..10 (tick 10 is 49.8 ms after tick 7)
        ];
        for (const d of deltas) {
            monoMs += d;
            assert.equal(mm.advanceMatchClock(m.matchId), 1);
        }

        assert.deepEqual(
            broadcasts.map((s) => s.tick),
            [1, 4, 7, 10]
        );
    });

    it("preserves immediate kick, goal, and FINISHED broadcasts without duplicating periodic broadcasts", () => {
        let monoMs = 5_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            broadcastIntervalMs: 50,
            goalLimit: 2,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const m = mm.createMatch({ durationSeconds: 60, goalLimit: 2 });
        mm.addPlayer(m.matchId, p1, "RED");
        mm.addPlayer(m.matchId, p2, "BLUE");
        mm.startMatch(m.matchId);

        const game = getUnderlyingGame(mm, m.matchId);
        let getSnapshotCalls = 0;
        const originalGetSnapshot = game.getSnapshot.bind(game);
        game.getSnapshot = (...args) => {
            getSnapshotCalls += 1;
            return originalGetSnapshot(...args);
        };

        const stepMs = 16.67;

        // Tick 1: initial periodic broadcast (tick 1)
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1]);

        // Tick 2: kick fires -> immediate broadcast at tick 2, no duplicate periodic broadcast
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            1
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2]);

        // Ticks 3 & 4: skipped (only 1 and 2 ticks since tick 2)
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2]);

        // Tick 5 (2 + 3): periodic broadcast resumes cleanly at tick 5
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 5]);

        // Tick 8 (5 + 3): kick fires on the EXACT periodic tick -> single broadcast, not duplicated!
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId); // tick 6
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId); // tick 7
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: false },
            2
        );
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            3
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId); // tick 8
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 5, 8]);

        // Tick 9: goal scored -> immediate GOAL_SCORED broadcast without duplicate
        game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId); // tick 9
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 5, 8, 9]);
        assert.equal(broadcasts[broadcasts.length - 1].phase, GameState.GOAL_SCORED);

        // Advance directly to time expiry -> single FINISHED broadcast before match completes
        monoMs += 60_000;
        mm.advanceMatchClock(m.matchId);
        assert.equal(broadcasts[broadcasts.length - 1].phase, GameState.FINISHED);
        assert.equal(mm.getActiveMatchCount(), 0);

        // Total getSnapshot() calls must equal exact number of emitted broadcasts (zero wasted builds)
        assert.equal(getSnapshotCalls, broadcasts.length);
    });
});

describe("M8.6.4 30 Hz Broadcast Cadence at 60 Hz Physics", () => {
    it("defaults to exact 30 Hz (every 2nd physics tick) at 60 Hz with 1:1 lazy snapshot builds", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        const game = getUnderlyingGame(mm, m.matchId);
        let getSnapshotCalls = 0;
        const originalGetSnapshot = game.getSnapshot.bind(game);
        game.getSnapshot = (...args) => {
            getSnapshotCalls += 1;
            return originalGetSnapshot(...args);
        };

        // 60 physics ticks at 60 Hz = 1 second -> exactly 30 broadcasts (ticks 1, 3, 5, ..., 59)
        for (let i = 0; i < 60; i++) {
            monoMs += 16.67;
            assert.equal(mm.advanceMatchClock(m.matchId), 1);
        }

        assert.equal(broadcasts.length, 30);
        assert.equal(getSnapshotCalls, 30);
        assert.deepEqual(
            broadcasts.slice(0, 6).map((s) => s.tick),
            [1, 3, 5, 7, 9, 11]
        );
        assert.equal(broadcasts[broadcasts.length - 1].tick, 59);
    });

    it("holds exact every-2nd-tick 30 Hz cadence under sub-33.33 ms callback jitter without slipping to 50 ms", () => {
        let monoMs = 20_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        // Tick 1 fires at +17.5 ms (0.833 ms remainder), then each subsequent tick at +16.6 ms
        // so every 2-tick span is 33.2 ms (< 33.33 ms wall-clock threshold).
        const deltas = [17.5, 16.6, 16.6, 16.6, 16.6, 16.6, 16.6, 16.6, 16.6];
        for (const d of deltas) {
            monoMs += d;
            assert.equal(mm.advanceMatchClock(m.matchId), 1);
        }

        assert.deepEqual(
            broadcasts.map((s) => s.tick),
            [1, 3, 5, 7, 9]
        );
    });

    it("emits immediate kick, goal, and FINISHED events at 30 Hz without duplicate periodic broadcasts and handles catch-up cleanly", () => {
        let monoMs = 8_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            goalLimit: 2,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const m = mm.createMatch({ durationSeconds: 60, goalLimit: 2 });
        mm.addPlayer(m.matchId, p1, "RED");
        mm.addPlayer(m.matchId, p2, "BLUE");
        mm.startMatch(m.matchId);

        const game = getUnderlyingGame(mm, m.matchId);
        let getSnapshotCalls = 0;
        const originalGetSnapshot = game.getSnapshot.bind(game);
        game.getSnapshot = (...args) => {
            getSnapshotCalls += 1;
            return originalGetSnapshot(...args);
        };

        const stepMs = 16.67;

        // Tick 1: initial periodic broadcast
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1]);

        // Tick 2 (non-periodic): kick triggers immediate broadcast, resetting periodic cadence to +2 -> tick 4
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            1
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2]);

        // Tick 3: skipped (only 1 tick since tick 2)
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2]);

        // Tick 4 (exact periodic tick 2 + 2): kick coincides with periodic slot -> single broadcast only
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: false },
            2
        );
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            3
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 4]);

        // 3-step catch-up burst (ticks 5, 6, 7): runs 3 physics steps, emits 1 periodic snapshot at tick 7
        monoMs += 51;
        assert.equal(mm.advanceMatchClock(m.matchId), 3);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 4, 7]);

        // Tick 8 (non-periodic): goal scored -> immediate GOAL_SCORED broadcast without duplicate
        game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );
        monoMs += stepMs;
        mm.advanceMatchClock(m.matchId);
        assert.deepEqual(broadcasts.map((s) => s.tick), [1, 2, 4, 7, 8]);
        assert.equal(
            broadcasts[broadcasts.length - 1].phase,
            GameState.GOAL_SCORED
        );

        // Time expiry -> single FINISHED broadcast before completion cleanup
        monoMs += 60_000;
        mm.advanceMatchClock(m.matchId);
        assert.equal(
            broadcasts[broadcasts.length - 1].phase,
            GameState.FINISHED
        );
        assert.equal(mm.getActiveMatchCount(), 0);
        assert.equal(getSnapshotCalls, broadcasts.length);
    });

    it("rejects invalid broadcastEveryNTicks overrides (NaN, Infinity, <= 0, fractional) and honors valid integer overrides", () => {
        const invalidValues = [
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            0,
            -1,
            -3,
            0.5,
            2.5,
        ];
        for (const value of invalidValues) {
            assert.throws(
                () =>
                    new MatchManager({
                        autoTick: false,
                        broadcastEveryNTicks: value,
                    }),
                RangeError,
                `Expected RangeError for broadcastEveryNTicks=${String(value)}`
            );
        }

        // Valid explicit integer override (e.g. every 1 tick = 60 Hz) works deterministically
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            broadcastEveryNTicks: 1,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });
        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        for (let i = 0; i < 4; i++) {
            monoMs += 16.67;
            mm.advanceMatchClock(m.matchId);
        }
        assert.deepEqual(
            broadcasts.map((s) => s.tick),
            [1, 2, 3, 4]
        );
    });

    it("preserves monotonic non-compressed serverTimeMs across immediate + periodic broadcasts during multi-tick catch-up bursts", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            maxCatchUpSteps: 5,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const m = mm.createMatch();
        mm.addPlayer(m.matchId, p1, "RED");
        mm.addPlayer(m.matchId, p2, "BLUE");
        mm.startMatch(m.matchId);

        // Queue a kick and movement before a 3-step catch-up delay (52 ms at 60 Hz).
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: true },
            1
        );

        monoMs += 52; // callbackNowMs = 1052 -> executes 3 physics steps (ticks 1, 2, 3)
        assert.equal(mm.advanceMatchClock(m.matchId), 3);

        // Tick 1 emits immediately (kick); tick 3 emits periodically (3 - 1 = 2 >= 2).
        assert.deepEqual(
            broadcasts.map((s) => s.tick),
            [1, 3]
        );

        const t1 = broadcasts[0].serverTimeMs!;
        const t3 = broadcasts[1].serverTimeMs!;
        const expectedSpanMs = 2 * (1000 / 60);

        assert.ok(
            t3 > t1,
            `Expected strictly increasing catch-up serverTimeMs: ${t3} > ${t1}`
        );
        assert.ok(
            Math.abs(t3 - t1 - expectedSpanMs) < 1e-6,
            `Expected exact 2-tick span (${expectedSpanMs} ms), got ${t3 - t1} ms`
        );
        assert.equal(
            t3,
            1_052,
            "Final catch-up step must remain anchored at callbackNowMs"
        );

        // Verify SnapshotInterpolator smoothly interpolates the midpoint between
        // the two burst snapshots instead of compressing them into a 0 ms snap.
        const interp = new SnapshotInterpolator();
        const recvAtMs = 1_072; // Both burst packets arrive together after 20 ms transit
        interp.push(broadcasts[0], recvAtMs);
        interp.push(broadcasts[1], recvAtMs);

        // clockGap locks to recvAtMs - t3 = 20 -> renderTime = localNow - 20 - 75
        // Midpoint renderTime = (t1 + t3) / 2 -> localNow = (t1 + t3) / 2 + 95
        const midSnap = interp.sample((t1 + t3) / 2 + 95)!;
        const p1AtTick1 = broadcasts[0].players.find((p) => p.id === p1.playerId)!;
        const p1AtTick3 = broadcasts[1].players.find((p) => p.id === p1.playerId)!;
        const p1Mid = midSnap.players.find((p) => p.id === p1.playerId)!;
        const expectedMidX = (p1AtTick1.x + p1AtTick3.x) / 2;

        assert.ok(
            p1AtTick3.x > p1AtTick1.x,
            "Player must have moved between tick 1 and tick 3"
        );
        assert.ok(
            Math.abs(p1Mid.x - expectedMidX) < 1e-5,
            `Expected smooth midpoint x=${expectedMidX}, got ${p1Mid.x}`
        );

        // Follow-up normal tick remains strictly monotonic after the burst.
        monoMs += 16.67;
        assert.equal(mm.advanceMatchClock(m.matchId), 1); // tick 4 (no broadcast)
        monoMs += 16.67;
        assert.equal(mm.advanceMatchClock(m.matchId), 1); // tick 5 (periodic broadcast)
        assert.equal(broadcasts.length, 3);
        assert.equal(broadcasts[2].tick, 5);
        assert.ok(broadcasts[2].serverTimeMs! > t3);
    });
});
