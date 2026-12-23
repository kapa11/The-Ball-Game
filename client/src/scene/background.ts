import { BallScene, type BallPlace, type BallScreen, type BallView, type Words } from "./BallScene";

/*
  One canvas and one ball for every page. Screens are torn down and rebuilt as the
  player moves around, so the scene lives here, outside them, and carries on.

  A page made with ui/page.ts leaves an empty square for the ball. This measures it,
  moves the ball there, and draws a thin circle round it with lines to the page's fields.
  Pages with one column of words have no square, so there the ball sits to the right.

  While the scene shows, <html data-scene="on"> makes the page backgrounds see-through
  (see style.css). Without WebGL that is never set, and the pages still work.
*/

// Dragging spins the ball, except when it starts on something the player can use or read.
const NOT_THE_BALL =
    "a, button, input, select, textarea, label, .tbg-wall-list";

/** Below this width pages are one column, with no room for lines. Matches style.css. */
const NARROW = window.matchMedia("(max-width: 45rem)");

/** How much of its square the ball fills. Loose panels stand further out, so that ball is smaller. */
const FILL = 1 / 1.36;
const FILL_LOOSE = 1 / 1.5;

/** The clear strip round the ball beside a column, as a part of the window's height. */
const MARGIN = 0.04;
/** Where the ball sits across a window with room to spare. */
const ACROSS = 0.7245;

interface Ring {
    x: number;
    y: number;
    r: number;
}

class Background {
    private canvas: HTMLCanvasElement | null = null;
    private lines: SVGSVGElement | null = null;
    private scene: BallScene | null = null;
    private showing = false;
    private dragging: number | null = null;

    private root: HTMLElement | null = null;
    private view: BallView = "closed";
    /** The circle round the ball, on pages that leave a square for it. */
    private ring: Ring | null = null;
    /** Watches the size of everything the ball's place depends on. */
    private readonly sizes = new ResizeObserver(() => this.place());

    /** Shows the scene behind a screen. `root` is where that screen's words and fields are. */
    public show(view: BallView, root: HTMLElement, more: Partial<BallScreen> = {}): void {
        this.start();
        this.showing = true;
        this.root = root;
        this.view = view;
        this.scene?.show({ busy: false, ...more, view, typed: countTyped(root) });

        this.sizes.disconnect();
        if (this.canvas) this.sizes.observe(this.canvas);
        for (const part of root.querySelectorAll("[data-ball], [data-dim], .tbg-wall-column")) {
            this.sizes.observe(part);
        }
        this.place();
        // The lines arrive with the page.
        this.lines?.getAnimations().forEach((animation) => {
            animation.cancel();
            animation.play();
        });
        this.update();
    }

    /** Changes what the ball is doing on the screen that is showing. */
    public set(change: Partial<BallScreen>): void {
        if (this.showing) this.scene?.show(change);
    }

    /** Stops drawing and hides the scene, for screens with their own background. */
    public hide(): void {
        this.showing = false;
        this.root = null;
        this.ring = null;
        this.sizes.disconnect();
        this.draw();
        this.endDrag();
        this.update();
    }

