import {
    WindowedStats,
    type PercentileSummary,
} from "../../../shared/metrics/WindowedStats.ts";

export interface ClientRenderStatsSnapshot {
    quality: number;
    canvasWidth: number;
    canvasHeight: number;
    devicePixelRatio: number;
    contextLostCount: number;
    glRenderer: string | null;
    isSoftwareRenderer: boolean;
}

export interface ClientFrameMetricsSnapshot {
    frameIntervalMs: PercentileSummary & {
        latest: number | null;
        avgFps: number;
        over16_7msCount: number;
        over33_3msCount: number;
        totalFrames: number;
    };
    updateDurationMs: PercentileSummary & { latest: number | null };
    snapshotToRenderMs: PercentileSummary & { latest: number | null };
    inputToSendMs: PercentileSummary & { latest: number | null };
    longTasks: {
        count: number;
        maxDurationMs: number;
    };
    render: ClientRenderStatsSnapshot;
}

export interface ClientFramePerfMonitorOptions {
    /** Ring-buffer capacity for frame interval & JS update duration samples. Default: 300 (~5 s at 60 Hz). */
    frameWindowCapacity?: number;
    /** Ring-buffer capacity for snapshot-to-render delay samples. Default: 180. */
    snapshotRenderWindowCapacity?: number;
    /** Ring-buffer capacity for key-to-send delay samples. Default: 120. */
    inputSendWindowCapacity?: number;
    /** Frame gaps exceeding this threshold (e.g. hidden tab) are excluded from frame interval stats. Default: 500 ms. */
    hiddenGapThresholdMs?: number;
}

const DEFAULT_FRAME_CAPACITY = 300;
const DEFAULT_SNAPSHOT_RENDER_CAPACITY = 180;
const DEFAULT_INPUT_SEND_CAPACITY = 120;
const DEFAULT_HIDDEN_GAP_THRESHOLD_MS = 500;
const FRAME_BUDGET_60HZ_MS = 1000 / 60; // 16.6667 ms
const FRAME_BUDGET_30HZ_MS = 1000 / 30; // 33.3333 ms

const DEFAULT_RENDER_STATS: ClientRenderStatsSnapshot = {
    quality: 1,
    canvasWidth: 0,
    canvasHeight: 0,
    devicePixelRatio: 1,
    contextLostCount: 0,
    glRenderer: null,
    isSoftwareRenderer: false,
};

/**
 * Lightweight, allocation-free client frame/main-thread performance monitor
 * instantiated only when debug perf instrumentation is opted in (`DEV`,
 * `?perf=1`, or `localStorage.tbg_perf === "1"`).
 *
 * Separating `frameIntervalMs` (rAF pacing, sensitive to GPU/compositor load)
 * from `updateDurationMs` (JS execution time inside `GameClient.update`) and
 * `longTasks` allows clean attribution across CPU, GPU, and network stalls.
 */
export class ClientFramePerfMonitor {
    private readonly frameIntervalStats: WindowedStats;
    private readonly updateDurationStats: WindowedStats;
    private readonly snapshotToRenderStats: WindowedStats;
    private readonly inputToSendStats: WindowedStats;
    private readonly hiddenGapThresholdMs: number;

    private lastFrameNowMs: number | null = null;
    private latestFrameIntervalMs: number | null = null;
    private latestUpdateDurationMs: number | null = null;
    private latestSnapshotToRenderMs: number | null = null;
    private latestInputToSendMs: number | null = null;

    private totalFrames = 0;
    private totalFrameIntervalMs = 0;
    private over16_7msCount = 0;
    private over33_3msCount = 0;

    private longTaskCount = 0;
    private maxLongTaskMs = 0;
    private longTaskObserver: PerformanceObserver | null = null;

    constructor(options: ClientFramePerfMonitorOptions = {}) {
        const frameCap = options.frameWindowCapacity ?? DEFAULT_FRAME_CAPACITY;
        this.frameIntervalStats = new WindowedStats(frameCap);
        this.updateDurationStats = new WindowedStats(frameCap);
        this.snapshotToRenderStats = new WindowedStats(
            options.snapshotRenderWindowCapacity ??
                DEFAULT_SNAPSHOT_RENDER_CAPACITY
        );
        this.inputToSendStats = new WindowedStats(
            options.inputSendWindowCapacity ?? DEFAULT_INPUT_SEND_CAPACITY
        );
        this.hiddenGapThresholdMs =
            options.hiddenGapThresholdMs ?? DEFAULT_HIDDEN_GAP_THRESHOLD_MS;
    }

