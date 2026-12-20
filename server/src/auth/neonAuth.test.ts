import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import {
    exportJWK,
    generateKeyPair,
    SignJWT,
    type FetchImplementation,
} from "jose";
import {
    AuthConfigurationError,
    AuthServiceUnavailableError,
    createNeonAuthValidator,
    type NeonAuthLogger,
} from "./neonAuth.ts";
import { createMatchesRequestHandler } from "../api/matches.ts";

const TEST_AUTH_URL = "https://auth.example.neon.tech/tbg_db/auth";
const TEST_ORIGIN = "https://auth.example.neon.tech";
const TEST_KID = "test-key-1";

function createSilentLogger(): {
    logger: NeonAuthLogger;
    warnings: string[];
    errors: string[];
} {
    const warnings: string[] = [];
    const errors: string[] = [];
    return {
        warnings,
        errors,
        logger: {
            warn: (msg) => warnings.push(msg),
            error: (msg) => errors.push(msg),
        },
    };
}

async function createTestKeySet() {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    const jwksBody = JSON.stringify({
        keys: [
            {
                ...jwk,
                kid: TEST_KID,
                alg: "RS256",
                use: "sig",
            },
        ],
    });

    async function signToken(
        claims: Record<string, unknown>,
        options: {
            expiresIn?: string;
            issuer?: string;
            audience?: string;
            kid?: string;
        } = {}
    ): Promise<string> {
        const jwt = new SignJWT(claims)
            .setProtectedHeader({
                alg: "RS256",
                kid: options.kid ?? TEST_KID,
            })
            .setIssuedAt()
            .setIssuer(options.issuer ?? TEST_ORIGIN)
            .setAudience(options.audience ?? TEST_ORIGIN)
            .setExpirationTime(options.expiresIn ?? "5m");

        return jwt.sign(privateKey);
    }

    return { jwksBody, signToken };
}

function makeDnsFetchError(hostname = "auth.example.neon.tech"): TypeError {
    const dnsErr = Object.assign(
        new Error(`getaddrinfo ENOTFOUND ${hostname}`),
        {
            code: "ENOTFOUND",
            syscall: "getaddrinfo",
            errno: -3008,
            hostname,
        }
    );
    return new TypeError("fetch failed", { cause: dnsErr });
}