    private start(): void {
        if (this.canvas) return;

        const canvas = document.createElement("canvas");
        canvas.className = "tbg-scene";
        canvas.setAttribute("aria-hidden", "true");
        const lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        lines.setAttribute("class", "tbg-lines");
        lines.setAttribute("aria-hidden", "true");
        // First in the page, so every screen is drawn over them.
        document.body.prepend(canvas, lines);
        this.canvas = canvas;
        this.lines = lines;

        const scene = new BallScene(canvas, { onAvailable: () => this.update() });
        this.scene = scene;

        // Also catches moving to a screen with a different pixel density.
        window.addEventListener("resize", () => this.place());
        void document.fonts.ready.then(() => this.place());
        document.addEventListener("input", (event) => {
            const form = event.target instanceof Element ? event.target.closest("form") : null;
            if (!this.showing || !form) return;
            scene.show({ typed: countTyped(form) });
            this.draw();
        });
        for (const type of ["focusin", "focusout"]) {
            // Wait for the focus to land.
            document.addEventListener(type, () => requestAnimationFrame(() => this.draw()));
        }
        if (!scene.ok) return;

        window.addEventListener("pointermove", this.onPointerMove);
        window.addEventListener("pointerdown", this.onPointerDown);
        window.addEventListener("pointerup", this.onPointerEnd);
        window.addEventListener("pointercancel", this.onPointerEnd);
        document.documentElement.addEventListener("pointerleave", () => scene.pointerOut());
        window.addEventListener("keydown", () => scene.wake());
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

    /** Puts the ball where the page wants it. */
    private place(): void {
        const { canvas, root } = this;
        if (!canvas || !root) return;
        const page = canvas.getBoundingClientRect();
        const measure = (element: Element): Words => {
            const box = element.getBoundingClientRect();
            return [
                box.left - page.left + box.width / 2,
                box.top - page.top + box.height / 2,
                box.width / 2,
                box.height / 2,
            ];
        };

        const words = [...root.querySelectorAll("[data-dim], .tbg-wall-column")]
            .map(measure)
            .filter(([, , , halfHeight]) => halfHeight > 4);

        const slot = root.querySelector("[data-ball]");
        let ball: Pick<BallPlace, "x" | "y" | "r" | "dim">;
        if (slot) {
            const [x, y, half] = measure(slot);
            this.ring = { x, y, r: half - 1 };
            ball = { x, y, r: half * (this.view === "loose" ? FILL_LOOSE : FILL), dim: 0 };
        } else {
            this.ring = null;
            ball = besideColumn(page.width, window.innerHeight);
        }
        this.scene?.layout(
            { width: page.width, height: page.height, ...ball, words },
            window.devicePixelRatio || 1
        );
        this.draw();
    }

    /** Draws the circle round the ball, and a line to it from each field. */
    private draw(): void {
        const { canvas, lines, root, ring } = this;
        if (!canvas || !lines) return;
        lines.toggleAttribute("data-on", ring !== null);
        if (!root || !ring) {
            lines.replaceChildren();
            return;
        }

        const page = canvas.getBoundingClientRect();
        const { x, y, r } = ring;
        let paths = "";
        let dots = "";
        const fields = NARROW.matches ? [] : root.querySelectorAll<HTMLElement>("[data-line]");
        for (const field of fields) {
            const box = field.getBoundingClientRect();
            const input = field.querySelector("input");
            const lit = input && (input.value || input === document.activeElement);
            const side = field.dataset.line === "left" ? -1 : 1;
            const outer = (side < 0 ? box.left : box.right) - page.left;
            const inner = (side < 0 ? box.right : box.left) - page.left;
            const level = box.bottom - page.top;

            // Straight in when the field is level with the ball. Otherwise along, then across at 45 degrees.
            const furthest = r * 0.62;
            const from = level - y;
            const to = Math.max(-furthest, Math.min(furthest, from));
            const touch = x + side * Math.sqrt(r * r - to * to);
            const bend = touch + side * Math.abs(from - to);
            const turn = side < 0 ? Math.min(inner, bend) : Math.max(inner, bend);
            const end =
                to === from
                    ? `H${px(touch)}`
                    : `L${px(bend)} ${px(level)}L${px(touch)} ${px(y + to)}`;
            const look = lit ? `class="tbg-lit"` : "";
            paths += `<path ${look} d="M${px(outer)} ${px(level)}H${px(turn)}${end}"/>`;
            dots += `<circle ${look} cx="${px(touch)}" cy="${px(y + to)}" r="${lit ? 3.5 : 2}"/>`;
        }
        lines.innerHTML = `
            <circle cx="${px(x)}" cy="${px(y)}" r="${px(r)}"/>
            ${paths}
            <g class="tbg-lines-ends">${dots}</g>
        `;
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

const px = (value: number): string => value.toFixed(1);

/** The ball's place on pages with one column of words. Without room beside them it goes behind, darker. */
function besideColumn(width: number, height: number): Pick<BallPlace, "x" | "y" | "r" | "dim"> {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    // Where the widest column ends, with a small gap. Matches .tbg-wall-column in style.css.
    const wordsEnd = Math.max(1.5 * rem, Math.min(16 * rem, width * 0.0875)) + 29 * rem;
    const margin = height * MARGIN;
    const beside = (width - margin - wordsEnd) / 2;
    const s = Math.max(0, Math.min(1, (beside - 150) / 50));
    const side = s * s * (3 - 2 * s);
    const mix = (behind: number, next: number) => behind + (next - behind) * side;

    const ball = Math.min(440, height * 0.5, mix(width * 0.8, beside * 1.8));
    const room = Math.min(height / 2 - margin, mix(width / 2 - margin, beside));
    const across = Math.max(wordsEnd + room, Math.min(width - margin - room, width * ACROSS));
    return { x: mix(width / 2, across), y: height / 2, r: ball / 2.1, dim: 1 - side };
}

function countTyped(root: HTMLElement): number {
    let letters = 0;
    for (const field of root.querySelectorAll<HTMLInputElement>("input:not([type=hidden])")) {
        letters += field.value.length;
    }
    return letters;
}

export const background = new Background();
