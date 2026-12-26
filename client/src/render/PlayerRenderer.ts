import { Graphics } from "pixi.js";
import { Player } from "../../../shared/game/objects/Player.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { TEAM_COLOURS } from "./teamColours";

export class PlayerRenderer extends Graphics {
    private readonly team: SimulationSnapshot["players"][number]["team"];
    private highlighted = false;

    constructor(team: SimulationSnapshot["players"][number]["team"]) {
        super();
        this.team = team;
        this.redraw();
    }

    private redraw(): void {
        this.clear()
            .circle(0, 0, Player.PLAYER_RADIUS)
            .fill({ color: TEAM_COLOURS[this.team] })
            .stroke({
                color: this.highlighted ? 0xffffff : 0x1a1a1a,
                width: this.highlighted ? 3.5 : 3,
            });
    }

    sync(
        player: SimulationSnapshot["players"][number],
        isControlled = false
    ) {
        if (this.highlighted !== isControlled) {
            this.highlighted = isControlled;
            this.redraw();
        }
        this.position.set(player.x, player.y);
    }
}
