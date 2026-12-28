export type PerfStatusLevel = "idle" | "ok" | "warn" | "bad";

export interface PerfHudSample {
    readonly pingMs: number | null;
    readonly fps: number | null;
    readonly frameDropPercent: number | null;
    readonly expectedFrameMs: number | null;
}

export interface PerfHudOptions {
    /** Minimum interval between HUD DOM refreshes in ms. Default: 250 ms (4 Hz). */
    updateIntervalMs?: number;
}

const DEFAULT_UPDATE_INTERVAL_MS = 250;

// Ping thresholds (ms) with hysteresis deadbands.
const PING_WARN_ENTER_MS = 80;
const PING_WARN_EXIT_MS = 68;
const PING_BAD_ENTER_MS = 150;
const PING_BAD_EXIT_MS = 132;

// FPS thresholds (relative to detected refresh cadence + absolute floors) with hysteresis.
const FPS_WARN_ENTER_ABS = 52;
const FPS_WARN_EXIT_ABS = 55;
const FPS_BAD_ENTER_ABS = 38;
const FPS_BAD_EXIT_ABS = 42;
const FPS_WARN_ENTER_RATIO = 0.85;
const FPS_WARN_EXIT_RATIO = 0.90;
const FPS_BAD_ENTER_RATIO = 0.65;
const FPS_BAD_EXIT_RATIO = 0.70;

// 5-second rolling frame-drop % thresholds with hysteresis deadbands.
const DROP_WARN_ENTER_PCT = 2.0;
const DROP_WARN_EXIT_PCT = 1.2;
const DROP_BAD_ENTER_PCT = 8.0;
const DROP_BAD_EXIT_PCT = 6.0;

/** Classifies smoothed RTT (ms) into a colour status level with hysteresis. */
export function classifyPingLevel(
    pingMs: number | null,
    previous: PerfStatusLevel
): PerfStatusLevel {
    if (pingMs === null || !Number.isFinite(pingMs) || pingMs < 0) {
        return "idle";
    }
    if (previous === "bad") {
        if (pingMs <= PING_WARN_EXIT_MS) return "ok";
        if (pingMs <= PING_BAD_EXIT_MS) return "warn";
        return "bad";
    }
    if (previous === "warn") {
        if (pingMs >= PING_BAD_ENTER_MS) return "bad";
        if (pingMs <= PING_WARN_EXIT_MS) return "ok";
        return "warn";
    }
    if (pingMs >= PING_BAD_ENTER_MS) return "bad";
    if (pingMs >= PING_WARN_ENTER_MS) return "warn";
    return "ok";
}

/**
 * Classifies smoothed FPS relative to the detected display refresh cadence
 * (with absolute floors so sustained sub-60 rendering always degrades cleanly)
 * using hysteresis to prevent colour flickering.
 */
export function classifyFpsLevel(
    fps: number | null,
    expectedFrameMs: number | null,
    previous: PerfStatusLevel
): PerfStatusLevel {
    if (fps === null || !Number.isFinite(fps) || fps < 0) {
        return "idle";
    }
    const baselineFps =
        expectedFrameMs !== null &&
        Number.isFinite(expectedFrameMs) &&
        expectedFrameMs > 0
            ? 1000 / expectedFrameMs
            : 60;
    const ratio = fps / baselineFps;

    const isBadEnter = fps < FPS_BAD_ENTER_ABS || ratio < FPS_BAD_ENTER_RATIO;
    const isWarnEnter =
        fps < FPS_WARN_ENTER_ABS || ratio < FPS_WARN_ENTER_RATIO;
    const isOkExit = fps >= FPS_WARN_EXIT_ABS && ratio >= FPS_WARN_EXIT_RATIO;
    const isWarnExit = fps >= FPS_BAD_EXIT_ABS && ratio >= FPS_BAD_EXIT_RATIO;

    if (previous === "bad") {
        if (isOkExit) return "ok";
        if (isWarnExit) return "warn";
        return "bad";
    }
    if (previous === "warn") {
        if (isBadEnter) return "bad";
        if (isOkExit) return "ok";
        return "warn";
    }
    if (isBadEnter) return "bad";
    if (isWarnEnter) return "warn";
    return "ok";
}

/** Classifies rolling 5-second frame-drop percentage with hysteresis. */
export function classifyDropLevel(
    dropPercent: number | null,
    previous: PerfStatusLevel
): PerfStatusLevel {
    if (dropPercent === null || !Number.isFinite(dropPercent) || dropPercent < 0) {
        return "idle";
    }
    if (previous === "bad") {
        if (dropPercent <= DROP_WARN_EXIT_PCT) return "ok";
        if (dropPercent <= DROP_BAD_EXIT_PCT) return "warn";
        return "bad";
    }
    if (previous === "warn") {
        if (dropPercent >= DROP_BAD_ENTER_PCT) return "bad";
        if (dropPercent <= DROP_WARN_EXIT_PCT) return "ok";
        return "warn";
    }
    if (dropPercent >= DROP_BAD_ENTER_PCT) return "bad";
    if (dropPercent >= DROP_WARN_ENTER_PCT) return "warn";
    return "ok";
}

