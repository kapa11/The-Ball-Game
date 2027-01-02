import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
    MatchDetailResponse,
    MatchHistoryItem,
    MatchHistoryResponse,
} from "../../../shared/protocol.ts";
import {
    DrizzleMatchReadStore,
    type MatchReadStore,
} from "../db/matchReadRepository.ts";
import {
    createMatchesRequestHandler,
    DEFAULT_MATCH_HISTORY_LIMIT,
    MAX_MATCH_HISTORY_LIMIT,
} from "./matches.ts";

interface MockResponse {
    status: number;
    headers: Record<string, string>;
    bodyText: string;
    json: <T = Record<string, unknown>>() => T;
}

function createMockReqRes(options: {
    method?: string;
    url: string;
    headers?: Record<string, string>;
}): { req: IncomingMessage; res: ServerResponse; getResult: () => MockResponse } {
    let status = 200;
    const headers: Record<string, string> = {};
    let bodyText = "";

    const req = {
        method: options.method ?? "GET",
        url: options.url,
        headers: options.headers ?? {},
    } as unknown as IncomingMessage;

    const res = {
        setHeader(name: string, value: string) {
            headers[name.toLowerCase()] = value;
        },
        writeHead(code: number, extraHeaders?: Record<string, string>) {
            status = code;
            if (extraHeaders) {
                for (const [k, v] of Object.entries(extraHeaders)) {
                    headers[k.toLowerCase()] = v;
                }
            }
            return res;
        },
        end(chunk?: string) {
            if (typeof chunk === "string") {
                bodyText += chunk;
            }
        },
    } as unknown as ServerResponse;

    return {
        req,
        res,
        getResult: () => ({
            status,
            headers,
            bodyText,
            json: <T = Record<string, unknown>>() => JSON.parse(bodyText) as T,
        }),
    };
}

const USER_1_ID = "11111111-1111-4111-8111-111111111111";
const USER_2_ID = "22222222-2222-4222-8222-222222222222";
const USER_NO_PROFILE_ID = "33333333-3333-4333-8333-333333333333";

const PLAYER_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PLAYER_2_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PLAYER_3_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const MATCH_1_ID = "10000000-0000-4000-8000-000000000001";
const MATCH_2_ID = "10000000-0000-4000-8000-000000000002";
const MATCH_3_ID = "10000000-0000-4000-8000-000000000003";
const MATCH_OTHER_ID = "10000000-0000-4000-8000-000000000099";
const MATCH_MISSING_ID = "99999999-9999-4999-8999-999999999999";

class MockMatchReadStore implements MatchReadStore {
    public readonly playersByUserId = new Map<string, { id: string }>([
        [USER_1_ID, { id: PLAYER_1_ID }],
        [USER_2_ID, { id: PLAYER_2_ID }],
    ]);

