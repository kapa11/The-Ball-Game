import "dotenv/config";
import net from "node:net";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";

const authUrl = process.env.NEON_AUTH_URL;

if (!authUrl) {
    throw new Error("NEON_AUTH_URL is not defined");
}

// Increase Node's Happy Eyeballs attempt timeout (default 250ms is too low
// for cold TLS handshakes to remote Neon Auth / PostgreSQL endpoints on Windows).
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === "function") {
    net.setDefaultAutoSelectFamily(true);
    net.setDefaultAutoSelectFamilyAttemptTimeout(2000);
}

const normalizedAuthUrl = authUrl.replace(/\/+$/, "");
const authOrigin = new URL(normalizedAuthUrl).origin;
const jwksUrl = new URL(`${normalizedAuthUrl}/.well-known/jwks.json`);

const JWKS = createRemoteJWKSet(jwksUrl, {
    timeoutDuration: 10_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60 * 1_000,
});

export interface AuthenticatedUser {
    id: string;
    email: string;
    name: string;
}

export async function validateSession(
    sessionToken: string,
    _origin?: string
): Promise<AuthenticatedUser | null> {
    if (!sessionToken) {
        return null;
    }

    try {
        const { payload } = await jwtVerify(sessionToken, JWKS, {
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
            return null;
        }

        return {
            id,
            email,
            name,
        };
    } catch (error) {
        if (error instanceof errors.JOSEError) {
            return null;
        }

        throw new Error(
            `Neon Auth session validation failed: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
}
