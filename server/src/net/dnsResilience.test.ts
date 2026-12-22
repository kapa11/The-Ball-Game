import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import {
    createResilientDnsResolver,
    isTransientNetworkOrDnsError,
    normalizeDatabaseUrl,
    withTransientDbRetry,
} from "./dnsResilience.ts";
import { createMatchesRequestHandler } from "../api/matches.ts";

function makeEnofoundError(hostname = "db.example.neon.tech"): Error {
    return Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: "ENOTFOUND",
        syscall: "getaddrinfo",
        errno: -3008,
        hostname,
    });
}

describe("Portable DNS & Database Resilience", () => {
    it("normalizes legacy sslmode aliases to verify-full without weakening TLS", () => {
        const requireUrl =
            "postgresql://user:pass@ep-test-pooler.aws.neon.tech/tbg_db?sslmode=require&channel_binding=require";
        const normalized = normalizeDatabaseUrl(requireUrl);
        assert.match(normalized, /sslmode=verify-full/);
        assert.match(normalized, /channel_binding=require/);

        const verifyFullUrl =
            "postgresql://user:pass@ep-test-pooler.aws.neon.tech/tbg_db?sslmode=verify-full";
        assert.equal(normalizeDatabaseUrl(verifyFullUrl), verifyFullUrl);

        const preferUrl =
            "postgresql://user:pass@ep-test-pooler.aws.neon.tech/tbg_db?sslmode=prefer";
        assert.match(normalizeDatabaseUrl(preferUrl), /sslmode=verify-full/);
    });

    it("detects transient DNS/network errors directly and wrapped inside Drizzle error.cause", () => {
        const directDns = makeEnofoundError();
        assert.equal(isTransientNetworkOrDnsError(directDns), true);

        const drizzleWrapped = new Error("Failed query: select ...", {
            cause: directDns,
        });
        assert.equal(isTransientNetworkOrDnsError(drizzleWrapped), true);

        const uniqueViolation = Object.assign(new Error("duplicate key"), {
            code: "23505",
        });
        assert.equal(isTransientNetworkOrDnsError(uniqueViolation), false);
    });

    it("falls back to resolve4 when OS getaddrinfo fails with ENOTFOUND, caches briefly, and supports invalidation", async () => {
        let nowMs = 1_000_000;
        let lookupV4Calls = 0;
        let resolveV4Calls = 0;

        const resolver = createResilientDnsResolver({
            ttlMs: 30_000,
            retryDelayMs: 5,
            now: () => nowMs,
            lookupV4: async () => {
                lookupV4Calls++;
                throw makeEnofoundError();
            },
            resolveV4: async () => {
                resolveV4Calls++;
                return ["203.0.113.10"];
            },
        });

        const first = await resolver.resolveHost("ep-test.neon.tech");
        assert.deepEqual(first, { address: "203.0.113.10", family: 4 });
        assert.equal(lookupV4Calls, 1);
        assert.equal(resolveV4Calls, 1);

        // Cached within TTL
        const second = await resolver.resolveHost("ep-test.neon.tech");
        assert.deepEqual(second, { address: "203.0.113.10", family: 4 });
        assert.equal(lookupV4Calls, 1);
        assert.equal(resolveV4Calls, 1);

        // Invalidation evicts cached entry immediately (e.g., on socket error)
        resolver.invalidate("ep-test.neon.tech");
        const third = await resolver.resolveHost("ep-test.neon.tech");
        assert.deepEqual(third, { address: "203.0.113.10", family: 4 });
        assert.equal(resolveV4Calls, 2);

        // Expiry evicts cached entry after TTL
        nowMs += 31_000;
        await resolver.resolveHost("ep-test.neon.tech");
        assert.equal(resolveV4Calls, 3);
    });

    it("falls back to default lookupAny when IPv4 fails (IPv6-only Linux/OCI portability)", async () => {
        const resolver = createResilientDnsResolver({
            retryDelayMs: 1,
            lookupV4: async () => {
                throw makeEnofoundError();
            },
            resolveV4: async () => {
                throw makeEnofoundError();
            },
            lookupAny: async () => ({
                address: "2001:db8::1",
                family: 6,
            }),
        });

        const result = await resolver.resolveHost("ipv6-only.example.com");
        assert.deepEqual(result, { address: "2001:db8::1", family: 6 });
    });

    it("retries transient DB read failures with bounded attempts and succeeds on recovery", async () => {
        let attempts = 0;
        const result = await withTransientDbRetry(
            async () => {
                attempts++;
                if (attempts < 3) {
                    throw new Error("Failed query", {
                        cause: makeEnofoundError(),
                    });
                }
                return { ok: true };
            },
            { maxRetries: 2, baseDelayMs: 5 }
        );

        assert.deepEqual(result, { ok: true });
        assert.equal(attempts, 3);
    });

    it("returns HTTP 503 from Matches API when database remains unreachable due to DNS failure", async () => {
        const handler = createMatchesRequestHandler({
            store: {
                findPlayerByUserId: async () => {
                    throw new Error("Failed query", {
                        cause: makeEnofoundError(),
                    });
                },
                getPlayerMatchHistory: async () => ({
                    matches: [],
                    pagination: { limit: 20, offset: 0, total: 0, hasMore: false },
                }),
                getMatchDetail: async () => null,
            },
            validateToken: async () => ({
                id: "user-1",
                email: "tester@example.com",
                name: "Tester",
            }),
        });

        let statusCode = 0;
        let body = "";
        const req = {
            method: "GET",
            url: "/api/matches",
            headers: { authorization: "Bearer valid.token" },
        } as unknown as IncomingMessage;
        const res = {
            setHeader: () => res,
            writeHead: (code: number) => {
                statusCode = code;
                return res;
            },
            end: (chunk?: string) => {
                body = chunk ?? "";
                return res;
            },
        } as unknown as ServerResponse;

        await handler(req, res);
        assert.equal(statusCode, 503);
        assert.match(body, /Database temporarily unavailable/i);
    });
});
