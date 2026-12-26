import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import type {
    SwitchControlAck,
    SwitchControlErrorCode,
} from "../../../shared/protocol.ts";
import type { InputTransmitter } from "../input/InputTransmitter.ts";
import type { ClientPerfMonitor } from "./ClientPerfMonitor.ts";
import type { InputAckTracker } from "./InputAckTracker.ts";
import type { LocalBallShadow } from "./LocalBallShadow.ts";
import type { LocalPlayerPredictor } from "./LocalPlayerPredictor.ts";

export interface ControlSwitchTargetState {
    controlledEntityId: string | null;
    controlEpoch: number;
}

export interface ClientControlSwitchDeps {
    isActive: () => boolean;
    sendSwitchRequest: () => Promise<SwitchControlAck>;
    getLatestSnapshot: () => SimulationSnapshot | null;
    getNowMs?: () => number;
    inputTransmitter: InputTransmitter;
    inputAckTracker: InputAckTracker;
    perfMonitor: ClientPerfMonitor;
    localPlayerPredictor: LocalPlayerPredictor;
    localBallShadow: LocalBallShadow;
    onControlApplied?: (info: {
        controlledEntityId: string;
        previousEntityId: string;
        controlEpoch: number;
        controlledDisplayName: string;
        isBotEntity: boolean;
    }) => void;
    onSwitchRejected?: (info: {
        code: SwitchControlErrorCode;
        error: string;
    }) => void;
}

/**
 * Coordinates the complete client-side controller-switch sequence shared by
 * `GameClient.requestPlayerSwitch()` and end-to-end automated tests:
 * - Prevents overlapping in-flight switch requests.
 * - On server acceptance, updates `controlledEntityId` & `controlEpoch`,
 *   resets `InputTransmitter`, `InputAckTracker`, and `ClientPerfMonitor`
 *   input-ack tracking (preserving RTT/jitter history), resets & immediately
 *   reseeds `LocalPlayerPredictor` from the latest snapshot (even on the same
 *   tick), and notifies `LocalBallShadow` to realign proximity blending.
 * - On rejection, leaves all prediction/input/ack state untouched.
 */
export class ClientControlSwitcher {
    private inFlight = false;
    private readonly deps: ClientControlSwitchDeps;

    constructor(deps: ClientControlSwitchDeps) {
        this.deps = deps;
    }

    public isInFlight(): boolean {
        return this.inFlight;
    }

    public resetInFlight(): void {
        this.inFlight = false;
    }

    public async requestSwitch(
        state: ControlSwitchTargetState
    ): Promise<SwitchControlAck | null> {
        if (this.inFlight || !this.deps.isActive()) {
            return null;
        }

        this.inFlight = true;
        try {
            const res = await this.deps.sendSwitchRequest();
            if (!this.deps.isActive()) {
                return null;
            }

            if (res.ok) {
                state.controlledEntityId = res.controlledEntityId;
                state.controlEpoch = res.controlEpoch;

                this.deps.inputTransmitter.resetState();
                this.deps.inputAckTracker.reset();
                this.deps.perfMonitor.resetInputAckTracking();
                this.deps.localPlayerPredictor.switchEntity(
                    res.controlledEntityId,
                    this.deps.getLatestSnapshot(),
                    this.deps.getNowMs ? this.deps.getNowMs() : performance.now()
                );
                this.deps.localBallShadow.notifyLocalPlayerSwitched();

                this.deps.onControlApplied?.({
                    controlledEntityId: res.controlledEntityId,
                    previousEntityId: res.previousEntityId,
                    controlEpoch: res.controlEpoch,
                    controlledDisplayName: res.controlledDisplayName,
                    isBotEntity: res.isBotEntity,
                });
            } else {
                this.deps.onSwitchRejected?.({
                    code: res.code,
                    error: res.error,
                });
            }

            return res;
        } finally {
            this.inFlight = false;
        }
    }
}
