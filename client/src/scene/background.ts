import {
    BallScene,
    type BallPlace,
    type BallScreen,
    type BallSpot,
    type BallView,
    type Words,
} from "./BallScene";

/*
  One canvas and one ball for every page. Screens are torn down and rebuilt as the
  player moves around, so the scene lives here, outside them, and carries on.

  A page made with ui/page.ts leaves an empty square for the ball. This measures it,
  moves the ball there, and draws thin lines from the page's fields to the halo round it.
  Pages with one column of words have no square, so there the ball sits to the right.

  The halo belongs to the ball. It is made once, stays the same size next to the ball on
  every page, and moves with it frame by frame. The lines belong to a page: they fade out
  when it goes, and the next page's fade in when the ball has arrived.

  While the scene shows, <html data-scene="on"> makes the page backgrounds see-through
  (see style.css). Without WebGL that is never set, and the pages still work.
*/

// Dragging spins the ball, except when it starts on something the player can use or read.
const NOT_THE_BALL =
    "a, button, input, select, textarea, label, .tbg-wall-list";

/** Below this width pages are one column, with no room for lines. Matches style.css. */
const NARROW = window.matchMedia("(max-width: 45rem)");

/** The halo's size next to the ball's. Just enough to hold the ball when its panels are open. */
const HALO = 1.5;

/** How long the lines take to fade out, in milliseconds. Matches style.css. */
const LINES_FADE_MS = 130;

/** The clear strip round the ball beside a column, as a part of the window's height. */
const MARGIN = 0.04;
/** Where the ball sits across a window with room to spare. */
const ACROSS = 0.7245;

/** A field that has a line to the halo: the line's outer end, where the words start, and its height. */
interface Row {
    side: -1 | 1;
    outer: number;
    inner: number;
    level: number;
    lit: boolean;
}

class Background {
    private canvas: HTMLCanvasElement | null = null;
    private lines: SVGSVGElement | null = null;
    private halo: SVGCircleElement | null = null;
    private toFields: SVGGElement | null = null;
    private scene: BallScene | null = null;
    private showing = false;
    private dragging: number | null = null;

    private root: HTMLElement | null = null;
    /** Where the halo is now. */
    private ring = { x: 0, y: 0, r: 0 };
    /** The fields that lines are drawn from. After a page change these stay the old ones until the lines have faded. */
    private rows: Row[] = [];
    private linesOn = false;
    private changedAt = 0;
    private windowSize = "";
    /** Watches the size of everything the ball's place depends on. */
    private readonly sizes = new ResizeObserver(() => this.place());

    /** Shows the scene behind a screen. `root` is where that screen's words and fields are. */
    public show(view: BallView, root: HTMLElement, more: Partial<BallScreen> = {}): void {
        this.start();
        // Coming from a screen without the ball there is nothing to move from, so it starts in its place.
        const fresh = !this.showing;
        this.showing = true;
        this.root = root;
        this.setLines(false);
        this.scene?.show({ busy: false, ...more, view, typed: countTyped(root) });

        this.sizes.disconnect();
        if (this.canvas) this.sizes.observe(this.canvas);
        for (const part of root.querySelectorAll("[data-ball], [data-dim], .tbg-wall-column")) {
            this.sizes.observe(part);
        }
        this.update();
        this.place(fresh);
    }

    /** Changes what the ball is doing on the screen that is showing. */
    public set(change: Partial<BallScreen>): void {
        if (this.showing) this.scene?.show(change);
    }

