import { Container } from "pixi.js";
import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition";
import {
    createStadiumMetrics,
    StadiumArchitectureRenderer,
    type StadiumGeometryMetrics,
} from "./StadiumArchitectureRenderer";
import { CrowdRenderer } from "./CrowdRenderer";
import { StadiumLightingRenderer } from "./StadiumLightingRenderer";
import type {
    StadiumEventBus,
    StadiumEventListener,
    StadiumIntensityListener,
} from "./StadiumEvents";

/**
 * Top-level stadium environment orchestrator.
 *
 * Separates visual layers cleanly from gameplay entities:
 *  - `backgroundLayer`: stadium bowl, stands, pitch apron, ad boards, dynamic crowd
 *    (mounted BELOW FieldRenderer, players, and ball)
 *  - `lightingOverlay`: floodlight beams and outer-stand depth vignette
 *    (mounted ABOVE gameplay entities with eventMode = "none")
 *  - `events`: rendering-independent event & intensity bus for future audio systems.
 *    It is made and fed by GameClient, which also drives MatchScene with it.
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

    constructor(
        events: StadiumEventBus,
        visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL
    ) {
        this.metrics = createStadiumMetrics(visual);
        this.events = events;

        this.backgroundLayer = new Container();
        this.backgroundLayer.eventMode = "none";
        this.backgroundLayer.interactiveChildren = false;

        this.architecture = new StadiumArchitectureRenderer(this.metrics);
        this.crowd = new CrowdRenderer(this.metrics, visual);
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

    public update(dt: number): void {
        const { crowdExcitement } = this.events.getIntensityState();
        this.crowd.update(dt, crowdExcitement);
        this.lighting.update(dt);
    }

    public destroy(): void {
        this.unsubGoalEvent();
        this.backgroundLayer.destroy({ children: true });
        this.lighting.destroy();
    }
}
