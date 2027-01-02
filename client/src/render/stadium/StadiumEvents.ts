import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";

export type StadiumEventType =
    | "MATCH_KICKOFF"
    | "GOAL_SCORED"
    | "HIGH_DANGER_ATTACK"
    | "MATCH_FINISHED";

export interface StadiumEvent {
    type: StadiumEventType;
    team?: "RED" | "BLUE";
    intensity: number;
    timestamp: number;
}

export interface StadiumIntensityState {
    /** Normalized 0..1 proximity of the ball to the nearest goal mouth. */
    ballGoalProximity: number;
    /** Smoothed 0..1 overall crowd excitement level (drives crowd energy & future audio). */
    crowdExcitement: number;
    redScore: number;
    blueScore: number;
    phase: string;
}

export type StadiumEventListener = (
    event: StadiumEvent,
    state: Readonly<StadiumIntensityState>
) => void;

export type StadiumIntensityListener = (
    state: Readonly<StadiumIntensityState>
) => void;

/**
 * Lightweight, rendering-independent event & intensity bus for the stadium.
 *
 * Future audio systems can subscribe to match events (goal scored, kickoff,
 * high-danger attacks, match finish) and continuous crowd intensity values
 * without coupling audio playback to PixiJS rendering.
 */
export class StadiumEventBus {
    private readonly visual: FieldVisualDefinition;
    private readonly eventListeners = new Set<StadiumEventListener>();
    private readonly intensityListeners = new Set<StadiumIntensityListener>();

    private lastRedScore: number | null = null;
    private lastBlueScore: number | null = null;
    private lastPhase: string | null = null;
    private highDangerCooldown = 0;

    private state: StadiumIntensityState = {
        ballGoalProximity: 0,
        crowdExcitement: 0.2,
        redScore: 0,
        blueScore: 0,
        phase: "WAITING",
    };

    constructor(visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL) {
        this.visual = visual;
    }

    public subscribe(listener: StadiumEventListener): () => void {
        this.eventListeners.add(listener);
        return () => {
            this.eventListeners.delete(listener);
        };
    }

    public subscribeIntensity(listener: StadiumIntensityListener): () => void {
        this.intensityListeners.add(listener);
        return () => {
            this.intensityListeners.delete(listener);
        };
    }

    public getIntensityState(): Readonly<StadiumIntensityState> {
        return this.state;
    }

    public processSnapshot(
        snapshot: SimulationSnapshot | null,
        dt: number
    ): void {
        const clampedDt = Math.min(Math.max(dt, 0), 0.1);
        this.highDangerCooldown = Math.max(0, this.highDangerCooldown - clampedDt);

        if (!snapshot) {
            this.state.ballGoalProximity = Math.max(
                0,
                this.state.ballGoalProximity - clampedDt * 1.5
            );
            this.state.crowdExcitement +=
                (0.18 - this.state.crowdExcitement) * Math.min(1, clampedDt * 2);
            return;
        }

        const redScore = snapshot.score.left;
        const blueScore = snapshot.score.right;
        const phase = String(snapshot.phase);

        this.state.redScore = redScore;
        this.state.blueScore = blueScore;
        this.state.phase = phase;

        // Compute normalized ball proximity to the nearest goal mouth (0 = midfield, 1 = inside/at goal mouth).
        const goalCentreY = this.visual.pitch.centerY;
        const leftGoalX = this.visual.goals.leftLineX;
        const rightGoalX = this.visual.goals.rightLineX;

        const distLeft = Math.hypot(
            snapshot.ball.x - leftGoalX,
            snapshot.ball.y - goalCentreY
        );
        const distRight = Math.hypot(
            snapshot.ball.x - rightGoalX,
            snapshot.ball.y - goalCentreY
        );
        const minDist = Math.min(distLeft, distRight);
        const dangerRadius = Math.max(1, this.visual.markings.dangerRadius);
        const proximity = Math.max(0, Math.min(1, 1 - minDist / dangerRadius));
        this.state.ballGoalProximity = proximity;

        // Detect kickoff transition.
        if (this.lastPhase !== null && this.lastPhase !== "PLAYING" && phase === "PLAYING") {
            this.emit({
                type: "MATCH_KICKOFF",
                intensity: 0.65,
                timestamp: Date.now(),
            });
            this.state.crowdExcitement = Math.max(this.state.crowdExcitement, 0.55);
        }

        // Detect goal scored by comparing authoritative scores.
        if (this.lastRedScore !== null && redScore > this.lastRedScore) {
            this.state.crowdExcitement = 1.0;
            this.emit({
                type: "GOAL_SCORED",
                team: "RED",
                intensity: 1.0,
                timestamp: Date.now(),
            });
        } else if (this.lastBlueScore !== null && blueScore > this.lastBlueScore) {
            this.state.crowdExcitement = 1.0;
            this.emit({
                type: "GOAL_SCORED",
                team: "BLUE",
                intensity: 1.0,
                timestamp: Date.now(),
            });
        }

        // Detect match finished transition.
        if (this.lastPhase !== null && this.lastPhase !== "FINISHED" && phase === "FINISHED") {
            this.state.crowdExcitement = 0.85;
            this.emit({
                type: "MATCH_FINISHED",
                intensity: 0.85,
                timestamp: Date.now(),
            });
        }

        // Emit high-danger attack cue when ball enters close goal proximity during active play.
        if (phase === "PLAYING" && proximity >= 0.72 && this.highDangerCooldown <= 0) {
            this.highDangerCooldown = 4.0;
            this.emit({
                type: "HIGH_DANGER_ATTACK",
                intensity: proximity,
                timestamp: Date.now(),
            });
        }

        // Smooth crowd excitement toward target baseline driven by ball proximity.
        const targetExcitement = Math.min(1, 0.22 + proximity * 0.55);
        const decayRate = this.state.crowdExcitement > targetExcitement ? 0.55 : 2.2;
        this.state.crowdExcitement +=
            (targetExcitement - this.state.crowdExcitement) *
            Math.min(1, clampedDt * decayRate);

        this.lastRedScore = redScore;
        this.lastBlueScore = blueScore;
        this.lastPhase = phase;

        for (const listener of this.intensityListeners) {
            listener(this.state);
        }
    }

    public clear(): void {
        this.eventListeners.clear();
        this.intensityListeners.clear();
    }

    private emit(event: StadiumEvent): void {
        for (const listener of this.eventListeners) {
            listener(event, this.state);
        }
    }
}
