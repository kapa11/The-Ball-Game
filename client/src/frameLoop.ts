/** A longer gap, such as a tab in the background, counts as this many milliseconds. */
const MAX_STEP = 100;

/** Calls update once a frame, with the seconds since the last one. Returns a way to stop it. */
export function runEveryFrame(update: (dt: number) => void): () => void {
    let last = performance.now();
    let stopped = false;
    const tick = (now: number): void => {
        // The first frame can have started before the loop did.
        if (now > last) {
            const elapsed = Math.min(now - last, MAX_STEP);
            last = now;
            update(elapsed / 1000);
        }
        if (!stopped) request = requestAnimationFrame(tick);
    };
    let request = requestAnimationFrame(tick);
    return () => {
        stopped = true;
        cancelAnimationFrame(request);
    };
}
