import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { WindowedStats } from "../../../shared/metrics/WindowedStats.ts";
import { ClientPerfMonitor } from "../../../client/src/network/ClientPerfMonitor.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "../match/MatchManager.ts";
import {
    ServerPerfMonitor,
    type EventLoopDelayHistogram,
} from "./ServerPerfMonitor.ts";

function makePlayer(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000070${n}`,
        userId: `00000000-0000-4000-8000-00000000080${n}`,
        username: `perf_p${n}`,
        displayName: `Perf Player ${n}`,
    };
}

function makeSnapshot(
    overrides: Partial<SimulationSnapshot> & {
        tick: number;
        serverTimeMs?: number;
        localX?: number;
        localAck?: number;
        localAckTicks?: number;
    }
): SimulationSnapshot {
    const {
        tick,
        serverTimeMs = 500_000_000 + tick * 16.67, // Deliberately distant server clock epoch
        localX = Field.WORLD_MARGIN_X + 300,
        localAck = 0,
        localAckTicks = 0,
        ...rest
    } = overrides;

    return {
        players: [
            {
                id: "local-1",
                team: "RED",
                x: localX,
                y: Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2,
                vx: 0,
                vy: 0,
                lastProcessedInputSeq: localAck,
                lastProcessedInputTicks: localAckTicks,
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
        tick,
        serverTimeMs,
        phase: GameState.PLAYING,
        ...rest,
    };
}

describe("M8.6.2 Performance Instrumentation", () => {
    it("WindowedStats computes exact nearest-rank p50/p95/p99 and enforces ring-buffer capacity", () => {
        const stats = new WindowedStats(100);
        assert.deepEqual(stats.getSummary(), {
            count: 0,
            min: 0,
            max: 0,
            mean: 0,
            p50: 0,
            p95: 0,
            p99: 0,
        });

        // Record 1..100 in shuffled order plus invalid values (ignored)
        stats.record(Number.NaN);
        stats.record(Number.POSITIVE_INFINITY);
        for (let i = 100; i >= 1; i--) {
            stats.record(i);
        }

        const summary = stats.getSummary();
        assert.equal(summary.count, 100);
        assert.equal(summary.min, 1);
        assert.equal(summary.max, 100);
        assert.equal(summary.mean, 50.5);
        assert.equal(summary.p50, 50);
        assert.equal(summary.p95, 95);
        assert.equal(summary.p99, 99);

        // Ring buffer rollover: capacity 4 evicts oldest samples
        const small = new WindowedStats(4);
        for (const v of [10, 20, 30, 40, 100, 200]) {
            small.record(v);
        }
        const rolled = small.getSummary();
        assert.equal(rolled.count, 4);
        assert.equal(rolled.min, 30);
        assert.equal(rolled.max, 200);
        assert.equal(rolled.p50, 40);
        assert.equal(rolled.p99, 200);

        small.reset();
        assert.equal(small.getCount(), 0);
    });

    it("ServerPerfMonitor tracks event-loop delay histogram, process memory, and per-match telemetry", () => {
        let enabled = false;
        let disabled = false;
        let resetCount = 0;
        let currentCount = 50;

        const fakeHistogram = {
            get count() {
                return currentCount;
            },
            min: 2_000_000, // 2 ms in ns
            max: 25_000_000, // 25 ms
            mean: 6_500_000, // 6.5 ms
            percentile(p: number) {
                if (p === 50) return 5_000_000;
                if (p === 95) return 18_000_000;
                if (p === 99) return 24_000_000;
                return 0;
            },
            enable() {
                enabled = true;
                return true;
            },
            disable() {
                disabled = true;
                return true;
            },
            reset() {
                resetCount += 1;
                currentCount = 0;
            },
        } as unknown as EventLoopDelayHistogram;

        const logged: unknown[] = [];
        const monitor = new ServerPerfMonitor({
            enableLogging: true,
            windowIntervalMs: 60_000,
            createHistogram: () => fakeHistogram,
            memoryUsage: () => ({
                rss: 120 * 1024 * 1024,
                heapUsed: 45 * 1024 * 1024,
                heapTotal: 80 * 1024 * 1024,
            }),
            uptime: () => 123.456,
            logger: (_msg, payload) => logged.push(payload),
        });

        monitor.start();
        assert.equal(enabled, true);

        const snap = monitor.getSnapshot();
        assert.equal(snap.uptimeSeconds, 123.46);
        assert.equal(snap.eventLoopDelayMs.count, 50);
        assert.equal(snap.eventLoopDelayMs.p50, 5);
        assert.equal(snap.eventLoopDelayMs.p95, 18);
        assert.equal(snap.eventLoopDelayMs.p99, 24);
        assert.equal(snap.eventLoopDelayMs.max, 25);
        assert.equal(snap.memory.rssMb, 120);
        assert.equal(snap.memory.heapUsedMb, 45);
        assert.equal(snap.memory.heapTotalMb, 80);

        // Rotating window captures last window, resets histogram, and emits structured log
        const rotated = monitor.rotateWindow();
        assert.equal(resetCount, 1);
        assert.equal(rotated.eventLoopDelayMs.p95, 18);
        assert.equal(logged.length, 1);

        monitor.stop();
        assert.equal(disabled, true);
    });

    it("MatchManager records windowed tick duration, scheduling delay, broadcast interval, and emit duration", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            tickRate: 60,
            broadcastIntervalMs: 50,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: () => {
                    // Simulate 1.5 ms Socket.IO serialization/emit cost on the monotonic clock
                    monoMs += 1.5;
                },
            },
        });

        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        // Drive 12 ticks (4 broadcasts: ticks 1, 4, 7, 10 -> 3 inter-broadcast intervals)
        for (let i = 0; i < 12; i++) {
            monoMs += 17;
            mm.advanceMatchClock(m.matchId);
        }

        const all = mm.getAllMatchTimingTelemetry();
        assert.equal(all.length, 1);
        const telemetry = all[0];

        assert.equal(telemetry.tickDurationMs.count, telemetry.totalSteps);
        assert.ok(telemetry.emitDurationMs.count >= 3);
        assert.ok(
            Math.abs(telemetry.emitDurationMs.p50 - 1.5) < 1e-6,
            `Expected emitDuration p50 = 1.5 ms, got ${telemetry.emitDurationMs.p50}`
        );
        assert.ok(telemetry.broadcastIntervalMs.count >= 2);
        // Each periodic broadcast runs after 3 * 17 ms + 1.5 ms emit = 52.5 ms
        assert.ok(
            telemetry.broadcastIntervalMs.p50 >= 50 &&
                telemetry.broadcastIntervalMs.p50 <= 70,
            `Unexpected broadcast interval p50: ${telemetry.broadcastIntervalMs.p50}`
        );
    });

    it("ClientPerfMonitor computes epoch-independent RTT, input-to-ack delay, and snapshot arrival jitter", () => {
        const monitor = new ClientPerfMonitor({ maxTrackedSentInputs: 4 });

        // 1. RTT samples (browser clock - echoed browser clock)
        monitor.recordRtt(40);
        monitor.recordRtt(50);
        monitor.recordRtt(60);
        monitor.recordRtt(-5); // ignored

        // 2. Input-to-ack delay with wildly distant server clock epoch (500,000,000 ms vs client 1,000 ms)
        monitor.recordInputSent(1, 1_000);
        monitor.recordInputSent(2, 1_020);
        monitor.recordInputSent(3, 1_040);

        // Snapshot 1: serverTime = 500_000_000, clientRecv = 1_080, ack = 2
        // Newest acked seq <= 2 is seq=2 (sent at 1_020) -> ackDelay = 60 ms; seq=1 & 2 evicted, seq=3 retained
        monitor.recordSnapshotReceived(
            makeSnapshot({ tick: 1, serverTimeMs: 500_000_000, localAck: 2 }),
            "local-1",
            1_080
        );
        let snap = monitor.getSnapshot();
        assert.equal(snap.inputAckDelayMs.latest, 60);
        assert.equal(snap.trackedPendingSeqCount, 1);
        assert.equal(snap.estimatedServerDelayMs, 0); // latestAckDelay(60) - latestRtt(60) = 0

        // Snapshot 2: exactly 50 ms later on both clocks -> 0 ms jitter!
        // ack = 3 (sent at 1_040, recv at 1_130) -> ackDelay = 90 ms -> estimatedServerDelay = 90 - 60 = 30 ms
        monitor.recordSnapshotReceived(
            makeSnapshot({ tick: 4, serverTimeMs: 500_000_050, localAck: 3 }),
            "local-1",
            1_130
        );
        snap = monitor.getSnapshot();
        assert.equal(snap.snapshotIntervalMs.latest, 50);
        assert.equal(snap.snapshotJitterMs.latest, 0);
        assert.equal(snap.inputAckDelayMs.latest, 90);
        assert.equal(snap.estimatedServerDelayMs, 30);

        // Snapshot 3: 50 ms on server, 68 ms on client -> exact 18 ms arrival jitter
        monitor.recordSnapshotReceived(
            makeSnapshot({ tick: 7, serverTimeMs: 500_000_100, localAck: 3 }),
            "local-1",
            1_198
        );
        snap = monitor.getSnapshot();
        assert.equal(snap.snapshotIntervalMs.latest, 68);
        assert.equal(snap.snapshotJitterMs.latest, 18);
        assert.ok(snap.snapshotJitterMs.smoothed > 0);

        // Duplicate / older tick must be ignored
        monitor.recordSnapshotReceived(
            makeSnapshot({ tick: 7, serverTimeMs: 500_000_100, localAck: 3 }),
            "local-1",
            1_250
        );
        assert.equal(monitor.getSnapshot().snapshotsRecorded, 3);

        // FIFO bound on sentAtMsBySeq (maxTrackedSentInputs = 4)
        for (let s = 10; s <= 15; s++) {
            monitor.recordInputSent(s, 2_000 + s);
        }
        assert.equal(monitor.getSnapshot().trackedPendingSeqCount, 4);

        monitor.reset();
        assert.equal(monitor.getSnapshot().snapshotsRecorded, 0);
        assert.equal(monitor.getSnapshot().rttMs.count, 0);
    });

    it("LocalPlayerPredictor and SnapshotInterpolator expose accurate reconciliation, offset, snap, truncation, and extrapolation metrics", () => {
        const predictor = new LocalPlayerPredictor({
            maxHistoryEntries: 3,
            maxVisualOffset: 100,
        });
        const startX = Field.WORLD_MARGIN_X + 300;
        const moveRight = {
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        };

        // Initial sync (not counted as a post-init hard snap)
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({ tick: 1, localX: startX, localAck: 0, localAckTicks: 0 }),
            "local-1",
            1_000
        );
        assert.equal(predictor.getMetrics().hardSnapCount, 0);
        assert.equal(predictor.getMetrics().reconciliationCount, 0);

        // Small collision offset (20 units) -> reconciliationCount=1, recorded in visualOffsetMagnitude
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 4,
                localX: startX - 20,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1",
            1_050
        );
        let pm = predictor.getMetrics(1_050);
        assert.equal(pm.reconciliationCount, 1);
        assert.ok(Math.abs(pm.visualOffsetMagnitude.current - 20) < 1e-6);
        assert.ok(Math.abs(pm.visualOffsetMagnitude.p50 - 20) < 1e-6);
        assert.equal(pm.largeOffsetSnapCount, 0);

        // Large correction (> 100 units) -> increments hardSnapCount & largeOffsetSnapCount
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 7,
                localX: startX + 200,
                localAck: 0,
                localAckTicks: 0,
            }),
            "local-1",
            1_100
        );
        pm = predictor.getMetrics(1_100);
        assert.equal(pm.reconciliationCount, 2);
        assert.equal(pm.hardSnapCount, 1);
        assert.equal(pm.largeOffsetSnapCount, 1);
        assert.equal(pm.visualOffsetMagnitude.current, 0);
        assert.ok(pm.reconciliationsPerSecond > 0);

        // Overflow history (maxHistoryEntries=3, push 5 steps -> 2 truncated) + gap resync
        for (let i = 0; i < 5; i++) {
            predictor.update(1 / 60, moveRight, 1, 1_110 + i * 16);
        }
        assert.equal(predictor.getMetrics().historyTruncationCount, 2);

        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 10,
                localX: startX + 200,
                localAck: 1,
                localAckTicks: 1, // < truncated (1, 2) -> truncation gap resync
            }),
            "local-1",
            1_200
        );
        assert.equal(predictor.getMetrics().truncationResyncCount, 1);

        // Phase change hard snap
        predictor.syncFromAuthoritativeSnapshot(
            makeSnapshot({
                tick: 12,
                phase: GameState.GOAL_SCORED,
                localX: startX,
                localAck: 1,
                localAckTicks: 0,
            }),
            "local-1",
            1_250
        );
        assert.equal(predictor.getMetrics().hardSnapCount, 2);

        predictor.reset();
        assert.equal(predictor.getMetrics().reconciliationCount, 0);
        assert.equal(predictor.getMetrics().hardSnapCount, 0);
        assert.equal(predictor.getMetrics().historyTruncationCount, 0);

        // SnapshotInterpolator extrapolation & freeze counters
        const interpolator = new SnapshotInterpolator({
            interpolationDelayMs: 100,
            maxExtrapolationMs: 100,
        });
        interpolator.push(
            makeSnapshot({ tick: 1, serverTimeMs: 1_000 }),
            1_000
        );
        interpolator.sample(1_150); // renderTime = 1_050 (+50 ms overshoot -> extrapolation)
        interpolator.sample(1_250); // renderTime = 1_150 (+150 ms overshoot -> freeze)
        const im = interpolator.getMetrics();
        assert.equal(im.bufferedCount, 1);
        assert.equal(im.lastAcceptedTick, 1);
        assert.equal(im.interpolationDelayMs, 100);
        assert.equal(im.maxExtrapolationMs, 100);
        assert.equal(im.totalSampleFrames, 2);
        assert.equal(im.extrapolationFrames, 2);
        assert.equal(im.freezeFrames, 1);
        assert.equal(im.extrapolationRatio, 1);

        // Non-PLAYING phase samples must not dilute PLAYING-only totalSampleFrames or extrapolationRatio
        interpolator.push(
            makeSnapshot({
                tick: 2,
                serverTimeMs: 1_300,
                phase: GameState.GOAL_SCORED,
            }),
            1_300
        );
        interpolator.sample(1_450);
        interpolator.sample(1_500);
        assert.equal(interpolator.getMetrics().totalSampleFrames, 2);
        assert.equal(interpolator.getMetrics().extrapolationRatio, 1);

        interpolator.reset();
        assert.equal(interpolator.getMetrics().extrapolationFrames, 0);
        assert.equal(interpolator.getMetrics().totalSampleFrames, 0);
    });

    it("records ~33.33 ms broadcast intervals under default 30 Hz MatchManager cadence", () => {
        let monoMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => monoMs,
            hooks: {
                onMatchSnapshot: () => {
                    // no-op
                },
            },
        });
        const m = mm.createMatch();
        mm.addPlayer(m.matchId, makePlayer(1), "RED");
        mm.addPlayer(m.matchId, makePlayer(2), "BLUE");
        mm.startMatch(m.matchId);

        for (let i = 0; i < 20; i++) {
            monoMs += 16.67;
            mm.advanceMatchClock(m.matchId);
        }

        const telemetry = mm.getMatchTimingTelemetry(m.matchId)!;
        assert.equal(telemetry.broadcastIntervalMs.count, 9);
        assert.ok(
            telemetry.broadcastIntervalMs.p50 >= 33 &&
                telemetry.broadcastIntervalMs.p50 <= 34,
            `Expected ~33.34 ms 30 Hz broadcast interval p50, got ${telemetry.broadcastIntervalMs.p50}`
        );
    });
});
