import type { MatchParticipantPayload } from "../../../../shared/protocol.ts";
import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import { playerLabel } from "../../rooms/roomTypes.ts";
import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";

/** From the middle of a player to the top of the name, in pitch units. The own player's ring is at 21. */
const BELOW = 25;
/** The size of the letters in pitch units, and the least and most it can be on screen, in pixels. */
const LETTERS = 15;
const SMALLEST = 11;
const LARGEST = 22;

interface Label {
    element: HTMLElement;
    width: number;
    lastLeft: number;
    lastTop: number;
    lastFaded: boolean | null;
    lastOwn: boolean | null;
}

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

interface ProjectedPlayer {
    id: string;
    team: "RED" | "BLUE";
    x: number;
    y: number;
}

const meets = (a: Box, b: Box): boolean =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Whether a round thing is under the box. */
const covers = (box: Box, x: number, y: number, radius: number): boolean =>
    Math.hypot(x - Math.max(box.left, Math.min(x, box.right)), y - Math.max(box.top, Math.min(y, box.bottom))) < radius;

/**
 * Everyone's name under their player, over whichever drawing is in use. A name fades while it
 * would cover the ball, another player or another name. It belongs to the player on the pitch,
 * so it stays put when someone switches to another one.
 */
export class PlayerNames {
    private readonly viewport: HTMLElement;
    private readonly middleX: number;
    private readonly middleY: number;
    private readonly layer = document.createElement("div");
    private readonly names = new Map<string, string>();
    private readonly labels = new Map<string, Label>();
    private readonly resizeObserver: ResizeObserver | null = null;
    private readonly here = new Set<string>();
    private readonly taken: Box[] = [];
    private readonly men: ProjectedPlayer[] = [];
    private viewportWidth = 0;
    private viewportHeight = 0;
    private size = 0;

    private readonly onWindowResize = (): void => {
        this.viewportWidth = this.viewport.clientWidth;
        this.viewportHeight = this.viewport.clientHeight;
    };

