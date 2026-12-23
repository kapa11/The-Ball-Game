import type { PlayerInput } from "../../../shared/protocol.ts";

export interface InputSendOptions {
    isHeartbeat?: boolean;
}

export type InputTransportSend = (
    input: PlayerInput,
    seq: number,
    options?: InputSendOptions
) => boolean;

export interface InputTransmitterOptions {
    heartbeatIntervalMs?: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 100;

export function createNeutralPlayerInput(): PlayerInput {
    return {
        up: false,
        down: false,
        left: false,
        right: false,
        kick: false,
    };
}

function inputsEqual(a: PlayerInput, b: PlayerInput): boolean {
    return (
        a.up === b.up &&
        a.down === b.down &&
        a.left === b.left &&
        a.right === b.right &&
        a.kick === b.kick
    );
}

/**
 * Manages bounded, sequenced client input transmission:
 * - Emits immediately whenever effective input state changes (key press, release, kick).
 * - Sends a periodic heartbeat (default 100 ms) while active so held inputs remain fresh
 *   on the server without render-frame flooding.
 * - Heartbeats always transmit `kick: false` so kicks remain strictly edge-triggered.
 * - Supports immediate neutral transmission on focus/visibility loss.
 */
export class InputTransmitter {
    private readonly sendFn: InputTransportSend;
    private readonly heartbeatIntervalMs: number;

    private seq = 0;
    private lastSentInput: PlayerInput | null = null;
    private lastSentAtMs = -Infinity;

    constructor(
        sendFn: InputTransportSend,
        options: InputTransmitterOptions = {}
    ) {
        this.sendFn = sendFn;
        this.heartbeatIntervalMs =
            options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    }

    public getLastSeq(): number {
        return this.seq;
    }

    public resetState(): void {
        this.lastSentInput = null;
        this.lastSentAtMs = -Infinity;
    }

    /**
     * Evaluates the current sampled input and transmits if either:
     * 1. Effective input state changed since the last transmission, or
     * 2. The heartbeat interval has elapsed (always sending `kick: false`).
     *
     * Returns the transmitted sequence number, or `null` if nothing was sent.
     */
    public sendIfNeeded(input: PlayerInput, nowMs: number): number | null {
        const normalized: PlayerInput = {
            up: input.up === true,
            down: input.down === true,
            left: input.left === true,
            right: input.right === true,
            kick: input.kick === true,
        };

        const stateChanged =
            this.lastSentInput === null ||
            !inputsEqual(normalized, this.lastSentInput);

        if (stateChanged) {
            return this.transmit(normalized, nowMs, false);
        }

        if (nowMs - this.lastSentAtMs >= this.heartbeatIntervalMs) {
            // Heartbeats never re-trigger edge-triggered kicks.
            const heartbeatInput: PlayerInput = {
                up: normalized.up,
                down: normalized.down,
                left: normalized.left,
                right: normalized.right,
                kick: false,
            };
            return this.transmit(heartbeatInput, nowMs, true);
        }

        return null;
    }

    /**
     * Immediately transmits a neutral input packet (e.g., on window blur or tab hide).
     */
    public sendNeutral(nowMs: number): number | null {
        const neutral = createNeutralPlayerInput();
        if (
            this.lastSentInput !== null &&
            inputsEqual(this.lastSentInput, neutral)
        ) {
            return null;
        }
        return this.transmit(neutral, nowMs, false);
    }

    private transmit(
        input: PlayerInput,
        nowMs: number,
        isHeartbeat: boolean
    ): number | null {
        const nextSeq = this.seq + 1;
        const sent = this.sendFn(input, nextSeq, { isHeartbeat });
        if (!sent) {
            return null;
        }

        this.seq = nextSeq;
        this.lastSentInput = { ...input };
        this.lastSentAtMs = nowMs;
        return nextSeq;
    }
}
