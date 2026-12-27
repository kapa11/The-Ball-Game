const SOFTWARE_RENDERER_PATTERN =
    /\b(swiftshader|llvmpipe|softpipe|lavapipe|mesa offscreen|basic render driver|software rasterizer|software adapter)\b/i;

/**
 * Classifies known CPU/software WebGL renderer strings without false-positiving
 * on ordinary integrated or dedicated hardware GPUs (NVIDIA, AMD, Intel, Apple,
 * Qualcomm Adreno, ARM Mali, etc.) or privacy-masked browser strings.
 */
export function isSoftwareWebGLRenderer(renderer: string | null): boolean {
    if (!renderer) {
        return false;
    }
    return SOFTWARE_RENDERER_PATTERN.test(renderer);
}

/**
 * Adaptive resolution quality state machine with hysteresis recovery.
 * Drops resolution when smoothed frame gaps exceed 26 ms, and recovers cleanly
 * back toward 1.0 after sustained healthy frames (< 19 ms) so transient external
 * GPU spikes do not permanently blur the match.
 */
export class RenderQualityController {
    private quality = 1;
    private slow = 0;
    private running = 0;
    private healthyFor = 0;
    private recoveryHoldSec = 5;
    private lastRecoveredAtSec = -Infinity;

    get value(): number {
        return this.quality;
    }

    /** Advances the quality estimator by one frame gap in seconds. */
    recordGapSec(gapSec: number): number {
        if (!Number.isFinite(gapSec) || gapSec <= 0 || gapSec >= 0.3) {
            return this.quality;
        }
        this.running += gapSec;
        this.slow = this.slow * 0.95 + gapSec * 0.05;

        if (this.slow > 0.026 && this.quality > 0.55 && this.running > 2) {
            this.quality = Math.max(
                0.52,
                Number((this.quality - 0.12).toFixed(2))
            );
            this.slow = 0.016;
            this.healthyFor = 0;
            // If quality dropped quickly after stepping up, wait longer before trying again.
            if (this.running - this.lastRecoveredAtSec < 10) {
                this.recoveryHoldSec = Math.min(30, this.recoveryHoldSec * 2);
            }
            return this.quality;
        }

        if (this.quality < 1) {
            if (gapSec < 0.019) {
                this.healthyFor += gapSec;
                if (this.healthyFor >= this.recoveryHoldSec) {
                    this.quality = Math.min(
                        1,
                        Number((this.quality + 0.12).toFixed(2))
                    );
                    this.healthyFor = 0;
                    this.lastRecoveredAtSec = this.running;
                }
            } else if (gapSec > 0.022) {
                this.healthyFor = 0;
            }
        }

        return this.quality;
    }
}
