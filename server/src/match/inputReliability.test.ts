import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlayerInput } from "../../../shared/protocol.ts";
import {
    createNeutralPlayerInput,
    InputTransmitter,
} from "../../../client/src/input/InputTransmitter.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

const playerA: AuthenticatedPlayerIdentity = {
    playerId: "11111111-1111-4111-8111-111111111111",
    userId: "aaaa1111-1111-4111-8111-111111111111",
    username: "alpha",
    displayName: "Alpha",
};

const playerB: AuthenticatedPlayerIdentity = {
    playerId: "22222222-2222-4222-8222-222222222222",
    userId: "bbbb2222-2222-4222-8222-222222222222",
    username: "beta",
    displayName: "Beta",
};

describe("Client InputTransmitter (Bounded Transmission, Heartbeat & Blur Flush)", () => {
    it("sends immediately on key press and release without flooding identical render frames", () => {
        const sent: { input: PlayerInput; seq: number; isHeartbeat: boolean }[] =
            [];
        const tx = new InputTransmitter((input, seq, opts) => {
            sent.push({
                input: { ...input },
                seq,
                isHeartbeat: opts?.isHeartbeat === true,
            });
            return true;
        });

        const pressRight: PlayerInput = {
            ...createNeutralPlayerInput(),
            right: true,
        };

        // Initial press sends immediately (seq 1)
        assert.equal(tx.sendIfNeeded(pressRight, 1000), 1);

        // Next 5 render frames within 80 ms with identical input send NOTHING
        for (let t = 1016; t <= 1080; t += 16) {
            assert.equal(tx.sendIfNeeded(pressRight, t), null);
        }
        assert.equal(sent.length, 1);

        // Key release sends immediately (seq 2)
        const release = createNeutralPlayerInput();
        assert.equal(tx.sendIfNeeded(release, 1085), 2);
        assert.equal(sent.length, 2);
        assert.equal(sent[1].input.right, false);
        assert.equal(sent[1].seq, 2);
        assert.equal(sent[1].isHeartbeat, false);
    });

    it("sends heartbeats every 100 ms while held and respects backpressure rejection", () => {
        let allowSend = true;
        const sent: { input: PlayerInput; seq: number; isHeartbeat: boolean }[] =
            [];
        const tx = new InputTransmitter(
            (input, seq, opts) => {
                if (!allowSend && opts?.isHeartbeat) {
                    return false;
                }
                sent.push({
                    input: { ...input },
                    seq,
                    isHeartbeat: opts?.isHeartbeat === true,
                });
                return true;
            },
            { heartbeatIntervalMs: 100 }
        );

        const heldUp: PlayerInput = { ...createNeutralPlayerInput(), up: true };

        assert.equal(tx.sendIfNeeded(heldUp, 0), 1);
        assert.equal(tx.sendIfNeeded(heldUp, 50), null);
        assert.equal(tx.sendIfNeeded(heldUp, 99), null);

        // At 100 ms, heartbeat fires (seq 2)
        assert.equal(tx.sendIfNeeded(heldUp, 100), 2);
        assert.equal(sent[1].isHeartbeat, true);
        assert.equal(sent[1].input.up, true);

        // Under backpressure, heartbeat is dropped without advancing seq
        allowSend = false;
        assert.equal(tx.sendIfNeeded(heldUp, 200), null);
        assert.equal(tx.getLastSeq(), 2);

        // Once backpressure clears, next heartbeat succeeds with seq 3
        allowSend = true;
        assert.equal(tx.sendIfNeeded(heldUp, 216), 3);
        assert.equal(sent[2].seq, 3);
    });

    it("immediately transmits neutral input on blur/visibility loss and avoids duplicate neutral sends", () => {
        const sent: { input: PlayerInput; seq: number }[] = [];
        const tx = new InputTransmitter((input, seq) => {
            sent.push({ input: { ...input }, seq });
            return true;
        });

        tx.sendIfNeeded({ ...createNeutralPlayerInput(), left: true }, 100);
        assert.equal(sent.length, 1);

        // Window blur triggers immediate neutral packet
        assert.equal(tx.sendNeutral(120), 2);
        assert.equal(sent.length, 2);
        assert.deepEqual(sent[1].input, createNeutralPlayerInput());

        // Subsequent visibilitychange when already neutral does not spam duplicate neutral
        assert.equal(tx.sendNeutral(125), null);
        assert.equal(sent.length, 2);
    });

    it("ensures kick is edge-triggered and never re-triggered by heartbeats", () => {
        const sent: { input: PlayerInput; seq: number; isHeartbeat: boolean }[] =
            [];
        const tx = new InputTransmitter(
            (input, seq, opts) => {
                sent.push({
                    input: { ...input },
                    seq,
                    isHeartbeat: opts?.isHeartbeat === true,
                });
                return true;
            },
            { heartbeatIntervalMs: 100 }
        );

        // Frame 1: Space pressed while moving right
        assert.equal(
            tx.sendIfNeeded(
                { ...createNeutralPlayerInput(), right: true, kick: true },
                1000
            ),
            1
        );
        assert.equal(sent[0].input.kick, true);

        // Frame 2: PlayerInputReader returns kick:false on next frame -> clears kick state immediately
        assert.equal(
            tx.sendIfNeeded(
                { ...createNeutralPlayerInput(), right: true, kick: false },
                1016
            ),
            2
        );
        assert.equal(sent[1].input.kick, false);

        // Frame at +100ms heartbeat: kick remains false
        assert.equal(
            tx.sendIfNeeded(
                { ...createNeutralPlayerInput(), right: true, kick: false },
                1116
            ),
            3
        );
        assert.equal(sent[2].isHeartbeat, true);
        assert.equal(sent[2].input.kick, false);
    });

    it("resets transmitter state on match transitions so held input is immediately re-sent", () => {
        const sent: { input: PlayerInput; seq: number; isHeartbeat: boolean }[] =
            [];
        const tx = new InputTransmitter((input, seq, opts) => {
            sent.push({
                input: { ...input },
                seq,
                isHeartbeat: opts?.isHeartbeat === true,
            });
            return true;
        });

        const heldRight: PlayerInput = {
            ...createNeutralPlayerInput(),
            right: true,
        };

        assert.equal(tx.sendIfNeeded(heldRight, 1000), 1);
        // Same input 16 ms later is suppressed
        assert.equal(tx.sendIfNeeded(heldRight, 1016), null);

        // Match transition (e.g. matchJoined / matchStarted) resets transmitter state
        tx.resetState();

        // Same held input is immediately re-transmitted as a non-heartbeat packet
        assert.equal(tx.sendIfNeeded(heldRight, 1020), 2);
        assert.equal(sent.length, 2);
        assert.equal(sent[1].isHeartbeat, false);
        assert.equal(sent[1].input.right, true);
    });
});

