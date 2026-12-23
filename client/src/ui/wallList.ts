/* Lists of words on the wall: the main menu and match history. */

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** The chosen item is brighter and steps to the right. */
export function markChosen(items: HTMLElement[], index: number): void {
    items.forEach((item, i) => item.toggleAttribute("data-on", i === index));
}

/** Up and down move through the list, and wrap round at the ends. */
export function bindArrowKeys(list: HTMLElement | null, items: HTMLElement[]): void {
    list?.addEventListener("keydown", (event) => {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        const from = items.findIndex((item) => item === document.activeElement);
        if (!step || from < 0) return;
        event.preventDefault();
        const next = items[(from + step + items.length) % items.length];
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
    });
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
