import { Container } from "pixi.js";
import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import {
    createStadiumMetrics,
    StadiumArchitectureRenderer,
    type StadiumGeometryMetrics,
} from "./StadiumArchitectureRenderer";
import { CrowdRenderer } from "./CrowdRenderer";
import { StadiumLightingRenderer } from "./StadiumLightingRenderer";
import {
    StadiumEventBus,
    type StadiumEventListener,
    type StadiumIntensityListener,
} from "./StadiumEvents";

/**
 * Top-level stadium environment orchestrator.
 *
 * Separates visual layers cleanly from gameplay entities:
 *  - `backgroundLayer`: stadium bowl, stands, pitch apron, ad boards, dynamic crowd
 *    (mounted BELOW FieldRenderer, players, and ball)
 *  - `lightingOverlay`: floodlight beams and outer-stand depth vignette
 *    (mounted ABOVE gameplay entities with eventMode = "none")
 *  - `events`: rendering-independent event & intensity bus for future audio systems
 */
export class StadiumRenderer {
    public readonly metrics: StadiumGeometryMetrics;
    public readonly backgroundLayer: Container;
    public readonly lightingOverlay: Container;
    public readonly events: StadiumEventBus;

    private readonly architecture: StadiumArchitectureRenderer;
    private readonly crowd: CrowdRenderer;
    private readonly lighting: StadiumLightingRenderer;
    private readonly unsubGoalEvent: () => void;

    constructor() {
        this.metrics = createStadiumMetrics();
        this.events = new StadiumEventBus();

        this.backgroundLayer = new Container();
        this.backgroundLayer.eventMode = "none";
        this.backgroundLayer.interactiveChildren = false;

        this.architecture = new StadiumArchitectureRenderer(this.metrics);
        this.crowd = new CrowdRenderer(this.metrics);
        this.backgroundLayer.addChild(this.architecture);
        this.backgroundLayer.addChild(this.crowd);

        this.lighting = new StadiumLightingRenderer(this.metrics);
        this.lightingOverlay = this.lighting;

        // Wire internal visual reactions to the decoupled stadium event bus
        this.unsubGoalEvent = this.events.subscribe((event) => {
            if (event.type === "GOAL_SCORED") {
                this.crowd.triggerGoalCelebration();
                this.lighting.triggerGoalFlash();
            }
        });
    }

    /**
     * Subscribe to match/stadium events (future audio hook).
     */
    public subscribeToEvents(listener: StadiumEventListener): () => void {
        return this.events.subscribe(listener);
    }

    /**
     * Subscribe to continuous crowd excitement & ball-goal proximity values (future audio hook).
     */
    public subscribeToIntensity(listener: StadiumIntensityListener): () => void {
        return this.events.subscribeIntensity(listener);
    }

    public update(dt: number, snapshot: SimulationSnapshot | null): void {
        this.events.processSnapshot(snapshot, dt);
        const { crowdExcitement } = this.events.getIntensityState();
        this.crowd.update(dt, crowdExcitement);
        this.lighting.update(dt);
    }

    public destroy(): void {
        this.unsubGoalEvent();
        this.events.clear();
        this.backgroundLayer.destroy({ children: true });
        this.lighting.destroy();
    }
}
