import "dotenv/config";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
    createRemoteJWKSet,
    customFetch,
    errors,
    jwtVerify,
    type FetchImplementation,
    type RemoteJWKSet,
} from "jose";
import { sharedDnsResolver } from "../net/dnsResilience.ts";

// Increase Node's Happy Eyeballs attempt timeout (default 250ms is too low
// for cold TLS handshakes to remote Neon Auth / PostgreSQL endpoints on Windows).
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === "function") {
    net.setDefaultAutoSelectFamily(true);
    net.setDefaultAutoSelectFamilyAttemptTimeout(2000);
}

export interface AuthenticatedUser {
    id: string;
    email: string;
    name: string;
}

export type AuthUnavailableReason =
    | "NETWORK_ERROR"
    | "TIMEOUT"
    | "UPSTREAM_ERROR";

export class AuthConfigurationError extends Error {
    public readonly code = "AUTH_CONFIGURATION_ERROR";

    constructor(message: string) {
        super(message);
        this.name = "AuthConfigurationError";
    }
}

export class AuthServiceUnavailableError extends Error {
    public readonly code = "AUTH_SERVICE_UNAVAILABLE";
    public readonly reason: AuthUnavailableReason;

    constructor(
        message: string,
        reason: AuthUnavailableReason,
        options?: { cause?: unknown }
    ) {
        super(message, options);
        this.name = "AuthServiceUnavailableError";
        this.reason = reason;
    }
}

export interface NeonAuthLogger {
    warn: (message: string, details?: Record<string, unknown>) => void;
    error: (message: string, details?: Record<string, unknown>) => void;
}

export interface NeonAuthValidatorOptions {
    authUrl: string | undefined;
    fetchFn?: FetchImplementation;
    timeoutDuration?: number;
    cooldownDuration?: number;
    cacheMaxAge?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
    logger?: NeonAuthLogger;
}

export interface NeonAuthValidator {
    readonly jwksUrl: URL;
    readonly authOrigin: string;
    readonly jwks: RemoteJWKSet;
    validateSession: (
        sessionToken: string,
        origin?: string
    ) => Promise<AuthenticatedUser | null>;
    warmUp: () => Promise<boolean>;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_CACHE_MAX_AGE_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 150;

const defaultLogger: NeonAuthLogger = {
    warn: (message, details) => {
        if (details) {
            console.warn(message, details);
        } else {
            console.warn(message);
        }
    },
    error: (message, details) => {
        if (details) {
            console.error(message, details);
        } else {
            console.error(message);
        }
    },
};

function extractSafeErrorDetails(error: unknown): Record<string, unknown> {
    const err = error as Error & {
        code?: string;
        errno?: number;
        syscall?: string;
        hostname?: string;
        cause?: Error & {
            code?: string;
            errno?: number;
            syscall?: string;
            hostname?: string;
        };
    };

    const cause = err?.cause;
    return {
        name: err?.name ?? "UnknownError",
        code: err?.code ?? cause?.code ?? null,
        syscall: err?.syscall ?? cause?.syscall ?? null,
        errno: err?.errno ?? cause?.errno ?? null,
        hostname: err?.hostname ?? cause?.hostname ?? null,
        message: err instanceof Error ? err.message : String(error),
    };
}

function isAbortOrTimeoutError(error: unknown): boolean {
    if (error instanceof errors.JWKSTimeout) {
        return true;
    }
    if (error instanceof Error) {
        const code = (error as Error & { code?: string }).code;
        if (
            error.name === "AbortError" ||
            error.name === "TimeoutError" ||
            code === "ABORT_ERR" ||
            code === "UND_ERR_CONNECT_TIMEOUT" ||
            code === "UND_ERR_HEADERS_TIMEOUT" ||
            code === "UND_ERR_BODY_TIMEOUT" ||
            code === "ETIMEDOUT"
        ) {
            return true;
        }
        if (error.cause && error.cause !== error) {
            return isAbortOrTimeoutError(error.cause);
        }
    }
    return false;
}

function isTransientNetworkError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }

    const code = (error as Error & { code?: string }).code;
    if (
        code === "ENOTFOUND" ||
        code === "EAI_AGAIN" ||
        code === "ECONNRESET" ||
        code === "ECONNREFUSED" ||
        code === "EPIPE" ||
        code === "ETIMEDOUT" ||
        code === "ENETUNREACH" ||
        code === "EHOSTUNREACH" ||
        code === "UND_ERR_CONNECT_TIMEOUT" ||
        code === "UND_ERR_SOCKET" ||
        code === "UND_ERR_HEADERS_TIMEOUT"
    ) {
        return true;
    }

    if (error.name === "TypeError" && /fetch failed/i.test(error.message)) {
        return true;
    }

    if (error.cause && error.cause !== error) {
        return isTransientNetworkError(error.cause);
    }

    return false;
}

function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
        return Promise.reject(
            signal.reason instanceof Error
                ? signal.reason
                : new DOMException("The operation was aborted.", "AbortError")
        );
    }

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);

        const onAbort = () => {
            clearTimeout(timer);
            reject(
                signal.reason instanceof Error
                    ? signal.reason
                    : new DOMException(
                          "The operation was aborted.",
                          "AbortError"
                      )
            );
        };

        signal.addEventListener("abort", onAbort, { once: true });
    });
}

