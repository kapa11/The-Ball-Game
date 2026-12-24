/* Lists to choose from: the main menu and match history. */

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** The chosen item is brighter, and its line to the ball lights up. */
export function markChosen(items: HTMLElement[], index: number): void {
    items.forEach((item, i) => item.toggleAttribute("data-on", i === index));
}

/** Pointing at an item moves the focus to it, so one item is chosen however it was picked. */
export function bindPointing(items: HTMLElement[]): void {
    for (const item of items) {
        item.addEventListener("pointermove", (event) => {
            // The page can also change under a mouse that is resting. That is not pointing.
            if (event.movementX === 0 && event.movementY === 0) return;
            if (document.activeElement !== item) item.focus({ preventScroll: true });
        });
    }
}

/** Pages that change by themselves put the focus somewhere. Only show where for players who use the keyboard. */
export function showFocus(on: boolean): void {
    document.documentElement.toggleAttribute("data-keys", on);
}