    public readonly details = new Map<string, MatchDetailResponse["match"]>([
        [
            MATCH_1_ID,
            {
                matchId: MATCH_1_ID,
                status: "COMPLETED",
                fieldId: "regular",
                redScore: 2,
                blueScore: 1,
                createdAt: "2026-12-19T10:00:00.000Z",
                startedAt: "2026-12-19T10:00:05.000Z",
                endedAt: "2026-12-19T10:05:05.000Z",
                participants: [
                    {
                        playerId: PLAYER_1_ID,
                        username: "tester1",
                        displayName: "Tester One",
                        team: "RED",
                        joinedAt: "2026-12-19T10:00:05.000Z",
                        leftAt: null,
                    },
                    {
                        playerId: PLAYER_2_ID,
                        username: "tester2",
                        displayName: "Tester Two",
                        team: "BLUE",
                        joinedAt: "2026-12-19T10:00:05.000Z",
                        leftAt: "2026-12-19T10:04:00.000Z",
                    },
                ],
            },
        ],
        [
            MATCH_2_ID,
            {
                matchId: MATCH_2_ID,
                status: "ABANDONED",
                fieldId: "regular",
                redScore: 0,
                blueScore: 0,
                createdAt: "2026-12-19T11:00:00.000Z",
                startedAt: "2026-12-19T11:00:05.000Z",
                endedAt: "2026-12-19T11:01:00.000Z",
                participants: [
                    {
                        playerId: PLAYER_1_ID,
                        username: "tester1",
                        displayName: "Tester One",
                        team: "BLUE",
                        joinedAt: "2026-12-19T11:00:05.000Z",
                        leftAt: "2026-12-19T11:01:00.000Z",
                    },
                    {
                        playerId: PLAYER_3_ID,
                        username: "tester3",
                        displayName: "Tester Three",
                        team: "RED",
                        joinedAt: "2026-12-19T11:00:05.000Z",
                        leftAt: "2026-12-19T11:00:45.000Z",
                    },
                ],
            },
        ],
        [
            MATCH_3_ID,
            {
                matchId: MATCH_3_ID,
                status: "COMPLETED",
                fieldId: "elliptical",
                redScore: 4,
                blueScore: 2,
                createdAt: "2026-12-19T12:00:00.000Z",
                startedAt: "2026-12-19T12:00:02.000Z",
                endedAt: "2026-12-19T12:05:02.000Z",
                participants: [
                    {
                        playerId: PLAYER_1_ID,
                        username: "tester1",
                        displayName: "Tester One",
                        team: "RED",
                        joinedAt: "2026-12-19T12:00:02.000Z",
                        leftAt: null,
                    },
                    {
                        playerId: PLAYER_2_ID,
                        username: "tester2",
                        displayName: "Tester Two",
                        team: "BLUE",
                        joinedAt: "2026-12-19T12:00:02.000Z",
                        leftAt: null,
                    },
                ],
            },
        ],
        [
            MATCH_OTHER_ID,
            {
                matchId: MATCH_OTHER_ID,
                status: "COMPLETED",
                fieldId: "elliptical",
                redScore: 1,
                blueScore: 0,
                createdAt: "2026-12-19T13:00:00.000Z",
                startedAt: "2026-12-19T13:00:02.000Z",
                endedAt: "2026-12-19T13:05:02.000Z",
                participants: [
                    {
                        playerId: PLAYER_2_ID,
                        username: "tester2",
                        displayName: "Tester Two",
                        team: "RED",
                        joinedAt: "2026-12-19T13:00:02.000Z",
                        leftAt: null,
                    },
                    {
                        playerId: PLAYER_3_ID,
                        username: "tester3",
                        displayName: "Tester Three",
                        team: "BLUE",
                        joinedAt: "2026-12-19T13:00:02.000Z",
                        leftAt: null,
                    },
                ],
            },
        ],
    ]);

    public async findPlayerByUserId(
        userId: string
    ): Promise<{ id: string } | null> {
        return this.playersByUserId.get(userId) ?? null;
    }

    public async getPlayerMatchHistory(
        playerId: string,
        limit: number,
        offset: number
    ): Promise<MatchHistoryResponse> {
        const allForPlayer: MatchHistoryItem[] = Array.from(
            this.details.values()
        )
            .filter((m) => m.participants.some((p) => p.playerId === playerId))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((m) => ({
                matchId: m.matchId,
                status: m.status,
                fieldId: m.fieldId,
                redScore: m.redScore,
                blueScore: m.blueScore,
                playerTeam: m.participants.find((p) => p.playerId === playerId)!
                    .team,
                createdAt: m.createdAt,
                startedAt: m.startedAt,
                endedAt: m.endedAt,
                participants: m.participants.map((p) => ({
                    playerId: p.playerId,
                    username: p.username,
                    displayName: p.displayName,
                    team: p.team,
                })),
            }));

        const page = allForPlayer.slice(offset, offset + limit);

        return {
            matches: page,
            pagination: {
                limit,
                offset,
                total: allForPlayer.length,
                hasMore: offset + page.length < allForPlayer.length,
            },
        };
    }

    public async getMatchDetail(
        matchId: string
    ): Promise<MatchDetailResponse["match"] | null> {
        return this.details.get(matchId) ?? null;
    }
}

function makeHandler(store = new MockMatchReadStore()) {
    return createMatchesRequestHandler({
        store,
        validateToken: async (token) => {
            if (token === "token-user-1") {
                return {
                    id: USER_1_ID,
                    email: "u1@example.com",
                    name: "Tester One",
                };
            }
            if (token === "token-user-2") {
                return {
                    id: USER_2_ID,
                    email: "u2@example.com",
                    name: "Tester Two",
                };
            }
            if (token === "token-no-profile") {
                return {
                    id: USER_NO_PROFILE_ID,
                    email: "noprofile@example.com",
                    name: "No Profile",
                };
            }
            return null;
        },
    });
}

