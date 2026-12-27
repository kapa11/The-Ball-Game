import type { IncomingMessage, ServerResponse } from "node:http";

export const ALLOWED_ORIGIN =
    process.env.CLIENT_ORIGIN ?? "http://localhost:5173";

/**
 * Safely parses an incoming HTTP request target (`req.url`) against a dummy
 * base origin. Returns `null` for malformed targets (e.g. `//`, invalid
 * authority/host syntax) instead of throwing `TypeError [ERR_INVALID_URL]`.
 */
export function parseRequestUrl(rawUrl: string | undefined): URL | null {
    try {
        return new URL(rawUrl ?? "/", "http://localhost");
    } catch {
        return null;
    }
}

/**
 * Browsers always send an Origin on WebSocket connections, so only non-browser
 * clients, which carry no player cookies, connect without one.
 */
export function isAllowedSocketOrigin(origin: string | undefined): boolean {
    return !origin || origin === ALLOWED_ORIGIN;
}

export function sendJson(
    res: ServerResponse,
    status: number,
    data: object
): void {
    res.writeHead(status, {
        "Content-Type": "application/json",
    });
    res.end(JSON.stringify(data));
}

/**
 * Applies CORS headers and handles OPTIONS preflight / disallowed origins.
 * Returns true if the request has already been handled (403 or 204).
 */
export function handleCors(
    req: IncomingMessage,
    res: ServerResponse,
    allowedMethods: string
): boolean {
    const origin = req.headers.origin;

    if (origin && origin !== ALLOWED_ORIGIN) {
        sendJson(res, 403, { error: "Origin not allowed" });
        return true;
    }

    if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Access-Control-Expose-Headers", "set-auth-token");
        res.setHeader("Vary", "Origin");
    }

    res.setHeader("Access-Control-Allow-Methods", allowedMethods);
    res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization"
    );

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return true;
    }

    return false;
}

export function getBearerToken(req: IncomingMessage): string | null {
    const authorization = req.headers.authorization;

    if (!authorization?.startsWith("Bearer ")) {
        return null;
    }

    return authorization.slice(7).trim() || null;
}

export function logSafeApiError(label: string, error: unknown): void {
    const err = error as Error & {
        code?: string;
        cause?: Error & {
            code?: string;
            detail?: string;
            syscall?: string;
            errno?: number;
        };
    };

    console.error(label, {
        name: err?.name ?? "UnknownError",
        code: err?.code ?? null,
        message: err instanceof Error ? err.message : String(error),
        cause: err?.cause
            ? {
                  name: err.cause.name,
                  code: err.cause.code ?? null,
                  message: err.cause.message,
                  detail: err.cause.detail ?? null,
                  syscall: err.cause.syscall ?? null,
                  errno: err.cause.errno ?? null,
              }
            : null,
    });
}