export function formatPingText(pingMs: number | null): string {
    if (pingMs === null || !Number.isFinite(pingMs) || pingMs < 0) {
        return "--";
    }
    return `${Math.round(pingMs)} ms`;
}

export function formatFpsText(fps: number | null): string {
    if (fps === null || !Number.isFinite(fps) || fps < 0) {
        return "--";
    }
    return String(Math.round(fps));
}

export function formatDropText(dropPercent: number | null): string {
    if (dropPercent === null || !Number.isFinite(dropPercent) || dropPercent < 0) {
        return "--";
    }
    return `${Math.min(100, dropPercent).toFixed(1)}%`;
}

interface MetricField {
    readonly valueEl: HTMLElement;
    lastText: string;
    lastLevel: PerfStatusLevel;
}

/**
 * Compact, unobtrusive bottom-left match performance indicator displaying
 * PING | FPS | DROPS. Throttles DOM updates to 4 Hz and dirty-checks both text
 * and colour state so overhead during active matches is negligible.
 */
export class PerfHud {
    private readonly root: HTMLElement;
    private readonly pingField: MetricField;
    private readonly fpsField: MetricField;
    private readonly dropField: MetricField;
    private readonly updateIntervalMs: number;
    private lastRenderAtMs: number | null = null;
    private destroyed = false;

    constructor(container: HTMLElement, options: PerfHudOptions = {}) {
        this.updateIntervalMs = Math.max(
            50,
            options.updateIntervalMs ?? DEFAULT_UPDATE_INTERVAL_MS
        );

        const root = document.createElement("div");
        root.className = "tbg-perf-hud";
        root.setAttribute("aria-hidden", "true");

        this.pingField = this.createMetric(root, "PING", "tbg-perf-value--ping");
        this.appendSeparator(root);
        this.fpsField = this.createMetric(root, "FPS", "tbg-perf-value--fps");
        this.appendSeparator(root);
        this.dropField = this.createMetric(root, "DROPS", "tbg-perf-value--drops");

        container.appendChild(root);
        this.root = root;
    }

    private createMetric(
        parent: HTMLElement,
        labelText: string,
        modifierClass: string
    ): MetricField {
        const item = document.createElement("span");
        item.className = "tbg-perf-item";

        const label = document.createElement("span");
        label.className = "tbg-perf-label";
        label.textContent = labelText;

        const valueEl = document.createElement("span");
        valueEl.className = `tbg-perf-value ${modifierClass}`;
        valueEl.textContent = "--";
        valueEl.dataset.level = "idle";

        item.appendChild(label);
        item.appendChild(valueEl);
        parent.appendChild(item);

        return {
            valueEl,
            lastText: "--",
            lastLevel: "idle",
        };
    }

    private appendSeparator(parent: HTMLElement): void {
        const sep = document.createElement("span");
        sep.className = "tbg-perf-sep";
        sep.textContent = "|";
        parent.appendChild(sep);
    }

    public update(
        sampleOrGetter: PerfHudSample | ((nowMs: number) => PerfHudSample),
        nowMs: number = performance.now()
    ): void {
        if (this.destroyed) {
            return;
        }
        if (
            this.lastRenderAtMs !== null &&
            nowMs - this.lastRenderAtMs < this.updateIntervalMs
        ) {
            return;
        }
        this.lastRenderAtMs = nowMs;

        const sample =
            typeof sampleOrGetter === "function"
                ? sampleOrGetter(nowMs)
                : sampleOrGetter;

        this.applyField(
            this.pingField,
            formatPingText(sample.pingMs),
            classifyPingLevel(sample.pingMs, this.pingField.lastLevel)
        );
        this.applyField(
            this.fpsField,
            formatFpsText(sample.fps),
            classifyFpsLevel(
                sample.fps,
                sample.expectedFrameMs,
                this.fpsField.lastLevel
            )
        );
        this.applyField(
            this.dropField,
            formatDropText(sample.frameDropPercent),
            classifyDropLevel(sample.frameDropPercent, this.dropField.lastLevel)
        );
    }

    private applyField(
        field: MetricField,
        nextText: string,
        nextLevel: PerfStatusLevel
    ): void {
        if (field.lastText !== nextText) {
            field.lastText = nextText;
            field.valueEl.textContent = nextText;
        }
        if (field.lastLevel !== nextLevel) {
            field.lastLevel = nextLevel;
            field.valueEl.dataset.level = nextLevel;
        }
    }

    public destroy(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        this.root.remove();
    }
}
