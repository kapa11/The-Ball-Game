import {
    createField,
    DEFAULT_FIELD_ID,
    isValidFieldId,
    normalizeFieldId,
} from "../../../shared/game/objects/createField.ts";
import type {
    FieldId,
    PlayField,
} from "../../../shared/game/objects/PlayField.ts";
import { createFieldVisualDefinition } from "../render/field/createFieldVisualDefinition.ts";
import type { FieldVisualDefinition } from "../render/field/FieldVisualDefinition.ts";
import { StadiumEventBus } from "../render/stadium/StadiumEvents.ts";
import { LocalBallShadow } from "./LocalBallShadow.ts";
import { LocalPlayerPredictor } from "./LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "./SnapshotInterpolator.ts";

export interface ResolveClientFieldIdInput {
    /** Authoritative `fieldId` from `matchJoined` cached for the current matchId. */
    readonly cachedJoinFieldId?: unknown;
    /** Explicit `fieldId` supplied by `room:matchStarting` or caller. */
    readonly explicitFieldId?: unknown;
    /** Fallback `fieldId` from the current `RoomStatePayload.settings`. */
    readonly roomFieldId?: unknown;
}

export interface ResolveClientFieldIdOptions<T extends string = FieldId> {
    readonly isValid: (value: unknown) => value is T;
    readonly defaultFieldId: T;
}

/**
 * Returns the first candidate that satisfies `isValid`, or `undefined` if none
 * are valid. Callers use this instead of `normalizeFieldId()` when passing
 * optional candidates forward so missing or unsupported values do not
 * prematurely collapse to `DEFAULT_FIELD_ID` and short-circuit lower-priority
 * fallbacks in `resolveClientFieldId()`.
 */
export function pickFirstValidFieldId(
    candidates: readonly unknown[]
): FieldId | undefined;
export function pickFirstValidFieldId<T extends string>(
    candidates: readonly unknown[],
    isValid: (value: unknown) => value is T
): T | undefined;
export function pickFirstValidFieldId<T extends string = FieldId>(
    candidates: readonly unknown[],
    isValid: (value: unknown) => value is T = isValidFieldId as (
        value: unknown
    ) => value is T
): T | undefined {
    for (const candidate of candidates) {
        if (isValid(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

/**
 * Resolves the authoritative `FieldId` for a client match session in strict
 * precedence order:
 * 1. `cachedJoinFieldId` (from `matchJoined` matching the active matchId)
 * 2. `explicitFieldId` (from `room:matchStarting` or caller)
 * 3. `roomFieldId` (from current `RoomStatePayload.settings`)
 * 4. `DEFAULT_FIELD_ID`
 *
 * Missing, stale, or unsupported values at any tier are skipped so lower-
 * priority valid candidates are still evaluated before falling back.
 */
export function resolveClientFieldId(
    input: ResolveClientFieldIdInput
): FieldId;
export function resolveClientFieldId<T extends string>(
    input: ResolveClientFieldIdInput,
    options: ResolveClientFieldIdOptions<T>
): T;
export function resolveClientFieldId<T extends string = FieldId>(
    input: ResolveClientFieldIdInput,
    options?: ResolveClientFieldIdOptions<T>
): T {
    const isValid = (options?.isValid ?? isValidFieldId) as (
        value: unknown
    ) => value is T;
    const defaultFieldId = (options?.defaultFieldId ?? DEFAULT_FIELD_ID) as T;

    return (
        pickFirstValidFieldId(
            [
                input.cachedJoinFieldId,
                input.explicitFieldId,
                input.roomFieldId,
            ],
            isValid
        ) ?? defaultFieldId
    );
}

export interface ClientFieldContext {
    readonly fieldId: FieldId;
    readonly field: PlayField;
    readonly fieldVisual: FieldVisualDefinition;
    readonly localPlayerPredictor: LocalPlayerPredictor;
    readonly localBallShadow: LocalBallShadow;
    readonly snapshotInterpolator: SnapshotInterpolator;
    readonly events: StadiumEventBus;
}

/**
 * Constructs all field-dependent client networking and event subsystems in
 * strict dependency order:
 * 1. `field`
 * 2. `fieldVisual`
 * 3. `localPlayerPredictor`
 * 4. `localBallShadow`
 * 5. `snapshotInterpolator`
 * 6. `events`
 *
 * Guarantees every subsystem shares the exact same `PlayField` and
 * `FieldVisualDefinition` instances and nothing initializes with a default
 * field before the authoritative `FieldId` is resolved.
 */
export function createClientFieldContext(
    rawFieldId?: unknown
): ClientFieldContext {
    const fieldId = normalizeFieldId(rawFieldId);
    const field = createField(fieldId);
    const fieldVisual = createFieldVisualDefinition(field);
    const localPlayerPredictor = new LocalPlayerPredictor({ field });
    const localBallShadow = new LocalBallShadow({ field });
    const snapshotInterpolator = new SnapshotInterpolator({ field });
    const events = new StadiumEventBus(fieldVisual);

    return {
        fieldId,
        field,
        fieldVisual,
        localPlayerPredictor,
        localBallShadow,
        snapshotInterpolator,
        events,
    };
}
