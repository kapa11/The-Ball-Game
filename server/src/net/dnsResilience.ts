import dns from "node:dns";
import net from "node:net";

const TRANSIENT_NETWORK_CODES = new Set([
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "ECONNRESET",
    "ECONNREFUSED",
    "EPIPE",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    // PostgreSQL transient admin shutdown / Neon serverless connection drop
    "57P01",
    "57P02",
    "57P03",
    "08000",
    "08003",
    "08006",
]);

export function isTransientNetworkOrDnsError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }

    const code = (error as Error & { code?: string }).code;
    if (typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code)) {
        return true;
    }

    if (error.name === "TypeError" && /fetch failed/i.test(error.message)) {
        return true;
    }

    if (error.cause && error.cause !== error) {
        return isTransientNetworkOrDnsError(error.cause);
    }

    return false;
}

/**
 * Normalizes a PostgreSQL connection string so legacy SSL mode aliases
 * (`prefer`, `require`, `verify-ca`) explicitly use `verify-full`.
 *
 * Preserves full TLS certificate + hostname verification (identical to pg v8
 * behavior) while eliminating the pg-connection-string v3 deprecation warning.
 */
export function normalizeDatabaseUrl(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl);
        const sslmode = parsed.searchParams.get("sslmode");
        if (
            sslmode === "prefer" ||
            sslmode === "require" ||
            sslmode === "verify-ca"
        ) {
            parsed.searchParams.set("sslmode", "verify-full");
            return parsed.toString();
        }
        return rawUrl;
    } catch {
        return rawUrl;
    }
}

interface DnsCacheEntry {
    address: string;
    family: 4 | 6;
    expiresAt: number;
}

export interface ResilientDnsOptions {
    ttlMs?: number;
    lookupV4?: (hostname: string) => Promise<{ address: string; family: 4 | 6 }>;
    resolveV4?: (hostname: string) => Promise<string[]>;
    lookupAny?: (hostname: string) => Promise<{ address: string; family: 4 | 6 }>;
    retryDelayMs?: number;
    now?: () => number;
}

export interface ResilientDnsResolver {
    lookup: (
        hostname: string,
        options: dns.LookupOptions,
        callback: (
            err: NodeJS.ErrnoException | null,
            address: string | dns.LookupAddress[],
            family?: number
        ) => void
    ) => void;
    resolveHost: (
        hostname: string
    ) => Promise<{ address: string; family: 4 | 6 }>;
    invalidate: (hostname: string) => void;
    clearCache: () => void;
}

const DEFAULT_DNS_CACHE_TTL_MS = 45_000;
const DEFAULT_DNS_RETRY_DELAY_MS = 100;

