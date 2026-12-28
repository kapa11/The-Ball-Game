import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";

export interface ClientNetworkMetricsSnapshot {
    rttMs: PercentileSummary & {
        latest: number | null;
        smoothed: number | null;
    };
    inputAckDelayMs: PercentileSummary & { latest: number | null };
    estimatedServerDelayMs: number | null;
    snapshotIntervalMs: PercentileSummary & { latest: number | null };
    snapshotJitterMs: PercentileSummary & {
        latest: number | null;
        smoothed: number;
    };
    trackedPendingSeqCount: number;
    snapshotsRecorded: number;
}

export interface ClientPerfMonitorOptions {
    /** Ring-buffer capacity for RTT samples. Default: 60 (~2 min at 0.5 Hz). */
    rttWindowCapacity?: number;
    /** Ring-buffer capacity for input-to-ack delay samples. Default: 120. */
    ackWindowCapacity?: number;
    /** Ring-buffer capacity for snapshot interval & jitter samples. Default: 300 (~10s at 30 Hz). */
    snapshotWindowCapacity?: number;
    /** Maximum unacknowledged input timestamps retained. Default: 256. */
    maxTrackedSentInputs?: number;
}

const DEFAULT_RTT_CAPACITY = 60;
const DEFAULT_ACK_CAPACITY = 120;
const DEFAULT_SNAPSHOT_CAPACITY = 300;
const DEFAULT_MAX_TRACKED_SENT_INPUTS = 256;
const RTT_EMA_ALPHA = 0.3;

/**
 * Collects client-side multiplayer network performance metrics using strictly
 * epoch-independent calculations:
 * - RTT: browser `performance.now()` - echoed browser `clientSentAtMs`.
 * - Input-to-ack delay: browser receive timestamp of the first snapshot
 *   acknowledging `seq` minus browser send timestamp of `seq`.
 * - Snapshot arrival jitter: `|(clientRecv[i] - clientRecv[i-1]) - (serverTime[i] - serverTime[i-1])|`
 *   so client and server monotonic clock epochs cancel completely.
 */
export class ClientPerfMonitor {
    private readonly rttStats: WindowedStats;
    private readonly ackDelayStats: WindowedStats;
    private readonly snapshotIntervalStats: WindowedStats;
    private readonly snapshotJitterStats: WindowedStats;
    private readonly maxTrackedSentInputs: number;

    private readonly sentAtMsBySeq = new Map<number, number>();
    private latestRttMs: number | null = null;
    private smoothedRttMs: number | null = null;
    private latestAckDelayMs: number | null = null;
    private latestSnapshotIntervalMs: number | null = null;
    private latestSnapshotJitterMs: number | null = null;
    private smoothedJitterMs = 0;

    private prevSnapshotTick = -1;
    private prevClientRecvAtMs: number | null = null;
    private prevServerTimeMs: number | null = null;
    private lastMeasuredAckSeq = 0;
    private snapshotsRecorded = 0;

    constructor(options: ClientPerfMonitorOptions = {}) {
        this.rttStats = new WindowedStats(
            options.rttWindowCapacity ?? DEFAULT_RTT_CAPACITY
        );
        this.ackDelayStats = new WindowedStats(
            options.ackWindowCapacity ?? DEFAULT_ACK_CAPACITY
        );
        const snapCap =
            options.snapshotWindowCapacity ?? DEFAULT_SNAPSHOT_CAPACITY;
        this.snapshotIntervalStats = new WindowedStats(snapCap);
        this.snapshotJitterStats = new WindowedStats(snapCap);
        this.maxTrackedSentInputs = Math.max(
            1,
            Math.floor(
                options.maxTrackedSentInputs ?? DEFAULT_MAX_TRACKED_SENT_INPUTS
            )
        );
    }

    public reset(): void {
        this.rttStats.reset();
        this.ackDelayStats.reset();
        this.snapshotIntervalStats.reset();
        this.snapshotJitterStats.reset();
        this.sentAtMsBySeq.clear();
        this.latestRttMs = null;
        this.smoothedRttMs = null;
        this.latestAckDelayMs = null;
        this.latestSnapshotIntervalMs = null;
        this.latestSnapshotJitterMs = null;
        this.smoothedJitterMs = 0;
        this.prevSnapshotTick = -1;
        this.prevClientRecvAtMs = null;
        this.prevServerTimeMs = null;
        this.lastMeasuredAckSeq = 0;
        this.snapshotsRecorded = 0;
    }

    /**
     * Resets input-sequence acknowledgement tracking after a mid-match
     * controller switch (when outbound sequence numbers restart from 1)
     * while preserving RTT, snapshot interval, and snapshot jitter history.
     */
    public resetInputAckTracking(): void {
        this.sentAtMsBySeq.clear();
        this.lastMeasuredAckSeq = 0;
        this.latestAckDelayMs = null;
    }

    /**
     * Records a measured RTT sample computed strictly from client monotonic timestamps
     * (`clientNowMs - echoedClientSentAtMs`).
     */
    public recordRtt(rttMs: number): void {
        if (typeof rttMs !== "number" || !Number.isFinite(rttMs) || rttMs < 0) {
            return;
        }
        this.latestRttMs = rttMs;
        this.smoothedRttMs =
            this.smoothedRttMs === null
                ? rttMs
                : this.smoothedRttMs + (rttMs - this.smoothedRttMs) * RTT_EMA_ALPHA;
        this.rttStats.record(rttMs);
    }

