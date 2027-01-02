import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { normalizeFieldId } from "../../../shared/game/objects/createField.ts";
import type {
    MatchDetailParticipant,
    MatchDetailResponse,
    MatchHistoryItem,
    MatchHistoryParticipant,
    MatchHistoryResponse,
} from "../../../shared/protocol.ts";
import type { db as DefaultDb } from "./client.ts";
import { matches, matchPlayers, players } from "./schema.ts";
import { withTransientDbRetry } from "../net/dnsResilience.ts";

export interface MatchReadStore {
    findPlayerByUserId(userId: string): Promise<{ id: string } | null>;
    getPlayerMatchHistory(
        playerId: string,
        limit: number,
        offset: number
    ): Promise<MatchHistoryResponse>;
    getMatchDetail(matchId: string): Promise<MatchDetailResponse["match"] | null>;
}

export class DrizzleMatchReadStore implements MatchReadStore {
    private dbClient: typeof DefaultDb | null;

    constructor(dbClient?: typeof DefaultDb) {
        this.dbClient = dbClient ?? null;
    }

    private async getDb(): Promise<typeof DefaultDb> {
        if (!this.dbClient) {
            const clientModule = await import("./client.ts");
            this.dbClient = clientModule.db;
        }
        return this.dbClient;
    }

    public async findPlayerByUserId(
        userId: string
    ): Promise<{ id: string } | null> {
        const db = await this.getDb();
        return withTransientDbRetry(async () => {
            const [player] = await db
                .select({ id: players.id })
                .from(players)
                .where(eq(players.userId, userId))
                .limit(1);

            return player ?? null;
        });
    }

    public async getPlayerMatchHistory(
        playerId: string,
        limit: number,
        offset: number
    ): Promise<MatchHistoryResponse> {
        const db = await this.getDb();
        return withTransientDbRetry(async () => {
            const [countRow] = await db
                .select({ count: sql<number>`count(*)::int` })
                .from(matchPlayers)
                .where(eq(matchPlayers.playerId, playerId));

            const total = countRow?.count ?? 0;

            if (total === 0 || offset >= total) {
                return {
                    matches: [],
                    pagination: {
                        limit,
                        offset,
                        total,
                        hasMore: false,
                    },
                };
            }

            const pageRows = await db
                .select({
                    matchId: matches.id,
                    status: matches.status,
                    fieldId: matches.fieldId,
                    redScore: matches.redScore,
                    blueScore: matches.blueScore,
                    playerTeam: matchPlayers.team,
                    createdAt: matches.createdAt,
                    startedAt: matches.startedAt,
                    endedAt: matches.endedAt,
                })
                .from(matchPlayers)
                .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
                .where(eq(matchPlayers.playerId, playerId))
                .orderBy(desc(matches.createdAt), desc(matches.id))
                .limit(limit)
                .offset(offset);

            const matchIds = pageRows.map((row) => row.matchId);
            const participantsByMatchId = new Map<
                string,
                MatchHistoryParticipant[]
            >();

            if (matchIds.length > 0) {
                const participantRows = await db
                    .select({
                        matchId: matchPlayers.matchId,
                        playerId: matchPlayers.playerId,
                        team: matchPlayers.team,
                        username: players.username,
                        displayName: players.displayName,
                    })
                    .from(matchPlayers)
                    .innerJoin(players, eq(players.id, matchPlayers.playerId))
                    .where(inArray(matchPlayers.matchId, matchIds))
                    .orderBy(asc(matchPlayers.team), asc(matchPlayers.joinedAt));

                for (const row of participantRows) {
                    const list = participantsByMatchId.get(row.matchId) ?? [];
                    list.push({
                        playerId: row.playerId,
                        username: row.username,
                        displayName: row.displayName,
                        team: row.team,
                    });
                    participantsByMatchId.set(row.matchId, list);
                }
            }

            const items: MatchHistoryItem[] = pageRows.map((row) => ({
                matchId: row.matchId,
                status: row.status,
                fieldId: normalizeFieldId(row.fieldId),
                redScore: row.redScore,
                blueScore: row.blueScore,
                playerTeam: row.playerTeam,
                createdAt: row.createdAt.toISOString(),
                startedAt: row.startedAt ? row.startedAt.toISOString() : null,
                endedAt: row.endedAt ? row.endedAt.toISOString() : null,
                participants: participantsByMatchId.get(row.matchId) ?? [],
            }));

            return {
                matches: items,
                pagination: {
                    limit,
                    offset,
                    total,
                    hasMore: offset + items.length < total,
                },
            };
        });
    }

    public async getMatchDetail(
        matchId: string
    ): Promise<MatchDetailResponse["match"] | null> {
        const db = await this.getDb();
        return withTransientDbRetry(async () => {
            const [matchRow] = await db
                .select({
                    matchId: matches.id,
                    status: matches.status,
                    fieldId: matches.fieldId,
                    redScore: matches.redScore,
                    blueScore: matches.blueScore,
                    createdAt: matches.createdAt,
                    startedAt: matches.startedAt,
                    endedAt: matches.endedAt,
                })
                .from(matches)
                .where(eq(matches.id, matchId))
                .limit(1);

            if (!matchRow) {
                return null;
            }

            const participantRows = await db
                .select({
                    playerId: matchPlayers.playerId,
                    username: players.username,
                    displayName: players.displayName,
                    team: matchPlayers.team,
                    joinedAt: matchPlayers.joinedAt,
                    leftAt: matchPlayers.leftAt,
                })
                .from(matchPlayers)
                .innerJoin(players, eq(players.id, matchPlayers.playerId))
                .where(eq(matchPlayers.matchId, matchId))
                .orderBy(asc(matchPlayers.team), asc(matchPlayers.joinedAt));

            const participants: MatchDetailParticipant[] = participantRows.map(
                (row) => ({
                    playerId: row.playerId,
                    username: row.username,
                    displayName: row.displayName,
                    team: row.team,
                    joinedAt: row.joinedAt.toISOString(),
                    leftAt: row.leftAt ? row.leftAt.toISOString() : null,
                })
            );

            return {
                matchId: matchRow.matchId,
                status: matchRow.status,
                fieldId: normalizeFieldId(matchRow.fieldId),
                redScore: matchRow.redScore,
                blueScore: matchRow.blueScore,
                createdAt: matchRow.createdAt.toISOString(),
                startedAt: matchRow.startedAt
                    ? matchRow.startedAt.toISOString()
                    : null,
                endedAt: matchRow.endedAt ? matchRow.endedAt.toISOString() : null,
                participants,
            };
        });
    }
}