function isDnsLookupError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }
    const code = (error as Error & { code?: string }).code;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
        return true;
    }
    if (error.cause && error.cause !== error) {
        return isDnsLookupError(error.cause);
    }
    return false;
}

/**
 * IPv4-only fallback request using Node's native http/https modules.
 *
 * Node's built-in fetch (undici with autoSelectFamily) issues dual-stack
 * `getaddrinfo(..., { all: true })` (A + AAAA). Some local routers/DNS servers
 * on Windows intermittently return ENOTFOUND for dual-stack queries even when
 * IPv4 A records resolve immediately. Falling back to `{ family: 4 }` resolves
 * this cleanly without weakening TLS verification or bypassing jose's cache.
 */
function ipv4HttpGet(
    url: string,
    options: Parameters<FetchImplementation>[1]
): Promise<Response> {
    return new Promise((resolve, reject) => {
        if (options.signal.aborted) {
            reject(
                options.signal.reason instanceof Error
                    ? options.signal.reason
                    : new DOMException("The operation was aborted.", "AbortError")
            );
            return;
        }

        const parsed = new URL(url);
        const transport = parsed.protocol === "http:" ? http : https;
        const headers: Record<string, string> = {};
        options.headers.forEach((value, key) => {
            headers[key] = value;
        });

        const req = transport.request(
            parsed,
            {
                method: options.method,
                headers,
                lookup: sharedDnsResolver.lookup as net.LookupFunction,
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer | string) => {
                    chunks.push(
                        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                    );
                });
                res.on("end", () => {
                    options.signal.removeEventListener("abort", onAbort);
                    const responseHeaders = new Headers();
                    for (const [key, value] of Object.entries(res.headers)) {
                        if (Array.isArray(value)) {
                            for (const item of value) {
                                responseHeaders.append(key, item);
                            }
                        } else if (typeof value === "string") {
                            responseHeaders.set(key, value);
                        }
                    }

                    resolve(
                        new Response(Buffer.concat(chunks), {
                            status: res.statusCode ?? 500,
                            statusText: res.statusMessage ?? "",
                            headers: responseHeaders,
                        })
                    );
                });
                res.on("error", (err) => {
                    options.signal.removeEventListener("abort", onAbort);
                    reject(err);
                });
            }
        );

        const onAbort = () => {
            req.destroy(
                options.signal.reason instanceof Error
                    ? options.signal.reason
                    : new DOMException("The operation was aborted.", "AbortError")
            );
        };

        options.signal.addEventListener("abort", onAbort, { once: true });

        req.on("error", (err) => {
            sharedDnsResolver.invalidate(parsed.hostname);
            options.signal.removeEventListener("abort", onAbort);
            reject(err);
        });

        req.end();
    });
}

const defaultFetchWithIpv4Fallback: FetchImplementation = async (
    url,
    options
) => {
    try {
        return await globalThis.fetch(url, options);
    } catch (error) {
        if (!options.signal.aborted && isDnsLookupError(error)) {
            return ipv4HttpGet(url, options);
        }
        throw error;
    }
};

function createResilientFetch(
    baseFetch: FetchImplementation,
    maxRetries: number,
    retryBaseDelayMs: number,
    logger: NeonAuthLogger
): FetchImplementation {
    return async (url, options) => {
        const totalAttempts = Math.max(1, maxRetries + 1);

        for (let attempt = 1; attempt <= totalAttempts; attempt++) {
            try {
                const response = await baseFetch(url, options);

                // Retry transient upstream 5xx responses if attempts remain.
                if (response.status >= 500 && attempt < totalAttempts) {
                    logger.warn(
                        `[NeonAuth] Transient JWKS HTTP ${response.status} (attempt ${attempt}/${totalAttempts}), retrying`
                    );
                    await delayWithSignal(
                        retryBaseDelayMs * 2 ** (attempt - 1),
                        options.signal
                    );
                    continue;
                }

                return response;
            } catch (error) {
                if (options.signal.aborted) {
                    throw error;
                }

                if (attempt < totalAttempts && isTransientNetworkError(error)) {
                    logger.warn(
                        `[NeonAuth] Transient JWKS network failure (attempt ${attempt}/${totalAttempts}), retrying`,
                        extractSafeErrorDetails(error)
                    );
                    await delayWithSignal(
                        retryBaseDelayMs * 2 ** (attempt - 1),
                        options.signal
                    );
                    continue;
                }

                throw error;
            }
        }

        // Unreachable, but satisfies TypeScript return analysis.
        throw new Error("JWKS fetch failed after retries");
    };
}

function isTokenRejectionError(error: unknown): error is errors.JOSEError {
    return (
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
    );
}

