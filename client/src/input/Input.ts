export interface InputOptions {
    onClearKeys?: () => void;
    /** Optional clock override for deterministic tests. Defaults to performance.now(). */
    now?: () => number;
    /** Skip binding browser window/document listeners (for headless unit tests). */
    bindListeners?: boolean;
}

export class Input {
    private keys: Record<string, boolean> = {};
    private previousKeys: Record<string, boolean> = {};
    private readonly onClearKeys?: () => void;
    private readonly now: () => number;
    private readonly listenersBound: boolean;
    private lastKeyEventAtMs: number | null = null;
    private destroyed = false;

    private readonly handleKeyDown = (e: KeyboardEvent): void => {
        // Ignore OS/browser modifier shortcuts (e.g. Ctrl+Shift+I, Alt+Shift, Cmd+Shift+4)
        // while still allowing Shift itself and Shift + WASD gameplay controls.
        if (e.ctrlKey || e.altKey || e.metaKey) {
            return;
        }
        // Prevent Space from scrolling or activating a previously focused HUD button
        // (e.g. after Shift+Tab) while keeping text inputs working normally.
        if (
            e.code === "Space" &&
            !(
                e.target instanceof HTMLInputElement ||
                e.target instanceof HTMLTextAreaElement ||
                e.target instanceof HTMLSelectElement
            )
        ) {
            e.preventDefault();
        }
        const wasDown = this.keys[e.code] === true;
        this.keys[e.code] = true;
        if (!wasDown) {
            this.lastKeyEventAtMs = this.now();
        }
    };

    private readonly handleKeyUp = (e: KeyboardEvent): void => {
        const wasDown = this.keys[e.code] === true;
        this.keys[e.code] = false;
        if (wasDown) {
            this.lastKeyEventAtMs = this.now();
        }
    };

    private readonly handleBlur = (): void => {
        this.clearKeys(true);
    };

    private readonly handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.clearKeys(true);
        }
    };

    constructor(options: InputOptions = {}) {
        this.onClearKeys = options.onClearKeys;
        this.now = options.now ?? (() => performance.now());
        const shouldBind =
            options.bindListeners ??
            (typeof window !== "undefined" && typeof document !== "undefined");
        this.listenersBound = shouldBind;
        if (shouldBind) {
            window.addEventListener("keydown", this.handleKeyDown);
            window.addEventListener("keyup", this.handleKeyUp);
            window.addEventListener("blur", this.handleBlur);
            document.addEventListener(
                "visibilitychange",
                this.handleVisibilityChange
            );
        }
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        if (this.listenersBound) {
            window.removeEventListener("keydown", this.handleKeyDown);
            window.removeEventListener("keyup", this.handleKeyUp);
            window.removeEventListener("blur", this.handleBlur);
            document.removeEventListener(
                "visibilitychange",
                this.handleVisibilityChange
            );
        }
        this.clearKeys(false);
    }

    public reset(): void {
        this.clearKeys(false);
    }

    /** Programmatic key state injection for deterministic unit tests. */
    public applyKeyEvent(
        type: "keydown" | "keyup",
        event: {
            code: string;
            ctrlKey?: boolean;
            altKey?: boolean;
            metaKey?: boolean;
            shiftKey?: boolean;
        }
    ): void {
        if (type === "keydown") {
            if (event.ctrlKey || event.altKey || event.metaKey) {
                return;
            }
            const wasDown = this.keys[event.code] === true;
            this.keys[event.code] = true;
            if (!wasDown) {
                this.lastKeyEventAtMs = this.now();
            }
        } else {
            const wasDown = this.keys[event.code] === true;
            this.keys[event.code] = false;
            if (wasDown) {
                this.lastKeyEventAtMs = this.now();
            }
        }
    }

    public getLastKeyEventAtMs(): number | null {
        return this.lastKeyEventAtMs;
    }

    private clearKeys(notify: boolean): void {
        this.keys = {};
        this.previousKeys = {};
        this.lastKeyEventAtMs = null;
        if (notify) {
            this.onClearKeys?.();
        }
    }

    isDown(code: string): boolean {
        return this.keys[code] === true;
    }

    isPressed(code: string): boolean {
        return (
            this.keys[code] === true &&
            this.previousKeys[code] !== true
        );
    }

    /**
     * Composite rising-edge check across multiple alias keys (e.g. Q + Shift).
     * Returns true only when transitioning from "none down" to "at least one down",
     * so holding one key and pressing another never double-triggers.
     */
    isAnyPressed(codes: readonly string[]): boolean {
        let nowDown = false;
        let wasDown = false;
        for (let i = 0; i < codes.length; i++) {
            const code = codes[i];
            if (this.keys[code] === true) nowDown = true;
            if (this.previousKeys[code] === true) wasDown = true;
        }
        return nowDown && !wasDown;
    }

    endFrame(): void {
        this.previousKeys = { ...this.keys };
    }
}
