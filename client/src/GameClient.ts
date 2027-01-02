import type {
    FieldId,
    MatchAbandonedPayload,
    MatchJoinedPayload,
    MatchStatus,
    MatchSummaryPayload,
    PlayerInput,
    ServerMessage,
    SwitchControlErrorCode,
} from "../../shared/protocol.ts";
import type { SimulationSnapshot } from "../../shared/game/game/SimulationSnapshot.ts";
import type { PlayField } from "../../shared/game/objects/PlayField.ts";
import { isValidFieldId } from "../../shared/game/objects/createField.ts";

import type { SocketClient } from "./network/SocketClient";
import {
    createClientFieldContext,
    resolveClientFieldId,
} from "./network/clientFieldContext";
import {
    ClientPerfMonitor,
    type ClientNetworkMetricsSnapshot,
} from "./network/ClientPerfMonitor";
import {
    ClientFramePerfMonitor,
    type ClientFrameMetricsSnapshot,
} from "./network/ClientFramePerfMonitor";
import { ClientControlSwitcher } from "./network/ClientControlSwitcher";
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

import type { FieldVisualDefinition } from "./render/field/FieldVisualDefinition";
import { MatchScene } from "./render/match/MatchScene";
import { PlayerNames } from "./render/match/PlayerNames";
import type { PixiMatch } from "./render/PixiMatch";
import { StadiumEventBus } from "./render/stadium/StadiumEvents";

export interface GameClientCallbacks {
    onSnapshot?: (snapshot: SimulationSnapshot) => void;
    onControlChanged?: (info: {
        controlledEntityId: string;
        controlledDisplayName: string;
        isBotEntity: boolean;
    }) => void;
    onSwitchRejected?: (info: {
        code: SwitchControlErrorCode;
        error: string;
    }) => void;
    /** Nothing can draw the match right now. It tries again by itself. */
    onDrawingFailed?: () => void;
    /** Not for a goal that ends the match. */
    onGoal?: (team: "RED" | "BLUE") => void;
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
    frame: ClientFrameMetricsSnapshot;
}

export interface GameClientHudPerfMetrics {
    readonly pingMs: number | null;
    readonly fps: number | null;
    readonly frameDropPercent: number | null;
    readonly expectedFrameMs: number | null;
}

