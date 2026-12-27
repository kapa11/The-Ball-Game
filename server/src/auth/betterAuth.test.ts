import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import {
    AuthConfigurationError,
    AuthServiceUnavailableError,
    buildAuthHeaders,
    createBetterAuthInstance,
    createSessionValidator,
    resolveBetterAuthConfig,
    resolveTrustedProxies,
    type SessionLookupFn,
} from "./authCore.ts";
import { createMatchesRequestHandler } from "../api/matches.ts";

const VALID_TEST_SECRET = "a".repeat(48);

describe("Better Auth Configuration", () => {
    it("throws AuthConfigurationError when BETTER_AUTH_SECRET is missing or too short", () => {
        assert.throws(
            () => resolveBetterAuthConfig({}),
            AuthConfigurationError
        );
        assert.throws(
            () => resolveBetterAuthConfig({ BETTER_AUTH_SECRET: "short" }),
            AuthConfigurationError
        );
        assert.throws(
            () =>
                resolveBetterAuthConfig({
                    BETTER_AUTH_SECRET: VALID_TEST_SECRET,
                    BETTER_AUTH_URL: "not-a-url",
                }),
            AuthConfigurationError
        );
        assert.throws(
            () =>
                resolveBetterAuthConfig({
                    BETTER_AUTH_SECRET: VALID_TEST_SECRET,
                    BETTER_AUTH_URL: "ftp://invalid.example.com",
                }),
            AuthConfigurationError
        );
    });

    it("resolves local HTTP development defaults with SameSite=lax and secure=false", () => {
        const config = resolveBetterAuthConfig({
            BETTER_AUTH_SECRET: VALID_TEST_SECRET,
        });

        assert.equal(config.baseUrl, "http://localhost:3000");
        assert.equal(config.clientOrigin, "http://localhost:5173");
        assert.equal(config.isHttps, false);
        assert.equal(config.sameSite, "lax");
    });

    it("resolves cross-origin HTTPS production config with SameSite=none and secure=true", () => {
        const config = resolveBetterAuthConfig({
            BETTER_AUTH_SECRET: VALID_TEST_SECRET,
            BETTER_AUTH_URL: "https://api.roboskope.com/",
            CLIENT_ORIGIN: "https://the-ball-game-client.vercel.app/",
        });

        assert.equal(config.baseUrl, "https://api.roboskope.com");
        assert.equal(config.clientOrigin, "https://the-ball-game-client.vercel.app");
        assert.equal(config.isHttps, true);
        assert.equal(config.sameSite, "none");
    });

    it("creates a Better Auth instance without any NEON_AUTH_URL dependency", () => {
        const mockDb = {} as Parameters<typeof createBetterAuthInstance>[0];
        const auth = createBetterAuthInstance(mockDb, {
            BETTER_AUTH_SECRET: VALID_TEST_SECRET,
            BETTER_AUTH_URL: "https://api.roboskope.com",
            CLIENT_ORIGIN: "https://the-ball-game-client.vercel.app",
        });

        assert.equal(typeof auth.handler, "function");
        assert.equal(typeof auth.api.getSession, "function");
    });
});

