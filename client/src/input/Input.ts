export class Input {
    private keys: Record<string, boolean> = {};
    private previousKeys: Record<string, boolean> = {};
    private destroyed = false;

    private readonly handleKeyDown = (e: KeyboardEvent): void => {
        this.keys[e.code] = true;
    };

    private readonly handleKeyUp = (e: KeyboardEvent): void => {
        this.keys[e.code] = false;
    };

    private readonly handleBlur = (): void => {
        this.clearKeys();
    };

    private readonly handleVisibilityChange = (): void => {
        if (document.hidden) {
            this.clearKeys();
        }
    };

    constructor() {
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
        this.clearKeys();
    }

    private clearKeys(): void {
        this.keys = {};
        this.previousKeys = {};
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
