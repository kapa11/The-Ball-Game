import { type Application, UPDATE_PRIORITY } from "pixi.js";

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
import {
    ClientPerfMonitor,
    type ClientNetworkMetricsSnapshot,
} from "./network/ClientPerfMonitor";
import { InputAckTracker } from "./network/InputAckTracker";
import {
    LocalBallShadow,
    type LocalBallShadowMetrics,
} from "./network/LocalBallShadow";
import {
    LocalPlayerPredictor,
    type LocalPlayerPredictorMetrics,
} from "./network/LocalPlayerPredictor";
import {
    SnapshotInterpolator,
    type SnapshotInterpolatorMetrics,
} from "./network/SnapshotInterpolator";
import { Input } from "./input/Input";
import { InputTransmitter } from "./input/InputTransmitter";
import { PlayerInputReader } from "./input/PlayerInputReader";

import { MatchScene } from "./render/match/MatchScene";
import { PixiMatch } from "./render/PixiMatch";
import { StadiumEventBus } from "./render/stadium/StadiumEvents";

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

export interface GameClientPerfMetrics {
    renderer: "webgl2" | "pixi";
    network: ClientNetworkMetricsSnapshot;
    predictor: LocalPlayerPredictorMetrics;
    ballShadow: LocalBallShadowMetrics;
    interpolator: SnapshotInterpolatorMetrics;
}

const PING_INTERVAL_MS = 2_000;
const DEBUG_LOG_INTERVAL_MS = 10_000;

function isClientDebugPerfOptIn(): boolean {
    if (typeof window === "undefined") {
        return false;
    }
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("debugPerf") === "1") {
            return true;
        }
        return window.localStorage.getItem("tbg:debugPerf") === "1";
    } catch {
        return false;
    }
}

export class GameClient {
    private readonly app: Application;
    private readonly socketClient: SocketClient;
    private readonly callbacks: GameClientCallbacks;
    private readonly unsubscribers: (() => void)[] = [];
    private destroyed = false;
    private matchEndedNotified = false;
    private pingTimer: number | null = null;
    private pingInFlight = false;
    private debugLogTimer: number | null = null;
    private readonly debugHookAttached: boolean;

    readonly input: Input;
    readonly playerInputReader: PlayerInputReader;
    readonly inputTransmitter: InputTransmitter;
    readonly inputAckTracker = new InputAckTracker();
    readonly perfMonitor = new ClientPerfMonitor();
    readonly localPlayerPredictor = new LocalPlayerPredictor();
    readonly localBallShadow = new LocalBallShadow();
    readonly snapshotInterpolator = new SnapshotInterpolator();

    /** What happens in the match, for the crowd and for sound later on. */
    readonly events = new StadiumEventBus();
    private readonly scene: MatchScene;
    /** Only while the scene can't draw. */
    private fallback: PixiMatch | null = null;

    private latestSnapshot: SimulationSnapshot | null = null;
    private displaySnapshot: SimulationSnapshot | null = null;
    private playerId: string | null = null;
    private matchId: string | null = null;
    private matchStatus: MatchStatus = "WAITING";