    constructor(
        viewport: HTMLElement,
        visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL
    ) {
        this.viewport = viewport;
        this.middleX = visual.pitch.centerX;
        this.middleY = visual.pitch.centerY;
        this.layer.className = "tbg-match-names";
        this.layer.setAttribute("aria-hidden", "true");
        viewport.appendChild(this.layer);
        this.viewportWidth = viewport.clientWidth;
        this.viewportHeight = viewport.clientHeight;
        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver((entries) => {
                const rect = entries[0]?.contentRect;
                if (rect && rect.width > 0 && rect.height > 0) {
                    this.viewportWidth = rect.width;
                    this.viewportHeight = rect.height;
                } else {
                    this.viewportWidth = this.viewport.clientWidth;
                    this.viewportHeight = this.viewport.clientHeight;
                }
            });
            this.resizeObserver.observe(viewport);
        }
        if (typeof window !== "undefined") {
            window.addEventListener("resize", this.onWindowResize);
        }
    }

    setPlayers(players: MatchParticipantPayload[]): void {
        this.names.clear();
        for (const player of players) this.names.set(player.playerId, playerLabel(player));
        for (const { element } of this.labels.values()) element.remove();
        this.labels.clear();
    }

    /** Updates one player's name (e.g. after reconnecting with an updated display name). */
    setPlayer(player: { playerId: string; displayName: string; isBot?: boolean }): void {
        const nextName = playerLabel(player);
        this.names.set(player.playerId, nextName);
        const existing = this.labels.get(player.playerId);
        if (existing && existing.element.textContent !== nextName) {
            existing.element.textContent = nextName;
            existing.width = existing.element.offsetWidth;
            existing.lastLeft = NaN;
            existing.lastTop = NaN;
        }
    }

    /**
     * `zoom` is how many pixels a pitch unit takes, or null while nothing draws the match.
     * Without a snapshot everything stays as it was.
     */
    update(snapshot: SimulationSnapshot | null, controlledId: string | null, zoom: number | null): void {
        this.layer.hidden = zoom === null;
        if (snapshot === null || zoom === null) return;
        this.resize(zoom);

        if (this.viewportWidth === 0 || this.viewportHeight === 0) {
            this.viewportWidth = this.viewport.clientWidth;
            this.viewportHeight = this.viewport.clientHeight;
        }
        const middleX = this.viewportWidth / 2;
        const middleY = this.viewportHeight / 2;
        const ballX = middleX + (snapshot.ball.x - this.middleX) * zoom;
        const ballY = middleY + (snapshot.ball.y - this.middleY) * zoom;
        const ballAvoidRadius = (Ball.BALL_RADIUS + 4) * zoom;
        const playerAvoidRadius = Player.PLAYER_RADIUS * zoom;

        const { men, taken, here } = this;
        men.length = 0;
        taken.length = 0;
        here.clear();

        for (let i = 0; i < snapshot.players.length; i++) {
            const player = snapshot.players[i];
            men.push({
                id: player.id,
                team: player.team,
                x: middleX + (player.x - this.middleX) * zoom,
                y: middleY + (player.y - this.middleY) * zoom,
            });
        }

        // The own player's name first, so it is the one that stays when two meet.
        men.sort((a, b) => Number(b.id === controlledId) - Number(a.id === controlledId));
        for (let i = 0; i < men.length; i++) {
            const man = men[i];
            const label = this.getLabel(man.id, man.team);
            if (!label) continue;
            here.add(man.id);
            if (label.width === 0) {
                label.width = label.element.offsetWidth;
            }
            const { element, width } = label;
            const left = man.x - width / 2;
            const top = man.y + BELOW * zoom;
            const box: Box = {
                left,
                right: man.x + width / 2,
                top,
                bottom: top + this.size * 1.2,
            };
            let inTheWay = covers(box, ballX, ballY, ballAvoidRadius);
            if (!inTheWay) {
                for (let j = 0; j < men.length; j++) {
                    if (j !== i && covers(box, men[j].x, men[j].y, playerAvoidRadius)) {
                        inTheWay = true;
                        break;
                    }
                }
            }
            if (!inTheWay) {
                for (let j = 0; j < taken.length; j++) {
                    if (meets(box, taken[j])) {
                        inTheWay = true;
                        break;
                    }
                }
            }
            if (!inTheWay) taken.push(box);

            if (
                !Number.isFinite(label.lastLeft) ||
                !Number.isFinite(label.lastTop) ||
                Math.abs(left - label.lastLeft) >= 0.05 ||
                Math.abs(top - label.lastTop) >= 0.05
            ) {
                label.lastLeft = left;
                label.lastTop = top;
                element.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
            }
            if (label.lastFaded !== inTheWay) {
                label.lastFaded = inTheWay;
                element.toggleAttribute("data-faded", inTheWay);
            }
            const isOwn = man.id === controlledId;
            if (label.lastOwn !== isOwn) {
                label.lastOwn = isOwn;
                element.toggleAttribute("data-own", isOwn);
            }
        }
        for (const [id, { element }] of this.labels) {
            if (here.has(id)) continue;
            element.remove();
            this.labels.delete(id);
        }
    }

    destroy(): void {
        this.resizeObserver?.disconnect();
        if (typeof window !== "undefined") {
            window.removeEventListener("resize", this.onWindowResize);
        }
        this.layer.remove();
        this.labels.clear();
        this.names.clear();
    }

    private getLabel(id: string, team: "RED" | "BLUE"): Label | null {
        const found = this.labels.get(id);
        if (found) {
            const teamAttr = team.toLowerCase();
            if (found.element.dataset.team !== teamAttr) {
                found.element.dataset.team = teamAttr;
            }
            return found;
        }
        const name = this.names.get(id);
        if (name === undefined) return null;
        const element = document.createElement("span");
        element.textContent = name;
        element.dataset.team = team.toLowerCase();
        this.layer.appendChild(element);
        const label: Label = {
            element,
            width: element.offsetWidth,
            lastLeft: NaN,
            lastTop: NaN,
            lastFaded: null,
            lastOwn: null,
        };
        this.labels.set(id, label);
        return label;
    }

    private resize(zoom: number): void {
        const size = Math.round(Math.max(SMALLEST, Math.min(LARGEST, LETTERS * zoom)) * 2) / 2;
        if (size === this.size) return;
        this.size = size;
        this.layer.style.fontSize = `${size}px`;
        for (const label of this.labels.values()) label.width = label.element.offsetWidth;
    }
}
