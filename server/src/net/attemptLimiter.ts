const DEFAULT_MAX_ENTRIES = 10_000;

/** Counts attempts per key and refuses more than `max` within `windowMs`. */
export class AttemptLimiter {
    private readonly attempts = new Map<string, { count: number; resetsAtMs: number }>();
    private readonly max: number;
    private readonly windowMs: number;
    private readonly now: () => number;
    private readonly maxEntries: number;

    constructor(
        max: number,
        windowMs: number,
        now: () => number = Date.now,
        maxEntries = DEFAULT_MAX_ENTRIES
    ) {
        this.max = max;
        this.windowMs = windowMs;
        this.now = now;
        this.maxEntries = Math.max(1, maxEntries);
    }

    /** Records an attempt. Returns false when the key has none left. */
    public tryAttempt(key: string): boolean {
        const nowMs = this.now();
        const entry = this.attempts.get(key);
        if (entry && nowMs < entry.resetsAtMs) {
            if (entry.count >= this.max) {
                return false;
            }
            entry.count += 1;
            return true;
        }

        this.forgetExpired(nowMs);
        if (this.attempts.size >= this.maxEntries && !this.attempts.has(key)) {
            const oldestKey = this.attempts.keys().next().value;
            if (oldestKey !== undefined) {
                this.attempts.delete(oldestKey);
            }
        }
        this.attempts.set(key, { count: 1, resetsAtMs: nowMs + this.windowMs });
        return true;
    }

    /** Current number of tracked keys (primarily for diagnostics/tests). */
    public size(): number {
        return this.attempts.size;
    }

    /** Takes back one attempt that turned out not to count. */
    public giveBack(key: string): void {
        const entry = this.attempts.get(key);
        if (entry && entry.count > 0) {
            entry.count -= 1;
        }
    }

    private forgetExpired(nowMs: number): void {
        for (const [key, entry] of this.attempts) {
            if (nowMs >= entry.resetsAtMs) {
                this.attempts.delete(key);
            }
        }
    }
}

/**
 * Lets short bursts through and holds a steady flood to `perSecond`. The game sends
 * about ten messages a second, and one more for each key pressed or released.
 */
export function createMessageLimiter(
    perSecond = 120,
    burst = 240,
    now: () => number = () => performance.now()
): () => boolean {
    let available = burst;
    let lastMs = now();
    return () => {
        const nowMs = now();
        available = Math.min(burst, available + ((nowMs - lastMs) / 1000) * perSecond);
        lastMs = nowMs;
        if (available < 1) {
            return false;
        }
        available -= 1;
        return true;
    };
}
