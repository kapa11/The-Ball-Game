import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";
import { account, session, user, verification } from "../db/schema.ts";
import {
    isTransientNetworkOrDnsError,
    withTransientDbRetry,
} from "../net/dnsResilience.ts";
import {
    createSmtpEmailSender,
    ensureFrontendCallbackUrl,
    type AuthEmailSender,
} from "./emailService.ts";

export interface AuthenticatedUser {
    id: string;
    email: string;
    name: string;
}

export type AuthUnavailableReason = "DATABASE_ERROR" | "SERVICE_ERROR";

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
        reason: AuthUnavailableReason = "DATABASE_ERROR",
        options?: { cause?: unknown }
    ) {
        super(message, options);
        this.name = "AuthServiceUnavailableError";
        this.reason = reason;
    }
}

export interface BetterAuthConfig {
    secret: string;
    baseUrl: string;
    clientOrigin: string;
    isHttps: boolean;
    sameSite: "lax" | "none";
    trustedProxies: string[];
}

const MIN_SECRET_LENGTH = 32;
const DEFAULT_LOCAL_BASE_URL = "http://localhost:3000";
const DEFAULT_LOCAL_CLIENT_ORIGIN = "http://localhost:5173";
const DEFAULT_TRUSTED_PROXIES = ["127.0.0.1/8", "::1"];

export function resolveTrustedProxies(
    env: Record<string, string | undefined> = process.env
): string[] {
    const raw = env.TRUSTED_PROXIES?.trim();
    if (!raw) {
        return [...DEFAULT_TRUSTED_PROXIES];
    }
    const configured = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    return configured.length > 0
        ? Array.from(new Set([...DEFAULT_TRUSTED_PROXIES, ...configured]))
        : [...DEFAULT_TRUSTED_PROXIES];
}

export function resolveBetterAuthConfig(
    env: Record<string, string | undefined> = process.env
): BetterAuthConfig {
    const rawSecret = env.BETTER_AUTH_SECRET?.trim();
    if (!rawSecret || rawSecret.length < MIN_SECRET_LENGTH) {
        throw new AuthConfigurationError(
            `BETTER_AUTH_SECRET must be defined and at least ${MIN_SECRET_LENGTH} characters long.`
        );
    }

    const rawBaseUrl = (
        env.BETTER_AUTH_URL?.trim() || DEFAULT_LOCAL_BASE_URL
    ).replace(/\/+$/, "");

    let parsedBaseUrl: URL;
    try {
        parsedBaseUrl = new URL(rawBaseUrl);
    } catch {
        throw new AuthConfigurationError(
            "BETTER_AUTH_URL must be a valid http:// or https:// URL."
        );
    }

    if (
        parsedBaseUrl.protocol !== "https:" &&
        parsedBaseUrl.protocol !== "http:"
    ) {
        throw new AuthConfigurationError(
            "BETTER_AUTH_URL must use http:// or https:// protocol."
        );
    }

    const rawClientOrigin = (
        env.CLIENT_ORIGIN?.trim() || DEFAULT_LOCAL_CLIENT_ORIGIN
    ).replace(/\/+$/, "");

    let parsedClientOrigin: URL;
    try {
        parsedClientOrigin = new URL(rawClientOrigin);
    } catch {
        throw new AuthConfigurationError(
            "CLIENT_ORIGIN must be a valid http:// or https:// URL."
        );
    }

    const isHttps = parsedBaseUrl.protocol === "https:";
    const isCrossOrigin = parsedBaseUrl.origin !== parsedClientOrigin.origin;
    const sameSite: "lax" | "none" = isHttps && isCrossOrigin ? "none" : "lax";

    return {
        secret: rawSecret,
        baseUrl: rawBaseUrl,
        clientOrigin: parsedClientOrigin.origin,
        isHttps,
        sameSite,
        trustedProxies: resolveTrustedProxies(env),
    };
}

export const EMAIL_VERIFICATION_EXPIRES_IN_SECONDS = 60 * 60 * 24; // 24 hours
export const PASSWORD_RESET_EXPIRES_IN_SECONDS = 60 * 60; // 1 hour

export interface CreateBetterAuthOptions {
    emailSender?: AuthEmailSender;
}