describe("Server MatchManager Stale-Input Timeout & Input Sequencing", () => {
    it("neutralizes directional inputs independently per player after 750 ms of silence", () => {
        let nowMs = 10_000;
        const mm = new MatchManager({
            autoTick: false,
            staleInputTimeoutMs: 750,
            now: () => nowMs,
        });

        const match = mm.createMatch({ durationSeconds: 300, goalLimit: 5 });
        mm.addPlayer(match.matchId, playerA, "RED");
        mm.addPlayer(match.matchId, playerB, "BLUE");
        mm.startMatch(match.matchId);

        // Both players start moving right at t = 10_000
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                1
            ),
            true
        );
        assert.equal(
            mm.updatePlayerInput(
                playerB.playerId,
                { ...createNeutralPlayerInput(), left: true },
                1
            ),
            true
        );

        // Advance 400 ms: playerB sends heartbeat, playerA is silent -> both still active (< 750 ms)
        nowMs += 400;
        assert.equal(
            mm.updatePlayerInput(
                playerB.playerId,
                { ...createNeutralPlayerInput(), left: true },
                2
            ),
            true
        );

        const snapBeforeTimeout = mm.tickMatch(match.matchId, 1 / 60);
        assert.ok(snapBeforeTimeout);
        const aBefore = snapBeforeTimeout.players.find(
            (p) => p.id === playerA.playerId
        )!;
        const bBefore = snapBeforeTimeout.players.find(
            (p) => p.id === playerB.playerId
        )!;
        assert.ok(aBefore.vx > 0, "playerA should still accelerate before 750 ms");
        assert.ok(bBefore.vx < 0, "playerB should accelerate left");

        // Advance another 400 ms (total 800 ms since playerA's last input, 400 ms since playerB's)
        nowMs += 400;
        // Tick several frames so playerA decelerates to 0 while playerB keeps accelerating left
        let latestSnap = snapBeforeTimeout;
        for (let i = 0; i < 15; i++) {
            latestSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        }

        const aAfter = latestSnap.players.find(
            (p) => p.id === playerA.playerId
        )!;
        const bAfter = latestSnap.players.find(
            (p) => p.id === playerB.playerId
        )!;
        assert.equal(
            aAfter.vx,
            0,
            "playerA directional input must be neutralized after 750 ms timeout"
        );
        assert.ok(
            bAfter.vx < bBefore.vx,
            "playerB must keep moving independently because it sent a heartbeat"
        );

        mm.shutdown();
    });

    it("rejects duplicate, out-of-order, and invalid sequence numbers without overwriting newer release state", () => {
        let nowMs = 20_000;
        const mm = new MatchManager({
            autoTick: false,
            now: () => nowMs,
        });

        const match = mm.createMatch({ durationSeconds: 300, goalLimit: 5 });
        mm.addPlayer(match.matchId, playerA, "RED");
        mm.addPlayer(match.matchId, playerB, "BLUE");
        mm.startMatch(match.matchId);

        // seq 1: move right
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                1
            ),
            true
        );

        // seq 2: release key
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                createNeutralPlayerInput(),
                2
            ),
            true
        );

        // Duplicate seq 2 and out-of-order seq 1 trying to re-apply right:true MUST be rejected
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                2
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                1
            ),
            false
        );

        // Invalid seq values rejected
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                0
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                -5
            ),
            false
        );
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true },
                2.5
            ),
            false
        );

        // Tick: playerA must remain stationary because stale right:true was rejected
        const snap = mm.tickMatch(match.matchId, 1 / 60)!;
        const aState = snap.players.find((p) => p.id === playerA.playerId)!;
        assert.equal(aState.vx, 0);

        mm.shutdown();
    });

    it("clears input timestamps and sequence state on disconnect so reconnecting players start fresh", () => {
        let nowMs = 30_000;
        const mm = new MatchManager({
            autoTick: false,
            now: () => nowMs,
        });

        const match = mm.createMatch({ durationSeconds: 300, goalLimit: 5 });
        mm.addPlayer(match.matchId, playerA, "RED");
        mm.addPlayer(match.matchId, playerB, "BLUE");
        mm.startMatch(match.matchId);

        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), up: true },
                50
            ),
            true
        );

        // Disconnect playerA -> cleans up inputs, lastInputAtMs, and lastInputSeq
        mm.removePlayer(playerA.playerId);

        // Reconnect playerA -> fresh client starting at seq 1 with new controlEpoch must be accepted
        mm.addPlayer(match.matchId, playerA, "RED");
        const reconnectedEpoch = mm.getHumanControlState(playerA.playerId)!.controlEpoch;
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), down: true },
                1,
                reconnectedEpoch
            ),
            true
        );

        const snap = mm.tickMatch(match.matchId, 1 / 60)!;
        const aState = snap.players.find((p) => p.id === playerA.playerId)!;
        assert.ok(aState.vy > 0, "reconnected playerA should move down with seq 1");

        mm.shutdown();
    });

    it("resets sequence, neutral input, and old kick state on fast socket takeover without prior removePlayer", () => {
        let nowMs = 40_000;
        const mm = new MatchManager({
            autoTick: false,
            now: () => nowMs,
        });

        const match = mm.createMatch({ durationSeconds: 300, goalLimit: 5 });
        mm.addPlayer(match.matchId, playerA, "RED");
        mm.addPlayer(match.matchId, playerB, "BLUE");
        mm.startMatch(match.matchId);

        // Old socket sends seq 420 with movement + kick:true (unconsumed before takeover)
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), right: true, kick: true },
                420
            ),
            true
        );

        // Fast takeover: addPlayer() is called for existing connected participant without removePlayer()
        const rejoined = mm.addPlayer(match.matchId, playerA, "RED");
        assert.equal(rejoined.participant.team, "RED");

        // Tick once immediately before new client sends input: old movement & kick must NOT carry over
        const snapBeforeNewInput = mm.tickMatch(match.matchId, 1 / 60)!;
        const aBefore = snapBeforeNewInput.players.find(
            (p) => p.id === playerA.playerId
        )!;
        assert.equal(aBefore.vx, 0, "old right:true movement must be cleared on takeover");

        // New client restarts at seq 1 with kick:true under the new controlEpoch -> must be accepted
        const takeoverEpoch = mm.getHumanControlState(playerA.playerId)!.controlEpoch;
        assert.equal(
            mm.updatePlayerInput(
                playerA.playerId,
                { ...createNeutralPlayerInput(), left: true, kick: true },
                1,
                takeoverEpoch
            ),
            true
        );

        const snapAfterNewInput = mm.tickMatch(match.matchId, 1 / 60)!;
        const aAfter = snapAfterNewInput.players.find(
            (p) => p.id === playerA.playerId
        )!;
        assert.ok(aAfter.vx < 0, "new client input starting at seq 1 must be accepted");

        mm.shutdown();
    });
});
