import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import { InputTransmitter } from "../../../client/src/input/InputTransmitter.ts";
import { InputAckTracker } from "../../../client/src/network/InputAckTracker.ts";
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

function makeIdentity(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000050${n}`,
        userId: `00000000-0000-4000-8000-00000000060${n}`,
        username: `recon_p${n}`,
        displayName: `Recon Player ${n}`,
    };
}

function makeSnapshot(
    overrides: Partial<SimulationSnapshot> & {
        tick: number;
        localX?: number;
        localY?: number;
        localVx?: number;
        localVy?: number;
        localAck?: number | null;
        localAckTicks?: number | null;
        remoteX?: number;
        ballX?: number;
    }
): SimulationSnapshot {
    const {
        tick,
        localX = Field.WORLD_MARGIN_X + 300,
        localY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
        localVx = 0,
        localVy = 0,
        localAck = 0,
        localAckTicks = undefined,
        remoteX = Field.WORLD_MARGIN_X + 800,
        ballX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2,
        ...rest
    } = overrides;

    return {
        players: [
            {
                id: "local-1",
                team: "RED",
                x: localX,
                y: localY,
                vx: localVx,
                vy: localVy,
                ...(localAck !== null
                    ? { lastProcessedInputSeq: localAck }
                    : {}),
                ...(localAckTicks !== undefined && localAckTicks !== null
                    ? { lastProcessedInputTicks: localAckTicks }
                    : {}),
            },
            {
                id: "remote-2",
                team: "BLUE",
                x: remoteX,
                y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
                vx: 0,
                vy: 0,
                lastProcessedInputSeq: 0,
                lastProcessedInputTicks: 0,
            },
        ],
        ball: {
            x: ballX,
            y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
            vx: 0,
            vy: 0,
        },
        score: { left: 0, right: 0 },
        timer: 1,
        durationSeconds: 300,
        remainingSeconds: 299,
        goalLimit: 5,
        tick,
        serverTimeMs: 1000 + tick * 16.67,
        phase: GameState.PLAYING,
        ...rest,
    };
}

function stepReferencePlayer(
    x: number,
    y: number,
    vx: number,
    vy: number,
    inputs: PlayerInput[]
): { x: number; y: number; vx: number; vy: number } {
    const player = new Player();
    const field = new Field();
    player.physicsPosition = new Vector2(x, y);
    player.velocity = new Vector2(vx, vy);
    for (const input of inputs) {
        player.update(1 / 60, { ...input, kick: false });
        CollisionSystem.resolveBodyBoundaryCollision(
            player,
            field.boundary,
            Game.PLAYER_WALL_RESTITUTION
        );
    }
    return {
        x: player.physicsPosition.x,
        y: player.physicsPosition.y,
        vx: player.velocity.x,
        vy: player.velocity.y,
    };
}

function getLocalFromSnapshot(
    snapshot: SimulationSnapshot | null,
    playerId: string
) {
    const player = snapshot?.players.find((p) => p.id === playerId);
    assert.ok(player, `Player ${playerId} not found in snapshot`);
    return player;
}

describe("M8.5 C-lite Reconciliation — Two-Dimensional (seq, ticks) Acknowledgement", () => {
    it("1 & 2: replays exact 34 steps on (10, 1) and exact 31 steps on (10, 4) for 30 seq-10 + 5 seq-11 steps", () => {
        const predictor = new LocalPlayerPredictor();
        const startX = Field.WORLD_MARGIN_X + 200;
        const startY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                localX: startX,
                localY: startY,
                localAck: 9,
                localAckTicks: 5,
            }),
            "local-1"
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const moveUpRight: PlayerInput = { ...NEUTRAL, up: true, right: true };

        // Predict 30 steps under seq=10, then 5 steps under seq=11
        for (let i = 0; i < 30; i++) {
            predictor.update(1 / 60, moveRight, 10, 1000 + i * 16.67);
        }
        for (let i = 0; i < 5; i++) {
            predictor.update(1 / 60, moveUpRight, 11, 1500 + i * 16.67);
        }
        assert.equal(predictor.getPendingInputCount(), 35);

        // Snapshot acknowledging (10, 1): server executed 1 tick of seq=10
        const serverAfter1 = stepReferencePlayer(startX, startY, 0, 0, [
            moveRight,
        ]);
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 5,
                localX: serverAfter1.x,
                localY: serverAfter1.y,
                localVx: serverAfter1.vx,
                localVy: serverAfter1.vy,
                localAck: 10,
                localAckTicks: 1,
            }),
            "local-1"
        );

        assert.equal(predictor.getPendingInputCount(), 34);
        const pendingAfter1 = predictor.getPendingInputs();
        assert.equal(pendingAfter1[0].seq, 10);
        assert.equal(pendingAfter1[0].stepIndexInSeq, 2);
        assert.equal(pendingAfter1[28].seq, 10);
        assert.equal(pendingAfter1[28].stepIndexInSeq, 30);
        assert.equal(pendingAfter1[29].seq, 11);
        assert.equal(pendingAfter1[29].stepIndexInSeq, 1);
        assert.equal(pendingAfter1[33].seq, 11);
        assert.equal(pendingAfter1[33].stepIndexInSeq, 5);

        const expected35 = stepReferencePlayer(startX, startY, 0, 0, [
            ...Array.from({ length: 30 }, () => moveRight),
            ...Array.from({ length: 5 }, () => moveUpRight),
        ]);
        const stateAfter1 = predictor.getPredictedState()!;
        assert.ok(Math.abs(stateAfter1.x - expected35.x) < 1e-6);
        assert.ok(Math.abs(stateAfter1.y - expected35.y) < 1e-6);
        assert.ok(Math.abs(stateAfter1.vx - expected35.vx) < 1e-6);
        assert.ok(Math.abs(stateAfter1.vy - expected35.vy) < 1e-6);

        // Subsequent snapshot acknowledging (10, 4): server executed 4 ticks of seq=10
        const serverAfter4 = stepReferencePlayer(
            startX,
            startY,
            0,
            0,
            Array.from({ length: 4 }, () => moveRight)
        );
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 8,
                localX: serverAfter4.x,
                localY: serverAfter4.y,
                localVx: serverAfter4.vx,
                localVy: serverAfter4.vy,
                localAck: 10,
                localAckTicks: 4,
            }),
            "local-1"
        );

        assert.equal(predictor.getPendingInputCount(), 31);
        const pendingAfter4 = predictor.getPendingInputs();
        assert.equal(pendingAfter4[0].seq, 10);
        assert.equal(pendingAfter4[0].stepIndexInSeq, 5);

        const stateAfter4 = predictor.getPredictedState()!;
        assert.ok(Math.abs(stateAfter4.x - expected35.x) < 1e-6);
        assert.ok(Math.abs(stateAfter4.y - expected35.y) < 1e-6);
    });

    it("3: 40 ms RTT, 100 ms heartbeat, continuous movement, and 20 Hz snapshots with real MatchManager + InputTransmitter has zero prediction collapse", () => {
        const dtMs = 1000 / 60;
        const oneWayMs = 20; // 40 ms RTT
        let simMs = 1000;

        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => simMs,
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Delayed uplink and downlink queues (20 ms each way = 40 ms RTT)
        const uplink: Array<{
            deliverAtMs: number;
            input: PlayerInput;
            seq: number;
        }> = [];
        const downlink: Array<{
            deliverAtMs: number;
            snapshot: SimulationSnapshot;
        }> = [];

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

        // Sync initial kickoff snapshot before pressing Right
        const initialSnap = mm.getCurrentSnapshot(match.matchId)!;
        predictor.syncFromAuthoritativeSnapshot(initialSnap, p1.playerId);

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const initialX = predictor.getPredictedState()!.x;
        let lastBroadcastAtMs = -Infinity;
        let sawAckEqualActiveSeq = false;
        let snapshotsDelivered = 0;

        // Run 40 ticks (~667 ms) of continuous movement at 60 Hz with 20 Hz snapshots
        for (let step = 1; step <= 40; step++) {
            simMs = 1000 + step * dtMs;

            // 1. Deliver any arrived client->server input packets
            while (uplink.length > 0 && uplink[0].deliverAtMs <= simMs + 1e-6) {
                const pkt = uplink.shift()!;
                mm.updatePlayerInput(p1.playerId, pkt.input, pkt.seq);
            }

            // 2. Deliver any arrived server->client snapshots
            while (
                downlink.length > 0 &&
                downlink[0].deliverAtMs <= simMs + 1e-6
            ) {
                const { snapshot } = downlink.shift()!;
                const authLocal = getLocalFromSnapshot(snapshot, p1.playerId);
                if (
                    authLocal.lastProcessedInputSeq ===
                        transmitter.getLastSeq() &&
                    transmitter.getLastSeq() > 0
                ) {
                    sawAckEqualActiveSeq = true;
                }
                const prevX = predictor.getPredictedState()!.x;
                predictor.syncFromAuthoritativeSnapshot(snapshot, p1.playerId);
                const afterX = predictor.getPredictedState()!.x;
                // No backward snap / prediction collapse!
                assert.ok(
                    Math.abs(afterX - prevX) < 1e-6,
                    `Unexpected reconciliation jump at step ${step}: prevX=${prevX}, afterX=${afterX}, pending=${predictor.getPendingInputCount()}`
                );
                snapshotsDelivered += 1;
            }

            // 3. Client samples input, sends if changed or 100 ms heartbeat, and predicts 1 step
            transmitter.sendIfNeeded(moveRight, simMs);
            predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), simMs);

            // 4. Server ticks once at 60 Hz and broadcasts at 20 Hz (every 50 ms)
            const snap = mm.tickMatch(match.matchId, 1 / 60)!;
            if (simMs - lastBroadcastAtMs >= 50 - 1e-6) {
                lastBroadcastAtMs = simMs;
                downlink.push({
                    deliverAtMs: simMs + oneWayMs,
                    snapshot: snap,
                });
            }
        }

        assert.ok(
            snapshotsDelivered >= 10,
            `Expected >= 10 snapshots delivered, got ${snapshotsDelivered}`
        );
        assert.ok(
            sawAckEqualActiveSeq,
            "Test must exercise low-RTT windows where ackSeq === activeInputSeq before next heartbeat"
        );

        // Final predicted position matches exact 40 steps of moveRight from initialX!
        const expected = stepReferencePlayer(
            initialX,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
            0,
            0,
            Array.from({ length: 40 }, () => moveRight)
        );
        const actual = predictor.getPredictedState()!;
        assert.ok(Math.abs(actual.x - expected.x) < 1e-5);
        assert.equal(predictor.getVisualOffset().x, 0);
    });

    it("4 & 5: late sequence transition — (2, 4) never deletes seq 3 entries, then (3, 1) prunes only acknowledged entries", () => {
        const predictor = new LocalPlayerPredictor();
        const startX = Field.WORLD_MARGIN_X + 300;
        const startY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                localX: startX,
                localY: startY,
                localAck: 1,
                localAckTicks: 6,
            }),
            "local-1"
        );

        const right: PlayerInput = { ...NEUTRAL, right: true };
        const upRight: PlayerInput = { ...NEUTRAL, up: true, right: true };

        // Client predicts 3 steps of seq=2 (right), then 3 steps of seq=3 (upRight)
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, right, 2, 1000 + i * 17);
        }
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, upRight, 3, 1051 + i * 17);
        }
        assert.equal(predictor.getPendingInputCount(), 6);

        // Late transition: server ran 4 ticks of seq=2 because seq=3 arrived 1 tick late
        const serverAt2_4 = stepReferencePlayer(
            startX,
            startY,
            0,
            0,
            Array.from({ length: 4 }, () => right)
        );
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 5,
                localX: serverAt2_4.x,
                localY: serverAt2_4.y,
                localVx: serverAt2_4.vx,
                localVy: serverAt2_4.vy,
                localAck: 2,
                localAckTicks: 4,
            }),
            "local-1"
        );

        // All 3 entries of seq=2 pruned; ALL 3 entries of seq=3 MUST remain intact!
        const pendingAfterLate = predictor.getPendingInputs();
        assert.equal(pendingAfterLate.length, 3);
        assert.deepEqual(
            pendingAfterLate.map((e) => [e.seq, e.stepIndexInSeq]),
            [
                [3, 1],
                [3, 2],
                [3, 3],
            ]
        );

        // Next snapshot: server consumes seq=3 for 1 tick -> (3, 1)
        const serverAt3_1 = stepReferencePlayer(
            serverAt2_4.x,
            serverAt2_4.y,
            serverAt2_4.vx,
            serverAt2_4.vy,
            [upRight]
        );
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 6,
                localX: serverAt3_1.x,
                localY: serverAt3_1.y,
                localVx: serverAt3_1.vx,
                localVy: serverAt3_1.vy,
                localAck: 3,
                localAckTicks: 1,
            }),
            "local-1"
        );

        // Only (3, 1) pruned; (3, 2) and (3, 3) remain and are replayed!
        const pendingAfter3_1 = predictor.getPendingInputs();
        assert.equal(pendingAfter3_1.length, 2);
        assert.deepEqual(
            pendingAfter3_1.map((e) => [e.seq, e.stepIndexInSeq]),
            [
                [3, 2],
                [3, 3],
            ]
        );
        const expected = stepReferencePlayer(
            serverAt3_1.x,
            serverAt3_1.y,
            serverAt3_1.vx,
            serverAt3_1.vy,
            [upRight, upRight]
        );
        const actual = predictor.getPredictedState()!;
        assert.ok(Math.abs(actual.x - expected.x) < 1e-9);
        assert.ok(Math.abs(actual.y - expected.y) < 1e-9);
    });

    it("6: early sequence transition — (3, 1) removes older seq 2 entries and the first seq 3 entry", () => {
        const predictor = new LocalPlayerPredictor();
        const startX = Field.WORLD_MARGIN_X + 300;
        const startY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                localX: startX,
                localY: startY,
                localAck: 1,
                localAckTicks: 6,
            }),
            "local-1"
        );

        const right: PlayerInput = { ...NEUTRAL, right: true };
        const upRight: PlayerInput = { ...NEUTRAL, up: true, right: true };

        // Client predicts 3 steps of seq=2, then 3 steps of seq=3
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, right, 2, 1000 + i * 17);
        }
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, upRight, 3, 1051 + i * 17);
        }

        // Early arrival: server only ran 2 ticks of seq=2 before seq=3 arrived and ran 1 tick
        const serverAt3_1 = stepReferencePlayer(startX, startY, 0, 0, [
            right,
            right,
            upRight,
        ]);
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 4,
                localX: serverAt3_1.x,
                localY: serverAt3_1.y,
                localVx: serverAt3_1.vx,
                localVy: serverAt3_1.vy,
                localAck: 3,
                localAckTicks: 1,
            }),
            "local-1"
        );

        // Older seq=2 entries (2,1..3) and (3,1) are removed; only (3,2) and (3,3) remain
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [
                [3, 2],
                [3, 3],
            ]
        );
        const expected = stepReferencePlayer(
            serverAt3_1.x,
            serverAt3_1.y,
            serverAt3_1.vx,
            serverAt3_1.vy,
            [upRight, upRight]
        );
        const actual = predictor.getPredictedState()!;
        assert.ok(Math.abs(actual.x - expected.x) < 1e-9);
        assert.ok(Math.abs(actual.y - expected.y) < 1e-9);
    });

    it("7: WebSocket backpressure suppressing heartbeats reconciles accurately and remains bounded with explicit truncation resync", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        let suppressHeartbeats = true;
        const transmitter = new InputTransmitter(
            (input, seq, options) => {
                if (suppressHeartbeats && options?.isHeartbeat) {
                    return false; // Simulate ws.bufferedAmount > 4096
                }
                mm.updatePlayerInput(p1.playerId, input, seq);
                return true;
            },
            { heartbeatIntervalMs: 100 }
        );
        const predictor = new LocalPlayerPredictor({
            maxHistoryEntries: 40,
            maxHistoryAgeMs: 2_000,
        });

        predictor.syncFromAuthoritativeSnapshot(
            mm.getCurrentSnapshot(match.matchId)!,
            p1.playerId
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        // Initial state change sends seq=1 immediately
        assert.equal(transmitter.sendIfNeeded(moveRight, monoMs), 1);

        // Hold Right for 30 ticks (500 ms) while ALL heartbeats are suppressed -> seq stays 1!
        for (let i = 1; i <= 30; i++) {
            monoMs += 1000 / 60;
            assert.equal(transmitter.sendIfNeeded(moveRight, monoMs), null);
            assert.equal(transmitter.getLastSeq(), 1);
            predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), monoMs);
        }
        assert.equal(predictor.getPendingInputCount(), 30);

        // Server executes 27 ticks under retained seq=1
        let serverSnap: SimulationSnapshot | null = null;
        for (let i = 0; i < 27; i++) {
            serverSnap = mm.tickMatch(match.matchId, 1 / 60);
        }
        const serverLocal = getLocalFromSnapshot(serverSnap, p1.playerId);
        assert.equal(serverLocal.lastProcessedInputSeq, 1);
        assert.equal(serverLocal.lastProcessedInputTicks, 27);

        // Client reconciles against (1, 27): keeps exact 3 remaining steps (1, 28..30)!
        predictor.syncFromAuthoritativeSnapshot(serverSnap!, p1.playerId);
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [
                [1, 28],
                [1, 29],
                [1, 30],
            ]
        );

        // Now verify explicit truncation resync policy when size bound drops unacked entries:
        const boundedPredictor = new LocalPlayerPredictor({
            maxHistoryEntries: 5,
            maxHistoryAgeMs: 2_000,
        });
        boundedPredictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({ tick: 1, localAck: 0, localAckTicks: 0 }),
            "local-1"
        );
        for (let i = 1; i <= 10; i++) {
            boundedPredictor.update(1 / 60, moveRight, 1, 1000 + i * 16);
        }
        assert.equal(boundedPredictor.getPendingInputCount(), 5);
        assert.equal(boundedPredictor.hasTruncatedHistory(), true);

        // Snapshot older than truncated entries (1, 2) < truncated (1, 5):
        // explicitly resyncs cleanly to authoritative state instead of claiming exact replay
        boundedPredictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 3,
                localX: Field.WORLD_MARGIN_X + 310,
                localAck: 1,
                localAckTicks: 2,
            }),
            "local-1"
        );
        assert.equal(boundedPredictor.getPendingInputCount(), 0);
        assert.equal(boundedPredictor.hasTruncatedHistory(), false);
        assert.equal(
            boundedPredictor.getPredictedState()!.x,
            Field.WORLD_MARGIN_X + 310
        );
        assert.equal(boundedPredictor.getLastRecordedStepIndexInSeq(), 2);

        suppressHeartbeats = false;
    });

    it("8: recovers cleanly after the server's 750 ms stale-input timeout", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            staleInputTimeoutMs: 750,
            monotonicNow: () => monoMs,
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        const transmitter = new InputTransmitter((input, seq) => {
            mm.updatePlayerInput(p1.playerId, input, seq);
            return true;
        });
        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(
            mm.getCurrentSnapshot(match.matchId)!,
            p1.playerId
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const moveDown: PlayerInput = { ...NEUTRAL, down: true };

        // Send seq=1 (right), server consumes 3 ticks -> (1, 3)
        transmitter.sendIfNeeded(moveRight, monoMs);
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), monoMs);
            monoMs += 1000 / 60;
            mm.tickMatch(match.matchId, 1 / 60);
        }

        // Network goes silent > 750 ms -> server neutralizes player & freezes (1, 3)
        monoMs += 800;
        const staleSnap1 = mm.tickMatch(match.matchId, 1 / 60)!;
        const staleSnap2 = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(
            getLocalFromSnapshot(staleSnap1, p1.playerId).lastProcessedInputSeq,
            1
        );
        assert.equal(
            getLocalFromSnapshot(staleSnap1, p1.playerId)
                .lastProcessedInputTicks,
            3
        );
        assert.equal(
            getLocalFromSnapshot(staleSnap2, p1.playerId)
                .lastProcessedInputTicks,
            3,
            "Tick counter must stay frozen while input is stale-neutralized"
        );

        predictor.syncFromAuthoritativeSnapshot(staleSnap2, p1.playerId);
        assert.equal(predictor.getPendingInputCount(), 0);

        // Connectivity recovers: client sends seq=2 (down) and predicts 2 steps
        const nextSeq = transmitter.sendIfNeeded(moveDown, monoMs);
        assert.equal(nextSeq, 2);
        predictor.update(1 / 60, moveDown, nextSeq!, monoMs);
        predictor.update(1 / 60, moveDown, nextSeq!, monoMs + 16);

        // Server processes 1 tick of seq=2 -> (2, 1)
        monoMs += 1000 / 60;
        const recoveredSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        const recoveredLocal = getLocalFromSnapshot(recoveredSnap, p1.playerId);
        assert.equal(recoveredLocal.lastProcessedInputSeq, 2);
        assert.equal(recoveredLocal.lastProcessedInputTicks, 1);

        predictor.syncFromAuthoritativeSnapshot(recoveredSnap, p1.playerId);
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [[2, 2]]
        );
    });

    it("9: key held through GOAL_SCORED -> RESETTING -> PLAYING resets server tick index to 1 after kickoff and seeds client cleanly", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            goalPauseDurationSeconds: 0.05, // 3 ticks pause
            goalLimit: 5,
            monotonicNow: () => monoMs,
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(
            mm.getCurrentSnapshot(match.matchId)!,
            p1.playerId
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        mm.updatePlayerInput(p1.playerId, moveRight, 10);

        // Run 4 PLAYING ticks under seq=10 -> (10, 4)
        for (let i = 0; i < 4; i++) {
            monoMs += 1000 / 60;
            const s = mm.tickMatch(match.matchId, 1 / 60)!;
            predictor.update(1 / 60, moveRight, 10, monoMs);
            predictor.syncFromAuthoritativeSnapshot(s, p1.playerId);
        }
        assert.equal(predictor.getLastAcknowledgedSeq(), 10);
        assert.equal(predictor.getLastAcknowledgedTicks(), 4);

        // Trigger a real goal by placing the ball inside the right goal pocket
        const activeMatch = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(match.matchId)!;
        activeMatch.game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );

        // Tick that scores goal: transitions PLAYING -> GOAL_SCORED
        monoMs += 1000 / 60;
        const goalSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(goalSnap.phase, GameState.GOAL_SCORED);
        predictor.syncFromAuthoritativeSnapshot(goalSnap, p1.playerId);
        assert.equal(predictor.getPendingInputCount(), 0);

        // Advance through GOAL_SCORED ticks while player STILL holds seq=10:
        // counter must reset to 0 and NEVER increment during GOAL_SCORED or RESETTING
        let phaseSnap = goalSnap;
        while (phaseSnap.phase === GameState.GOAL_SCORED) {
            monoMs += 1000 / 60;
            phaseSnap = mm.tickMatch(match.matchId, 1 / 60)!;
            const local = getLocalFromSnapshot(phaseSnap, p1.playerId);
            assert.equal(
                local.lastProcessedInputTicks,
                0,
                "Tick counter must not increment during GOAL_SCORED"
            );
            predictor.syncFromAuthoritativeSnapshot(phaseSnap, p1.playerId);
        }
        assert.equal(phaseSnap.phase, GameState.RESETTING);

        // RESETTING tick -> calls resetAfterGoal() and transitions back to PLAYING (tick index still 0)
        monoMs += 1000 / 60;
        const kickoffSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(kickoffSnap.phase, GameState.PLAYING);
        assert.equal(
            getLocalFromSnapshot(kickoffSnap, p1.playerId)
                .lastProcessedInputTicks,
            0
        );
        predictor.syncFromAuthoritativeSnapshot(kickoffSnap, p1.playerId);
        assert.equal(predictor.getLastAcknowledgedSeq(), 10);
        assert.equal(predictor.getLastAcknowledgedTicks(), 0);
        assert.equal(predictor.getLastRecordedSeq(), 10);
        assert.equal(predictor.getLastRecordedStepIndexInSeq(), 0);

        // Client predicts 2 steps after kickoff while STILL holding seq=10 -> tagged (10, 1) and (10, 2)
        predictor.update(1 / 60, moveRight, 10, monoMs + 16);
        predictor.update(1 / 60, moveRight, 10, monoMs + 32);
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [
                [10, 1],
                [10, 2],
            ]
        );

        // First PLAYING tick after kickoff on server MUST start at tick index 1!
        monoMs += 1000 / 60;
        const firstPostKickoffSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        const postLocal = getLocalFromSnapshot(
            firstPostKickoffSnap,
            p1.playerId
        );
        assert.equal(postLocal.lastProcessedInputSeq, 10);
        assert.equal(postLocal.lastProcessedInputTicks, 1);

        predictor.syncFromAuthoritativeSnapshot(
            firstPostKickoffSnap,
            p1.playerId
        );
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [[10, 2]]
        );
    });

    it("10: browser suspension where server progresses farther than client advances local step index so next step is > ackTicks", () => {
        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({ tick: 1, localAck: 9, localAckTicks: 2 }),
            "local-1"
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        // Client records 3 steps under seq=10: (10, 1..3), then browser suspends
        predictor.update(1 / 60, moveRight, 10, 1000);
        predictor.update(1 / 60, moveRight, 10, 1017);
        predictor.update(1 / 60, moveRight, 10, 1034);
        assert.equal(predictor.getLastRecordedStepIndexInSeq(), 3);

        // Browser resumes: server has already advanced to (10, 18)
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 20,
                localX: Field.WORLD_MARGIN_X + 360,
                localVx: 200,
                localAck: 10,
                localAckTicks: 18,
            }),
            "local-1"
        );
        assert.equal(predictor.getPendingInputCount(), 0);
        assert.equal(predictor.getLastAcknowledgedSeq(), 10);
        assert.equal(predictor.getLastAcknowledgedTicks(), 18);
        assert.equal(predictor.getLastRecordedSeq(), 10);
        assert.equal(predictor.getLastRecordedStepIndexInSeq(), 18);

        // Next predicted step under seq=10 MUST be (10, 19), NOT (10, 4)!
        predictor.update(1 / 60, moveRight, 10, 1350);
        assert.deepEqual(
            predictor
                .getPendingInputs()
                .map((e) => [e.seq, e.stepIndexInSeq]),
            [[10, 19]]
        );

        // A snapshot at (10, 18) cannot discard it; a snapshot at (10, 19) prunes it cleanly
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 21,
                localX: Field.WORLD_MARGIN_X + 363.33,
                localVx: 200,
                localAck: 10,
                localAckTicks: 19,
            }),
            "local-1"
        );
        assert.equal(predictor.getPendingInputCount(), 0);
    });

    it("11: input sequence changing between two prediction steps tags the first new-sequence step with stepIndexInSeq = 1", () => {
        const transmitter = new InputTransmitter(() => true);
        const predictor = new LocalPlayerPredictor();
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({ tick: 1, localAck: 0, localAckTicks: 0 }),
            "local-1"
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const moveDown: PlayerInput = { ...NEUTRAL, down: true };

        // Step 1 & 2 under seq=1 (right)
        transmitter.sendIfNeeded(moveRight, 1000);
        predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), 1000);
        transmitter.sendIfNeeded(moveRight, 1017);
        predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), 1017);

        // Input changes to down -> transmitter immediately advances to seq=2 BEFORE step 3
        assert.equal(transmitter.sendIfNeeded(moveDown, 1034), 2);
        predictor.update(1 / 60, moveDown, transmitter.getLastSeq(), 1034);
        predictor.update(1 / 60, moveDown, transmitter.getLastSeq(), 1051);

        const pending = predictor.getPendingInputs();
        assert.deepEqual(
            pending.map((e) => [e.seq, e.stepIndexInSeq, e.input.right, e.input.down]),
            [
                [1, 1, true, false],
                [1, 2, true, false],
                [2, 1, false, true],
                [2, 2, false, true],
            ]
        );
    });

    it("12: clamped visual correction near a field boundary never carries phantom behind-the-wall offset", () => {
        const predictor = new LocalPlayerPredictor({
            maxVisualOffset: 120,
            visualCorrectionDecayRate: 14,
        });
        const wallX = Field.WORLD_MARGIN_X + Player.PLAYER_RADIUS; // 135
        const midY = Field.WORLD_MARGIN_Y + 120; // outside goal mouth

        // Start at wallX
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                localX: wallX,
                localY: midY,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1"
        );

        // Snapshot 2 pushes player right to wallX + 10 while moving left -> visualOffsetX = -10 (rendered at wallX)
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 2,
                localX: wallX + 10,
                localY: midY,
                localVx: -Player.MAX_SPEED,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1"
        );
        assert.equal(predictor.getVisualOffset().x, -10);
        assert.equal(predictor.getRenderedPosition()!.x, wallX);

        // Player predicts moving left into the wall while offset is still negative:
        // simX reaches wallX while offset is still ~-5, so unclamped (simX + offset) < wallX,
        // whereas rendered position stays clamped at wallX.
        for (let i = 0; i < 3; i++) {
            predictor.update(1 / 60, { ...NEUTRAL, left: true }, 1, 1000 + i * 16);
        }
        const simBeforeSnap3 = predictor.getPredictedState()!.x;
        const offsetBeforeSnap3 = predictor.getVisualOffset().x;
        assert.ok(
            simBeforeSnap3 + offsetBeforeSnap3 < wallX - 1,
            `Unclamped position should be behind the left wall before snap 3 (got ${simBeforeSnap3 + offsetBeforeSnap3} vs ${wallX})`
        );
        assert.equal(predictor.getRenderedPosition()!.x, wallX);

        // Snapshot 3 reconciles player to wallX + 20 with ack (1, 3):
        // visualOffsetX MUST be anchored to clamped prevRender (wallX), i.e. -20, NOT unclamped (~-25)!
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 5,
                localX: wallX + 20,
                localY: midY,
                localAck: 1,
                localAckTicks: 3,
            }),
            "local-1"
        );
        assert.ok(
            Math.abs(predictor.getVisualOffset().x - -20) < 1e-6,
            `Expected clamped offset -20, got ${predictor.getVisualOffset().x}`
        );
        assert.equal(predictor.getRenderedPosition()!.x, wallX);
    });

    it("13: rejects invalid, negative, non-finite, duplicate, and out-of-order snapshot ticks and malformed ack ticks", () => {
        const predictor = new LocalPlayerPredictor();
        const startX = Field.WORLD_MARGIN_X + 300;
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                localX: startX,
                localAck: 2,
                localAckTicks: 3,
            }),
            "local-1"
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        predictor.update(1 / 60, moveRight, 3, 1017);
        predictor.update(1 / 60, moveRight, 3, 1034);
        const before = predictor.getPredictedState()!;

        // Non-number, NaN, Infinity, -Infinity, negative, duplicate, and older ticks must ALL be rejected
        for (const badTick of [
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            -1,
            -100,
            10,
            9,
            "11" as unknown as number,
            undefined as unknown as number,
        ]) {
            predictor.syncFromAuthoritativeSnapshot(
                makeSnapshot({
                    tick: badTick,
                    localX: 200,
                    localAck: 99,
                    localAckTicks: 99,
                }),
                "local-1"
            );
            assert.equal(predictor.getPredictedState()!.x, before.x);
            assert.equal(predictor.getPendingInputCount(), 2);
            assert.equal(predictor.getLastAcknowledgedSeq(), 2);
            assert.equal(predictor.getLastAcknowledgedTicks(), 3);
            assert.equal(predictor.getLastReconciledTick(), 10);
        }

        // Malformed lastProcessedInputTicks (-1, NaN, 1.5, string) on newer tick must NOT corrupt history
        let tick = 11;
        for (const badAckTicks of [
            -1,
            Number.NaN,
            1.5,
            "2" as unknown as number,
        ]) {
            predictor.syncFromAuthoritativeSnapshot(
                makeSnapshot({
                    tick: tick++,
                    localX: 220,
                    localAck: 3,
                    localAckTicks: badAckTicks,
                }),
                "local-1"
            );
            assert.equal(predictor.getPredictedState()!.x, before.x);
            assert.equal(predictor.getPendingInputCount(), 2);
            assert.equal(predictor.getLastAcknowledgedSeq(), 2);
            assert.equal(predictor.getLastAcknowledgedTicks(), 3);
        }

        // Missing lastProcessedInputSeq on newer tick safely preserves pending history
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({ tick: 20, localX: 250, localAck: null }),
            "local-1"
        );
        assert.equal(predictor.getPendingInputCount(), 2);
        assert.equal(predictor.getPredictedState()!.x, before.x);
    });

    it("14: replay cap replays the oldest unacknowledged entries [0..maxReplaySteps) rather than skipping them", () => {
        const predictor = new LocalPlayerPredictor({
            maxHistoryEntries: 20,
            maxReplaySteps: 4,
            maxHistoryAgeMs: 5_000,
        });
        const startX = Field.WORLD_MARGIN_X + 300;
        const startY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 1,
                localX: startX,
                localY: startY,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1"
        );

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const moveDown: PlayerInput = { ...NEUTRAL, down: true };

        // Record 4 oldest steps moving RIGHT (seq=1), then 4 newer steps moving DOWN (seq=2)
        for (let i = 0; i < 4; i++) {
            predictor.update(1 / 60, moveRight, 1, 1000 + i * 16);
        }
        for (let i = 0; i < 4; i++) {
            predictor.update(1 / 60, moveDown, 2, 1100 + i * 16);
        }
        assert.equal(predictor.getPendingInputCount(), 8);

        // Snapshot at (0, 0) -> all 8 entries are unacknowledged, capped at maxReplaySteps=4.
        // MUST replay the oldest 4 entries (moveRight), NOT the newest 4 entries (moveDown)!
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 2,
                localX: startX,
                localY: startY,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1"
        );

        const expectedOldest4 = stepReferencePlayer(
            startX,
            startY,
            0,
            0,
            Array.from({ length: 4 }, () => moveRight)
        );
        const actual = predictor.getPredictedState()!;
        assert.ok(Math.abs(actual.x - expectedOldest4.x) < 1e-9);
        assert.ok(Math.abs(actual.y - expectedOldest4.y) < 1e-9);
        assert.equal(actual.y, startY, "Must not have skipped oldest right steps to replay newer down steps");
    });

    it("15: MatchManager lastProcessedInputTicks resets, increments, freezes when stale, and resets on reconnect", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            staleInputTimeoutMs: 750,
            monotonicNow: () => monoMs,
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Initial counter is 0
        assert.equal(
            getLocalFromSnapshot(
                mm.getCurrentSnapshot(match.matchId),
                p1.playerId
            ).lastProcessedInputTicks,
            0
        );

        // New seq=1 -> tick 1 sets counter to 1, ticks 2 & 3 increment to 2 & 3
        mm.updatePlayerInput(p1.playerId, { ...NEUTRAL, right: true }, 1);
        monoMs += 17;
        assert.equal(
            getLocalFromSnapshot(
                mm.tickMatch(match.matchId, 1 / 60),
                p1.playerId
            ).lastProcessedInputTicks,
            1
        );
        monoMs += 17;
        assert.equal(
            getLocalFromSnapshot(
                mm.tickMatch(match.matchId, 1 / 60),
                p1.playerId
            ).lastProcessedInputTicks,
            2
        );
        monoMs += 17;
        assert.equal(
            getLocalFromSnapshot(
                mm.tickMatch(match.matchId, 1 / 60),
                p1.playerId
            ).lastProcessedInputTicks,
            3
        );

        // New seq=2 resets tick counter to 1 on first consumed tick, then increments to 2
        mm.updatePlayerInput(p1.playerId, { ...NEUTRAL, down: true }, 2);
        monoMs += 17;
        const s2_1 = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(getLocalFromSnapshot(s2_1, p1.playerId).lastProcessedInputSeq, 2);
        assert.equal(getLocalFromSnapshot(s2_1, p1.playerId).lastProcessedInputTicks, 1);

        monoMs += 17;
        const s2_2 = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(getLocalFromSnapshot(s2_2, p1.playerId).lastProcessedInputTicks, 2);

        // Stale timeout freezes counter at 2
        monoMs += 800;
        const stale = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(getLocalFromSnapshot(stale, p1.playerId).lastProcessedInputSeq, 2);
        assert.equal(getLocalFromSnapshot(stale, p1.playerId).lastProcessedInputTicks, 2);

        // Disconnect and reconnect resets both seq and ticks to 0
        mm.removePlayer(p1.playerId);
        mm.addPlayer(match.matchId, p1);
        const reconnectedSnap = mm.getCurrentSnapshot(match.matchId)!;
        assert.equal(
            getLocalFromSnapshot(reconnectedSnap, p1.playerId)
                .lastProcessedInputSeq,
            0
        );
        assert.equal(
            getLocalFromSnapshot(reconnectedSnap, p1.playerId)
                .lastProcessedInputTicks,
            0
        );

        // Fresh seq=1 after reconnect starts cleanly at (1, 1)
        const reconnectedEpoch =
            mm.getHumanControlState(p1.playerId)!.controlEpoch;
        mm.updatePlayerInput(
            p1.playerId,
            { ...NEUTRAL, left: true },
            1,
            reconnectedEpoch
        );
        monoMs += 17;
        const afterReconn = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(
            getLocalFromSnapshot(afterReconn, p1.playerId)
                .lastProcessedInputSeq,
            1
        );
        assert.equal(
            getLocalFromSnapshot(afterReconn, p1.playerId)
                .lastProcessedInputTicks,
            1
        );
    });

    it("16: kicks during GOAL_SCORED and RESETTING do not trigger immediate kick broadcasts or carry into kickoff", () => {
        let monoMs = 1_000;
        const broadcasts: SimulationSnapshot[] = [];
        const mm = new MatchManager({
            autoTick: false,
            goalPauseDurationSeconds: 0.05,
            goalLimit: 5,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: (_id, snap) => broadcasts.push(snap),
            },
        });
        const p1 = makeIdentity(1);
        const p2 = makeIdentity(2);
        const match = mm.createMatch();
        mm.addPlayer(match.matchId, p1, "RED");
        mm.addPlayer(match.matchId, p2, "BLUE");
        mm.startMatch(match.matchId);

        // Score a goal to enter GOAL_SCORED
        const activeMatch = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(match.matchId)!;
        activeMatch.game.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );
        monoMs += 17;
        const goalSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(goalSnap.phase, GameState.GOAL_SCORED);
        assert.equal(broadcasts.length, 1, "Goal itself must still broadcast immediately");

        // Press kick during GOAL_SCORED -> must NOT emit an immediate kick broadcast
        mm.updatePlayerInput(p1.playerId, { ...NEUTRAL, kick: true }, 1);
        monoMs += 17;
        const pauseSnap1 = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(pauseSnap1.phase, GameState.GOAL_SCORED);
        assert.equal(
            broadcasts.length,
            1,
            "Kick during GOAL_SCORED must not trigger an immediate kick broadcast"
        );

        // Advance to RESETTING and press kick again during RESETTING
        mm.updatePlayerInput(p1.playerId, { ...NEUTRAL, kick: false }, 2);
        let snap = pauseSnap1;
        while (snap.phase === GameState.GOAL_SCORED) {
            monoMs += 17;
            snap = mm.tickMatch(match.matchId, 1 / 60)!;
        }
        assert.equal(snap.phase, GameState.RESETTING);

        mm.updatePlayerInput(p1.playerId, { ...NEUTRAL, kick: true }, 3);
        monoMs += 17;
        const kickoffSnap = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(kickoffSnap.phase, GameState.PLAYING);
        assert.equal(
            broadcasts.length,
            1,
            "Kick during RESETTING must not trigger an immediate kick broadcast"
        );

        // Place player right next to the ball on kickoff and tick PLAYING without new kick:
        // the celebration kick must NOT have carried over into kickoff!
        const p1Body = activeMatch.game.players.get(p1.playerId)!.body;
        const ball = activeMatch.game.ball;
        p1Body.physicsPosition = new Vector2(
            ball.physicsPosition.x - p1Body.radius - ball.radius - 2,
            ball.physicsPosition.y
        );

        monoMs += 17;
        const firstPlaySnap = mm.tickMatch(match.matchId, 1 / 60)!;
        assert.equal(broadcasts.length, 1, "Carried kick must not trigger on kickoff");
        assert.equal(firstPlaySnap.ball.vx, 0, "Ball must not be kicked on kickoff");
        assert.equal(firstPlaySnap.ball.vy, 0);
    });

    it("preserves smooth collision decay, large-offset snap, legacy seq-only compatibility, remote/ball isolation, and reconnect reset", () => {
        const predictor = new LocalPlayerPredictor({
            maxVisualOffset: 120,
            visualCorrectionDecayRate: 14,
            visualOffsetEpsilon: 0.25,
        });
        const interpolator = new SnapshotInterpolator({
            interpolationDelayMs: 100,
        });
        const startX = Field.WORLD_MARGIN_X + 400;
        const startY = Field.WORLD_MARGIN_Y + 300;

        // Legacy snapshot omitting lastProcessedInputTicks still works cleanly
        const s1 = makeSnapshot({
            tick: 1,
            serverTimeMs: 1000,
            localX: startX,
            localY: startY,
            localAck: 0,
            remoteX: 800,
            ballX: 600,
        });
        predictor.syncFromAuthoritativeSnapshot(s1, "local-1");
        interpolator.push(s1, 1000);

        predictor.update(1 / 60, { ...NEUTRAL, right: true }, 1, 1017);
        const predictedBefore = predictor.getPredictedState()!;

        // 25-unit collision pushback -> simulation snaps to auth, visualOffset absorbs smoothly
        const authCollisionX = predictedBefore.x - 25;
        const s2 = makeSnapshot({
            tick: 4,
            serverTimeMs: 1050,
            localX: authCollisionX,
            localY: startY,
            localAck: 1,
            remoteX: 820,
            ballX: 640,
        });
        predictor.syncFromAuthoritativeSnapshot(s2, "local-1");
        interpolator.push(s2, 1050);

        assert.equal(predictor.getPredictedState()!.x, authCollisionX);
        assert.ok(Math.abs(predictor.getVisualOffset().x - 25) < 1e-6);

        // Remote player and ball stay strictly interpolated
        const composed = predictor.composeSnapshot(interpolator.sample(1125)!)!;
        assert.equal(
            composed.players.find((p) => p.id === "remote-2")!.x,
            810
        );
        assert.equal(composed.ball.x, 620);

        // Visual offset decays monotonically to exact 0 without mutating sim state
        for (let i = 0; i < 40; i++) {
            predictor.update(1 / 60, NEUTRAL, 0, 1060 + i * 17);
            assert.equal(predictor.getPredictedState()!.x, authCollisionX);
        }
        assert.equal(predictor.getVisualOffset().x, 0);

        // Large correction (> 120) snaps immediately
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                localX: authCollisionX + 200,
                localY: startY,
                localAck: 1,
                localAckTicks: 1,
            }),
            "local-1"
        );
        assert.equal(predictor.getVisualOffset().x, 0);
        assert.equal(predictor.getRenderedPosition()!.x, authCollisionX + 200);

        // Disconnect resets predictor & ackTracker while preserving InputTransmitter.seq
        const transmitter = new InputTransmitter(() => true);
        const ackTracker = new InputAckTracker();
        transmitter.sendIfNeeded({ ...NEUTRAL, right: true }, 2000);
        transmitter.sendIfNeeded({ ...NEUTRAL, down: true }, 2020);
        transmitter.resetState();
        ackTracker.reset();
        predictor.reset();

        assert.equal(transmitter.getLastSeq(), 2);
        assert.equal(ackTracker.getLastAcknowledgedSeq(), 0);
        assert.equal(predictor.getLastAcknowledgedSeq(), 0);
        assert.equal(predictor.getLastAcknowledgedTicks(), 0);
        assert.equal(predictor.getLastReconciledTick(), -1);
    });

    it("M8.6.4: default 30 Hz MatchManager snapshots + 75 ms SnapshotInterpolator + LocalPlayerPredictor reconcile cleanly and preserve authority boundaries under 40 ms RTT", () => {
        const oneWayMs = 20; // 40 ms RTT
        let simMs = 1000;

        const downlink: Array<{
            deliverAtMs: number;
            snapshot: SimulationSnapshot;
        }> = [];

        // Uses MatchManager default 30 Hz broadcast cadence (every 2 ticks at 60 Hz)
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

        // Give the ball initial velocity and drive remote player p2 so both remote
        // player and ball move authoritatively across the simulation.
        const underlyingGame = (
            mm as unknown as {
                activeMatches: Map<
                    string,
                    {
                        game: {
                            ball: { velocity: { x: number; y: number } };
                        };
                    }
                >;
            }
        ).activeMatches.get(match.matchId)!.game;
        underlyingGame.ball.velocity.x = 0;
        underlyingGame.ball.velocity.y = 120;

        const uplink: Array<{
            deliverAtMs: number;
            input: PlayerInput;
            seq: number;
        }> = [];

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
        const interpolator = new SnapshotInterpolator(); // default 75 ms delay

        // Deliver initial kickoff snapshot with consistent oneWayMs latency (no artificial latency step).
        const initialSnap = mm.getCurrentSnapshot(match.matchId)!;
        const initialRecvAtMs = simMs + oneWayMs;
        predictor.syncFromAuthoritativeSnapshot(
            initialSnap,
            p1.playerId,
            initialRecvAtMs
        );
        interpolator.push(initialSnap, initialRecvAtMs);

        const moveRight: PlayerInput = { ...NEUTRAL, right: true };
        const moveDown: PlayerInput = { ...NEUTRAL, down: true };
        const initialX = predictor.getPredictedState()!.x;
        const initialRemoteY = initialSnap.players.find(
            (p) => p.id === p2.playerId
        )!.y;
        const initialBallY = initialSnap.ball.y;
        let snapshotsDelivered = 0;
        let checkedAuthorityFrames = 0;
        let remoteSeq = 0;

        for (let step = 1; step <= 60; step++) {
            // Advance slightly above 16.6667 ms so each step executes exactly 1 fixed physics tick
            simMs += 16.67;

            // Keep remote player p2 actively moving on the server (every 6 ticks ~100 ms heartbeat)
            if (step === 1 || step % 6 === 0) {
                remoteSeq += 1;
                mm.updatePlayerInput(p2.playerId, moveDown, remoteSeq);
            }

            while (uplink.length > 0 && uplink[0].deliverAtMs <= simMs + 1e-6) {
                const pkt = uplink.shift()!;
                mm.updatePlayerInput(p1.playerId, pkt.input, pkt.seq);
            }

            while (
                downlink.length > 0 &&
                downlink[0].deliverAtMs <= simMs + 1e-6
            ) {
                const pkt = downlink.shift()!;
                const prevX = predictor.getPredictedState()!.x;
                predictor.syncFromAuthoritativeSnapshot(
                    pkt.snapshot,
                    p1.playerId,
                    pkt.deliverAtMs
                );
                const afterX = predictor.getPredictedState()!.x;
                assert.ok(
                    Math.abs(afterX - prevX) < 1e-5,
                    `Unexpected 30 Hz reconciliation jump at step ${step}: prevX=${prevX}, afterX=${afterX}`
                );
                interpolator.push(pkt.snapshot, pkt.deliverAtMs);
                snapshotsDelivered += 1;
            }

            transmitter.sendIfNeeded(moveRight, simMs);
            predictor.update(1 / 60, moveRight, transmitter.getLastSeq(), simMs);
            assert.equal(mm.advanceMatchClock(match.matchId), 1);

            const interpolated = interpolator.sample(simMs);
            assert.ok(interpolated);
            // Copy interpolated remote + ball values BEFORE composeSnapshot runs
            const interpLocal = interpolated.players.find(
                (p) => p.id === p1.playerId
            )!;
            const interpRemote = {
                ...interpolated.players.find((p) => p.id === p2.playerId)!,
            };
            const interpBall = { ...interpolated.ball };

            const rendered = predictor.composeSnapshot(interpolated);
            assert.ok(rendered);

            const predictedRenderPos = predictor.getRenderedPosition()!;
            const renderedLocal = rendered.players.find(
                (p) => p.id === p1.playerId
            )!;
            const renderedRemote = rendered.players.find(
                (p) => p.id === p2.playerId
            )!;

            // 1. Local player MUST come from LocalPlayerPredictor (not the 75 ms delayed interpolated state).
            assert.equal(renderedLocal.x, predictedRenderPos.x);
            assert.equal(renderedLocal.y, predictedRenderPos.y);
            if (step >= 10) {
                assert.ok(
                    renderedLocal.x > interpLocal.x,
                    `Expected predicted local player (${renderedLocal.x}) ahead of 75 ms delayed interpolated local (${interpLocal.x})`
                );
            }

            // 2. Remote player MUST come verbatim from the interpolated authoritative snapshot.
            assert.equal(renderedRemote.x, interpRemote.x);
            assert.equal(renderedRemote.y, interpRemote.y);
            assert.equal(renderedRemote.vx, interpRemote.vx);
            assert.equal(renderedRemote.vy, interpRemote.vy);

            // 3. Ball MUST come verbatim from the interpolated authoritative snapshot.
            assert.equal(rendered.ball.x, interpBall.x);
            assert.equal(rendered.ball.y, interpBall.y);
            assert.equal(rendered.ball.vx, interpBall.vx);
            assert.equal(rendered.ball.vy, interpBall.vy);
            checkedAuthorityFrames += 1;
        }

        // Confirm remote player and ball actually moved and were tracked authoritatively.
        const finalRendered = predictor.composeSnapshot(
            interpolator.sample(simMs)
        )!;
        assert.ok(
            finalRendered.players.find((p) => p.id === p2.playerId)!.y >
                initialRemoteY,
            "Remote player must have moved authoritatively via interpolated snapshots"
        );
        assert.ok(
            finalRendered.ball.y > initialBallY,
            "Ball must have moved authoritatively via interpolated snapshots"
        );
        assert.equal(checkedAuthorityFrames, 60);

        // 60 ticks at 30 Hz (minus ~1 in-flight downlink snapshot) -> >= 28 snapshots delivered
        assert.ok(
            snapshotsDelivered >= 28,
            `Expected >= 28 snapshots delivered at 30 Hz over 60 ticks, got ${snapshotsDelivered}`
        );
        assert.equal(
            interpolator.getMetrics().extrapolationFrames,
            0,
            "Steady 30 Hz stream at 40 ms RTT must not extrapolate with 75 ms delay"
        );
        assert.equal(
            predictor.getMetrics(simMs).hardSnapCount,
            0,
            "Continuous movement must produce zero hard snaps"
        );

        const expected = stepReferencePlayer(
            initialX,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
            0,
            0,
            Array.from({ length: 60 }, () => moveRight)
        );
        assert.ok(
            Math.abs(predictor.getPredictedState()!.x - expected.x) < 1e-4
        );
    });
});
