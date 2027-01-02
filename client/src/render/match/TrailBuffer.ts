export const TRAIL_WIDTH = 320;
export const TRAIL_HEIGHT = 213;

export interface TrailWorldSpan {
    readonly width: number;
    readonly height: number;
}

const DEFAULT_TRAIL_WORLD_SPAN: TrailWorldSpan = {
    width: 1280,
    height: 853.333,
};

/**
 * Values below this threshold quantize to 0 in Uint8Array (0.001 * 255 = 0.255 -> 0)
 * and, because `dab()` uses Math.max (never accumulation), can never become non-zero
 * again on their own. Zeroing them keeps `bytes` bit-for-bit identical while allowing
 * idle rows and spans to be skipped on subsequent frames.
 */
const TRAIL_ZERO_EPSILON = 0.001;

export interface DirtyRowRange {
    minRow: number;
    maxRow: number;
}

/**
 * Lossless, sparse-span CPU trail buffer for MatchScene.
 *
 * Preserves the exact 320x213 resolution, exponential fade rates, and radial brush
 * math of the original full-frame buffer while:
 * - Tracking per-row active X spans so empty pitch regions (85-95% of pixels) are skipped.
 * - Fusing float fade and RGBA8 byte packing into a single pass.
 * - Exposing the exact dirty row band for minimal `gl.texSubImage2D` uploads (or 0 bytes when idle).
 */
export class TrailBuffer {
    readonly width = TRAIL_WIDTH;
    readonly height = TRAIL_HEIGHT;
    readonly worldWidth: number;
    readonly worldHeight: number;
    readonly trail = new Float32Array(TRAIL_WIDTH * TRAIL_HEIGHT * 3);
    readonly bytes = new Uint8Array(TRAIL_WIDTH * TRAIL_HEIGHT * 4);

    private readonly rowMinX = new Int16Array(TRAIL_HEIGHT);
    private readonly rowMaxX = new Int16Array(TRAIL_HEIGHT);
    private readonly scaleX: number;
    private readonly scaleY: number;
    private readonly isIsotropic: boolean;
    private dirtyMinRow = 0;
    private dirtyMaxRow = TRAIL_HEIGHT - 1;

    constructor(worldSpan: TrailWorldSpan = DEFAULT_TRAIL_WORLD_SPAN) {
        this.worldWidth =
            Number.isFinite(worldSpan.width) && worldSpan.width > 0
                ? worldSpan.width
                : DEFAULT_TRAIL_WORLD_SPAN.width;
        this.worldHeight =
            Number.isFinite(worldSpan.height) && worldSpan.height > 0
                ? worldSpan.height
                : DEFAULT_TRAIL_WORLD_SPAN.height;
        this.scaleX = TRAIL_WIDTH / this.worldWidth;
        this.scaleY = TRAIL_HEIGHT / this.worldHeight;
        // Preserve bit-exact isotropic brush math when texels are effectively square
        // (e.g. RegularField's 320x213 over 1280x853.333 where 213 is floor(320/1.5)).
        this.isIsotropic =
            Math.abs(this.scaleX - this.scaleY) <=
            0.005 * Math.max(this.scaleX, this.scaleY);
        this.rowMinX.fill(TRAIL_WIDTH);
        this.rowMaxX.fill(-1);
    }

    /** Clears all trail energy and marks the full texture dirty once so GPU clears cleanly. */
    clear(): void {
        let hadActive = false;
        for (let y = 0; y < TRAIL_HEIGHT; y++) {
            const minX = this.rowMinX[y];
            const maxX = this.rowMaxX[y];
            if (maxX < minX) continue;
            hadActive = true;
            const startPixel = y * TRAIL_WIDTH + minX;
            const endPixel = y * TRAIL_WIDTH + maxX + 1;
            this.trail.fill(0, startPixel * 3, endPixel * 3);
            this.bytes.fill(0, startPixel * 4, endPixel * 4);
            this.rowMinX[y] = TRAIL_WIDTH;
            this.rowMaxX[y] = -1;
            if (y < this.dirtyMinRow) this.dirtyMinRow = y;
            if (y > this.dirtyMaxRow) this.dirtyMaxRow = y;
        }
        if (!hadActive) return;
    }

    /** Marks the entire texture dirty (e.g. after WebGL context creation/restore). */
    markAllDirty(): void {
        this.dirtyMinRow = 0;
        this.dirtyMaxRow = TRAIL_HEIGHT - 1;
    }

    /**
     * Fades all active pixels in-place and packs their updated RGBA8 bytes in one pass.
     * Skips rows and columns that are already completely zero.
     */
    fade(dt: number): void {
        const ballFade = Math.exp(-dt * 2.6);
        const menFade = Math.exp(-dt * 2.2);
        const { trail, bytes, rowMinX, rowMaxX } = this;

        for (let y = 0; y < TRAIL_HEIGHT; y++) {
            const minX = rowMinX[y];
            const maxX = rowMaxX[y];
            if (maxX < minX) continue;

            const rowBase = y * TRAIL_WIDTH;
            let nextMinX = TRAIL_WIDTH;
            let nextMaxX = -1;

            for (let x = minX; x <= maxX; x++) {
                const p = rowBase + x;
                const k = p * 3;
                let t0 = trail[k];
                let t1 = trail[k + 1];
                let t2 = trail[k + 2];
                if (t0 === 0 && t1 === 0 && t2 === 0) continue;

                t0 *= ballFade;
                t1 *= menFade;
                t2 *= menFade;

                if (t0 < TRAIL_ZERO_EPSILON) t0 = 0;
                if (t1 < TRAIL_ZERO_EPSILON) t1 = 0;
                if (t2 < TRAIL_ZERO_EPSILON) t2 = 0;

                trail[k] = t0;
                trail[k + 1] = t1;
                trail[k + 2] = t2;

                const b = p * 4;
                bytes[b] = t0 * 255;
                bytes[b + 1] = t1 * 255;
                bytes[b + 2] = t2 * 255;

                if (t0 !== 0 || t1 !== 0 || t2 !== 0) {
                    if (x < nextMinX) nextMinX = x;
                    if (x > nextMaxX) nextMaxX = x;
                }
            }

            rowMinX[y] = nextMinX;
            rowMaxX[y] = nextMaxX;
            if (y < this.dirtyMinRow) this.dirtyMinRow = y;
            if (y > this.dirtyMaxRow) this.dirtyMaxRow = y;
        }
    }

