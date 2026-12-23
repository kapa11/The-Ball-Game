import { BallScene, type BallScreen, type BallView } from "./BallScene";

/*
  One canvas and one ball for every page. Screens are torn down and rebuilt as the
  player moves around, so the scene lives here, outside them, and carries on.

  While it shows, <html data-scene="on"> makes the page backgrounds see-through
  (see style.css). Without WebGL that is never set, and the pages look as they
  did before.
*/

// Dragging spins the ball, except when it starts on something the player can use or read.
const NOT_THE_BALL =
    "a, button, input, select, textarea, label, .tbg-wall-list";

class Background {
    private canvas: HTMLCanvasElement | null = null;
    private scene: BallScene | null = null;
    private showing = false;
    private dragging: number | null = null;

    /** Shows the scene behind a screen. `root` is where that screen's fields are. */
    public show(view: BallView, root: HTMLElement, more: Partial<BallScreen> = {}): void {
        this.start();
        this.showing = true;
        this.scene?.show({ ...more, view, typed: countTyped(root) });
        this.update();
    }

    /** Changes what the ball is doing on the screen that is showing. */
    public set(change: Partial<BallScreen>): void {
        if (this.showing) this.scene?.show(change);
    }

    /** Stops drawing and hides the scene, for screens with their own background. */
    public hide(): void {
        this.showing = false;
        this.endDrag();
        this.update();
    }

    private start(): void {
        if (this.canvas) return;

        const canvas = document.createElement("canvas");
        canvas.className = "tbg-scene";
        canvas.setAttribute("aria-hidden", "true");
        // First in the page, so every screen is drawn over it.
        document.body.prepend(canvas);
        this.canvas = canvas;

        const scene = new BallScene(canvas, { onAvailable: () => this.update() });
        this.scene = scene;
        if (!scene.ok) return;

        const fit = () => {
            const width = canvas.clientWidth;
            scene.resize(width, canvas.clientHeight, window.devicePixelRatio || 1, wordsEnd(width));
        };
        fit();
        new ResizeObserver(fit).observe(canvas);
        // Also catches moving to a screen with a different pixel density.
        window.addEventListener("resize", fit);

        window.addEventListener("pointermove", this.onPointerMove);
        window.addEventListener("pointerdown", this.onPointerDown);
        window.addEventListener("pointerup", this.onPointerEnd);
        window.addEventListener("pointercancel", this.onPointerEnd);
        document.documentElement.addEventListener("pointerleave", () => scene.pointerOut());
        window.addEventListener("keydown", () => scene.wake());
        document.addEventListener("input", (event) => {
            const form = event.target instanceof Element ? event.target.closest("form") : null;
            if (this.showing && form) scene.show({ typed: countTyped(form) });
        });
    }

    private update(): void {
        const on = this.showing && this.scene?.ok === true;
        if (on) {
            document.documentElement.dataset.scene = "on";
            this.scene?.resume();
        } else {
            delete document.documentElement.dataset.scene;
            this.scene?.pause();
        }
    }

    private readonly onPointerMove = (event: PointerEvent): void => {
        if (!this.showing || !this.canvas || !this.scene) return;
        const box = this.canvas.getBoundingClientRect();
        this.scene.pointer(
            ((event.clientX - box.left) / box.width) * 2 - 1,
            1 - ((event.clientY - box.top) / box.height) * 2
        );
        if (this.dragging === event.pointerId) this.scene.grab(event.clientX, event.clientY);
    };

    private readonly onPointerDown = (event: PointerEvent): void => {
        if (!this.showing || !this.scene?.ok || event.button !== 0) return;
        if (!(event.target instanceof Element) || event.target.closest(NOT_THE_BALL)) return;
        this.dragging = event.pointerId;
        document.documentElement.dataset.sceneDrag = "";
        this.scene.grab(event.clientX, event.clientY);
    };

    private readonly onPointerEnd = (event: PointerEvent): void => {
        if (this.dragging === event.pointerId) this.endDrag();
        // A finger leaves nothing behind when it lifts, unlike a mouse.
        if (event.pointerType !== "mouse") this.scene?.pointerOut();
    };

    private endDrag(): void {
        this.dragging = null;
        delete document.documentElement.dataset.sceneDrag;
        this.scene?.release();
    }
}

/** Where the widest column of words ends, with a small gap. Matches .tbg-wall-column in style.css. */
function wordsEnd(width: number): number {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return Math.max(1.5 * rem, Math.min(16 * rem, width * 0.0875)) + 29 * rem;
}

function countTyped(root: HTMLElement): number {
    let letters = 0;
    for (const field of root.querySelectorAll<HTMLInputElement>("input:not([type=hidden])")) {
        letters += field.value.length;
    }
    return letters;
}

export const background = new Background();
