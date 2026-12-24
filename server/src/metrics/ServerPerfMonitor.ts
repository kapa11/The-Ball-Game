import { monitorEventLoopDelay } from "node:perf_hooks";
import type { PercentileSummary } from "../../../shared/metrics/WindowedStats.ts";
import type { MatchTimingTelemetry } from "../match/MatchManager.ts";

export type EventLoopDelayHistogram = ReturnType<typeof monitorEventLoopDelay>;

export interface ServerMemoryMetrics {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
}

export interface ServerPerfSnapshot {
    capturedAt: string;
    uptimeSeconds: number;
    eventLoopDelayMs: PercentileSummary;
    memory: ServerMemoryMetrics;
    activeMatchCount: number;
    matches: MatchTimingTelemetry[];
}

export interface ServerPerfMonitorOptions {
    /** Resolution for Node perf_hooks.monitorEventLoopDelay in ms. Default: 10 ms. */
    eventLoopResolutionMs?: number;
    /** Interval for periodic window resets & optional debug logging in ms. Default: 10000 ms. */
    windowIntervalMs?: number;
    /** Emit periodic console.debug summaries. Default: TBG_PERF_METRICS === "1" || TBG_TIMING_TELEMETRY === "1". */
    enableLogging?: boolean;
    /** Optional provider returning per-match timing telemetry. */
    getMatchesTelemetry?: () => MatchTimingTelemetry[];
    /** Injectable process.memoryUsage provider for deterministic testing. */
    memoryUsage?: () => {
        rss: number;
        heapUsed: number;
        heapTotal: number;
    };
    /** Injectable process.uptime provider for deterministic testing. */
    uptime?: () => number;
    /** Injectable histogram factory for deterministic testing. */
    createHistogram?: (resolutionMs: number) => EventLoopDelayHistogram;
    /** Injectable logger for deterministic testing. */
    logger?: (message: string, payload: unknown) => void;
}

const DEFAULT_EVENT_LOOP_RESOLUTION_MS = 10;
const DEFAULT_WINDOW_INTERVAL_MS = 10_000;
const NS_PER_MS = 1_000_000;
const BYTES_PER_MB = 1024 * 1024;

function round3(value: number): number {
    return Number.isFinite(value) ? Number(value.toFixed(3)) : 0;
}