    /** Stamps a circular trail dab into `channel` (0 = ball, 1 = red, 2 = blue). */
    dab(x: number, y: number, r: number, channel: number, v: number): void {
        if (v <= 0 || !Number.isFinite(r) || r <= 0) return;
        const cx = (x / this.worldWidth + 0.5) * TRAIL_WIDTH;
        const cy = (y / this.worldHeight + 0.5) * TRAIL_HEIGHT;
        const sizeX = r * this.scaleX;
        const sizeY = this.isIsotropic ? sizeX : r * this.scaleY;
        const left = Math.max(0, Math.floor(cx - sizeX));
        const right = Math.min(TRAIL_WIDTH - 1, Math.floor(cx + sizeX));
        const bottom = Math.max(0, Math.floor(cy - sizeY));
        const top = Math.min(TRAIL_HEIGHT - 1, Math.floor(cy + sizeY));
        if (left > right || bottom > top) return;

        const { trail, bytes, rowMinX, rowMaxX } = this;

        if (this.isIsotropic) {
            const sizeSq = sizeX * sizeX;
            const invSize = 1 / sizeX;

            for (let j = bottom; j <= top; j++) {
                const dy = j + 0.5 - cy;
                const dySq = dy * dy;
                const rowBase = j * TRAIL_WIDTH;
                let rowTouched = false;

                for (let i = left; i <= right; i++) {
                    const dx = i + 0.5 - cx;
                    const distSq = dx * dx + dySq;
                    if (distSq >= sizeSq) continue;

                    const q = 1 - Math.sqrt(distSq) * invSize;
                    if (q <= 0) continue;

                    const stamp = v * (q * 1.6 < 1 ? q * 1.6 : 1);
                    if (stamp < TRAIL_ZERO_EPSILON) continue;

                    const p = rowBase + i;
                    const k = p * 3 + channel;
                    if (stamp > trail[k]) {
                        trail[k] = stamp;
                        bytes[p * 4 + channel] = stamp * 255;
                        if (i < rowMinX[j]) rowMinX[j] = i;
                        if (i > rowMaxX[j]) rowMaxX[j] = i;
                        rowTouched = true;
                    }
                }

                if (rowTouched) {
                    if (j < this.dirtyMinRow) this.dirtyMinRow = j;
                    if (j > this.dirtyMaxRow) this.dirtyMaxRow = j;
                }
            }
            return;
        }

        const invSizeX = 1 / sizeX;
        const invSizeY = 1 / sizeY;

        for (let j = bottom; j <= top; j++) {
            const ny = (j + 0.5 - cy) * invSizeY;
            const nySq = ny * ny;
            const rowBase = j * TRAIL_WIDTH;
            let rowTouched = false;

            for (let i = left; i <= right; i++) {
                const nx = (i + 0.5 - cx) * invSizeX;
                const normDistSq = nx * nx + nySq;
                if (normDistSq >= 1) continue;

                const q = 1 - Math.sqrt(normDistSq);
                if (q <= 0) continue;

                const stamp = v * (q * 1.6 < 1 ? q * 1.6 : 1);
                if (stamp < TRAIL_ZERO_EPSILON) continue;

                const p = rowBase + i;
                const k = p * 3 + channel;
                if (stamp > trail[k]) {
                    trail[k] = stamp;
                    bytes[p * 4 + channel] = stamp * 255;
                    if (i < rowMinX[j]) rowMinX[j] = i;
                    if (i > rowMaxX[j]) rowMaxX[j] = i;
                    rowTouched = true;
                }
            }

            if (rowTouched) {
                if (j < this.dirtyMinRow) this.dirtyMinRow = j;
                if (j > this.dirtyMaxRow) this.dirtyMaxRow = j;
            }
        }
    }

    /**
     * Returns the dirty row band that changed since the previous upload and resets
     * the dirty tracker, or `null` when nothing changed and GPU upload can be skipped.
     */
    consumeDirtyRange(): DirtyRowRange | null {
        if (this.dirtyMinRow > this.dirtyMaxRow) {
            return null;
        }
        const range = { minRow: this.dirtyMinRow, maxRow: this.dirtyMaxRow };
        this.dirtyMinRow = TRAIL_HEIGHT;
        this.dirtyMaxRow = -1;
        return range;
    }

    /** Number of currently active rows (for diagnostics/tests). */
    getActiveRowCount(): number {
        let count = 0;
        for (let y = 0; y < TRAIL_HEIGHT; y++) {
            if (this.rowMaxX[y] >= this.rowMinX[y]) count += 1;
        }
        return count;
    }
}