describe("Match History & Match Detail HTTP APIs", () => {
    it("rejects unauthenticated requests and users without a player profile", async () => {
        const handler = makeHandler();

        // Missing token
        const r1 = createMockReqRes({ url: "/api/matches" });
        await handler(r1.req, r1.res);
        assert.equal(r1.getResult().status, 401);

        // Invalid token
        const r2 = createMockReqRes({
            url: `/api/matches/${MATCH_1_ID}`,
            headers: { authorization: "Bearer bad-token" },
        });
        await handler(r2.req, r2.res);
        assert.equal(r2.getResult().status, 401);

        // Authenticated user without player profile
        const r3 = createMockReqRes({
            url: "/api/matches",
            headers: { authorization: "Bearer token-no-profile" },
        });
        await handler(r3.req, r3.res);
        assert.equal(r3.getResult().status, 404);
    });

    it("validates pagination parameters and enforces default and maximum limits", async () => {
        const handler = makeHandler();
        const authHeaders = { authorization: "Bearer token-user-1" };

        // Default pagination when omitted
        const defaults = createMockReqRes({
            url: "/api/matches",
            headers: authHeaders,
        });
        await handler(defaults.req, defaults.res);
        assert.equal(defaults.getResult().status, 200);
        const defaultBody = defaults.getResult().json<MatchHistoryResponse>();
        assert.equal(
            defaultBody.pagination.limit,
            DEFAULT_MATCH_HISTORY_LIMIT
        );
        assert.equal(defaultBody.pagination.offset, 0);

        // Invalid pagination values
        for (const query of [
            "limit=0",
            "limit=-5",
            "limit=abc",
            `limit=${MAX_MATCH_HISTORY_LIMIT + 1}`,
            "offset=-1",
            "offset=xyz",
        ]) {
            const bad = createMockReqRes({
                url: `/api/matches?${query}`,
                headers: authHeaders,
            });
            await handler(bad.req, bad.res);
            assert.equal(
                bad.getResult().status,
                400,
                `Expected 400 for query ${query}`
            );
        }
    });

    it("returns empty match history cleanly when player has no matches", async () => {
        const store = new MockMatchReadStore();
        store.details.clear();
        const handler = makeHandler(store);

        const r = createMockReqRes({
            url: "/api/matches",
            headers: { authorization: "Bearer token-user-1" },
        });
        await handler(r.req, r.res);
        assert.equal(r.getResult().status, 200);

        const body = r.getResult().json<MatchHistoryResponse>();
        assert.deepEqual(body.matches, []);
        assert.equal(body.pagination.total, 0);
        assert.equal(body.pagination.hasMore, false);
    });

    it("returns only the player's matches ordered newest-first with pagination", async () => {
        const handler = makeHandler();
        const authHeaders = { authorization: "Bearer token-user-1" };

        // Page 1: limit=2, offset=0 -> MATCH_3 (12:00), MATCH_2 (11:00)
        const page1 = createMockReqRes({
            url: "/api/matches?limit=2&offset=0",
            headers: authHeaders,
        });
        await handler(page1.req, page1.res);
        assert.equal(page1.getResult().status, 200);

        const p1Body = page1.getResult().json<MatchHistoryResponse>();
        assert.equal(p1Body.pagination.total, 3);
        assert.equal(p1Body.pagination.hasMore, true);
        assert.deepEqual(
            p1Body.matches.map((m) => m.matchId),
            [MATCH_3_ID, MATCH_2_ID]
        );
        assert.equal(p1Body.matches[0].playerTeam, "RED");
        assert.equal(p1Body.matches[0].fieldId, "elliptical");
        assert.equal(p1Body.matches[1].playerTeam, "BLUE");
        assert.equal(p1Body.matches[1].fieldId, "regular");

        // Page 2: limit=2, offset=2 -> MATCH_1 (10:00)
        const page2 = createMockReqRes({
            url: "/api/matches?limit=2&offset=2",
            headers: authHeaders,
        });
        await handler(page2.req, page2.res);
        assert.equal(page2.getResult().status, 200);

        const p2Body = page2.getResult().json<MatchHistoryResponse>();
        assert.equal(p2Body.pagination.total, 3);
        assert.equal(p2Body.pagination.hasMore, false);
        assert.deepEqual(
            p2Body.matches.map((m) => m.matchId),
            [MATCH_1_ID]
        );
        assert.equal(p2Body.matches[0].fieldId, "regular");
    });

    it("validates match UUID, handles 404 nonexistent match, and enforces 403 for non-participants", async () => {
        const handler = makeHandler();
        const authHeaders = { authorization: "Bearer token-user-1" };

        // Invalid UUID
        const invalidUuid = createMockReqRes({
            url: "/api/matches/not-a-valid-uuid",
            headers: authHeaders,
        });
        await handler(invalidUuid.req, invalidUuid.res);
        assert.equal(invalidUuid.getResult().status, 400);

        // Nonexistent match
        const missing = createMockReqRes({
            url: `/api/matches/${MATCH_MISSING_ID}`,
            headers: authHeaders,
        });
        await handler(missing.req, missing.res);
        assert.equal(missing.getResult().status, 404);

        // Non-participant trying to access MATCH_OTHER_ID (only PLAYER_2 & PLAYER_3)
        const forbidden = createMockReqRes({
            url: `/api/matches/${MATCH_OTHER_ID}`,
            headers: authHeaders,
        });
        await handler(forbidden.req, forbidden.res);
        assert.equal(forbidden.getResult().status, 403);
    });

    it("returns full match detail with participant info, teams, and timestamps for a participant", async () => {
        const handler = makeHandler();
        const r = createMockReqRes({
            url: `/api/matches/${MATCH_1_ID}`,
            headers: { authorization: "Bearer token-user-1" },
        });
        await handler(r.req, r.res);
        assert.equal(r.getResult().status, 200);

        const body = r.getResult().json<MatchDetailResponse>();
        assert.equal(body.match.matchId, MATCH_1_ID);
        assert.equal(body.match.status, "COMPLETED");
        assert.equal(body.match.fieldId, "regular");
        assert.equal(body.match.redScore, 2);
        assert.equal(body.match.blueScore, 1);
        assert.equal(body.match.participants.length, 2);

        // Elliptical match detail also returns fieldId: "elliptical"
        const rEll = createMockReqRes({
            url: `/api/matches/${MATCH_3_ID}`,
            headers: { authorization: "Bearer token-user-1" },
        });
        await handler(rEll.req, rEll.res);
        assert.equal(rEll.getResult().status, 200);
        const ellBody = rEll.getResult().json<MatchDetailResponse>();
        assert.equal(ellBody.match.matchId, MATCH_3_ID);
        assert.equal(ellBody.match.fieldId, "elliptical");

        const redPlayer = body.match.participants.find(
            (p) => p.playerId === PLAYER_1_ID
        );
        const bluePlayer = body.match.participants.find(
            (p) => p.playerId === PLAYER_2_ID
        );
        assert.deepEqual(redPlayer, {
            playerId: PLAYER_1_ID,
            username: "tester1",
            displayName: "Tester One",
            team: "RED",
            joinedAt: "2026-12-19T10:00:05.000Z",
            leftAt: null,
        });
        assert.deepEqual(bluePlayer, {
            playerId: PLAYER_2_ID,
            username: "tester2",
            displayName: "Tester Two",
            team: "BLUE",
            joinedAt: "2026-12-19T10:00:05.000Z",
            leftAt: "2026-12-19T10:04:00.000Z",
        });
    });

    it("returns 405 for unsupported HTTP methods and 404 for unknown subpaths", async () => {
        const handler = makeHandler();
        const authHeaders = { authorization: "Bearer token-user-1" };

        const postRes = createMockReqRes({
            method: "POST",
            url: "/api/matches",
            headers: authHeaders,
        });
        await handler(postRes.req, postRes.res);
        assert.equal(postRes.getResult().status, 405);

        const nestedRes = createMockReqRes({
            method: "GET",
            url: `/api/matches/${MATCH_1_ID}/extra`,
            headers: authHeaders,
        });
        await handler(nestedRes.req, nestedRes.res);
        assert.equal(nestedRes.getResult().status, 404);
    });

    it("DrizzleMatchReadStore selects matches.fieldId and normalizes elliptical, regular, and legacy/unknown DB values", async () => {
        const now = new Date("2026-12-20T10:00:00.000Z");
        const queuedResults: unknown[][] = [
            // getPlayerMatchHistory: 1. count, 2. pageRows, 3. participantRows
            [{ count: 3 }],
            [
                {
                    matchId: MATCH_3_ID,
                    status: "COMPLETED",
                    fieldId: "elliptical",
                    redScore: 4,
                    blueScore: 2,
                    playerTeam: "RED",
                    createdAt: now,
                    startedAt: now,
                    endedAt: now,
                },
                {
                    matchId: MATCH_1_ID,
                    status: "COMPLETED",
                    fieldId: "regular",
                    redScore: 2,
                    blueScore: 1,
                    playerTeam: "RED",
                    createdAt: now,
                    startedAt: now,
                    endedAt: now,
                },
                {
                    matchId: MATCH_2_ID,
                    status: "COMPLETED",
                    // Legacy / unrecognized value normalizes cleanly to "regular"
                    fieldId: "legacy_unknown_field",
                    redScore: 1,
                    blueScore: 1,
                    playerTeam: "BLUE",
                    createdAt: now,
                    startedAt: now,
                    endedAt: now,
                },
            ],
            [
                {
                    matchId: MATCH_3_ID,
                    playerId: PLAYER_1_ID,
                    team: "RED",
                    username: "tester1",
                    displayName: "Tester One",
                },
            ],
            // getMatchDetail (elliptical): 4. matchRow, 5. participantRows
            [
                {
                    matchId: MATCH_3_ID,
                    status: "COMPLETED",
                    fieldId: "elliptical",
                    redScore: 4,
                    blueScore: 2,
                    createdAt: now,
                    startedAt: now,
                    endedAt: now,
                },
            ],
            [
                {
                    playerId: PLAYER_1_ID,
                    username: "tester1",
                    displayName: "Tester One",
                    team: "RED",
                    joinedAt: now,
                    leftAt: null,
                },
            ],
            // getMatchDetail (legacy/unknown): 6. matchRow, 7. participantRows
            [
                {
                    matchId: MATCH_2_ID,
                    status: "COMPLETED",
                    fieldId: "",
                    redScore: 1,
                    blueScore: 1,
                    createdAt: now,
                    startedAt: now,
                    endedAt: now,
                },
            ],
            [],
        ];

        const selectedShapes: Record<string, unknown>[] = [];
        const makeQuery = () => {
            const chain: Record<string, unknown> = {};
            const passthrough = () => chain;
            chain.from = passthrough;
            chain.innerJoin = passthrough;
            chain.where = passthrough;
            chain.orderBy = passthrough;
            chain.limit = passthrough;
            chain.offset = passthrough;
            chain.then = (resolve: (v: unknown) => void) =>
                resolve(queuedResults.shift() ?? []);
            return chain;
        };

        const fakeDb = {
            select(shape: Record<string, unknown>) {
                selectedShapes.push(shape);
                return makeQuery();
            },
        };

        const readStore = new DrizzleMatchReadStore(fakeDb as never);

        const history = await readStore.getPlayerMatchHistory(PLAYER_1_ID, 20, 0);
        assert.equal(history.matches.length, 3);
        assert.equal(history.matches[0].fieldId, "elliptical");
        assert.equal(history.matches[1].fieldId, "regular");
        assert.equal(history.matches[2].fieldId, "regular");
        assert.ok("fieldId" in selectedShapes[1], "History query must select matches.fieldId");

        const ellDetail = await readStore.getMatchDetail(MATCH_3_ID);
        assert.equal(ellDetail?.fieldId, "elliptical");
        assert.ok("fieldId" in selectedShapes[3], "Detail query must select matches.fieldId");

        const legacyDetail = await readStore.getMatchDetail(MATCH_2_ID);
        assert.equal(legacyDetail?.fieldId, "regular");
    });
});
