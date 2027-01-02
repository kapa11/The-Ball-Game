import {
    DEFAULT_FIELD_ID,
    isValidFieldId,
} from "../../../shared/game/objects/createField.ts";
import type { FieldId } from "../../../shared/protocol.ts";

export interface LobbyFieldEditContext {
    readonly canEdit: boolean;
    readonly isLeaving: boolean;
}

export interface LobbyFieldSelectionOptions<T extends string = FieldId> {
    readonly isValid?: (value: unknown) => value is T;
    readonly defaultFieldId?: T;
}

export interface BeginFieldUpdateResult<T extends string = FieldId> {
    readonly seq: number;
    readonly fieldId: T;
}

export interface FieldUpdateSuccessOutcome {
    readonly applied: boolean;
    readonly isLatest: boolean;
}

export interface FieldUpdateFailureOutcome {
    readonly reverted: boolean;
    readonly isLatest: boolean;
}

/**
 * Race-safe state controller for host field selection in the lobby.
 *
 * Tracks server-authoritative field state separately from in-flight optimistic
 * UI selections using monotonic request sequence numbers so:
 * - Rapid overlapping clicks keep the UI responsive without stale rollbacks.
 * - Late failures or out-of-order ACKs from older requests cannot clobber newer
 *   confirmed server state.
 * - Host transfers, match starts, and voluntary room departure immediately
 *   cancel pending local optimistic selections and defer to server authority.
 */
export class LobbyFieldSelectionController<T extends string = FieldId> {
    private authoritativeFieldId: T;
    private optimisticFieldId: T | null = null;
    private latestRequestSeq = 0;
    private latestAppliedAckSeq = 0;
    private readonly pendingRequests = new Set<number>();
    private readonly isValid: (value: unknown) => value is T;

    constructor(
        initialFieldId: unknown,
        options?: LobbyFieldSelectionOptions<T>
    ) {
        this.isValid = (options?.isValid ?? isValidFieldId) as (
            value: unknown
        ) => value is T;
        const defaultFieldId = (options?.defaultFieldId ??
            DEFAULT_FIELD_ID) as T;
        this.authoritativeFieldId = this.isValid(initialFieldId)
            ? initialFieldId
            : defaultFieldId;
    }

    public getAuthoritativeFieldId(): T {
        return this.authoritativeFieldId;
    }

    public getDisplayedFieldId(): T {
        return this.optimisticFieldId ?? this.authoritativeFieldId;
    }

    public hasPendingRequests(): boolean {
        return this.pendingRequests.size > 0;
    }

    public beginRequest(
        targetFieldId: unknown,
        context: LobbyFieldEditContext
    ): BeginFieldUpdateResult<T> | null {
        if (!context.canEdit || context.isLeaving) {
            return null;
        }
        if (!this.isValid(targetFieldId)) {
            return null;
        }
        if (targetFieldId === this.getDisplayedFieldId()) {
            return null;
        }

        const seq = ++this.latestRequestSeq;
        this.pendingRequests.add(seq);
        this.optimisticFieldId = targetFieldId;
        return { seq, fieldId: targetFieldId };
    }

    public completeSuccess(
        seq: number,
        serverFieldId: unknown
    ): FieldUpdateSuccessOutcome {
        const wasPending = this.pendingRequests.delete(seq);
        if (!wasPending || seq < this.latestAppliedAckSeq) {
            return { applied: false, isLatest: false };
        }

        this.latestAppliedAckSeq = seq;
        if (this.isValid(serverFieldId)) {
            this.authoritativeFieldId = serverFieldId;
        }

        const isLatest = seq === this.latestRequestSeq;
        if (isLatest) {
            this.optimisticFieldId = null;
        }

        return { applied: true, isLatest };
    }

    public completeFailure(seq: number): FieldUpdateFailureOutcome {
        const wasPending = this.pendingRequests.delete(seq);
        if (!wasPending) {
            return { reverted: false, isLatest: false };
        }

        const isLatest = seq === this.latestRequestSeq;
        if (!isLatest) {
            return { reverted: false, isLatest: false };
        }

        this.optimisticFieldId = null;
        return { reverted: true, isLatest: true };
    }

    public syncFromAuthoritativeRoom(
        roomFieldId: unknown,
        context: LobbyFieldEditContext
    ): void {
        if (this.isValid(roomFieldId)) {
            this.authoritativeFieldId = roomFieldId;
        }

        if (!context.canEdit || context.isLeaving) {
            this.cancelPending();
            return;
        }

        if (this.pendingRequests.size === 0) {
            this.optimisticFieldId = null;
        }
    }

    public cancelPending(): void {
        this.pendingRequests.clear();
        this.optimisticFieldId = null;
        this.latestAppliedAckSeq = this.latestRequestSeq;
    }
}
