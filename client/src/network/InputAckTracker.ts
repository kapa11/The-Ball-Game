import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";

/**
 * Tracks the latest server-acknowledged (simulation-processed) input sequence
 * number for the local player from authoritative server snapshots.
 *
 * - Rejects regressions (never decreases the acknowledged sequence).
 * - Safely ignores missing, absent, or invalid acknowledgement fields.
 * - Resets cleanly on disconnect, match join, match start, or teardown.
 */
export class InputAckTracker {
    private lastAcknowledgedSeq = 0;

    public getLastAcknowledgedSeq(): number {
        return this.lastAcknowledgedSeq;
    }

    public reset(): void {
        this.lastAcknowledgedSeq = 0;
    }

    /**
     * Reads `lastProcessedInputSeq` for `localPlayerId` from an authoritative
     * snapshot and advances the tracked acknowledgement monotonically.
     *
     * Returns the current latest acknowledged sequence number.
     */
    public updateFromSnapshot(
        snapshot: SimulationSnapshot,
        localPlayerId: string | null
    ): number {
        if (!localPlayerId) {
            return this.lastAcknowledgedSeq;
        }

        const localPlayer = snapshot.players.find(
            (player) => player.id === localPlayerId
        );
        if (!localPlayer) {
            return this.lastAcknowledgedSeq;
        }

        const ackSeq = localPlayer.lastProcessedInputSeq;
        if (
            typeof ackSeq !== "number" ||
            !Number.isSafeInteger(ackSeq) ||
            ackSeq < 0
        ) {
            return this.lastAcknowledgedSeq;
        }

        if (ackSeq > this.lastAcknowledgedSeq) {
            this.lastAcknowledgedSeq = ackSeq;
        }

        return this.lastAcknowledgedSeq;
    }
}