describe("Better Auth sign-in limit", () => {
    it("refuses repeated sign-in attempts whatever NODE_ENV says", async () => {
        const auth = createBetterAuthInstance(
            {} as Parameters<typeof createBetterAuthInstance>[0],
            { BETTER_AUTH_SECRET: VALID_TEST_SECRET }
        );
        const statuses: number[] = [];
        for (let i = 0; i < 5; i++) {
            const response = await auth.handler(
                new Request("http://localhost:3000/api/auth/sign-in/email", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        "x-forwarded-for": "203.0.113.7",
                    },
                    // Not a valid address, so an allowed attempt ends before the database.
                    body: JSON.stringify({ email: "nobody", password: "wrong" }),
                })
            );
            statuses.push(response.status);
        }
        assert.deepEqual(statuses.map((s) => s === 429), [false, false, false, true, true]);
    });

    it("resolves client IPs across multi-hop proxy chains independently without collapsing into a shared bucket", async () => {
        assert.deepEqual(resolveTrustedProxies({}), ["127.0.0.1/8", "::1"]);
        assert.deepEqual(
            resolveTrustedProxies({ TRUSTED_PROXIES: "10.0.0.0/8, 172.16.0.1" }),
            ["127.0.0.1/8", "::1", "10.0.0.0/8", "172.16.0.1"]
        );

        const auth = createBetterAuthInstance(
            {} as Parameters<typeof createBetterAuthInstance>[0],
            {
                BETTER_AUTH_SECRET: VALID_TEST_SECRET,
                TRUSTED_PROXIES: "10.0.0.0/8",
            }
        );

        // Exhaust limit for client A behind a proxy chain (spoofed leftmost IP must not bypass limit).
        const clientAStatuses: number[] = [];
        for (let i = 0; i < 4; i++) {
            const response = await auth.handler(
                new Request("http://localhost:3000/api/auth/sign-in/email", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        "x-forwarded-for": `198.51.100.${i + 1}, 203.0.113.11, 10.0.0.5`,
                    },
                    body: JSON.stringify({ email: "nobody", password: "wrong" }),
                })
            );
            clientAStatuses.push(response.status);
        }
        assert.deepEqual(
            clientAStatuses.map((s) => s === 429),
            [false, false, false, true]
        );

        // Client B behind the same proxy chain must NOT be blocked by Client A's limit.
        const clientBResponse = await auth.handler(
            new Request("http://localhost:3000/api/auth/sign-in/email", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-forwarded-for": "203.0.113.12, 10.0.0.5",
                },
                body: JSON.stringify({ email: "nobody", password: "wrong" }),
            })
        );
        assert.notEqual(clientBResponse.status, 429);

        // Direct requests using x-real-ip also resolve independently.
        const directResponse = await auth.handler(
            new Request("http://localhost:3000/api/auth/sign-in/email", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-real-ip": "203.0.113.13",
                },
                body: JSON.stringify({ email: "nobody", password: "wrong" }),
            })
        );
        assert.notEqual(directResponse.status, 429);
    });
});