    /** Returns the EMA-smoothed RTT in milliseconds without allocating a snapshot. */
    public getSmoothedRttMs(): number | null {
        return this.smoothedRttMs;
    }

    /**
     * Records the browser monotonic timestamp when an input sequence was sent.
     */
    public recordInputSent(seq: number, clientSentAtMs: number): void {
        if (
            typeof seq !== "number" ||
            !Number.isSafeInteger(seq) ||
            seq <= 0 ||
            !Number.isFinite(clientSentAtMs)
        ) {
            return;
        }

        this.sentAtMsBySeq.set(seq, clientSentAtMs);

        // Enforce strict FIFO cap so long disconnects/packet loss never leak memory.
        while (this.sentAtMsBySeq.size > this.maxTrackedSentInputs) {
            const oldestKey = this.sentAtMsBySeq.keys().next().value;
            if (oldestKey === undefined) break;
            this.sentAtMsBySeq.delete(oldestKey);
        }
    }

    /**
     * Processes an arriving authoritative snapshot to measure:
     * 1. Epoch-independent snapshot inter-arrival interval and jitter.
     * 2. Epoch-independent input-to-acknowledgement delay for newly processed sequences.
     */
    public recordSnapshotReceived(
        snapshot: SimulationSnapshot,
        localPlayerId: string | null,
        clientRecvAtMs: number
    ): void {
        if (!Number.isFinite(clientRecvAtMs)) {
            return;
        }

        const tick = snapshot.tick;
        if (typeof tick !== "number" || !Number.isFinite(tick) || tick < 0) {
            return;
        }
        if (this.prevSnapshotTick >= 0 && tick <= this.prevSnapshotTick) {
            return;
        }

        this.snapshotsRecorded += 1;

        const serverTimeMs =
            typeof snapshot.serverTimeMs === "number" &&
            Number.isFinite(snapshot.serverTimeMs)
                ? snapshot.serverTimeMs
                : null;

        if (this.prevClientRecvAtMs !== null) {
            const clientIntervalMs = Math.max(
                0,
                clientRecvAtMs - this.prevClientRecvAtMs
            );
            this.latestSnapshotIntervalMs = clientIntervalMs;
            this.snapshotIntervalStats.record(clientIntervalMs);

            if (serverTimeMs !== null && this.prevServerTimeMs !== null) {
                // Epoch-independent transit delta: cancels both client and server clock epochs.
                const serverIntervalMs = Math.max(
                    0,
                    serverTimeMs - this.prevServerTimeMs
                );
                const jitterMs = Math.abs(clientIntervalMs - serverIntervalMs);
                this.latestSnapshotJitterMs = jitterMs;
                this.snapshotJitterStats.record(jitterMs);
                this.smoothedJitterMs += (jitterMs - this.smoothedJitterMs) / 16;
            }
        }

        this.prevSnapshotTick = tick;
        this.prevClientRecvAtMs = clientRecvAtMs;
        this.prevServerTimeMs = serverTimeMs;

        if (!localPlayerId) {
            return;
        }

        const localPlayer = snapshot.players.find(
            (p) => p.id === localPlayerId
        );
        const ackSeq = localPlayer?.lastProcessedInputSeq;
        if (
            typeof ackSeq !== "number" ||
            !Number.isSafeInteger(ackSeq) ||
            ackSeq <= this.lastMeasuredAckSeq
        ) {
            return;
        }

        // Measure delay for the newest tracked sequence acknowledged by this snapshot
        // and evict all tracked sequences <= ackSeq.
        let newestAckedSentAtMs: number | null = null;
        let newestAckedSeq = -1;
        for (const [sentSeq, sentAtMs] of this.sentAtMsBySeq) {
            if (sentSeq <= ackSeq) {
                if (sentSeq > newestAckedSeq) {
                    newestAckedSeq = sentSeq;
                    newestAckedSentAtMs = sentAtMs;
                }
                this.sentAtMsBySeq.delete(sentSeq);
            }
        }

        this.lastMeasuredAckSeq = ackSeq;

        if (newestAckedSentAtMs !== null) {
            const ackDelayMs = Math.max(
                0,
                clientRecvAtMs - newestAckedSentAtMs
            );
            this.latestAckDelayMs = ackDelayMs;
            this.ackDelayStats.record(ackDelayMs);
        }
    }

    public getSnapshot(): ClientNetworkMetricsSnapshot {
        const estimatedServerDelayMs =
            this.latestAckDelayMs !== null && this.latestRttMs !== null
                ? Math.max(0, this.latestAckDelayMs - this.latestRttMs)
                : null;

        return {
            rttMs: {
                ...this.rttStats.getSummary(),
                latest: this.latestRttMs,
                smoothed: this.smoothedRttMs,
            },
            inputAckDelayMs: {
                ...this.ackDelayStats.getSummary(),
                latest: this.latestAckDelayMs,
            },
            estimatedServerDelayMs,
            snapshotIntervalMs: {
                ...this.snapshotIntervalStats.getSummary(),
                latest: this.latestSnapshotIntervalMs,
            },
            snapshotJitterMs: {
                ...this.snapshotJitterStats.getSummary(),
                latest: this.latestSnapshotJitterMs,
                smoothed: this.smoothedJitterMs,
            },
            trackedPendingSeqCount: this.sentAtMsBySeq.size,
            snapshotsRecorded: this.snapshotsRecorded,
        };
    }
}
