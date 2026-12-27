import type { MatchParticipantPayload } from "../../../../shared/protocol.ts";
import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Field } from "../../../../shared/game/objects/Field.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import { playerLabel } from "../../rooms/roomTypes";

const MIDDLE_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
const MIDDLE_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

/** From the middle of a player to the top of the name, in pitch units. The own player's ring is at 21. */
const BELOW = 25;
/** The size of the letters in pitch units, and the least and most it can be on screen, in pixels. */
const LETTERS = 15;
const SMALLEST = 11;
const LARGEST = 22;

interface Label {
    element: HTMLElement;
    width: number;
}

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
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
    private readonly layer = document.createElement("div");
    private readonly names = new Map<string, string>();
    private readonly labels = new Map<string, Label>();
    private size = 0;

    constructor(viewport: HTMLElement) {
        this.viewport = viewport;
        this.layer.className = "tbg-match-names";
        this.layer.setAttribute("aria-hidden", "true");
        viewport.appendChild(this.layer);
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

        const middleX = this.viewport.clientWidth / 2;
        const middleY = this.viewport.clientHeight / 2;
        const at = (thing: { x: number; y: number }) => ({
            x: middleX + (thing.x - MIDDLE_X) * zoom,
            y: middleY + (thing.y - MIDDLE_Y) * zoom,
        });
        const ball = at(snapshot.ball);
        const men = snapshot.players.map((player) => ({ id: player.id, team: player.team, ...at(player) }));
        const taken: Box[] = [];
        const here = new Set<string>();

        // The own player's name first, so it is the one that stays when two meet.
        men.sort((a, b) => Number(b.id === controlledId) - Number(a.id === controlledId));
        for (const man of men) {
            const label = this.getLabel(man.id, man.team);
            if (!label) continue;
            here.add(man.id);
            const { element, width } = label;
            const top = man.y + BELOW * zoom;
            const box = {
                left: man.x - width / 2,
                right: man.x + width / 2,
                top,
                bottom: top + this.size * 1.2,
            };
            const inTheWay =
                covers(box, ball.x, ball.y, (Ball.BALL_RADIUS + 4) * zoom) ||
                men.some((other) => other !== man && covers(box, other.x, other.y, Player.PLAYER_RADIUS * zoom)) ||
                taken.some((other) => meets(box, other));
            if (!inTheWay) taken.push(box);
            element.style.transform = `translate(${box.left.toFixed(1)}px, ${top.toFixed(1)}px)`;
            element.toggleAttribute("data-faded", inTheWay);
            element.toggleAttribute("data-own", man.id === controlledId);
        }
        for (const [id, { element }] of this.labels) {
            if (here.has(id)) continue;
            element.remove();
            this.labels.delete(id);
        }
    }

    destroy(): void {
        this.layer.remove();
        this.labels.clear();
    }

    private getLabel(id: string, team: "RED" | "BLUE"): Label | null {
        const found = this.labels.get(id);
        if (found) return found;
        const name = this.names.get(id);
        if (name === undefined) return null;
        const element = document.createElement("span");
        element.textContent = name;
        element.dataset.team = team.toLowerCase();
        this.layer.appendChild(element);
        const label = { element, width: element.offsetWidth };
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
