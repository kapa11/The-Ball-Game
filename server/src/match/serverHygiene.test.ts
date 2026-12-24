import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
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
