import { createAuthClient } from "better-auth/client";

const API_BASE_URL = (
    import.meta.env.VITE_API_URL ?? "http://localhost:3000"
).replace(/\/+$/, "");

const AUTH_TOKEN_STORAGE_KEY = "tbg_auth_bearer_token";
const PENDING_SIGNUP_USERNAME_PREFIX = "tbg_pending_signup_username:";

export function getEmailVerificationCallbackUrl(): string {
    return `${window.location.origin}/?verified=1`;
}

export function getPasswordResetRedirectUrl(): string {
    return `${window.location.origin}/?view=reset-password`;
}

/**
 * Temporarily remembers the username typed during signup so ProfileSetupUI can
 * pre-fill it after the user clicks the email verification link.
 * This is strictly a UX pre-fill convenience — the backend players table remains
 * the authoritative source of truth.
 */
export function savePendingSignupUsername(
    email: string,
    username: string
): void {
    const normalizedEmail = email.trim().toLowerCase();
    const trimmedUsername = username.trim();
    if (!normalizedEmail || !trimmedUsername) return;
    try {
        window.sessionStorage.setItem(
            `${PENDING_SIGNUP_USERNAME_PREFIX}${normalizedEmail}`,
            trimmedUsername
        );
    } catch {
        // Ignore storage errors in restricted browsing modes.
    }
}

export function consumePendingSignupUsername(email: string): string | undefined {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return undefined;
    try {
        const key = `${PENDING_SIGNUP_USERNAME_PREFIX}${normalizedEmail}`;
        const value = window.sessionStorage.getItem(key);
        if (value) {
            window.sessionStorage.removeItem(key);
            return value;
        }
    } catch {
        // Ignore storage errors.
    }
    return undefined;
}

let inMemoryBearerToken: string | null = null;

function readStoredBearerToken(): string | null {
    if (inMemoryBearerToken) {
        return inMemoryBearerToken;
    }

    try {
        const stored = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
        if (stored && stored.trim().length > 0) {
            inMemoryBearerToken = stored.trim();
            return inMemoryBearerToken;
        }
    } catch {
        // Fall back to in-memory token if localStorage is unavailable.
    }

    return null;
}

function storeBearerToken(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) {
        return;
    }
    inMemoryBearerToken = trimmed;
    try {
        window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, trimmed);
    } catch {
        // Keep in-memory token if localStorage is unavailable.
    }
}

export function clearStoredBearerToken(): void {
    inMemoryBearerToken = null;
    try {
        window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
        // Ignore storage cleanup errors.
    }
}

const authClient = createAuthClient({
    baseURL: API_BASE_URL,
    basePath: "/api/auth",
    fetchOptions: {
        credentials: "include",
        auth: {
            type: "Bearer",
            token: () => readStoredBearerToken() ?? "",
        },
        onSuccess: (ctx) => {
            const authToken = ctx.response.headers.get("set-auth-token");
            if (authToken) {
                storeBearerToken(authToken);
            }
        },
    },
});

/**
 * Better Auth client configured against the TBG backend (`/api/auth/*`).
 * Wraps `signOut` so local Bearer token state is always cleared on logout.
 */
export const auth = {
    signIn: authClient.signIn,
    signUp: authClient.signUp,
    getSession: authClient.getSession,
    sendVerificationEmail: authClient.sendVerificationEmail,
    requestPasswordReset: authClient.requestPasswordReset,
    resetPassword: authClient.resetPassword,
    async signOut(...args: Parameters<typeof authClient.signOut>) {
        try {
            return await authClient.signOut(...args);
        } finally {
            clearStoredBearerToken();
        }
    },
};

/**
 * Validates the current Better Auth session and returns the active Bearer token
 * for authenticated HTTP API calls and Socket.IO handshakes.
 */
export async function getSessionToken(): Promise<string | null> {
    const response = await auth.getSession();

    if (response.error) {
        throw new Error(
            response.error.message || "Unable to verify authentication session"
        );
    }

    if (!response.data?.session) {
        clearStoredBearerToken();
        return null;
    }

    const token = readStoredBearerToken() ?? response.data.session.token ?? null;
    if (token && !readStoredBearerToken()) {
        storeBearerToken(token);
    }

    return token;
}