    /** Stops drawing and hides the scene, for screens with their own background. */
    public hide(): void {
        this.showing = false;
        this.root = null;
        this.sizes.disconnect();
        this.setLines(false);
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
        lines.innerHTML = `<g class="tbg-lines-fields"></g><circle/>`;
        // First in the page, so every screen is drawn over them.
        document.body.prepend(canvas, lines);
        this.canvas = canvas;
        this.lines = lines;
        this.toFields = lines.querySelector("g");
        this.halo = lines.querySelector("circle");

        const scene = new BallScene(canvas, {
            onAvailable: () => {
                this.update();
                this.place(true);
            },
            onMove: (spot) => this.moveHalo(spot),
        });
        this.scene = scene;

        // Also catches moving to a screen with a different pixel density.
        window.addEventListener("resize", () => this.place());
        void document.fonts.ready.then(() => this.place());
        document.addEventListener("input", (event) => {
            const form = event.target instanceof Element ? event.target.closest("form") : null;
            if (!this.showing || !form) return;
            scene.show({ typed: countTyped(form) });
            this.measureRows();
        });
        for (const type of ["focusin", "focusout"]) {
            // Wait for the focus to land.
            document.addEventListener(type, () => requestAnimationFrame(() => this.measureRows()));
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
        this.lines?.toggleAttribute("data-on", this.showing);
        const on = this.showing && this.scene?.ok === true;
        if (on) {
            document.documentElement.dataset.scene = "on";
            this.scene?.resume();
        } else {
            delete document.documentElement.dataset.scene;
            this.scene?.pause();
        }
    }

    /** Puts the ball where the page wants it: gently, or at once with `snap` or in a new size of window. */
    private place(snap = false): void {
        const { canvas, root } = this;
        if (!canvas || !root) return;
        const windowSize = `${window.innerWidth} ${window.innerHeight}`;
        if (windowSize !== this.windowSize) snap = true;
        this.windowSize = windowSize;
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
            ball = { x, y, r: (half - 1) / HALO, dim: 0 };
        } else {
            ball = besideColumn(page.width, window.innerHeight);
        }
        if (this.scene?.ok) {
            this.scene.layout(
                { width: page.width, height: page.height, ...ball, words },
                window.devicePixelRatio || 1,
                snap
            );
        } else {
            this.moveHalo({ x: ball.x, y: ball.y, r: ball.r, settled: true });
        }
        this.measureRows();
    }

    /** Keeps the halo round the ball, and brings the lines in once the ball has arrived. */
    private moveHalo({ x, y, r, settled }: BallSpot): void {
        const ring = { x, y, r: r * HALO };
        const old = this.ring;
        if (ring.x !== old.x || ring.y !== old.y || ring.r !== old.r) {
            this.ring = ring;
            this.halo?.setAttribute("cx", ring.x.toFixed(2));
            this.halo?.setAttribute("cy", ring.y.toFixed(2));
            this.halo?.setAttribute("r", ring.r.toFixed(2));
            // Lines that are fading out stay joined to the halo too.
            this.drawLines();
        }
        if (this.linesOn || !settled || !this.showing) return;
        // Without the scene nothing draws again later, so don't wait for the old lines.
        if (this.scene?.still !== true && performance.now() - this.changedAt < LINES_FADE_MS) return;
        this.setLines(true);
        this.measureRows();
    }

    private setLines(on: boolean): void {
        if (!on) this.changedAt = performance.now();
        this.linesOn = on;
        this.toFields?.toggleAttribute("data-on", on);
    }

    /** Finds where the page's fields are, and which are in use. */
    private measureRows(): void {
        const { canvas, root } = this;
        if (!canvas || !root || !this.linesOn) return;
        const page = canvas.getBoundingClientRect();
        const fields = NARROW.matches ? [] : [...root.querySelectorAll<HTMLElement>("[data-line]")];
        this.rows = fields.map((field) => {
            const box = field.getBoundingClientRect();
            const input = field.querySelector("input");
            const side = field.dataset.line === "left" ? -1 : 1;
            return {
                side,
                outer: (side < 0 ? box.left : box.right) - page.left,
                inner: (side < 0 ? box.right : box.left) - page.left,
                level: box.bottom - page.top,
                lit: input !== null && (input.value !== "" || input === document.activeElement),
            };
        });
        this.drawLines();
    }

    private drawLines(): void {
        const { x, y, r } = this.ring;
        let paths = "";
        let dots = "";
        for (const { side, outer, inner, level, lit } of this.rows) {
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
        if (this.toFields) this.toFields.innerHTML = paths + dots;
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
