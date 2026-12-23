import { Application, Container } from "pixi.js";

import type {
    MatchAbandonedPayload,
    MatchJoinedPayload,
    MatchStatus,
    MatchSummaryPayload,
    PlayerInput,
    ServerMessage,
} from "../../shared/protocol.ts";
import type { SimulationSnapshot } from "../../shared/game/game/SimulationSnapshot.ts";

import type { SocketClient } from "./network/SocketClient";
import { Input } from "./input/Input";
import { InputTransmitter } from "./input/InputTransmitter";
import { PlayerInputReader } from "./input/PlayerInputReader";

import { FieldRenderer } from "./render/FieldRenderer";
import { PlayerRenderer } from "./render/PlayerRenderer";
import { BallRenderer } from "./render/BallRenderer";
import { StadiumRenderer } from "./render/stadium/StadiumRenderer";

export interface GameClientCallbacks {
    onSnapshot?: (snapshot: SimulationSnapshot) => void;
    onMatchEnded?: (info: {
        matchId: string;
        status: "COMPLETED" | "ABANDONED";
        redScore: number;
        blueScore: number;
        reason?: string;
    }) => void;
}

export class GameClient {
    private readonly app: Application;
    private readonly socketClient: SocketClient;
    private readonly callbacks: GameClientCallbacks;
    private readonly unsubscribers: (() => void)[] = [];
    private readonly onResize = () => {
        if (!this.destroyed) {
            this.layoutWorld();
        }
    };
    private destroyed = false;
    private matchEndedNotified = false;

    readonly input: Input;
    readonly playerInputReader: PlayerInputReader;
    readonly inputTransmitter: InputTransmitter;

    readonly worldContainer: Container;
    readonly entitiesLayer: Container;
    readonly stadiumRenderer: StadiumRenderer;
    readonly fieldRenderer: FieldRenderer;
    readonly playerRenderers = new Map<string, PlayerRenderer>();
    readonly ballRenderer: BallRenderer;

    private latestSnapshot: SimulationSnapshot | null = null;
    private playerId: string | null = null;
    private matchId: string | null = null;
    private matchStatus: MatchStatus = "WAITING";