export function createBetterAuthInstance(
    database: Parameters<typeof drizzleAdapter>[0],
    env: Record<string, string | undefined> = process.env,
    options: CreateBetterAuthOptions = {}
) {
    const config = resolveBetterAuthConfig(env);
    const emailSender = options.emailSender ?? createSmtpEmailSender(env);
    const defaultVerifyCallbackUrl = `${config.clientOrigin}/?verified=1`;
    const defaultResetCallbackUrl = `${config.clientOrigin}/?view=reset-password`;

    return betterAuth({
        database: drizzleAdapter(database, {
            provider: "pg",
            schema: {
                user,
                session,
                account,
                verification,
            },
        }),
        baseURL: config.baseUrl,
        basePath: "/api/auth",
        secret: config.secret,
        trustedOrigins: [config.clientOrigin],
        emailAndPassword: {
            enabled: true,
            requireEmailVerification: true,
            resetPasswordTokenExpiresIn: PASSWORD_RESET_EXPIRES_IN_SECONDS,
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: async ({ user: targetUser, url }) => {
                const resetUrl = ensureFrontendCallbackUrl(
                    url,
                    defaultResetCallbackUrl,
                    config.clientOrigin
                );
                await emailSender.sendPasswordResetEmail({
                    to: targetUser.email,
                    name: targetUser.name,
                    url: resetUrl,
                });
            },
        },
        emailVerification: {
            sendOnSignUp: true,
            sendOnSignIn: false,
            autoSignInAfterVerification: true,
            expiresIn: EMAIL_VERIFICATION_EXPIRES_IN_SECONDS,
            sendVerificationEmail: async ({ user: targetUser, url }) => {
                const verifyUrl = ensureFrontendCallbackUrl(
                    url,
                    defaultVerifyCallbackUrl,
                    config.clientOrigin
                );
                await emailSender.sendVerificationEmail({
                    to: targetUser.email,
                    name: targetUser.name,
                    url: verifyUrl,
                });
            },
        },
        // Better Auth's own limits, such as 3 sign-in attempts in 10 seconds from one
        // address. By default they apply only when NODE_ENV is "production".
        rateLimit: { enabled: true },
        plugins: [bearer()],
        advanced: {
            useSecureCookies: config.isHttps,
            defaultCookieAttributes: {
                httpOnly: true,
                secure: config.isHttps,
                sameSite: config.sameSite,
            },
            ipAddress: {
                ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
                trustedProxies: config.trustedProxies,
            },
            database: {
                generateId: () => randomUUID(),
            },
        },
    });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuthInstance>;

export interface SessionLookupResult {
    session: {
        id: string;
        userId: string;
        expiresAt: Date | string;
        token: string;
    };
    user: {
        id: string;
        email: string;
        name: string;
    };
}

export type SessionLookupFn = (args: {
    headers: Headers;
}) => Promise<SessionLookupResult | null>;

export interface SessionCredentialsInput {
    token?: string | null;
    cookieHeader?: string | null;
}

export function buildAuthHeaders(
    input: string | SessionCredentialsInput
): Headers | null {
    const headers = new Headers();

    if (typeof input === "string") {
        const trimmed = input.trim();
        if (!trimmed) {
            return null;
        }
        headers.set("authorization", `Bearer ${trimmed}`);
        return headers;
    }

    const token = input.token?.trim();
    const cookieHeader = input.cookieHeader?.trim();

    if (!token && !cookieHeader) {
        return null;
    }

    if (token) {
        headers.set("authorization", `Bearer ${token}`);
    }
    if (cookieHeader) {
        headers.set("cookie", cookieHeader);
    }

    return headers;
}

export function createSessionValidator(
    lookupSession: SessionLookupFn,
    now: () => number = Date.now
) {
    return async function validate(
        credentials: string | SessionCredentialsInput,
        _origin?: string
    ): Promise<AuthenticatedUser | null> {
        const headers = buildAuthHeaders(credentials);
        if (!headers) {
            return null;
        }

        let result: SessionLookupResult | null;
        try {
            result = await withTransientDbRetry(() =>
                lookupSession({ headers })
            );
        } catch (error) {
            if (isTransientNetworkOrDnsError(error)) {
                throw new AuthServiceUnavailableError(
                    "Authentication database temporarily unavailable",
                    "DATABASE_ERROR",
                    { cause: error }
                );
            }
            throw error;
        }

        if (!result || !result.session || !result.user) {
            return null;
        }

        const expiresAtMs =
            result.session.expiresAt instanceof Date
                ? result.session.expiresAt.getTime()
                : new Date(result.session.expiresAt).getTime();

        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now()) {
            return null;
        }

        const id =
            typeof result.user.id === "string" && result.user.id.length > 0
                ? result.user.id
                : null;
        const email =
            typeof result.user.email === "string" &&
            result.user.email.length > 0
                ? result.user.email
                : null;
        const name =
            typeof result.user.name === "string" ? result.user.name : "";

        if (!id || !email) {
            return null;
        }

        return { id, email, name };
    };
}
