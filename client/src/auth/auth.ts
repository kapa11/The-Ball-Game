import { createAuthClient } from "@neondatabase/auth";

export const auth = createAuthClient(
    import.meta.env.VITE_NEON_AUTH_URL
);

export async function getSessionToken(): Promise<string | null> {
    const response = await auth.getSession();

    if (response.error) {
        throw new Error(response.error.message);
    }

    return response.data?.session?.token ?? null;
}