    constructor(
        app: Application,
        socketClient: SocketClient,
        initialMatchId?: string,
        callbacks: GameClientCallbacks = {}
    ) {
        this.app = app;
        this.socketClient = socketClient;
        this.callbacks = callbacks;
        this.playerId = socketClient.getPlayerId();
        this.matchId = initialMatchId ?? null;
        this.matchStatus = initialMatchId ? "PLAYING" : "WAITING";

        // Set up bounded, sequenced input transmission and immediate blur/visibility flush
        // before registering SocketClient callbacks so listeners can safely reset them.
        this.inputTransmitter = new InputTransmitter((input, seq, options) =>
            this.socketClient.sendInput(input, seq, options)
        );
        this.input = new Input({
            onClearKeys: () => {
                if (
                    !this.destroyed &&
                    this.socketClient.isConnected() &&
                    this.matchStatus === "PLAYING"
                ) {
                    this.inputTransmitter.sendNeutral(performance.now());
                }
            },
        });
        this.playerInputReader = new PlayerInputReader(this.input);

        // Reuse the persistent authenticated Socket.IO connection.
        this.unsubscribers.push(
            this.socketClient.onDisconnect(() => {
                this.matchStatus = "WAITING";
                this.input.reset();
                this.inputTransmitter.resetState();
            }),
            this.socketClient.onMessage((message: ServerMessage) => {
                if (message.type === "welcome") {
                    this.playerId = message.playerId;
                    console.log("Assigned player ID:", this.playerId);
                }

                if (message.type === "state") {
                    this.latestSnapshot = message.snapshot;
                    this.callbacks.onSnapshot?.(message.snapshot);
                }
            }),
            this.socketClient.onMatchJoined((data: MatchJoinedPayload) => {
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.inputTransmitter.resetState();
                console.log(
                    `Joined match ${this.matchId} as ${data.team} (${data.status})`
                );
            }),
            this.socketClient.onMatchStarted((data: MatchSummaryPayload) => {
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.inputTransmitter.resetState();
                console.log(`Match started: ${this.matchId}`);
            }),
            this.socketClient.onMatchCompleted((data: MatchSummaryPayload) => {
                if (this.destroyed) return;
                this.matchStatus = data.status;
                console.log(
                    `Match completed: ${data.matchId} (RED ${data.redScore} - BLUE ${data.blueScore})`
                );
                this.notifyMatchEnded({
                    matchId: data.matchId,
                    status: "COMPLETED",
                    redScore: data.redScore,
                    blueScore: data.blueScore,
                });
            }),
            this.socketClient.onMatchAbandoned((data: MatchAbandonedPayload) => {
                if (this.destroyed) return;
                this.matchStatus = data.status;
                console.log(
                    `Match abandoned: ${data.matchId} (${data.reason})`
                );
                this.notifyMatchEnded({
                    matchId: data.matchId,
                    status: "ABANDONED",
                    redScore: data.redScore,
                    blueScore: data.blueScore,
                    reason: data.reason,
                });
            }),
            this.socketClient.onPlayerJoined((data) => {
                console.log("Player joined:", data.playerId);
            }),
            this.socketClient.onPlayerLeft((data) => {
                console.log("Player left:", data.playerId);
            })
        );

        // Set up layered world container (stadium background -> pitch -> entities -> lighting).
        this.worldContainer = new Container();
        this.entitiesLayer = new Container();
        this.stadiumRenderer = new StadiumRenderer();
        this.fieldRenderer = new FieldRenderer();
        this.ballRenderer = new BallRenderer();

        this.entitiesLayer.addChild(this.ballRenderer);

        this.worldContainer.addChild(this.stadiumRenderer.backgroundLayer);
        this.worldContainer.addChild(this.fieldRenderer);
        this.worldContainer.addChild(this.entitiesLayer);
        this.worldContainer.addChild(this.stadiumRenderer.lightingOverlay);

        this.app.stage.addChild(this.worldContainer);
        this.layoutWorld();
        this.app.renderer.on("resize", this.onResize);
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

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.matchStatus = "WAITING";
        this.latestSnapshot = null;

        this.app.renderer.off("resize", this.onResize);

        for (const unsubscribe of this.unsubscribers) {
            unsubscribe();
        }
        this.unsubscribers.length = 0;

        this.input.destroy();

        for (const renderer of this.playerRenderers.values()) {
            this.entitiesLayer.removeChild(renderer);
            renderer.destroy();
        }
        this.playerRenderers.clear();

        this.entitiesLayer.removeChild(this.ballRenderer);
        this.ballRenderer.destroy();

        this.worldContainer.removeChild(this.fieldRenderer);
        this.fieldRenderer.destroy();

        this.worldContainer.removeChild(this.stadiumRenderer.backgroundLayer);
        this.worldContainer.removeChild(this.stadiumRenderer.lightingOverlay);
        this.stadiumRenderer.destroy();

        this.app.stage.removeChild(this.worldContainer);
        this.worldContainer.destroy({ children: true });
    }

    private notifyMatchEnded(info: {
        matchId: string;
        status: "COMPLETED" | "ABANDONED";
        redScore: number;
        blueScore: number;
        reason?: string;
    }): void {
        if (this.matchEndedNotified) return;
        this.matchEndedNotified = true;
        this.callbacks.onMatchEnded?.(info);
    }

    private addPlayerRenderer(playerId: string): PlayerRenderer {
        const renderer = new PlayerRenderer();

        this.playerRenderers.set(playerId, renderer);
        this.entitiesLayer.addChild(renderer);

        return renderer;
    }

    update(dt: number) {
        if (this.destroyed) {
            return;
        }

        // Read keyboard input and send only on state change or 100 ms heartbeat while active.
        const playerInput: PlayerInput = this.playerInputReader.read();

        if (this.socketClient.isConnected() && this.matchStatus === "PLAYING") {
            this.inputTransmitter.sendIfNeeded(playerInput, performance.now());
        }

        // Reconcile rendered sprites against the latest authoritative server snapshot.
        if (this.latestSnapshot !== null) {
            const snapshot = this.latestSnapshot;
            const activePlayerIds = new Set<string>();

            for (const player of snapshot.players) {
                activePlayerIds.add(player.id);

                let renderer = this.playerRenderers.get(player.id);

                if (!renderer) {
                    renderer = this.addPlayerRenderer(player.id);
                }

                renderer.sync(player);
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

        // Update stadium crowd waves, floodlight pulses, and decoupled audio event hooks.
        this.stadiumRenderer.update(dt, this.latestSnapshot);

        this.playerInputReader.endFrame();
    }
}