describe("Neon Auth session validation & JWKS resilience", () => {
    it("throws AuthConfigurationError when NEON_AUTH_URL is missing or invalid", () => {
        assert.throws(
            () => createNeonAuthValidator({ authUrl: undefined }),
            AuthConfigurationError
        );
        assert.throws(
            () => createNeonAuthValidator({ authUrl: "   " }),
            AuthConfigurationError
        );
        assert.throws(
            () => createNeonAuthValidator({ authUrl: "not-a-valid-url" }),
            AuthConfigurationError
        );
        assert.throws(
            () => createNeonAuthValidator({ authUrl: "ftp://invalid.example.com" }),
            AuthConfigurationError
        );
    });

    it("validates a valid JWT and caches/reuses the remote JWKS across requests", async () => {
        const { jwksBody, signToken } = await createTestKeySet();
        const { logger } = createSilentLogger();
        let fetchCount = 0;

        const fetchFn: FetchImplementation = async (url) => {
            fetchCount++;
            assert.equal(
                url,
                `${TEST_AUTH_URL}/.well-known/jwks.json`
            );
            return new Response(jwksBody, {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        };

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            logger,
        });

        const token = await signToken({
            sub: "user-123",
            email: "player@example.com",
            name: "Player One",
        });

        for (let i = 0; i < 5; i++) {
            const user = await validator.validateSession(token);
            assert.deepEqual(user, {
                id: "user-123",
                email: "player@example.com",
                name: "Player One",
            });
        }

        // JWKS must be fetched once and reused from jose's cache.
        assert.equal(fetchCount, 1);
    });

    it("returns null for missing, malformed, wrong-signature, and wrong-issuer JWTs", async () => {
        const { jwksBody, signToken } = await createTestKeySet();
        const { logger } = createSilentLogger();

        const fetchFn: FetchImplementation = async () =>
            new Response(jwksBody, {
                status: 200,
                headers: { "content-type": "application/json" },
            });

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            logger,
        });

        assert.equal(await validator.validateSession(""), null);
        assert.equal(await validator.validateSession("   "), null);
        assert.equal(await validator.validateSession("not.a.jwt"), null);

        const wrongIssuerToken = await signToken(
            { sub: "u1", email: "a@b.com" },
            { issuer: "https://evil.example.com" }
        );
        assert.equal(await validator.validateSession(wrongIssuerToken), null);

        const { privateKey: otherKey } = await generateKeyPair("RS256");
        const forgedToken = await new SignJWT({ sub: "u1", email: "a@b.com" })
            .setProtectedHeader({ alg: "RS256", kid: TEST_KID })
            .setIssuer(TEST_ORIGIN)
            .setAudience(TEST_ORIGIN)
            .setExpirationTime("5m")
            .sign(otherKey);
        assert.equal(await validator.validateSession(forgedToken), null);
    });

    it("returns null for an expired JWT and logs expiration", async () => {
        const { jwksBody, signToken } = await createTestKeySet();
        const { logger, warnings } = createSilentLogger();

        const fetchFn: FetchImplementation = async () =>
            new Response(jwksBody, {
                status: 200,
                headers: { "content-type": "application/json" },
            });

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            logger,
        });

        const expiredToken = await signToken(
            { sub: "user-1", email: "expired@example.com", name: "Old" },
            { expiresIn: "-10s" }
        );

        const result = await validator.validateSession(expiredToken);
        assert.equal(result, null);
        assert.ok(warnings.some((w) => w.includes("token expired")));
    });

    it("recovers transparently after temporary DNS/network failures via bounded retries", async () => {
        const { jwksBody, signToken } = await createTestKeySet();
        const { logger, warnings } = createSilentLogger();
        let attempts = 0;

        const fetchFn: FetchImplementation = async () => {
            attempts++;
            if (attempts <= 2) {
                throw makeDnsFetchError();
            }
            return new Response(jwksBody, {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        };

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            maxRetries: 3,
            retryBaseDelayMs: 5,
            logger,
        });

        const token = await signToken({
            sub: "user-recover",
            email: "recover@example.com",
            name: "Recovered",
        });

        const user = await validator.validateSession(token);
        assert.deepEqual(user, {
            id: "user-recover",
            email: "recover@example.com",
            name: "Recovered",
        });
        assert.equal(attempts, 3);
        assert.equal(warnings.length, 2);

        // Next call uses cached JWKS without any more network requests.
        const secondUser = await validator.validateSession(token);
        assert.equal(secondUser?.id, "user-recover");
        assert.equal(attempts, 3);
    });

    it("throws AuthServiceUnavailableError (NETWORK_ERROR) when JWKS remains unreachable", async () => {
        const { signToken } = await createTestKeySet();
        const { logger } = createSilentLogger();
        let attempts = 0;

        const fetchFn: FetchImplementation = async () => {
            attempts++;
            throw makeDnsFetchError();
        };

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            maxRetries: 2,
            retryBaseDelayMs: 5,
            logger,
        });

        const token = await signToken({
            sub: "user-down",
            email: "down@example.com",
        });

        await assert.rejects(
            () => validator.validateSession(token),
            (err: unknown) => {
                assert.ok(err instanceof AuthServiceUnavailableError);
                assert.equal(err.reason, "NETWORK_ERROR");
                assert.ok(err.cause instanceof Error);
                return true;
            }
        );

        assert.equal(attempts, 3);
    });

    it("throws AuthServiceUnavailableError (TIMEOUT) when JWKS request times out", async () => {
        const { signToken } = await createTestKeySet();
        const { logger } = createSilentLogger();

        const fetchFn: FetchImplementation = async (_url, options) =>
            new Promise((_resolve, reject) => {
                options.signal.addEventListener("abort", () => {
                    reject(new DOMException("Aborted", "AbortError"));
                });
            });

        const validator = createNeonAuthValidator({
            authUrl: TEST_AUTH_URL,
            fetchFn,
            timeoutDuration: 40,
            maxRetries: 1,
            retryBaseDelayMs: 5,
            logger,
        });

        const token = await signToken({
            sub: "user-timeout",
            email: "timeout@example.com",
        });

        await assert.rejects(
            () => validator.validateSession(token),
            (err: unknown) => {
                assert.ok(err instanceof AuthServiceUnavailableError);
                assert.equal(err.reason, "TIMEOUT");
                return true;
            }
        );
    });

    it("maps AuthServiceUnavailableError to HTTP 503 in API routes", async () => {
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
                    "Neon Auth JWKS unavailable",
                    "NETWORK_ERROR"
                );
            },
        });

        let statusCode = 0;
        let responseBody = "";
        const fakeReq = {
            method: "GET",
            url: "/api/matches",
            headers: {
                authorization: "Bearer dummy.jwt.token",
            },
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