const PING_INTERVAL_MS = 2_000;
const DEBUG_LOG_INTERVAL_MS = 10_000;
const FALLBACK_RETRY_MS = 3_000;
const SWITCH_KEY_CODES = ["KeyQ", "ShiftLeft", "ShiftRight"] as const;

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
    private readonly viewport: HTMLElement;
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
    private readonly framePerfMonitor = new ClientFramePerfMonitor();
    private readonly onVisibilityChange = (): void => {
        if (typeof document !== "undefined") {
            this.framePerfMonitor.handleVisibilityChange(document.hidden);
        }
    };
    readonly fieldId: FieldId;
    readonly field: PlayField;
    readonly fieldVisual: FieldVisualDefinition;
    readonly localPlayerPredictor: LocalPlayerPredictor;
    readonly localBallShadow: LocalBallShadow;
    readonly snapshotInterpolator: SnapshotInterpolator;
    private readonly controlSwitcher: ClientControlSwitcher;

    /** What happens in the match, for the crowd and for sound later on. */
    readonly events: StadiumEventBus;
    private readonly scene: MatchScene;
    private readonly names: PlayerNames;
    /** Only while the scene can't draw. */
    private fallback: PixiMatch | null = null;
    private loadingFallback = false;
    private retryFallbackAt = 0;

    private latestSnapshot: SimulationSnapshot | null = null;
    private latestSnapshotRecvAtMs: number | null = null;
    private lastMeasuredKeyEventAtMs: number | null = null;
    private displaySnapshot: SimulationSnapshot | null = null;
    private playerId: string | null = null;
    private readonly controlState: {
        controlledEntityId: string | null;
        controlEpoch: number;
    } = {
        controlledEntityId: null,
        controlEpoch: 0,
    };
    private matchId: string | null = null;
    private matchStatus: MatchStatus = "WAITING";

    constructor(
        viewport: HTMLElement,
        socketClient: SocketClient,
        initialMatchId?: string,
        callbacks: GameClientCallbacks = {},
        initialFieldId?: FieldId
    ) {
        this.viewport = viewport;
        this.socketClient = socketClient;
        this.callbacks = callbacks;
        this.playerId = socketClient.getPlayerId();
        this.matchId = initialMatchId ?? null;
        this.matchStatus = initialMatchId ? "PLAYING" : "WAITING";

        // Hydrate authoritative controlledEntityId, controlEpoch, and fieldId if matchJoined
        // arrived before GameClient finished mounting (e.g., match start or reconnect).
        const cachedJoin = socketClient.getLastMatchJoined(initialMatchId);
        this.controlState.controlledEntityId =
            cachedJoin?.controlledEntityId ?? this.playerId;
        this.controlState.controlEpoch = cachedJoin?.controlEpoch ?? 0;

        // Initialize all field-dependent subsystems strictly in dependency order:
        // 1. field -> 2. fieldVisual -> 3. localPlayerPredictor -> 4. localBallShadow
        // -> 5. snapshotInterpolator -> 6. events -> 7. rendering & gameplay consumers.
        const resolvedFieldId = resolveClientFieldId({
            cachedJoinFieldId: cachedJoin?.fieldId,
            explicitFieldId: initialFieldId,
            roomFieldId: socketClient.getRoom()?.settings?.fieldId,
        });
        const fieldCtx = createClientFieldContext(resolvedFieldId);
        this.fieldId = fieldCtx.fieldId;
        this.field = fieldCtx.field;
        this.fieldVisual = fieldCtx.fieldVisual;
        this.localPlayerPredictor = fieldCtx.localPlayerPredictor;
        this.localBallShadow = fieldCtx.localBallShadow;
        this.snapshotInterpolator = fieldCtx.snapshotInterpolator;
        this.events = fieldCtx.events;

        // Set up bounded, sequenced input transmission and immediate blur/visibility flush
        // before registering SocketClient callbacks so listeners can safely reset them.
        this.inputTransmitter = new InputTransmitter((input, seq, options) => {
            const sent = this.socketClient.sendInput(input, seq, {
                ...options,
                controlEpoch: this.controlState.controlEpoch,
            });
            if (sent) {
                this.perfMonitor.recordInputSent(seq, performance.now());
            }
            return sent;
        });
        this.controlSwitcher = new ClientControlSwitcher({
            isActive: () =>
                !this.destroyed &&
                this.socketClient.isConnected() &&
                this.matchStatus === "PLAYING",
            sendSwitchRequest: () => this.socketClient.switchPlayer(),
            getLatestSnapshot: () => this.latestSnapshot,
            inputTransmitter: this.inputTransmitter,
            inputAckTracker: this.inputAckTracker,
            perfMonitor: this.perfMonitor,
            localPlayerPredictor: this.localPlayerPredictor,
            localBallShadow: this.localBallShadow,
            onControlApplied: (info) => {
                this.callbacks.onControlChanged?.({
                    controlledEntityId: info.controlledEntityId,
                    controlledDisplayName: info.controlledDisplayName,
                    isBotEntity: info.isBotEntity,
                });
            },
            onSwitchRejected: (info) => {
                this.callbacks.onSwitchRejected?.(info);
            },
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
                this.controlState.controlledEntityId = this.playerId;
                this.controlState.controlEpoch = 0;
                this.controlSwitcher.resetInFlight();
                this.input.reset();
                this.inputTransmitter.resetState();
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.framePerfMonitor?.reset();
                this.latestSnapshotRecvAtMs = null;
                this.lastMeasuredKeyEventAtMs = null;
                this.localPlayerPredictor.reset();
                this.localBallShadow.reset();
                this.snapshotInterpolator.reset();
                this.latestSnapshot = null;
                this.displaySnapshot = null;
            }),
            this.socketClient.onMessage((message: ServerMessage) => {
                if (message.type === "welcome") {
                    this.playerId = message.playerId;
                    if (!this.controlState.controlledEntityId) {
                        this.controlState.controlledEntityId = message.playerId;
                    }
                    if (this.latestSnapshot) {
                        this.localPlayerPredictor.syncFromAuthoritativeSnapshot(
                            this.latestSnapshot,
                            this.controlState.controlledEntityId
                        );
                    }
                    console.log("Assigned player ID:", this.playerId);
                }

                if (message.type === "state") {
                    const recvAtMs = performance.now();
                    this.latestSnapshotRecvAtMs = recvAtMs;
                    const activeEntityId =
                        this.controlState.controlledEntityId ?? this.playerId;
                    this.latestSnapshot = message.snapshot;
                    this.inputAckTracker.updateFromSnapshot(
                        message.snapshot,
                        activeEntityId
                    );
                    this.perfMonitor.recordSnapshotReceived(
                        message.snapshot,
                        activeEntityId,
                        recvAtMs
                    );
                    this.localPlayerPredictor.syncFromAuthoritativeSnapshot(
                        message.snapshot,
                        activeEntityId,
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
                if (data.fieldId !== undefined) {
                    if (!isValidFieldId(data.fieldId)) {
                        console.warn(
                            `[GameClient] Ignoring unsupported matchJoined fieldId "${String(data.fieldId)}" for match ${data.matchId}; keeping initialized field "${this.fieldId}".`
                        );
                    } else if (data.fieldId !== this.fieldId) {
                        console.warn(
                            `[GameClient] Authoritative matchJoined fieldId "${data.fieldId}" differs from initialized fieldId "${this.fieldId}" for match ${data.matchId}; keeping initialized field for active match.`
                        );
                    }
                }
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.names.setPlayers(data.players);
                this.controlState.controlledEntityId =
                    data.controlledEntityId ?? this.playerId;
                this.controlState.controlEpoch = data.controlEpoch ?? 0;
                this.controlSwitcher.resetInFlight();
                this.inputTransmitter.resetState();
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.framePerfMonitor?.reset();
                this.latestSnapshotRecvAtMs = null;
                this.lastMeasuredKeyEventAtMs = null;
                this.localPlayerPredictor.reset();
                this.localBallShadow.reset();
                this.snapshotInterpolator.reset();
                this.latestSnapshot = null;
                this.displaySnapshot = null;
                if (this.controlState.controlledEntityId) {
                    const controlledParticipant = data.players.find(
                        (p) =>
                            p.playerId === this.controlState.controlledEntityId
                    );
                    this.callbacks.onControlChanged?.({
                        controlledEntityId: this.controlState.controlledEntityId,
                        controlledDisplayName:
                            controlledParticipant?.displayName ??
                            this.controlState.controlledEntityId,
                        isBotEntity:
                            controlledParticipant?.isBot === true ||
                            this.controlState.controlledEntityId !==
                                this.playerId,
                    });
                }
                console.log(
                    `Joined match ${this.matchId} as ${data.team} (${data.status})`
                );
            }),
            this.socketClient.onMatchStarted((data: MatchSummaryPayload) => {
                this.matchId = data.matchId;
                this.matchStatus = data.status;
                this.controlState.controlledEntityId = this.playerId;
                this.controlState.controlEpoch = 0;
                this.controlSwitcher.resetInFlight();
                this.inputTransmitter.resetState();
                this.inputAckTracker.reset();
                this.perfMonitor.reset();
                this.framePerfMonitor?.reset();
                this.latestSnapshotRecvAtMs = null;
                this.lastMeasuredKeyEventAtMs = null;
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
                if (typeof data.displayName === "string" && data.displayName.length > 0) {
                    this.names.setPlayer({
                        playerId: data.playerId,
                        displayName: data.displayName,
                        isBot: data.isBot,
                    });
                }
                console.log("Player joined:", data.playerId);
            }),
            this.socketClient.onPlayerLeft((data) => {
                console.log("Player left:", data.playerId);
            })
        );

        this.scene = new MatchScene(viewport, this.fieldVisual);
        this.names = new PlayerNames(viewport, this.fieldVisual);
        if (cachedJoin) this.names.setPlayers(cachedJoin.players);
        this.events.subscribe((event) => {
            const snap = this.displaySnapshot ?? this.latestSnapshot;
            if (event.type === "GOAL_SCORED" && event.team && snap) {
                this.scene.goal(event.team, snap);
                if (snap.phase === "GOAL_SCORED") this.callbacks.onGoal?.(event.team);
            }
        });
        this.chooseDrawing();

        if (cachedJoin && this.controlState.controlledEntityId) {
            const controlledParticipant = cachedJoin.players.find(
                (p) => p.playerId === this.controlState.controlledEntityId
            );
            this.callbacks.onControlChanged?.({
                controlledEntityId: this.controlState.controlledEntityId,
                controlledDisplayName:
                    controlledParticipant?.displayName ??
                    this.controlState.controlledEntityId,
                isBotEntity:
                    controlledParticipant?.isBot === true ||
                    this.controlState.controlledEntityId !== this.playerId,
            });
        }

        const debugOptIn = isClientDebugPerfOptIn();
        this.debugHookAttached = import.meta.env.DEV || debugOptIn;
        if (this.debugHookAttached) {
            this.framePerfMonitor.attachLongTaskObserver();
        }
        if (typeof document !== "undefined") {
            document.addEventListener(
                "visibilitychange",
                this.onVisibilityChange
            );
        }
        if (this.debugHookAttached && typeof window !== "undefined") {
            (
                window as unknown as {
                    __tbgDebugMetrics?: () => GameClientPerfMetrics;
                }
            ).__tbgDebugMetrics = () => this.getPerfMetrics();
        }

        // Lightweight epoch-independent RTT ping loop (0.5 Hz while active in a match)
        // powering both the permanent in-match HUD and opt-in debug metrics.
        if (typeof window !== "undefined") {
            this.pingTimer = window.setInterval(() => {
                void this.samplePing();
            }, PING_INTERVAL_MS);
            void this.samplePing();

            if (this.debugHookAttached && debugOptIn) {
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
            frame: this.framePerfMonitor.getSnapshot(
                this.scene.getRenderStats()
            ),
        };
    }

    /** Compact, low-overhead metrics snapshot for the permanent match HUD. */
    public getHudPerfMetrics(
        nowMs: number = performance.now()
    ): GameClientHudPerfMetrics {
        const frameHud = this.framePerfMonitor.getHudMetrics(nowMs);
        return {
            pingMs: this.perfMonitor.getSmoothedRttMs(),
            fps: frameHud.fps,
            frameDropPercent: frameHud.frameDropPercent,
            expectedFrameMs: frameHud.expectedFrameMs,
        };
    }

    /** The scene can lose its graphics in the middle of a match, and get them back. */
    private chooseDrawing(): void {
        const { ok } = this.scene;
        this.scene.hidden = !ok;
        if (ok) {
            this.fallback?.destroy();
            this.fallback = null;
        } else if (
            !this.fallback &&
            !this.loadingFallback &&
            performance.now() >= this.retryFallbackAt
        ) {
            void this.loadFallback();
        }
    }

    /** Downloads PixiJS, which most players never need. */
    private async loadFallback(): Promise<void> {
        this.loadingFallback = true;
        try {
            const { PixiMatch } = await import("./render/PixiMatch");
            if (this.destroyed) return;
            const fallback = await PixiMatch.create(
                this.viewport,
                this.events,
                this.fieldVisual
            );
            // The match can end, or the scene come back, while this loads.
            if (this.destroyed || this.scene.ok) {
                fallback.destroy();
            } else {
                this.fallback = fallback;
            }
        } catch (error) {
            if (this.destroyed) return;
            console.error("The match can't be drawn:", error);
            this.retryFallbackAt = performance.now() + FALLBACK_RETRY_MS;
            this.callbacks.onDrawingFailed?.();
        } finally {
            this.loadingFallback = false;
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
        this.framePerfMonitor.destroy();
        this.framePerfMonitor.reset();
        if (typeof document !== "undefined") {
            document.removeEventListener(
                "visibilitychange",
                this.onVisibilityChange
            );
        }
        this.latestSnapshotRecvAtMs = null;
        this.lastMeasuredKeyEventAtMs = null;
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
        this.names.destroy();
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

    public getControlledEntityId(): string | null {
        return this.controlState.controlledEntityId ?? this.playerId;
    }

    private async requestPlayerSwitch(): Promise<void> {
        await this.controlSwitcher.requestSwitch(this.controlState);
    }

    update(dt: number) {
        if (this.destroyed) {
            return;
        }

        // Read keyboard input and send only on state change or 100 ms heartbeat while active.
        const playerInput: PlayerInput = this.playerInputReader.read();
        const nowMs = performance.now();

        if (this.socketClient.isConnected() && this.matchStatus === "PLAYING") {
            if (
                this.input.isAnyPressed(SWITCH_KEY_CODES) &&
                !this.controlSwitcher.isInFlight()
            ) {
                void this.requestPlayerSwitch();
            }
            const sentSeq = this.inputTransmitter.sendIfNeeded(playerInput, nowMs);
            if (sentSeq !== null && this.debugHookAttached) {
                const keyAtMs = this.input.getLastKeyEventAtMs();
                if (
                    keyAtMs !== null &&
                    keyAtMs !== this.lastMeasuredKeyEventAtMs
                ) {
                    this.lastMeasuredKeyEventAtMs = keyAtMs;
                    this.framePerfMonitor.recordInputToSendDelay(
                        Math.max(0, nowMs - keyAtMs)
                    );
                }
            }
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

        this.chooseDrawing();

        const activeEntityId =
            this.controlState.controlledEntityId ?? this.playerId;
        this.scene.update(dt, renderSnapshot, activeEntityId);
        this.fallback?.update(dt, renderSnapshot, activeEntityId);
        const drawing = this.scene.ok ? this.scene : this.fallback;
        this.names.update(renderSnapshot, activeEntityId, drawing?.zoom ?? null);

        this.playerInputReader.endFrame();

        const updateDurationMs = Math.max(0, performance.now() - nowMs);
        const snapshotToRenderMs =
            this.latestSnapshotRecvAtMs !== null
                ? Math.max(0, nowMs - this.latestSnapshotRecvAtMs)
                : null;
        this.framePerfMonitor.recordFrame(
            nowMs,
            updateDurationMs,
            snapshotToRenderMs
        );
    }
}
