export class PayloadTooLargeError extends Error {
    constructor() {
        super("Request body too large");
        this.name = "PayloadTooLargeError";
    }
}

export class InvalidJsonError extends Error {
    constructor() {
        super("Invalid JSON in request body");
        this.name = "InvalidJsonError";
    }
}

export function extractPgErrorCode(error: unknown): string | null {
    if (typeof error !== "object" || error === null) {
        return null;
    }

    if (
        "code" in error &&
        typeof (error as { code: unknown }).code === "string"
    ) {
        return (error as { code: string }).code;
    }

    if ("cause" in error) {
        const cause = (error as { cause: unknown }).cause;
        if (
            typeof cause === "object" &&
            cause !== null &&
            "code" in cause &&
            typeof (cause as { code: unknown }).code === "string"
        ) {
            return (cause as { code: string }).code;
        }
    }

    return null;
}