    /**
     * Safely attaches a browser `PerformanceObserver` for `"longtask"` entries
     * when supported (Chromium). No-ops cleanly in Node, Safari, and Firefox.
     */
    public attachLongTaskObserver(): boolean {
        if (this.longTaskObserver) {
            return true;
        }
        if (typeof PerformanceObserver === "undefined") {
            return false;
        }
        const supported = PerformanceObserver.supportedEntryTypes;
        if (Array.isArray(supported) && !supported.includes("longtask")) {
            return false;
        }
        try {
            const observer = new PerformanceObserver((list) => {
                const entries = list.getEntries();
                for (let i = 0; i < entries.length; i++) {
                    this.recordLongTask(entries[i].duration);
                }
            });
            observer.observe({ type: "longtask", buffered: false });
            this.longTaskObserver = observer;
            return true;
        } catch {
            return false;
        }
    }

    public destroy(): void {
        if (this.longTaskObserver) {
            try {
                this.longTaskObserver.disconnect();
            } catch {
                // Best-effort cleanup.
            }
            this.longTaskObserver = null;
        }
    }

    public reset(): void {
        this.frameIntervalStats.reset();
        this.updateDurationStats.reset();
        this.snapshotToRenderStats.reset();
        this.inputToSendStats.reset();
        this.lastFrameNowMs = null;
        this.latestFrameIntervalMs = null;
        this.latestUpdateDurationMs = null;
        this.latestSnapshotToRenderMs = null;
        this.latestInputToSendMs = null;
        this.totalFrames = 0;
        this.totalFrameIntervalMs = 0;
        this.over16_7msCount = 0;
        this.over33_3msCount = 0;
        this.longTaskCount = 0;
        this.maxLongTaskMs = 0;
    }

    public recordFrame(
        frameStartNowMs: number,
        updateDurationMs: number,
        snapshotToRenderMs: number | null = null
    ): void {
        if (!Number.isFinite(frameStartNowMs)) {
            return;
        }

        if (this.lastFrameNowMs !== null) {
            const intervalMs = frameStartNowMs - this.lastFrameNowMs;
            if (
                Number.isFinite(intervalMs) &&
                intervalMs > 0 &&
                intervalMs <= this.hiddenGapThresholdMs
            ) {
                this.latestFrameIntervalMs = intervalMs;
                this.frameIntervalStats.record(intervalMs);
                this.totalFrames += 1;
                this.totalFrameIntervalMs += intervalMs;
                if (intervalMs > FRAME_BUDGET_60HZ_MS) {
                    this.over16_7msCount += 1;
                }
                if (intervalMs > FRAME_BUDGET_30HZ_MS) {
                    this.over33_3msCount += 1;
                }
            }
        }
        this.lastFrameNowMs = frameStartNowMs;

        if (Number.isFinite(updateDurationMs) && updateDurationMs >= 0) {
            this.latestUpdateDurationMs = updateDurationMs;
            this.updateDurationStats.record(updateDurationMs);
        }

        if (
            snapshotToRenderMs !== null &&
            Number.isFinite(snapshotToRenderMs) &&
            snapshotToRenderMs >= 0
        ) {
            this.latestSnapshotToRenderMs = snapshotToRenderMs;
            this.snapshotToRenderStats.record(snapshotToRenderMs);
        }
    }

    public recordInputToSendDelay(delayMs: number): void {
        if (
            typeof delayMs !== "number" ||
            !Number.isFinite(delayMs) ||
            delayMs < 0
        ) {
            return;
        }
        this.latestInputToSendMs = delayMs;
        this.inputToSendStats.record(delayMs);
    }

    public recordLongTask(durationMs: number): void {
        if (
            typeof durationMs !== "number" ||
            !Number.isFinite(durationMs) ||
            durationMs < 0
        ) {
            return;
        }
        this.longTaskCount += 1;
        if (durationMs > this.maxLongTaskMs) {
            this.maxLongTaskMs = durationMs;
        }
    }

    public getSnapshot(
        renderStats: ClientRenderStatsSnapshot = DEFAULT_RENDER_STATS
    ): ClientFrameMetricsSnapshot {
        const avgFps =
            this.totalFrames > 0 && this.totalFrameIntervalMs > 0
                ? (this.totalFrames * 1000) / this.totalFrameIntervalMs
                : 0;

        return {
            frameIntervalMs: {
                ...this.frameIntervalStats.getSummary(),
                latest: this.latestFrameIntervalMs,
                avgFps,
                over16_7msCount: this.over16_7msCount,
                over33_3msCount: this.over33_3msCount,
                totalFrames: this.totalFrames,
            },
            updateDurationMs: {
                ...this.updateDurationStats.getSummary(),
                latest: this.latestUpdateDurationMs,
            },
            snapshotToRenderMs: {
                ...this.snapshotToRenderStats.getSummary(),
                latest: this.latestSnapshotToRenderMs,
            },
            inputToSendMs: {
                ...this.inputToSendStats.getSummary(),
                latest: this.latestInputToSendMs,
            },
            longTasks: {
                count: this.longTaskCount,
                maxDurationMs: this.maxLongTaskMs,
            },
            render: { ...renderStats },
        };
    }
}
