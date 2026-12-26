import { and, eq, inArray, sql } from "drizzle-orm";
import type { Team } from "../../../shared/game/game/PlayerData.ts";
import {
    isBotPlayerId,
    type MatchArchiveRecord,
} from "../match/MatchManager.ts";
import type { db as DefaultDb } from "./client.ts";
import { matches, matchPlayers } from "./schema.ts";

export interface MatchStartWriteInput {
    matchId: string;
    createdAt: Date;
    startedAt: Date;
    redScore: number;
    blueScore: number;
    participants: readonly {
        playerId: string;
        team: Team;
        joinedAt: Date;
    }[];
}

export interface ParticipantRejoinWriteInput {
    playerId: string;
    team: Team;
    joinedAt: Date;
}

export interface FinalizeMatchWriteResult {
    applied: boolean;
    alreadyFinalized: boolean;
}

export interface MatchPersistenceStore {
    writeMatchStart(input: MatchStartWriteInput): Promise<void>;
    writeParticipantLeft(
        matchId: string,
        playerId: string,
        leftAt: Date
    ): Promise<void>;
    writeParticipantRejoined(
        matchId: string,
        participant: ParticipantRejoinWriteInput
    ): Promise<void>;
    writeMatchFinalized(
        archive: MatchArchiveRecord
    ): Promise<FinalizeMatchWriteResult>;
}

export class DrizzleMatchPersistenceStore implements MatchPersistenceStore {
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

    public async writeMatchStart(input: MatchStartWriteInput): Promise<void> {
        const dbClient = await this.getDb();
        await dbClient.transaction(async (tx) => {
            await tx
                .insert(matches)
                .values({
                    id: input.matchId,
                    status: "PLAYING",
                    redScore: Math.max(0, input.redScore),
                    blueScore: Math.max(0, input.blueScore),
                    createdAt: input.createdAt,
                    startedAt: input.startedAt,
                    endedAt: null,
                })
                .onConflictDoNothing({ target: matches.id });

            const humanParticipants = input.participants.filter(
                (p) => !isBotPlayerId(p.playerId)
            );
            if (humanParticipants.length > 0) {
                await tx
                    .insert(matchPlayers)
                    .values(
                        humanParticipants.map((p) => ({
                            matchId: input.matchId,
                            playerId: p.playerId,
                            team: p.team,
                            joinedAt: p.joinedAt,
                            leftAt: null,
                        }))
                    )
                    .onConflictDoNothing({
                        target: [matchPlayers.matchId, matchPlayers.playerId],
                    });
            }
        });
    }

    public async writeParticipantLeft(
        matchId: string,
        playerId: string,
        leftAt: Date
    ): Promise<void> {
        if (isBotPlayerId(playerId)) {
            return;
        }
        const dbClient = await this.getDb();
        await dbClient
            .update(matchPlayers)
            .set({ leftAt })
            .where(
                and(
                    eq(matchPlayers.matchId, matchId),
                    eq(matchPlayers.playerId, playerId)
                )
            );
    }

    public async writeParticipantRejoined(
        matchId: string,
        participant: ParticipantRejoinWriteInput
    ): Promise<void> {
        if (isBotPlayerId(participant.playerId)) {
            return;
        }
        const dbClient = await this.getDb();
        await dbClient
            .insert(matchPlayers)
            .values({
                matchId,
                playerId: participant.playerId,
                team: participant.team,
                joinedAt: participant.joinedAt,
                leftAt: null,
            })
            .onConflictDoUpdate({
                target: [matchPlayers.matchId, matchPlayers.playerId],
                set: { leftAt: null },
            });
    }

    public async writeMatchFinalized(
        archive: MatchArchiveRecord
    ): Promise<FinalizeMatchWriteResult> {
        const terminalStatus =
            archive.status === "COMPLETED" ? "COMPLETED" : "ABANDONED";
        const startedAt = archive.startedAt;
        const rawEndedAt = archive.endedAt ?? new Date();
        // Enforce CHECK (started_at IS NULL OR ended_at IS NULL OR ended_at >= started_at)
        const safeEndedAt =
            startedAt && rawEndedAt.getTime() < startedAt.getTime()
                ? new Date(startedAt.getTime())
                : rawEndedAt;

        const redScore = Math.max(0, archive.redScore);
        const blueScore = Math.max(0, archive.blueScore);

        const dbClient = await this.getDb();
        return dbClient.transaction(async (tx) => {
            // Upsert handles both normal start->finish and recovery when initial start write failed.
            // setWhere guarantees an already-finalized match is never overwritten.
            const updatedRows = await tx
                .insert(matches)
                .values({
                    id: archive.matchId,
                    status: terminalStatus,
                    redScore,
                    blueScore,
                    createdAt: archive.createdAt,
                    startedAt,
                    endedAt: safeEndedAt,
                })
                .onConflictDoUpdate({
                    target: matches.id,
                    set: {
                        status: terminalStatus,
                        redScore,
                        blueScore,
                        startedAt,
                        endedAt: safeEndedAt,
                    },
                    setWhere: inArray(matches.status, ["WAITING", "PLAYING"]),
                })
                .returning({ id: matches.id });

            if (updatedRows.length === 0) {
                return { applied: false, alreadyFinalized: true };
            }

            const humanParticipants = archive.participants.filter(
                (p) => !p.isBot && !isBotPlayerId(p.playerId)
            );
            if (humanParticipants.length > 0) {
                await tx
                    .insert(matchPlayers)
                    .values(
                        humanParticipants.map((p) => ({
                            matchId: archive.matchId,
                            playerId: p.playerId,
                            team: p.team,
                            joinedAt: p.joinedAt,
                            leftAt: p.leftAt,
                        }))
                    )
                    .onConflictDoUpdate({
                        target: [matchPlayers.matchId, matchPlayers.playerId],
                        set: {
                            leftAt: sql`excluded.left_at`,
                        },
                    });
            }

            return { applied: true, alreadyFinalized: false };
        });
    }
}