describe("Better Auth Session Validation & Compatibility", () => {
    it("returns null immediately for missing or empty credentials without calling lookup", async () => {
        let called = false;
        const lookup: SessionLookupFn = async () => {
            called = true;
            return null;
        };
        const validate = createSessionValidator(lookup);

        assert.equal(await validate(""), null);
        assert.equal(await validate("   "), null);
        assert.equal(await validate({ token: null, cookieHeader: null }), null);
        assert.equal(await validate({ token: "  ", cookieHeader: "" }), null);
        assert.equal(called, false);
    });

    it("validates a valid Bearer token session and returns AuthenticatedUser", async () => {
        let seenAuthHeader: string | null = null;
        const nowMs = 1_700_000_000_000;

        const lookup: SessionLookupFn = async ({ headers }) => {
            seenAuthHeader = headers.get("authorization");
            return {
                session: {
                    id: "sess-1",
                    userId: "11111111-1111-4111-8111-111111111111",
                    expiresAt: new Date(nowMs + 3_600_000),
                    token: "valid-session-token",
                },
                user: {
                    id: "11111111-1111-4111-8111-111111111111",
                    email: "player@example.com",
                    name: "Player One",
                },
            };
        };

        const validate = createSessionValidator(lookup, () => nowMs);
        const user = await validate("valid-session-token");

        assert.equal(seenAuthHeader, "Bearer valid-session-token");
        assert.deepEqual(user, {
            id: "11111111-1111-4111-8111-111111111111",
            email: "player@example.com",
            name: "Player One",
        });
    });

    it("validates a valid session cookie (HTTP & Socket.IO handshake compatibility)", async () => {
        let seenCookie: string | null = null;
        const nowMs = 1_700_000_000_000;

        const lookup: SessionLookupFn = async ({ headers }) => {
            seenCookie = headers.get("cookie");
            return {
                session: {
                    id: "sess-cookie",
                    userId: "22222222-2222-4222-8222-222222222222",
                    expiresAt: new Date(nowMs + 60_000),
                    token: "cookie-tok",
                },
                user: {
                    id: "22222222-2222-4222-8222-222222222222",
                    email: "cookie@example.com",
                    name: "Cookie Player",
                },
            };
        };

        const validate = createSessionValidator(lookup, () => nowMs);
        const user = await validate({
            cookieHeader: "better-auth.session_token=abc123",
        });

        assert.equal(seenCookie, "better-auth.session_token=abc123");
        assert.deepEqual(user, {
            id: "22222222-2222-4222-8222-222222222222",
            email: "cookie@example.com",
            name: "Cookie Player",
        });

        // Also verify buildAuthHeaders preserves both token and cookie for Socket.IO handshakes
        const combined = buildAuthHeaders({
            token: "tok-1",
            cookieHeader: "better-auth.session_token=abc123",
        });
        assert.equal(combined?.get("authorization"), "Bearer tok-1");
        assert.equal(combined?.get("cookie"), "better-auth.session_token=abc123");
    });

    it("rejects invalid and expired sessions by returning null", async () => {
        const nowMs = 1_700_000_000_000;

        // Invalid session (Better Auth returns null)
        const invalidValidate = createSessionValidator(
            async () => null,
            () => nowMs
        );
        assert.equal(await invalidValidate("bogus-token"), null);

        // Expired session
        const expiredValidate = createSessionValidator(
            async () => ({
                session: {
                    id: "sess-expired",
                    userId: "33333333-3333-4333-8333-333333333333",
                    expiresAt: new Date(nowMs - 1_000),
                    token: "expired-tok",
                },
                user: {
                    id: "33333333-3333-4333-8333-333333333333",
                    email: "expired@example.com",
                    name: "Expired",
                },
            }),
            () => nowMs
        );
        assert.equal(await expiredValidate("expired-tok"), null);
    });

    it("throws AuthServiceUnavailableError on transient DB errors and maps to HTTP 503", async () => {
        const dnsErr = Object.assign(new Error("getaddrinfo ENOTFOUND db"), {
            code: "ENOTFOUND",
        });
        const validate = createSessionValidator(async () => {
            throw dnsErr;
        });

        await assert.rejects(
            () => validate("some-token"),
            (err: unknown) => {
                assert.ok(err instanceof AuthServiceUnavailableError);
                assert.equal(err.reason, "DATABASE_ERROR");
                return true;
            }
        );

        const handler = createMatchesRequestHandler({
            store: {
                findPlayerByUserId: async () => null,
                getPlayerMatchHistory: async () => ({
                    matches: [],
                    pagination: { limit: 20, offset: 0, total: 0, hasMore: false },
                }),
                getMatchDetail: async () => null,
            },
            validateToken: async () => {
                throw new AuthServiceUnavailableError(
                    "Authentication database temporarily unavailable",
                    "DATABASE_ERROR"
                );
            },
        });

        let statusCode = 0;
        let responseBody = "";
        const fakeReq = {
            method: "GET",
            url: "/api/matches",
            headers: { authorization: "Bearer token" },
        } as unknown as IncomingMessage;
        const fakeRes = {
            setHeader: () => fakeRes,
            writeHead: (code: number) => {
                statusCode = code;
                return fakeRes;
            },
            end: (chunk?: string) => {
                responseBody = chunk ?? "";
                return fakeRes;
            },
        } as unknown as ServerResponse;

        await handler(fakeReq, fakeRes);
        assert.equal(statusCode, 503);
        assert.match(responseBody, /temporarily unavailable/i);
    });
});
