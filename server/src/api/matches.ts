import type { IncomingMessage, ServerResponse } from "node:http";
import type { MatchDetailResponse } from "../../../shared/protocol.ts";
import {
    AuthConfigurationError,
    AuthServiceUnavailableError,
    type AuthenticatedUser,
    type SessionCredentialsInput,
} from "../auth/authCore.ts";
import type { MatchReadStore } from "../db/matchReadRepository.ts";
import { isTransientNetworkOrDnsError } from "../net/dnsResilience.ts";
import {
    getBearerToken,
    handleCors,
    logSafeApiError,
    parseRequestUrl,
    sendJson,
} from "./http.ts";

export const DEFAULT_MATCH_HISTORY_LIMIT = 20;
export const MAX_MATCH_HISTORY_LIMIT = 50;

const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STRICT_NON_NEGATIVE_INT_REGEX = /^\d+$/;

export interface MatchesHandlerDeps {
    store: MatchReadStore;
    validateToken: (
        token: string | SessionCredentialsInput,
        origin: string
    ) => Promise<AuthenticatedUser | null>;
}

export function isValidUuid(value: string): boolean {
    return UUID_REGEX.test(value);
}

export function parsePaginationParams(
    searchParams: URLSearchParams
):
    | { ok: true; limit: number; offset: number }
    | { ok: false; error: string } {
    const rawLimit = searchParams.get("limit");
    const rawOffset = searchParams.get("offset");

    let limit = DEFAULT_MATCH_HISTORY_LIMIT;
    let offset = 0;

    if (rawLimit !== null) {
        const trimmed = rawLimit.trim();
        if (!STRICT_NON_NEGATIVE_INT_REGEX.test(trimmed)) {
            return {
                ok: false,
                error: "Query parameter 'limit' must be a positive integer",
            };
        }
        limit = Number(trimmed);
        if (!Number.isSafeInteger(limit) || limit < 1) {
            return {
                ok: false,
                error: "Query parameter 'limit' must be at least 1",
            };
        }
        if (limit > MAX_MATCH_HISTORY_LIMIT) {
            return {
                ok: false,
                error: `Query parameter 'limit' cannot exceed ${MAX_MATCH_HISTORY_LIMIT}`,
            };
        }
    }

    if (rawOffset !== null) {
        const trimmed = rawOffset.trim();
        if (!STRICT_NON_NEGATIVE_INT_REGEX.test(trimmed)) {
            return {
                ok: false,
                error: "Query parameter 'offset' must be a non-negative integer",
            };
        }
        offset = Number(trimmed);
        if (!Number.isSafeInteger(offset) || offset < 0) {
            return {
                ok: false,
                error: "Query parameter 'offset' must be a non-negative integer",
            };
        }
    }

    return { ok: true, limit, offset };
}

export function createMatchesRequestHandler(deps: MatchesHandlerDeps) {
    return async function handleMatchesRequest(
        req: IncomingMessage,
        res: ServerResponse
    ): Promise<void> {
        if (handleCors(req, res, "GET, OPTIONS")) {
            return;
        }

        const url = parseRequestUrl(req.url);
        if (!url) {
            sendJson(res, 400, { error: "Bad request" });
            return;
        }
        const pathname = url.pathname.replace(/\/+$/, "") || "/";

        const isHistoryRoute = pathname === "/api/matches";
        const detailPrefix = "/api/matches/";
        const isDetailRoute =
            pathname.startsWith(detailPrefix) &&
            !pathname.slice(detailPrefix.length).includes("/");

        if (!isHistoryRoute && !isDetailRoute) {
            sendJson(res, 404, { error: "Not found" });
            return;
        }

        if (req.method !== "GET") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
        }

        try {
            const token = getBearerToken(req);
            const cookieHeader = req.headers.cookie;
            if (!token && !cookieHeader) {
                sendJson(res, 401, { error: "Unauthorized" });
                return;
            }

            const authenticatedUser = await deps.validateToken(
                token ?? { cookieHeader },
                req.headers.origin ?? ""
            );
            if (!authenticatedUser) {
                sendJson(res, 401, { error: "Unauthorized" });
                return;
            }

            const player = await deps.store.findPlayerByUserId(
                authenticatedUser.id
            );
            if (!player) {
                sendJson(res, 404, { error: "Player profile not found" });
                return;
            }

            // GET /api/matches — paginated match history for the authenticated player.
            if (isHistoryRoute) {
                const pagination = parsePaginationParams(url.searchParams);
                if (!pagination.ok) {
                    sendJson(res, 400, { error: pagination.error });
                    return;
                }

                const history = await deps.store.getPlayerMatchHistory(
                    player.id,
                    pagination.limit,
                    pagination.offset
                );
                sendJson(res, 200, history);
                return;
            }

            // GET /api/matches/:id — match detail for a participating player.
            let rawMatchId: string;
            try {
                rawMatchId = decodeURIComponent(
                    pathname.slice(detailPrefix.length)
                );
            } catch {
                sendJson(res, 400, { error: "Invalid match ID" });
                return;
            }

            if (!isValidUuid(rawMatchId)) {
                sendJson(res, 400, { error: "Invalid match ID" });
                return;
            }

            const matchDetail = await deps.store.getMatchDetail(rawMatchId);
            if (!matchDetail) {
                sendJson(res, 404, { error: "Match not found" });
                return;
            }

            const isParticipant = matchDetail.participants.some(
                (p) => p.playerId === player.id
            );
            if (!isParticipant) {
                sendJson(res, 403, {
                    error: "You do not have access to this match",
                });
                return;
            }

            const body: MatchDetailResponse = { match: matchDetail };
            sendJson(res, 200, body);
        } catch (error) {
            if (error instanceof AuthServiceUnavailableError) {
                logSafeApiError("Matches API auth service unavailable:", error);
                sendJson(res, 503, {
                    error: "Authentication service temporarily unavailable. Please try again.",
                });
                return;
            }

            if (error instanceof AuthConfigurationError) {
                logSafeApiError("Matches API auth configuration error:", error);
                sendJson(res, 500, {
                    error: "Authentication service is misconfigured",
                });
                return;
            }

            if (isTransientNetworkOrDnsError(error)) {
                logSafeApiError("Matches API database unavailable:", error);
                sendJson(res, 503, {
                    error: "Database temporarily unavailable. Please try again.",
                });
                return;
            }

            logSafeApiError("Matches API error:", error);
            sendJson(res, 500, { error: "Internal server error" });
        }
    };
}
