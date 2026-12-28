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

export interface ClientHudFrameMetrics {
    readonly fps: number | null;
    readonly frameDropPercent: number | null;
    readonly expectedFrameMs: number | null;
    readonly sampleCount: number;
    readonly windowMs: number;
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
    /** Rolling time window (ms) used for HUD FPS and frame-drop percentage. Default: 5000 ms. */
    rollingWindowMs?: number;
}

const DEFAULT_FRAME_CAPACITY = 300;
const DEFAULT_SNAPSHOT_RENDER_CAPACITY = 180;
const DEFAULT_INPUT_SEND_CAPACITY = 120;
const DEFAULT_HIDDEN_GAP_THRESHOLD_MS = 500;
const DEFAULT_ROLLING_WINDOW_MS = 5_000;
const FPS_ROLLING_WINDOW_MS = 1_000;
const ROLLING_BUFFER_CAPACITY = 1024;
const MIN_HUD_SAMPLES = 10;
const MIN_CADENCE_MS = 3.5; // ~285 Hz upper display bound
const MAX_NOMINAL_CADENCE_MS = 1000 / 60; // 16.6667 ms (60 Hz nominal ceiling)
const DROP_RATIO_MULTIPLIER = 1.5;
const DROP_MIN_OVERHEAD_MS = 4.0;
const CADENCE_REFRESH_STRIDE = 16;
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
    private readonly rollingWindowMs: number;

    // Pre-allocated rolling 5-second circular buffer for cadence-aware HUD FPS & drop %.
    private readonly rollingTimestamps = new Float64Array(ROLLING_BUFFER_CAPACITY);
    private readonly rollingIntervals = new Float64Array(ROLLING_BUFFER_CAPACITY);
    private readonly sortScratch = new Float64Array(ROLLING_BUFFER_CAPACITY);
    private rollingHead = 0;
    private rollingCount = 0;
    private rollingIntervalSumMs = 0;
    private framesSinceCadenceRefresh = 0;
    private detectedCadenceMs: number | null = null;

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
        this.rollingWindowMs = Math.max(
            500,
            options.rollingWindowMs ?? DEFAULT_ROLLING_WINDOW_MS
        );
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
        this.rollingHead = 0;
        this.rollingCount = 0;
        this.rollingIntervalSumMs = 0;
        this.framesSinceCadenceRefresh = 0;
        this.detectedCadenceMs = null;
    }

    /**
     * Resets the inter-frame reference timestamp across tab visibility changes
     * so background throttling or returning to the tab never records a bogus
     * dropped frame, while preserving the display's detected refresh cadence.
     */
    public handleVisibilityChange(_hidden: boolean): void {
        this.lastFrameNowMs = null;
    }

    private evictExpiredRollingSamples(nowMs: number): void {
        const cutoffMs = nowMs - this.rollingWindowMs;
        while (
            this.rollingCount > 0 &&
            this.rollingTimestamps[this.rollingHead] < cutoffMs
        ) {
            this.rollingIntervalSumMs -= this.rollingIntervals[this.rollingHead];
            this.rollingHead = (this.rollingHead + 1) % ROLLING_BUFFER_CAPACITY;
            this.rollingCount -= 1;
        }
        if (this.rollingCount === 0 || this.rollingIntervalSumMs < 0) {
            this.rollingIntervalSumMs = 0;
        }
    }

    private pushRollingSample(nowMs: number, intervalMs: number): void {
        if (this.rollingCount === ROLLING_BUFFER_CAPACITY) {
            this.rollingIntervalSumMs -= this.rollingIntervals[this.rollingHead];
            this.rollingHead = (this.rollingHead + 1) % ROLLING_BUFFER_CAPACITY;
            this.rollingCount -= 1;
        }
        const tail =
            (this.rollingHead + this.rollingCount) % ROLLING_BUFFER_CAPACITY;
        this.rollingTimestamps[tail] = nowMs;
        this.rollingIntervals[tail] = intervalMs;
        this.rollingCount += 1;
        this.rollingIntervalSumMs += intervalMs;
        this.evictExpiredRollingSamples(nowMs);
    }

    private estimateInlierCadenceMs(sortedActive: Float64Array): number {
        const n = sortedActive.length;
        const p25 = sortedActive[Math.floor((n - 1) * 0.25)];
        const inlierCeiling = Math.max(p25 * 1.35, p25 + 2.5);
        let sum = 0;
        let count = 0;
        for (let i = 0; i < n; i++) {
            const v = sortedActive[i];
            if (v <= inlierCeiling) {
                sum += v;
                count += 1;
            } else {
                break;
            }
        }
        const meanInlier = count > 0 ? sum / count : p25;
        return Math.max(
            MIN_CADENCE_MS,
            Math.min(MAX_NOMINAL_CADENCE_MS, meanInlier)
        );
    }

    private updateDetectedCadenceFromSorted(sortedActive: Float64Array): number {
        const candidate = this.estimateInlierCadenceMs(sortedActive);
        if (
            this.detectedCadenceMs === null ||
            candidate < this.detectedCadenceMs * 0.96
        ) {
            this.detectedCadenceMs = candidate;
        }
        return this.detectedCadenceMs;
    }

    private refreshDetectedCadence(): void {
        const n = this.rollingCount;
        if (n < MIN_HUD_SAMPLES) {
            return;
        }
        for (let i = 0; i < n; i++) {
            this.sortScratch[i] =
                this.rollingIntervals[
                    (this.rollingHead + i) % ROLLING_BUFFER_CAPACITY
                ];
        }
        const active = this.sortScratch.subarray(0, n);
        active.sort();
        this.updateDetectedCadenceFromSorted(active);
    }

    private computeRecentFps(): number | null {
        const n = this.rollingCount;
        if (n === 0) {
            return null;
        }
        const latestIdx =
            (this.rollingHead + n - 1) % ROLLING_BUFFER_CAPACITY;
        const latestTs = this.rollingTimestamps[latestIdx];
        const fpsCutoff = latestTs - FPS_ROLLING_WINDOW_MS;
        let sumMs = 0;
        let count = 0;
        for (let offset = n - 1; offset >= 0; offset--) {
            const idx =
                (this.rollingHead + offset) % ROLLING_BUFFER_CAPACITY;
            if (this.rollingTimestamps[idx] < fpsCutoff && count >= MIN_HUD_SAMPLES) {
                break;
            }
            sumMs += this.rollingIntervals[idx];
            count += 1;
        }
        return count > 0 && sumMs > 0 ? (count * 1000) / sumMs : null;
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
                this.pushRollingSample(frameStartNowMs, intervalMs);
                this.framesSinceCadenceRefresh += 1;
                if (this.framesSinceCadenceRefresh >= CADENCE_REFRESH_STRIDE) {
                    this.framesSinceCadenceRefresh = 0;
                    this.refreshDetectedCadence();
                }
            } else if (intervalMs > this.hiddenGapThresholdMs) {
                this.evictExpiredRollingSamples(frameStartNowMs);
            }
        } else {
            this.evictExpiredRollingSamples(frameStartNowMs);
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

    /**
     * Computes display-cadence-aware rolling FPS and 5-second frame-drop percentage
     * for the permanent match HUD with zero heap allocations on the rolling window.
     */
    public getHudMetrics(nowMs?: number): ClientHudFrameMetrics {
        if (typeof nowMs === "number" && Number.isFinite(nowMs)) {
            this.evictExpiredRollingSamples(nowMs);
        }

        const n = this.rollingCount;
        if (n < MIN_HUD_SAMPLES || this.rollingIntervalSumMs <= 0) {
            return {
                fps: null,
                frameDropPercent: null,
                expectedFrameMs: this.detectedCadenceMs,
                sampleCount: n,
                windowMs: this.rollingWindowMs,
            };
        }

        for (let i = 0; i < n; i++) {
            this.sortScratch[i] =
                this.rollingIntervals[
                    (this.rollingHead + i) % ROLLING_BUFFER_CAPACITY
                ];
        }
        const active = this.sortScratch.subarray(0, n);
        active.sort();

        const expectedFrameMs = this.updateDetectedCadenceFromSorted(active);
        const dropThresholdMs = Math.max(
            expectedFrameMs * DROP_RATIO_MULTIPLIER,
            expectedFrameMs + DROP_MIN_OVERHEAD_MS
        );

        let droppedCount = 0;
        for (let i = n - 1; i >= 0; i--) {
            if (active[i] > dropThresholdMs) {
                droppedCount += 1;
            } else {
                break;
            }
        }

        const fps = this.computeRecentFps();
        const frameDropPercent = Math.min(100, (droppedCount * 100) / n);

        return {
            fps,
            frameDropPercent,
            expectedFrameMs,
            sampleCount: n,
            windowMs: this.rollingWindowMs,
        };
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
