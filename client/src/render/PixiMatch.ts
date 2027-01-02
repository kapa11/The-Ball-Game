import { Application, Container } from "pixi.js";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { BallRenderer } from "./BallRenderer";
import { DEFAULT_FIELD_VISUAL } from "./field/createFieldVisualDefinition";
import type { FieldVisualDefinition } from "./field/FieldVisualDefinition";
import { FieldRenderer } from "./FieldRenderer";
import { PlayerRenderer } from "./PlayerRenderer";
import type { StadiumEventBus } from "./stadium/StadiumEvents";
import { StadiumRenderer } from "./stadium/StadiumRenderer";

/**
 * The simpler PixiJS drawing of a match, for browsers where MatchScene can't draw.
 * Import it only with import(), so PixiJS is downloaded only by the browsers that need it.
 */
export class PixiMatch {
    readonly visual: FieldVisualDefinition;
    private readonly app: Application;
    private readonly worldContainer = new Container();
    private readonly entitiesLayer = new Container();
    private readonly stadiumRenderer: StadiumRenderer;
    private readonly fieldRenderer: FieldRenderer;
    private readonly playerRenderers = new Map<string, PlayerRenderer>();
    private readonly ballRenderer = new BallRenderer();
    private readonly onResize = () => this.layoutWorld();

    static async create(
        viewport: HTMLElement,
        events: StadiumEventBus,
        visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL
    ): Promise<PixiMatch> {
        const app = new Application();
        await app.init({
            resizeTo: viewport,
            backgroundColor: visual.shape === "ellipse" ? 0x05080d : 0x070b09,
            antialias: true,
            autoDensity: true,
            resolution: Math.min(window.devicePixelRatio || 1, 2),
            // update() draws, so it stays in step with the match.
            autoStart: false,
        });
        // First, so it stays under the words at the end of the match.
        viewport.prepend(app.canvas);
        return new PixiMatch(app, events, visual);
    }

    private constructor(
        app: Application,
        events: StadiumEventBus,
        visual: FieldVisualDefinition
    ) {
        this.visual = visual;
        this.app = app;
        this.stadiumRenderer = new StadiumRenderer(events, visual);
        this.fieldRenderer = new FieldRenderer(visual);
        this.entitiesLayer.addChild(this.ballRenderer);

        // Stadium background -> pitch -> entities -> lighting.
        this.worldContainer.addChild(this.stadiumRenderer.backgroundLayer);
        this.worldContainer.addChild(this.fieldRenderer);
        this.worldContainer.addChild(this.entitiesLayer);
        this.worldContainer.addChild(this.stadiumRenderer.lightingOverlay);

        this.app.stage.addChild(this.worldContainer);
        this.layoutWorld();
        this.app.renderer.on("resize", this.onResize);
    }

    /** How many pixels a pitch unit takes. */
    get zoom(): number {
        return this.worldContainer.scale.x;
    }

    private layoutWorld(): void {
        const m = this.stadiumRenderer.metrics;
        const screenW = this.app.screen.width;
        const screenH = this.app.screen.height;
        if (screenW <= 0 || screenH <= 0) return;

        const scale = Math.min(screenW / m.worldWidth, screenH / m.worldHeight);
        this.worldContainer.scale.set(scale);
        this.worldContainer.position.set(
            screenW / 2 - m.pitchCenterX * scale,
            screenH / 2 - m.pitchCenterY * scale
        );
    }

    update(
        dt: number,
        snapshot: SimulationSnapshot | null,
        controlledEntityId: string | null = null
    ): void {
        // Reconcile rendered sprites against the latest authoritative server snapshot.
        if (snapshot !== null) {
            const activePlayerIds = new Set<string>();

            for (const player of snapshot.players) {
                activePlayerIds.add(player.id);

                let renderer = this.playerRenderers.get(player.id);

                if (!renderer) {
                    renderer = new PlayerRenderer(player.team);
                    this.playerRenderers.set(player.id, renderer);
                    this.entitiesLayer.addChild(renderer);
                }

                renderer.sync(player, player.id === controlledEntityId);
            }

            for (const [playerId, renderer] of this.playerRenderers) {
                if (!activePlayerIds.has(playerId)) {
                    this.entitiesLayer.removeChild(renderer);
                    renderer.destroy();
                    this.playerRenderers.delete(playerId);
                }
            }

            this.ballRenderer.sync(snapshot.ball);
        }

        // Update stadium crowd waves and floodlight pulses.
        this.stadiumRenderer.update(dt);
        this.app.render();
    }

    destroy(): void {
        this.app.renderer.off("resize", this.onResize);
        this.playerRenderers.clear();
        this.worldContainer.removeChild(this.stadiumRenderer.backgroundLayer);
        this.worldContainer.removeChild(this.stadiumRenderer.lightingOverlay);
        this.stadiumRenderer.destroy();
        this.app.stage.removeChild(this.worldContainer);
        this.worldContainer.destroy({ children: true });
        this.app.destroy(true, { children: true });
    }
}