function round2(value: number): number {
    return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

function readHistogramSummary(
    histogram: EventLoopDelayHistogram
): PercentileSummary {
    const count = histogram.count;
    if (count === 0) {
        return {
            count: 0,
            min: 0,
            max: 0,
            mean: 0,
            p50: 0,
            p95: 0,
            p99: 0,
        };
    }

    const rawMin = histogram.min;
    const minMs = Number.isFinite(rawMin) && rawMin >= 0 ? rawMin / NS_PER_MS : 0;
    const maxMs = Number.isFinite(histogram.max) ? histogram.max / NS_PER_MS : 0;
    const meanMs = Number.isFinite(histogram.mean)
        ? histogram.mean / NS_PER_MS
        : 0;

    return {
        count,
        min: round3(minMs),
        max: round3(maxMs),
        mean: round3(meanMs),
        p50: round3(histogram.percentile(50) / NS_PER_MS),
        p95: round3(histogram.percentile(95) / NS_PER_MS),
        p99: round3(histogram.percentile(99) / NS_PER_MS),
    };
}

/**
 * Monitors Node.js event-loop delay (via perf_hooks.monitorEventLoopDelay),
 * process memory (RSS, heapUsed, heapTotal), and aggregates per-match timing
 * telemetry into a safe, non-sensitive diagnostic snapshot.
 */
export class ServerPerfMonitor {
    private readonly eventLoopResolutionMs: number;
    private readonly windowIntervalMs: number;
    private readonly enableLogging: boolean;
    private readonly getMatchesTelemetry: () => MatchTimingTelemetry[];
    private readonly memoryUsage: () => {
        rss: number;
        heapUsed: number;
        heapTotal: number;
    };
    private readonly uptime: () => number;
    private readonly createHistogram: (
        resolutionMs: number
    ) => EventLoopDelayHistogram;
    private readonly logger: (message: string, payload: unknown) => void;

    private histogram: EventLoopDelayHistogram | null = null;
    private windowTimer: ReturnType<typeof setInterval> | null = null;
    private lastWindowEventLoopDelayMs: PercentileSummary = {
        count: 0,
        min: 0,
        max: 0,
        mean: 0,
        p50: 0,
        p95: 0,
        p99: 0,
    };

    constructor(options: ServerPerfMonitorOptions = {}) {
        this.eventLoopResolutionMs = Math.max(
            1,
            Math.floor(
                options.eventLoopResolutionMs ?? DEFAULT_EVENT_LOOP_RESOLUTION_MS
            )
        );
        this.windowIntervalMs = Math.max(
            100,
            Math.floor(options.windowIntervalMs ?? DEFAULT_WINDOW_INTERVAL_MS)
        );
        this.enableLogging =
            options.enableLogging ??
            (process.env.TBG_PERF_METRICS === "1" ||
                process.env.TBG_TIMING_TELEMETRY === "1");
        this.getMatchesTelemetry = options.getMatchesTelemetry ?? (() => []);
        this.memoryUsage = options.memoryUsage ?? (() => process.memoryUsage());
        this.uptime = options.uptime ?? (() => process.uptime());
        this.createHistogram =
            options.createHistogram ??
            ((resolution) => monitorEventLoopDelay({ resolution }));
        this.logger =
            options.logger ??
            ((message, payload) => console.debug(message, payload));
    }

    public start(): void {
        if (this.histogram !== null) {
            return;
        }

        const histogram = this.createHistogram(this.eventLoopResolutionMs);
        histogram.enable();
        this.histogram = histogram;

        this.windowTimer = setInterval(() => {
            this.rotateWindow();
        }, this.windowIntervalMs);

        if (typeof this.windowTimer.unref === "function") {
            this.windowTimer.unref();
        }
    }

    public stop(): void {
        if (this.windowTimer !== null) {
            clearInterval(this.windowTimer);
            this.windowTimer = null;
        }
        if (this.histogram !== null) {
            this.histogram.disable();
            this.histogram = null;
        }
    }

    /**
     * Captures the current event-loop delay window, resets the histogram for
     * the next window, and logs a compact summary when debug logging is enabled.
     */
    public rotateWindow(): ServerPerfSnapshot {
        if (this.histogram !== null) {
            const current = readHistogramSummary(this.histogram);
            if (current.count > 0) {
                this.lastWindowEventLoopDelayMs = current;
            }
            this.histogram.reset();
        }

        const snapshot = this.getSnapshot();
        if (this.enableLogging) {
            this.logger("[ServerPerfMetrics]", {
                uptimeSec: snapshot.uptimeSeconds,
                eventLoopMs: snapshot.eventLoopDelayMs,
                memoryMb: {
                    rss: snapshot.memory.rssMb,
                    heapUsed: snapshot.memory.heapUsedMb,
                    heapTotal: snapshot.memory.heapTotalMb,
                },
                activeMatches: snapshot.activeMatchCount,
                matches: snapshot.matches.map((m) => ({
                    tick: m.tick,
                    sps: round2(m.stepsPerSecond),
                    tickMs: m.tickDurationMs,
                    schedDelayMs: m.schedulingDelayMs,
                    broadcastIntMs: m.broadcastIntervalMs,
                    emitMs: m.emitDurationMs,
                    catchUp: m.catchUpSteps,
                    dropped: m.droppedSteps,
                })),
            });
        }
        return snapshot;
    }

    public getSnapshot(): ServerPerfSnapshot {
        const currentEl =
            this.histogram !== null
                ? readHistogramSummary(this.histogram)
                : this.lastWindowEventLoopDelayMs;
        const eventLoopDelayMs =
            currentEl.count > 0 ? currentEl : this.lastWindowEventLoopDelayMs;

        const rawMem = this.memoryUsage();
        const memory: ServerMemoryMetrics = {
            rssBytes: rawMem.rss,
            heapUsedBytes: rawMem.heapUsed,
            heapTotalBytes: rawMem.heapTotal,
            rssMb: round2(rawMem.rss / BYTES_PER_MB),
            heapUsedMb: round2(rawMem.heapUsed / BYTES_PER_MB),
            heapTotalMb: round2(rawMem.heapTotal / BYTES_PER_MB),
        };

        const matches = this.getMatchesTelemetry();

        return {
            capturedAt: new Date().toISOString(),
            uptimeSeconds: round2(this.uptime()),
            eventLoopDelayMs,
            memory,
            activeMatchCount: matches.length,
            matches,
        };
    }
}
