import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { InputAckTracker } from "../../../client/src/network/InputAckTracker.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

function makePlayer(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000030${n}`,
        userId: `00000000-0000-4000-8000-00000000040${n}`,
        username: `ack_p${n}`,
        displayName: `Ack Player ${n}`,
    };
}

function getPlayerAck(
    snapshot: SimulationSnapshot | null,
    playerId: string
): number | undefined {
    return snapshot?.players.find((p) => p.id === playerId)
        ?.lastProcessedInputSeq;
}

describe("M8.3 Server Input Acknowledgements", () => {
    it("does not acknowledge received input until a simulation tick consumes it", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        assert.equal(getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId), 0);

        // Input seq=1 received, but simulation has not stepped yet
        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: false, right: true, kick: false },
                1
            ),
            true
        );
        assert.equal(
            getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId),
            0,
            "Received input must not be acknowledged before simulation consumes it"
        );

        // After simulation step, ack advances to 1 for p1 and stays 0 for p2
        monoMs += 17;
        const snap = mm.tickMatch(match.matchId, 1 / 60);
        assert.equal(getPlayerAck(snap, p1.playerId), 1);
        assert.equal(getPlayerAck(snap, p2.playerId), 0);
    });

    it("batches multiple received inputs before a tick and acknowledges the latest consumed seq", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        mm.updatePlayerInput(
            p1.playerId,
            { up: true, down: false, left: false, right: false, kick: false },
            1
        );
        mm.updatePlayerInput(
            p1.playerId,
            { up: true, down: false, left: false, right: true, kick: false },
            2
        );
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: false },
            3
        );

        // Still 0 before tick
        assert.equal(getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId), 0);

        monoMs += 17;
        const snap = mm.tickMatch(match.matchId, 1 / 60);
        assert.equal(getPlayerAck(snap, p1.playerId), 3);
    });

    it("rejects duplicate and out-of-order inputs without affecting acknowledgements", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: false, right: true, kick: false },
                5
            ),
            true
        );
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 5);

        // Duplicate, lower, zero, and negative seq must be rejected
        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: true, right: false, kick: false },
                5
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: true, right: false, kick: false },
                3
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: true, right: false, kick: false },
                0
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: false, down: false, left: true, right: false, kick: false },
                -2
            ),
            false
        );

        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 5);
    });

    it("acknowledges heartbeats with unchanged movement only after simulation processes them", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        const heldRight = {
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        };

        mm.updatePlayerInput(p1.playerId, heldRight, 1);
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 1);

        // 100 ms later, client sends heartbeat with identical movement state and seq=2
        monoMs += 100;
        assert.equal(mm.updatePlayerInput(p1.playerId, heldRight, 2), true);

        // Must NOT be acknowledged before the tick runs
        assert.equal(getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId), 1);

        // After the tick consumes the fresh heartbeat, ack advances to 2
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 2);
    });

    it("acknowledges kick inputs exactly once and only after simulation consumes the kick", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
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
            { up: false, down: false, left: false, right: false, kick: true },
            1
        );
        // Immediate snapshot before tick must NOT acknowledge unprocessed kick
        assert.equal(getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId), 0);

        // Simulation consumes kick and emits immediate out-of-band snapshot with ack=1
        monoMs += 17;
        mm.tickMatch(match.matchId, 1 / 60);
        assert.equal(broadcasts.length, 1);
        assert.equal(getPlayerAck(broadcasts[0], p1.playerId), 1);

        // Next tick without new input does not re-trigger kick or emit another immediate snapshot
        monoMs += 17;
        const nextSnap = mm.tickMatch(match.matchId, 1 / 60);
        assert.equal(broadcasts.length, 1);
        assert.equal(getPlayerAck(nextSnap, p1.playerId), 1);
    });

    it("does not acknowledge or execute stale-neutralized unprocessed inputs (including latched kick)", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            staleInputTimeoutMs: 750,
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
            { up: false, down: false, left: false, right: true, kick: false },
            1
        );
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 1);
        assert.equal(broadcasts.length, 0);

        // seq=2 arrives with kick=true, then server stalls 800 ms (> 750 ms) before next tick
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: true },
            2
        );
        monoMs += 800;
        const staleSnap = mm.tickMatch(match.matchId, 1 / 60);
        // Stale-neutralized latched kick must be discarded (no immediate kick broadcast)
        // and seq=2 must NOT be acknowledged as processed.
        assert.equal(broadcasts.length, 0);
        assert.equal(getPlayerAck(staleSnap, p1.playerId), 1);

        // Fresh input seq=3 (kick=false -> then seq=4 kick=true) still works normally afterward
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: false },
            3
        );
        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: false, kick: true },
            4
        );
        monoMs += 17;
        const freshSnap = mm.tickMatch(match.matchId, 1 / 60);
        assert.equal(broadcasts.length, 1);
        assert.equal(getPlayerAck(freshSnap, p1.playerId), 4);
    });

    it("resets acknowledgements on player removal, reconnection, and match cleanup", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        mm.updatePlayerInput(
            p1.playerId,
            { up: false, down: false, left: false, right: true, kick: false },
            12
        );
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 12);

        // Player disconnects and reconnects -> ack resets to 0 so fresh seq=1 is accepted
        mm.removePlayer(p1.playerId);
        mm.addPlayer(match.matchId, p1);
        assert.equal(getPlayerAck(mm.getCurrentSnapshot(match.matchId), p1.playerId), 0);
        const reconnectedEpoch = mm.getHumanControlState(p1.playerId)!.controlEpoch;

        assert.equal(
            mm.updatePlayerInput(
                p1.playerId,
                { up: true, down: false, left: false, right: false, kick: false },
                1,
                reconnectedEpoch
            ),
            true
        );
        monoMs += 17;
        assert.equal(getPlayerAck(mm.tickMatch(match.matchId, 1 / 60), p1.playerId), 1);

        // Completing/cleaning up match leaves no stale active state
        mm.completeMatch(match.matchId);
        assert.equal(mm.getCurrentSnapshot(match.matchId), null);
    });
});

describe("M8.3 Client InputAckTracker", () => {
    function makeSnap(ack?: number): SimulationSnapshot {
        return {
            players: [
                {
                    id: "local-1",
                    team: "RED",
                    x: 300,
                    y: 400,
                    vx: 0,
                    vy: 0,
                    ...(ack !== undefined ? { lastProcessedInputSeq: ack } : {}),
                },
                {
                    id: "remote-2",
                    team: "BLUE",
                    x: 800,
                    y: 400,
                    vx: 0,
                    vy: 0,
                    lastProcessedInputSeq: 99,
                },
            ],
            ball: { x: 600, y: 400, vx: 0, vy: 0 },
            score: { left: 0, right: 0 },
            timer: 1,
            durationSeconds: 300,
            remainingSeconds: 299,
            goalLimit: 5,
            tick: 1,
            serverTimeMs: 1000,
            phase: GameState.PLAYING,
        };
    }

    it("tracks local player acknowledgements, rejects regressions, and ignores missing/invalid fields", () => {
        const tracker = new InputAckTracker();
        assert.equal(tracker.getLastAcknowledgedSeq(), 0);

        // Missing ack field is safely ignored
        assert.equal(tracker.updateFromSnapshot(makeSnap(undefined), "local-1"), 0);

        // Advances monotonically for local player only (ignores remote-2's 99)
        assert.equal(tracker.updateFromSnapshot(makeSnap(4), "local-1"), 4);
        assert.equal(tracker.updateFromSnapshot(makeSnap(7), "local-1"), 7);

        // Regressions and duplicates are rejected
        assert.equal(tracker.updateFromSnapshot(makeSnap(7), "local-1"), 7);
        assert.equal(tracker.updateFromSnapshot(makeSnap(3), "local-1"), 7);
        assert.equal(tracker.updateFromSnapshot(makeSnap(-1), "local-1"), 7);
        assert.equal(tracker.getLastAcknowledgedSeq(), 7);
    });

    it("resets cleanly on session/match changes", () => {
        const tracker = new InputAckTracker();
        tracker.updateFromSnapshot(makeSnap(15), "local-1");
        assert.equal(tracker.getLastAcknowledgedSeq(), 15);

        tracker.reset();
        assert.equal(tracker.getLastAcknowledgedSeq(), 0);
        assert.equal(tracker.updateFromSnapshot(makeSnap(1), "local-1"), 1);
    });
});
