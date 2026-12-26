import type { IncomingMessage, ServerResponse } from "node:http";
import { eq } from "drizzle-orm";

import { db } from "../db/client.ts";
import { players, user as userTable } from "../db/schema.ts";
import {
    AuthConfigurationError,
    AuthServiceUnavailableError,
    validateSession,
} from "../auth/betterAuth.ts";
import {
    isTransientNetworkOrDnsError,
    withTransientDbRetry,
} from "../net/dnsResilience.ts";
import {
    getBearerToken,
    handleCors,
    logSafeApiError,
    parseRequestUrl,
    sendJson,
} from "./http.ts";
import {
    extractPgErrorCode,
    InvalidJsonError,
    PayloadTooLargeError,
} from "./profileErrors.ts";

async function authenticate(req: IncomingMessage) {
    const token = getBearerToken(req);
    const cookieHeader = req.headers.cookie;

    if (!token && !cookieHeader) {
        return null;
    }

    return validateSession(
        { token, cookieHeader },
        req.headers.origin ?? ""
    );
}

async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk);

        size += buffer.length;

        if (size > 10_000) {
            throw new PayloadTooLargeError();
        }

        chunks.push(buffer);
    }

    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new InvalidJsonError();
    }
}

export async function handleProfileRequest(
    req: IncomingMessage,
    res: ServerResponse
): Promise<void> {
    if (handleCors(req, res, "GET, POST, OPTIONS")) {
        return;
    }

    const url = parseRequestUrl(req.url);
    if (!url) {
        sendJson(res, 400, { error: "Bad request" });
        return;
    }

    if (url.pathname !== "/api/me") {
        sendJson(res, 404, { error: "Not found" });
        return;
    }

    try {
        const user = await authenticate(req);

        if (!user) {
            sendJson(res, 401, {
                error: "Unauthorized",
            });
            return;
        }

        // GET /api/me — retrieve the player's profile.
        if (req.method === "GET") {
            const [profile] = await withTransientDbRetry(() =>
                db
                    .select()
                    .from(players)
                    .where(eq(players.userId, user.id))
                    .limit(1)
            );

            if (!profile) {
                sendJson(res, 404, {
                    error: "Player profile not found",
                });
                return;
            }

            sendJson(res, 200, { profile });
            return;
        }

        // POST /api/me — create a player's profile.
        if (req.method === "POST") {
            const body = await readBody(req);

            if (
                typeof body !== "object" ||
                body === null ||
                !("username" in body) ||
                !("displayName" in body)
            ) {
                sendJson(res, 400, {
                    error: "Username and display name are required",
                });
                return;
            }

            const { username, displayName } = body as {
                username: unknown;
                displayName: unknown;
            };

            if (
                typeof username !== "string" ||
                !/^[a-zA-Z0-9_]{3,24}$/.test(username)
            ) {
                sendJson(res, 400, {
                    error: "Username must be 3–24 characters and contain only letters, numbers, and underscores",
                });
                return;
            }

            if (
                typeof displayName !== "string" ||
                displayName.trim().length < 1 ||
                displayName.trim().length > 32
            ) {
                sendJson(res, 400, {
                    error: "Display name must be between 1 and 32 characters",
                });
                return;
            }

            const [existingProfile] = await db
                .select()
                .from(players)
                .where(eq(players.userId, user.id))
                .limit(1);

            if (existingProfile) {
                sendJson(res, 409, {
                    error: "Player profile already exists",
                    profile: existingProfile,
                });
                return;
            }

            const trimmedUsername = username.trim();
            const trimmedDisplayName = displayName.trim();

            const profile = await db.transaction(async (tx) => {
                const [createdProfile] = await tx
                    .insert(players)
                    .values({
                        userId: user.id,
                        username: trimmedUsername,
                        displayName: trimmedDisplayName,
                    })
                    .returning();

                await tx
                    .update(userTable)
                    .set({
                        name: trimmedDisplayName,
                        updatedAt: new Date(),
                    })
                    .where(eq(userTable.id, user.id));

                return createdProfile;
            });

            sendJson(res, 201, { profile });
            return;
        }

        sendJson(res, 405, {
            error: "Method not allowed",
        });

    } catch (error) {
        if (error instanceof AuthServiceUnavailableError) {
            logSafeApiError("Profile API auth service unavailable:", error);
            sendJson(res, 503, {
                error: "Authentication service temporarily unavailable. Please try again.",
            });
            return;
        }

        if (error instanceof AuthConfigurationError) {
            logSafeApiError("Profile API auth configuration error:", error);
            sendJson(res, 500, {
                error: "Authentication service is misconfigured",
            });
            return;
        }

        if (error instanceof PayloadTooLargeError) {
            sendJson(res, 413, {
                error: "Request body too large",
            });
            return;
        }

        if (error instanceof InvalidJsonError || error instanceof SyntaxError) {
            sendJson(res, 400, {
                error: "Invalid JSON in request body",
            });
            return;
        }

        // PostgreSQL unique constraint violation (top-level or wrapped in DrizzleQueryError.cause).
        if (extractPgErrorCode(error) === "23505") {
            sendJson(res, 409, {
                error: "Username is already taken",
            });
            return;
        }

        if (isTransientNetworkOrDnsError(error)) {
            logSafeApiError("Profile API database unavailable:", error);
            sendJson(res, 503, {
                error: "Database temporarily unavailable. Please try again.",
            });
            return;
        }

        logSafeApiError("Profile API error:", error);

        sendJson(res, 500, {
            error: "Internal server error",
        });
    }
}