export function createResilientDnsResolver(
    options: ResilientDnsOptions = {}
): ResilientDnsResolver {
    const ttlMs = options.ttlMs ?? DEFAULT_DNS_CACHE_TTL_MS;
    const retryDelayMs = options.retryDelayMs ?? DEFAULT_DNS_RETRY_DELAY_MS;
    const now = options.now ?? Date.now;

    const lookupV4 =
        options.lookupV4 ??
        (async (hostname: string) => {
            const res = await dns.promises.lookup(hostname, { family: 4 });
            return {
                address: res.address,
                family: (res.family === 6 ? 6 : 4) as 4 | 6,
            };
        });

    const resolveV4 =
        options.resolveV4 ??
        ((hostname: string) => dns.promises.resolve4(hostname));

    const lookupAny =
        options.lookupAny ??
        (async (hostname: string) => {
            const res = await dns.promises.lookup(hostname);
            return {
                address: res.address,
                family: (res.family === 6 ? 6 : 4) as 4 | 6,
            };
        });

    const cache = new Map<string, DnsCacheEntry>();
    const inFlight = new Map<
        string,
        Promise<{ address: string; family: 4 | 6 }>
    >();

    async function performLookup(
        hostname: string
    ): Promise<{ address: string; family: 4 | 6 }> {
        // IP literals need no DNS lookup.
        const ipVersion = net.isIP(hostname);
        if (ipVersion === 4 || ipVersion === 6) {
            return { address: hostname, family: ipVersion };
        }

        // 1. Try standard IPv4 OS lookup.
        try {
            return await lookupV4(hostname);
        } catch (v4Err) {
            // 2. Fall back to direct c-ares A-record query (bypasses negative-cached OS getaddrinfo).
            try {
                const addrs = await resolveV4(hostname);
                if (addrs.length > 0) {
                    return { address: addrs[0], family: 4 };
                }
            } catch {
                // Retry once after a brief delay for transient local router DNS drops.
                if (retryDelayMs > 0) {
                    await new Promise((r) => setTimeout(r, retryDelayMs));
                }
                try {
                    const retryAddrs = await resolveV4(hostname);
                    if (retryAddrs.length > 0) {
                        return { address: retryAddrs[0], family: 4 };
                    }
                } catch {
                    // 3. Final fallback to default OS lookup (supports IPv6-only environments like OCI/Linux).
                    try {
                        return await lookupAny(hostname);
                    } catch {
                        throw v4Err;
                    }
                }
            }
            throw v4Err;
        }
    }

    async function resolveHost(
        hostname: string
    ): Promise<{ address: string; family: 4 | 6 }> {
        const key = hostname.toLowerCase();
        const cached = cache.get(key);
        if (cached && cached.expiresAt > now()) {
            return { address: cached.address, family: cached.family };
        }

        const existing = inFlight.get(key);
        if (existing) {
            return existing;
        }

        const promise = performLookup(hostname)
            .then((result) => {
                cache.set(key, {
                    address: result.address,
                    family: result.family,
                    expiresAt: now() + ttlMs,
                });
                return result;
            })
            .finally(() => {
                inFlight.delete(key);
            });

        inFlight.set(key, promise);
        return promise;
    }

    function lookup(
        hostname: string,
        opts: dns.LookupOptions,
        callback: (
            err: NodeJS.ErrnoException | null,
            address: string | dns.LookupAddress[],
            family?: number
        ) => void
    ): void {
        resolveHost(hostname).then(
            (result) => {
                if (opts && opts.all) {
                    callback(null, [
                        { address: result.address, family: result.family },
                    ]);
                } else {
                    callback(null, result.address, result.family);
                }
            },
            (err) => {
                callback(err as NodeJS.ErrnoException, "");
            }
        );
    }

    return {
        lookup,
        resolveHost,
        invalidate: (hostname: string) => {
            cache.delete(hostname.toLowerCase());
        },
        clearCache: () => {
            cache.clear();
        },
    };
}

export const sharedDnsResolver = createResilientDnsResolver();

/**
 * Creates a standard Node net.Socket whose connect() uses our portable
 * resilient DNS resolver and invalidates the short-TTL cache entry on socket error.
 */
export function createResilientSocket(
    resolver: ResilientDnsResolver = sharedDnsResolver
): net.Socket {
    const socket = new net.Socket();
    const originalConnect = socket.connect.bind(socket);
    let lastHost: string | null = null;

    socket.on("error", () => {
        if (lastHost) {
            resolver.invalidate(lastHost);
        }
    });

    (socket as unknown as { connect: (...args: unknown[]) => net.Socket }).connect =
        (...args: unknown[]): net.Socket => {
            if (
                typeof args[0] === "number" &&
                typeof args[1] === "string"
            ) {
                const port = args[0];
                const host = args[1];
                lastHost = host;
                return originalConnect({
                    port,
                    host,
                    lookup: resolver.lookup as net.LookupFunction,
                    autoSelectFamily: false,
                });
            }

            if (typeof args[0] === "object" && args[0] !== null) {
                const opts = args[0] as net.TcpSocketConnectOpts;
                if (typeof opts.host === "string") {
                    lastHost = opts.host;
                }
                return originalConnect({
                    ...opts,
                    lookup: resolver.lookup as net.LookupFunction,
                    autoSelectFamily: false,
                });
            }

            return (originalConnect as (...a: unknown[]) => net.Socket)(...args);
        };

    return socket;
}

export interface TransientDbRetryOptions {
    maxRetries?: number;
    baseDelayMs?: number;
    operationName?: string;
}

/**
 * Bounded retry helper for idempotent database reads encountering transient
 * DNS/network failures (ENOTFOUND, EAI_AGAIN, ECONNRESET, scale-to-zero drop).
 */
export async function withTransientDbRetry<T>(
    operation: () => Promise<T>,
    options: TransientDbRetryOptions = {}
): Promise<T> {
    const maxRetries = options.maxRetries ?? 2;
    const baseDelayMs = options.baseDelayMs ?? 150;
    const totalAttempts = Math.max(1, maxRetries + 1);

    let lastError: unknown;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
        try {
            return await operation();
        } catch (error) {
            lastError = error;
            if (
                attempt < totalAttempts &&
                isTransientNetworkOrDnsError(error)
            ) {
                const delayMs = baseDelayMs * 2 ** (attempt - 1);
                await new Promise((r) => setTimeout(r, delayMs));
                continue;
            }
            throw error;
        }
    }

    throw lastError;
}
