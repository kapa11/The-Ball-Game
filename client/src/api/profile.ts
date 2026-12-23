import { getSessionToken } from "../auth/auth";

const API_BASE_URL =
    import.meta.env.VITE_API_URL ?? "http://localhost:3000";

// Matches the player profile returned by the backend.
export interface PlayerProfile {
    id: string;
    userId: string;
    username: string;
    displayName: string;
    createdAt: string;
    updatedAt: string;
}

export interface CreateProfileInput {
    username: string;
    displayName: string;
}

export class ProfileApiError extends Error {
    constructor(
        message: string,
        status: number
    ) {
        super(message);
        this.name = "ProfileApiError";
        this.status = status;
    }

    public readonly status: number;
}

async function profileRequest<T>(
    method: "GET" | "POST",
    body?: CreateProfileInput
): Promise<T> {
    const token = await getSessionToken();

    if (!token) {
        throw new ProfileApiError("No active session", 401);
    }

    const response = await fetch(`${API_BASE_URL}/api/me`, {
        method,
        credentials: "include",
        headers: {
            Authorization: `Bearer ${token}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = await response.json();

    if (!response.ok) {
        throw new ProfileApiError(
            data.error ?? "Profile request failed",
            response.status
        );
    }

    return data.profile as T;
}

export async function getMyProfile(): Promise<PlayerProfile> {
    return profileRequest<PlayerProfile>("GET");
}

export async function createMyProfile(
    input: CreateProfileInput
): Promise<PlayerProfile> {
    return profileRequest<PlayerProfile>("POST", input);
}