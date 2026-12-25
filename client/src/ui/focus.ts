const MOVES = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/**
 * Pages that change by themselves put the focus somewhere. Marks the page with data-keys while the
 * player gets around with the keyboard, so style.css only lights the focused button for them.
 */
export function watchKeyboard(): void {
    const mark = (on: boolean): void => {
        document.documentElement.toggleAttribute("data-keys", on);
    };
    // Before the pages' own listeners, which can stop the event or move the focus.
    window.addEventListener("keydown", (event) => {
        if (MOVES.has(event.key)) mark(true);
    }, true);
    window.addEventListener("pointerdown", () => mark(false), true);
}
