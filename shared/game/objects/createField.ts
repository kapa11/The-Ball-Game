import { EllipticalField } from "./EllipticalField.ts";
import { RegularField } from "./Field.ts";
import {
    SUPPORTED_FIELD_IDS,
    type FieldId,
    type PlayField,
} from "./PlayField.ts";

export const DEFAULT_FIELD_ID: FieldId = "regular";

/**
 * Recursively freezes an object graph (including nested vectors, bounds,
 * goals, `boundary`, `boundary.shapes`, and individual boundary segments) so
 * shared singleton field instances cannot be mutated at runtime.
 */
function deepFreeze<T>(root: T, seen = new WeakSet<object>()): T {
    if (
        root === null ||
        (typeof root !== "object" && typeof root !== "function")
    ) {
        return root;
    }
    const obj = root as unknown as object;
    if (seen.has(obj)) {
        return root;
    }
    seen.add(obj);

    for (const key of Reflect.ownKeys(obj)) {
        const value = (obj as Record<PropertyKey, unknown>)[key];
        if (
            value !== null &&
            (typeof value === "object" || typeof value === "function")
        ) {
            deepFreeze(value, seen);
        }
    }

    return Object.freeze(root);
}

/**
 * Deeply frozen shared default field instance used as a zero-allocation
 * fallback by pure helper functions when callers omit an explicit `PlayField`.
 */
export const DEFAULT_PLAY_FIELD: PlayField = deepFreeze(new RegularField());

/** Type guard checking whether an arbitrary value is a supported `FieldId`. */
export function isValidFieldId(value: unknown): value is FieldId {
    return (
        typeof value === "string" &&
        (SUPPORTED_FIELD_IDS as readonly string[]).includes(value)
    );
}

/** Normalises any missing or unrecognised field ID safely to `DEFAULT_FIELD_ID`. */
export function normalizeFieldId(value: unknown): FieldId {
    return isValidFieldId(value) ? value : DEFAULT_FIELD_ID;
}

/**
 * Constructs a `PlayField` instance for the requested field identifier.
 * Missing or unsupported identifiers fall back cleanly to `"regular"`.
 */
export function createField(fieldId?: unknown): PlayField {
    const resolved = normalizeFieldId(fieldId);
    switch (resolved) {
        case "regular":
            return new RegularField();
        case "elliptical":
            return new EllipticalField();
    }
}
