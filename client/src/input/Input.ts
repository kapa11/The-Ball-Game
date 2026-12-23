export interface InputOptions {
    onClearKeys?: () => void;
}

export class Input {
    private keys: Record<string, boolean> = {};
    private previousKeys: Record<string, boolean> = {};
    private readonly onClearKeys?: () => void;
    private destroyed = false;

    private readonly handleKeyDown = (e: KeyboardEvent): void => {
        this.keys[e.code] = true;
    };

    private readonly handleKeyUp = (e: KeyboardEvent): void => {
        this.keys[e.code] = false;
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
        window.addEventListener("keydown", this.handleKeyDown);
        window.addEventListener("keyup", this.handleKeyUp);
        window.addEventListener("blur", this.handleBlur);
        document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        window.removeEventListener("keydown", this.handleKeyDown);
        window.removeEventListener("keyup", this.handleKeyUp);
        window.removeEventListener("blur", this.handleBlur);
        document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        this.clearKeys(false);
    }

    public reset(): void {
        this.clearKeys(false);
    }

    private clearKeys(notify: boolean): void {
        this.keys = {};
        this.previousKeys = {};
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

    endFrame(): void {
        this.previousKeys = { ...this.keys };
    }
}
