import "dotenv/config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { db } from "../db/client.ts";
import { isTransientNetworkOrDnsError } from "../net/dnsResilience.ts";
import { handleCors, logSafeApiError, sendJson } from "../api/http.ts";
import {
    AuthConfigurationError,
    createBetterAuthInstance,
    createSessionValidator,
    resolveBetterAuthConfig,
    type AuthenticatedUser,
    type BetterAuthInstance,
    type SessionCredentialsInput,
} from "./authCore.ts";

export * from "./authCore.ts";

let defaultAuthInstance: BetterAuthInstance | null = null;
let defaultNodeHandler:
    | ((req: IncomingMessage, res: ServerResponse) => Promise<void>)
    | null = null;
let defaultValidator: ReturnType<typeof createSessionValidator> | null = null;

export function getAuth(): BetterAuthInstance {
    if (!defaultAuthInstance) {
        defaultAuthInstance = createBetterAuthInstance(db);
    }
    return defaultAuthInstance;
}

export function assertAuthConfiguration(): void {
    resolveBetterAuthConfig();
}

export async function handleAuthRequest(
    req: IncomingMessage,
    res: ServerResponse
): Promise<void> {
    if (handleCors(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) {
        return;
    }

    try {
        // When running directly without a reverse proxy (e.g. local dev with NODE_ENV unset),
        // populate x-real-ip from the TCP socket so Better Auth rate-limiting never collapses
        // unrelated clients into its global "no-trusted-ip" bucket.
        if (
            !req.headers["x-forwarded-for"] &&
            !req.headers["x-real-ip"] &&
            req.socket?.remoteAddress
        ) {
            req.headers["x-real-ip"] = req.socket.remoteAddress;
        }

        if (!defaultNodeHandler) {
            defaultNodeHandler = toNodeHandler(getAuth());
        }
        await defaultNodeHandler(req, res);
    } catch (error) {
        if (error instanceof AuthConfigurationError) {
            logSafeApiError("Auth configuration error:", error);
            if (!res.headersSent) {
                sendJson(res, 500, {
                    error: "Authentication service is misconfigured",
                });
            }
            return;
        }

        if (isTransientNetworkOrDnsError(error)) {
            logSafeApiError("Auth database unavailable:", error);
            if (!res.headersSent) {
                sendJson(res, 503, {
                    error: "Authentication service temporarily unavailable. Please try again.",
                });
            }
            return;
        }

        logSafeApiError("Better Auth handler error:", error);
        if (!res.headersSent) {
            sendJson(res, 500, { error: "Internal server error" });
        }
    }
}

export async function validateSession(
    credentials: string | SessionCredentialsInput,
    origin?: string
): Promise<AuthenticatedUser | null> {
    if (
        typeof credentials === "string" &&
        credentials.trim().length === 0
    ) {
        return null;
    }

    if (!defaultValidator) {
        const authInstance = getAuth();
        defaultValidator = createSessionValidator(({ headers }) =>
            authInstance.api.getSession({ headers })
        );
    }

    return defaultValidator(credentials, origin);
}

export async function validateRequestSession(
    req: IncomingMessage
): Promise<AuthenticatedUser | null> {
    const headers = fromNodeHeaders(req.headers);
    const hasAuth = headers.has("authorization") || headers.has("cookie");
    if (!hasAuth) {
        return null;
    }

    const authInstance = getAuth();
    const validator = createSessionValidator(() =>
        authInstance.api.getSession({ headers })
    );
    return validator({
        token: headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null,
        cookieHeader: headers.get("cookie"),
    });
}
