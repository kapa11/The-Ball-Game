import type { IncomingMessage, ServerResponse } from "node:http";
import { eq } from "drizzle-orm";

import { db } from "../db/client.ts";
import { players } from "../db/schema.ts";
import { validateSession } from "../auth/neonAuth.ts";
import {
    extractPgErrorCode,
    InvalidJsonError,
    PayloadTooLargeError,
} from "./profileErrors.ts";

const ALLOWED_ORIGIN = "http://localhost:5173";

function sendJson(
    res: ServerResponse,
    status: number,
    data: object
) {
    res.writeHead(status, {
        "Content-Type": "application/json",
    });

    res.end(JSON.stringify(data));
}

function getSessionToken(req: IncomingMessage): string | null {
    const authorization = req.headers.authorization;

    if (!authorization?.startsWith("Bearer ")) {
        return null;
    }

    return authorization.slice(7).trim() || null;
}

async function authenticate(req: IncomingMessage) {
    const token = getSessionToken(req);

    if (!token) {
        return null;
    }

    return validateSession(
        token,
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
    const origin = req.headers.origin;

    if (origin && origin !== ALLOWED_ORIGIN) {
        sendJson(res, 403, { error: "Origin not allowed" });
        return;
    }

    if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    }

    res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, OPTIONS"
    );

    res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization"
    );

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    const url = new URL(
        req.url ?? "/",
        "http://localhost"
    );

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
            const [profile] = await db
                .select()
                .from(players)
                .where(eq(players.userId, user.id))
                .limit(1);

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

            const [profile] = await db
                .insert(players)
                .values({
                    userId: user.id,
                    username: username.trim(),
                    displayName: displayName.trim(),
                })
                .returning();

            sendJson(res, 201, { profile });
            return;
        }

        sendJson(res, 405, {
            error: "Method not allowed",
        });

    } catch (error) {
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

        const err = error as Error & {
            code?: string;
            cause?: Error & {
                code?: string;
                detail?: string;
                syscall?: string;
                errno?: number;
            };
        };

        console.error("Profile API error:", {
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

        sendJson(res, 500, {
            error: "Internal server error",
        });
    }
}