    constructor(
        app: Application,
        viewport: HTMLElement,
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
        this.inputTransmitter = new InputTransmitter((input, seq, options) => {
            const sent = this.socketClient.sendInput(input, seq, options);
            if (sent) {
                this.perfMonitor.recordInputSent(seq, performance.now());
            }
            return sent;
        });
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
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.localPlayerPredictor.reset();
                this.localBallShadow.reset();
                this.snapshotInterpolator.reset();
                this.latestSnapshot = null;
                this.displaySnapshot = null;
            }),
            this.socketClient.onMessage((message: ServerMessage) => {
                if (message.type === "welcome") {
                    this.playerId = message.playerId;
                    if (this.latestSnapshot) {
                        this.localPlayerPredictor.syncFromAuthoritativeSnapshot(
                            this.latestSnapshot,
                            this.playerId
                        );
                    }
                    console.log("Assigned player ID:", this.playerId);
                }

                if (message.type === "state") {
                    const recvAtMs = performance.now();
                    this.latestSnapshot = message.snapshot;
                    this.inputAckTracker.updateFromSnapshot(
                        message.snapshot,
                        this.playerId
                    );
                    this.perfMonitor.recordSnapshotReceived(
                        message.snapshot,
                        this.playerId,
                        recvAtMs
                    );
                    this.localPlayerPredictor.syncFromAuthoritativeSnapshot(
                        message.snapshot,
                        this.playerId,
                        recvAtMs
                    );
                    this.localBallShadow.syncFromAuthoritativeSnapshot(
                        message.snapshot,
                        recvAtMs
                    );
                    this.snapshotInterpolator.push(
                        message.snapshot,
                        recvAtMs
                    );
                    this.callbacks.onSnapshot?.(message.snapshot);
                }
            }),
            this.socketClient.onMatchJoined((data: MatchJoinedPayload) => {
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.inputTransmitter.resetState();
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.localPlayerPredictor.reset();
                this.localBallShadow.reset();
                this.snapshotInterpolator.reset();
                this.latestSnapshot = null;
                this.displaySnapshot = null;
                console.log(
                    `Joined match ${this.matchId} as ${data.team} (${data.status})`
                );
            }),
            this.socketClient.onMatchStarted((data: MatchSummaryPayload) => {
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.inputTransmitter.resetState();
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.localPlayerPredictor.reset();
                this.localBallShadow.reset();
                this.snapshotInterpolator.reset();
                this.latestSnapshot = null;
                this.displaySnapshot = null;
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

        this.scene = new MatchScene(viewport);
        this.events.subscribe((event) => {
            const snap = this.displaySnapshot ?? this.latestSnapshot;
            if (event.type === "GOAL_SCORED" && event.team && snap) {
                this.scene.goal(event.team, snap);
            }
        });
        this.usePixi(!this.scene.ok);

        const debugOptIn = isClientDebugPerfOptIn();
        this.debugHookAttached = import.meta.env.DEV || debugOptIn;
        if (this.debugHookAttached && typeof window !== "undefined") {
            (
                window as unknown as {
                    __tbgDebugMetrics?: () => GameClientPerfMetrics;
                }
            ).__tbgDebugMetrics = () => this.getPerfMetrics();
        }

        // Lightweight epoch-independent RTT ping loop (0.5 Hz while active in a match).
        if (this.debugHookAttached && typeof window !== "undefined") {
            this.pingTimer = window.setInterval(() => {
                void this.samplePing();
            }, PING_INTERVAL_MS);
            void this.samplePing();

            if (debugOptIn) {
                this.debugLogTimer = window.setInterval(() => {
                    if (!this.destroyed && this.matchStatus === "PLAYING") {
                        console.debug(
                            "[ClientPerfMetrics]",
                            this.getPerfMetrics()
                        );
                    }
                }, DEBUG_LOG_INTERVAL_MS);
            }
        }
    }

    private async samplePing(): Promise<void> {
        if (
            this.destroyed ||
            this.pingInFlight ||
            !this.socketClient.isConnected() ||
            this.matchStatus !== "PLAYING"
        ) {
            return;
        }
        this.pingInFlight = true;
        try {
            const rttMs = await this.socketClient.measurePing();
            if (!this.destroyed && rttMs !== null) {
                this.perfMonitor.recordRtt(rttMs);
            }
        } finally {
            this.pingInFlight = false;
        }
    }

    public getPerfMetrics(): GameClientPerfMetrics {
        return {
            renderer: this.fallback ? "pixi" : "webgl2",
            network: this.perfMonitor.getSnapshot(),
            predictor: this.localPlayerPredictor.getMetrics(performance.now()),
            ballShadow: this.localBallShadow.getMetrics(),
            interpolator: this.snapshotInterpolator.getMetrics(),
        };
    }

    /** Swaps the drawing. The app's ticker always runs, because it drives update(). */
    private usePixi(use: boolean): void {
        const { app } = this;
        app.ticker.remove(app.render, app);
        app.canvas.hidden = !use;
        this.scene.hidden = use;
        if (use) {
            this.fallback = new PixiMatch(app, this.events);
            app.ticker.add(app.render, app, UPDATE_PRIORITY.LOW);
        } else {
            this.fallback?.destroy();
            this.fallback = null;
        }
    }

    public getLastAcknowledgedInputSeq(): number {
        return this.inputAckTracker.getLastAcknowledgedSeq();
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.pingTimer !== null) {
            window.clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.debugLogTimer !== null) {
            window.clearInterval(this.debugLogTimer);
            this.debugLogTimer = null;
        }
        if (this.debugHookAttached && typeof window !== "undefined") {
            const win = window as unknown as {
                __tbgDebugMetrics?: () => GameClientPerfMetrics;
            };
            delete win.__tbgDebugMetrics;
        }
        this.matchStatus = "WAITING";
        this.latestSnapshot = null;
        this.displaySnapshot = null;
        this.inputAckTracker.reset();
        this.perfMonitor.reset();
        this.localPlayerPredictor.reset();
        this.localBallShadow.reset();
        this.snapshotInterpolator.reset();

        for (const unsubscribe of this.unsubscribers) {
            unsubscribe();
        }
        this.unsubscribers.length = 0;

        this.input.destroy();

        this.events.clear();
        this.scene.destroy();
        this.fallback?.destroy();
        this.fallback = null;
    }

    /** The match is over, and the pitch stays as it was. No winner is a draw. */
    celebrate(winner: "RED" | "BLUE" | null, byGoal: boolean): void {
        this.scene.finish(winner, byGoal);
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

    update(dt: number) {
        if (this.destroyed) {
            return;
        }

        // Read keyboard input and send only on state change or 100 ms heartbeat while active.
        const playerInput: PlayerInput = this.playerInputReader.read();
        const nowMs = performance.now();

        if (this.socketClient.isConnected() && this.matchStatus === "PLAYING") {
            this.inputTransmitter.sendIfNeeded(playerInput, nowMs);
            this.localPlayerPredictor.update(
                dt,
                playerInput,
                this.inputTransmitter.getLastSeq(),
                nowMs
            );
            this.localBallShadow.update(
                dt,
                nowMs,
                this.localPlayerPredictor.getRenderedPosition()
            );
        }

        // Sample interpolated remote players, overlay predicted local player,
        // and overlay the visual local ball shadow built from fresh authoritative snapshots.
        const interpolatedSnapshot = this.snapshotInterpolator.sample(nowMs);
        const playerComposed =
            this.localPlayerPredictor.composeSnapshot(interpolatedSnapshot);
        const renderSnapshot =
            this.localBallShadow.composeSnapshot(playerComposed);
        this.displaySnapshot = renderSnapshot;

        // Notices goals and kick-offs, before they are drawn.
        this.events.processSnapshot(renderSnapshot, dt);

        // The scene can lose its graphics in the middle of a match, and get them back.
        if (this.scene.ok === (this.fallback !== null)) this.usePixi(!this.scene.ok);

        this.scene.update(dt, renderSnapshot, this.playerId);
        this.fallback?.update(dt, renderSnapshot);

        this.playerInputReader.endFrame();
    }
}