export function createNeonAuthValidator(
    options: NeonAuthValidatorOptions
): NeonAuthValidator {
    const rawAuthUrl = options.authUrl?.trim();
    if (!rawAuthUrl) {
        throw new AuthConfigurationError(
            "NEON_AUTH_URL is not defined. Configure NEON_AUTH_URL in server/.env."
        );
    }

    let parsedAuthUrl: URL;
    try {
        parsedAuthUrl = new URL(rawAuthUrl);
    } catch {
        throw new AuthConfigurationError(
            "NEON_AUTH_URL is not a valid URL. Configure a valid https:// Neon Auth URL in server/.env."
        );
    }

    if (
        parsedAuthUrl.protocol !== "https:" &&
        parsedAuthUrl.protocol !== "http:"
    ) {
        throw new AuthConfigurationError(
            "NEON_AUTH_URL must use http:// or https:// protocol."
        );
    }

    const normalizedAuthUrl = rawAuthUrl.replace(/\/+$/, "");
    const authOrigin = parsedAuthUrl.origin;
    const jwksUrl = new URL(`${normalizedAuthUrl}/.well-known/jwks.json`);

    const logger = options.logger ?? defaultLogger;
    const baseFetch: FetchImplementation =
        options.fetchFn ?? defaultFetchWithIpv4Fallback;
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    const retryBaseDelayMs =
        options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;

    const resilientFetch = createResilientFetch(
        baseFetch,
        maxRetries,
        retryBaseDelayMs,
        logger
    );

    const jwks = createRemoteJWKSet(jwksUrl, {
        timeoutDuration: options.timeoutDuration ?? DEFAULT_TIMEOUT_MS,
        cooldownDuration: options.cooldownDuration ?? DEFAULT_COOLDOWN_MS,
        cacheMaxAge: options.cacheMaxAge ?? DEFAULT_CACHE_MAX_AGE_MS,
        [customFetch]: resilientFetch,
    });

    async function validateSession(
        sessionToken: string,
        _origin?: string
    ): Promise<AuthenticatedUser | null> {
        if (!sessionToken || sessionToken.trim().length === 0) {
            return null;
        }

        try {
            const { payload } = await jwtVerify(sessionToken, jwks, {
                issuer: authOrigin,
                audience: authOrigin,
            });

            const id =
                typeof payload.sub === "string" && payload.sub.length > 0
                    ? payload.sub
                    : typeof payload.id === "string" && payload.id.length > 0
                      ? payload.id
                      : null;
            const email =
                typeof payload.email === "string" ? payload.email : null;
            const name =
                typeof payload.name === "string" ? payload.name : "";

            if (!id || !email) {
                logger.warn(
                    "[NeonAuth] Session rejected: token missing required identity claims"
                );
                return null;
            }

            return {
                id,
                email,
                name,
            };
        } catch (error) {
            if (error instanceof errors.JWTExpired) {
                logger.warn("[NeonAuth] Session rejected: token expired");
                return null;
            }

            if (isTokenRejectionError(error)) {
                logger.warn("[NeonAuth] Session rejected: invalid token", {
                    code: error.code,
                });
                return null;
            }

            if (isAbortOrTimeoutError(error)) {
                logger.error(
                    "[NeonAuth] JWKS request timed out",
                    extractSafeErrorDetails(error)
                );
                throw new AuthServiceUnavailableError(
                    "Neon Auth JWKS request timed out",
                    "TIMEOUT",
                    { cause: error }
                );
            }

            if (error instanceof errors.JWKSInvalid) {
                logger.error(
                    "[NeonAuth] JWKS endpoint returned an invalid response",
                    extractSafeErrorDetails(error)
                );
                throw new AuthServiceUnavailableError(
                    "Neon Auth JWKS endpoint returned an invalid response",
                    "UPSTREAM_ERROR",
                    { cause: error }
                );
            }

            logger.error(
                "[NeonAuth] JWKS network failure",
                extractSafeErrorDetails(error)
            );
            throw new AuthServiceUnavailableError(
                `Neon Auth session validation failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
                "NETWORK_ERROR",
                { cause: error }
            );
        }
    }

    async function warmUp(): Promise<boolean> {
        try {
            await jwks.reload();
            return true;
        } catch (error) {
            logger.warn(
                "[NeonAuth] Startup JWKS warmup failed (will retry on demand)",
                extractSafeErrorDetails(error)
            );
            return false;
        }
    }

    return {
        jwksUrl,
        authOrigin,
        jwks,
        validateSession,
        warmUp,
    };
}

let defaultValidator: NeonAuthValidator | null = null;

function getDefaultValidator(): NeonAuthValidator {
    if (!defaultValidator) {
        defaultValidator = createNeonAuthValidator({
            authUrl: process.env.NEON_AUTH_URL,
        });
    }
    return defaultValidator;
}

export function assertAuthConfiguration(): void {
    getDefaultValidator();
}

export async function warmUpJwks(): Promise<boolean> {
    return getDefaultValidator().warmUp();
}

export async function validateSession(
    sessionToken: string,
    origin?: string
): Promise<AuthenticatedUser | null> {
    if (!sessionToken || sessionToken.trim().length === 0) {
        return null;
    }

    return getDefaultValidator().validateSession(sessionToken, origin);
}
