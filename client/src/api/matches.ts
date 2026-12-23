import type {
    MatchDetailResponse,
    MatchHistoryResponse,
} from "../../../shared/protocol.ts";
import { getSessionToken } from "../auth/auth";

const API_BASE_URL =
    import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export class MatchesApiError extends Error {
    public readonly status: number;

    constructor(message: string, status: number) {
        super(message);
        this.name = "MatchesApiError";
        this.status = status;
    }
}

async function matchesRequest<T>(path: string): Promise<T> {
    const token = await getSessionToken();

    if (!token) {
        throw new MatchesApiError("No active session", 401);
    }

    const response = await fetch(`${API_BASE_URL}${path}`, {
        method: "GET",
        credentials: "include",
        headers: {
            Authorization: `Bearer ${token}`,
        },
    });

    let data: Record<string, unknown> = {};
    try {
        data = (await response.json()) as Record<string, unknown>;
    } catch {
        // Non-JSON error body
    }

    if (!response.ok) {
        const message =
            typeof data.error === "string"
                ? data.error
                : "Match request failed";
        throw new MatchesApiError(message, response.status);
    }

    return data as T;
}

export async function getMatchHistory(
    limit = 10,
    offset = 0
): Promise<MatchHistoryResponse> {
    const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
    });
    return matchesRequest<MatchHistoryResponse>(
        `/api/matches?${params.toString()}`
    );
}

export async function getMatchDetail(
    matchId: string
): Promise<MatchDetailResponse["match"]> {
    const response = await matchesRequest<MatchDetailResponse>(
        `/api/matches/${encodeURIComponent(matchId)}`
    );
    return response.match;
}
