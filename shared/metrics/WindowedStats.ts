export interface PercentileSummary {
    count: number;
    min: number;
    max: number;
    mean: number;
    p50: number;
    p95: number;
    p99: number;
}

const DEFAULT_CAPACITY = 600;

function computeNearestRankPercentile(
    sorted: readonly number[],
    percentile: number
): number {
    const n = sorted.length;
    if (n === 0) {
        return 0;
    }
    const rank = Math.ceil((percentile / 100) * n);
    const index = Math.min(n - 1, Math.max(0, rank - 1));
    return sorted[index];
}

/**
 * Fixed-capacity ring buffer for O(1) zero-allocation sample recording and
 * deterministic windowed percentile (p50, p95, p99) calculation on demand.
 */
export class WindowedStats {
    private readonly capacity: number;
    private readonly samples: Float64Array;
    private writeIndex = 0;
    private size = 0;

    constructor(capacity = DEFAULT_CAPACITY) {
        this.capacity = Math.max(1, Math.floor(capacity));
        this.samples = new Float64Array(this.capacity);
    }

    public record(value: number): void {
        if (typeof value !== "number" || !Number.isFinite(value)) {
            return;
        }
        this.samples[this.writeIndex] = value;
        this.writeIndex = (this.writeIndex + 1) % this.capacity;
        if (this.size < this.capacity) {
            this.size += 1;
        }
    }

    public getCount(): number {
        return this.size;
    }

    public reset(): void {
        this.writeIndex = 0;
        this.size = 0;
    }

    public getSummary(): PercentileSummary {
        const n = this.size;
        if (n === 0) {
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

        const copy = new Array<number>(n);
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const v = this.samples[i];
            copy[i] = v;
            sum += v;
        }

        copy.sort((a, b) => a - b);

        return {
            count: n,
            min: copy[0],
            max: copy[n - 1],
            mean: sum / n,
            p50: computeNearestRankPercentile(copy, 50),
            p95: computeNearestRankPercentile(copy, 95),
            p99: computeNearestRankPercentile(copy, 99),
        };
    }
}
