import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
    type MatchArchiveRecord,
} from "./MatchManager.ts";
import { MatchPersistenceService } from "./MatchPersistenceService.ts";
import type {
    FinalizeMatchWriteResult,
    MatchPersistenceStore,
    MatchStartWriteInput,
    ParticipantRejoinWriteInput,
} from "../db/matchRepository.ts";

interface StoredMatchRow {
    id: string;
    status: "WAITING" | "PLAYING" | "COMPLETED" | "ABANDONED";
    redScore: number;
    blueScore: number;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
}

interface StoredParticipantRow {
    matchId: string;
    playerId: string;
    team: "RED" | "BLUE";
    joinedAt: Date;
    leftAt: Date | null;
}

class InMemoryMatchStore implements MatchPersistenceStore {
    public readonly matches = new Map<string, StoredMatchRow>();
    public readonly participants = new Map<string, StoredParticipantRow>();
    public readonly eventLog: string[] = [];

    public startDelayMs = 0;
    public failStartCount = 0;
    public failFinalizeCount = 0;
    public failFinalizeError: Error | null = null;
    public finalizeCalls = 0;

    private participantKey(matchId: string, playerId: string): string {
        return `${matchId}:${playerId}`;
    }

    public async writeMatchStart(input: MatchStartWriteInput): Promise<void> {
        this.eventLog.push(`start:begin:${input.matchId}`);
        if (this.startDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.startDelayMs));
        }

        if (this.failStartCount > 0) {
            this.failStartCount--;
            throw new Error("Simulated transient DB failure on start");
        }

        if (!this.matches.has(input.matchId)) {
            this.matches.set(input.matchId, {
                id: input.matchId,
                status: "PLAYING",
                redScore: input.redScore,
                blueScore: input.blueScore,
                createdAt: input.createdAt,
                startedAt: input.startedAt,
                endedAt: null,
            });
        }

        for (const p of input.participants) {
            const key = this.participantKey(input.matchId, p.playerId);
            if (!this.participants.has(key)) {
                this.participants.set(key, {
                    matchId: input.matchId,
                    playerId: p.playerId,
                    team: p.team,
                    joinedAt: p.joinedAt,
                    leftAt: null,
                });
            }
        }

        this.eventLog.push(`start:end:${input.matchId}`);
    }

    public async writeParticipantLeft(
        matchId: string,
        playerId: string,
        leftAt: Date
    ): Promise<void> {
        this.eventLog.push(`left:${matchId}:${playerId}`);
        const key = this.participantKey(matchId, playerId);
        const existing = this.participants.get(key);
        if (existing) {
            existing.leftAt = leftAt;
        }
    }

    public async writeParticipantRejoined(
        matchId: string,
        participant: ParticipantRejoinWriteInput
    ): Promise<void> {
        this.eventLog.push(`rejoin:${matchId}:${participant.playerId}`);
        const key = this.participantKey(matchId, participant.playerId);
        const existing = this.participants.get(key);
        if (existing) {
            existing.leftAt = null;
        } else {
            this.participants.set(key, {
                matchId,
                playerId: participant.playerId,
                team: participant.team,
                joinedAt: participant.joinedAt,
                leftAt: null,
            });
        }
    }

    public async writeMatchFinalized(
        archive: MatchArchiveRecord
    ): Promise<FinalizeMatchWriteResult> {
        this.finalizeCalls++;
        this.eventLog.push(`finalize:begin:${archive.matchId}`);

        if (this.failFinalizeCount > 0) {
            this.failFinalizeCount--;
            throw (
                this.failFinalizeError ??
                new Error("Simulated transient DB failure on finalize")
            );
        }

        const existing = this.matches.get(archive.matchId);
        if (
            existing &&
            (existing.status === "COMPLETED" || existing.status === "ABANDONED")
        ) {
            this.eventLog.push(`finalize:noop:${archive.matchId}`);
            return { applied: false, alreadyFinalized: true };
        }

        const status =
            archive.status === "COMPLETED" ? "COMPLETED" : "ABANDONED";
        this.matches.set(archive.matchId, {
            id: archive.matchId,
            status,
            redScore: archive.redScore,
            blueScore: archive.blueScore,
            createdAt: archive.createdAt,
            startedAt: archive.startedAt,
            endedAt: archive.endedAt ?? new Date(),
        });

        for (const p of archive.participants) {
            const key = this.participantKey(archive.matchId, p.playerId);
            this.participants.set(key, {
                matchId: archive.matchId,
                playerId: p.playerId,
                team: p.team,
                joinedAt: p.joinedAt,
                leftAt: p.leftAt,
            });
        }

        this.eventLog.push(`finalize:end:${archive.matchId}`);
        return { applied: true, alreadyFinalized: false };
    }
}

function makePlayer(index: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000000${index}`,
        userId: `11111111-1111-4111-8111-11111111111${index}`,
        username: `player_${index}`,
        displayName: `Player ${index}`,
    };
}

const noopLogger = {
    error: () => {},
    warn: () => {},
};

const instantSleep = async () => {};

describe("MatchPersistenceService", () => {
    it("persists match start, batch participants, departure, reconnection, and duplicate participant handling", async () => {
        const store = new InMemoryMatchStore();
        const persistence = new MatchPersistenceService({
            store,
            sleep: instantSleep,
            logger: noopLogger,
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = manager.createMatch();
        manager.addPlayer(created.matchId, p1);
        manager.addPlayer(created.matchId, p2);
        const started = manager.startMatch(created.matchId);

        assert.equal(await persistence.recordMatchStart(started), true);
        // Duplicate start call must not duplicate participants or match
        assert.equal(await persistence.recordMatchStart(started), true);

        const matchRow = store.matches.get(created.matchId);
        assert.ok(matchRow);
        assert.equal(matchRow.status, "PLAYING");
        assert.equal(store.participants.size, 2);

        // Participant departs -> leftAt recorded
        const leftAt = new Date();
        assert.equal(
            await persistence.recordParticipantLeft(
                created.matchId,
                p2.playerId,
                leftAt
            ),
            true
        );
        assert.equal(
            store.participants.get(`${created.matchId}:${p2.playerId}`)?.leftAt?.getTime(),
            leftAt.getTime()
        );

        // Participant reconnects -> leftAt cleared, still 2 total participant rows
        assert.equal(
            await persistence.recordParticipantRejoined(created.matchId, {
                playerId: p2.playerId,
                username: p2.username,
                displayName: p2.displayName,
                team: "BLUE",
                joinedAt: new Date(started.startedAt!),
                leftAt: null,
                connected: true,
            }),
            true
        );
        assert.equal(
            store.participants.get(`${created.matchId}:${p2.playerId}`)?.leftAt,
            null
        );
        assert.equal(store.participants.size, 2);
    });

    it("serializes per-match writes so start completes before leave and finalization", async () => {
        const store = new InMemoryMatchStore();
        store.startDelayMs = 25;

        const persistence = new MatchPersistenceService({
            store,
            sleep: instantSleep,
            logger: noopLogger,
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = manager.createMatch();
        manager.addPlayer(created.matchId, p1);
        manager.addPlayer(created.matchId, p2);
        const started = manager.startMatch(created.matchId);
        manager.tickMatch(created.matchId, 0.6);
        const archive = manager.getFinishedMatch(created.matchId)!;

        // Fire start, leave, and finalize concurrently without awaiting between them
        const [startOk, leftOk, finalizeOk] = await Promise.all([
            persistence.recordMatchStart(started),
            persistence.recordParticipantLeft(
                created.matchId,
                p2.playerId,
                new Date()
            ),
            persistence.finalizeMatch(archive),
        ]);

        assert.equal(startOk, true);
        assert.equal(leftOk, true);
        assert.equal(finalizeOk, true);

        const startEndIdx = store.eventLog.indexOf(
            `start:end:${created.matchId}`
        );
        const leftIdx = store.eventLog.indexOf(
            `left:${created.matchId}:${p2.playerId}`
        );
        const finalizeBeginIdx = store.eventLog.indexOf(
            `finalize:begin:${created.matchId}`
        );

        assert.ok(startEndIdx >= 0 && startEndIdx < leftIdx);
        assert.ok(leftIdx < finalizeBeginIdx);
        assert.equal(store.matches.get(created.matchId)?.status, "COMPLETED");
        assert.equal(persistence.getPendingQueueCount(), 0);
    });

    it("makes finalization idempotent and prevents double finalization", async () => {
        const store = new InMemoryMatchStore();
        const released: string[] = [];
        const persistence = new MatchPersistenceService({
            store,
            sleep: instantSleep,
            logger: noopLogger,
            onArchivePersisted: (id) => released.push(id),
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = manager.createMatch();
        manager.addPlayer(created.matchId, p1);
        manager.addPlayer(created.matchId, p2);
        manager.startMatch(created.matchId);
        manager.tickMatch(created.matchId, 0.6);

        const archive = manager.getFinishedMatch(created.matchId)!;

        assert.equal(await persistence.finalizeMatch(archive), true);
        assert.equal(await persistence.finalizeMatch(archive), true);

        // Store was only called once and archive released once
        assert.equal(store.finalizeCalls, 1);
        assert.deepEqual(released, [created.matchId]);

        // Even a fresh persistence service instance hitting the store won't overwrite terminal status
        const conflictingArchive: MatchArchiveRecord = {
            ...archive,
            status: "ABANDONED",
            redScore: 99,
        };
        const secondResult = await store.writeMatchFinalized(conflictingArchive);
        assert.equal(secondResult.alreadyFinalized, true);
        assert.equal(store.matches.get(created.matchId)?.status, "COMPLETED");
        assert.equal(store.matches.get(created.matchId)?.redScore, 0);
    });

    it("retries transient DB errors with exponential backoff and recovers if initial start failed", async () => {
        const store = new InMemoryMatchStore();
        const retryDelays: number[] = [];

        // Exhaust all retries on start (4 attempts), then fail twice on finalize before succeeding
        store.failStartCount = 10;
        store.failFinalizeCount = 2;

        const persistence = new MatchPersistenceService({
            store,
            maxRetries: 3,
            baseDelayMs: 100,
            maxDelayMs: 1_000,
            sleep: async (ms) => {
                retryDelays.push(ms);
            },
            logger: noopLogger,
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = manager.createMatch();
        manager.addPlayer(created.matchId, p1);
        manager.addPlayer(created.matchId, p2);
        const started = manager.startMatch(created.matchId);

        const startOk = await persistence.recordMatchStart(started);
        assert.equal(startOk, false);
        assert.equal(store.matches.has(created.matchId), false);
        assert.deepEqual(retryDelays.slice(0, 3), [100, 200, 400]);

        // Finalization recovers by upserting the match + all participants from archive
        manager.tickMatch(created.matchId, 0.6);
        const archive = manager.getFinishedMatch(created.matchId)!;
        const finalizeOk = await persistence.finalizeMatch(archive);

        assert.equal(finalizeOk, true);
        assert.equal(store.matches.get(created.matchId)?.status, "COMPLETED");
        assert.equal(store.participants.size, 2);
        assert.deepEqual(retryDelays.slice(3), [100, 200]);
    });

    it("retains MatchManager archive when DB finalization fails and releases it only after retry succeeds", async () => {
        const store = new InMemoryMatchStore();
        store.failFinalizeCount = 10; // Force first finalizeMatch to exhaust retries

        let persistence!: MatchPersistenceService;
        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
            hooks: {
                onMatchCompleted: (_summary, archive) => {
                    void persistence.finalizeMatch(archive);
                },
            },
        });

        persistence = new MatchPersistenceService({
            store,
            maxRetries: 2,
            sleep: instantSleep,
            logger: noopLogger,
            onArchivePersisted: (matchId) => {
                manager.releaseFinishedMatch(matchId);
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const created = manager.createMatch();
        manager.addPlayer(created.matchId, p1);
        manager.addPlayer(created.matchId, p2);
        manager.startMatch(created.matchId);

        // Simulation completes synchronously without being blocked by DB failure
        const finalSnap = manager.tickMatch(created.matchId, 0.6);
        assert.equal(finalSnap?.phase, "FINISHED");
        assert.equal(manager.getActiveMatchCount(), 0);

        // Wait for async persistence retries to settle
        await new Promise((r) => setTimeout(r, 10));

        // Archive MUST still be retained in both MatchManager and failedFinalizations
        assert.ok(manager.getFinishedMatch(created.matchId) !== null);
        assert.equal(persistence.getFailedFinalizations().length, 1);

        // Now DB recovers -> retryFailedFinalizations succeeds and releases archive
        store.failFinalizeCount = 0;
        const retryResult = await persistence.retryFailedFinalizations();
        assert.deepEqual(retryResult.succeeded, [created.matchId]);
        assert.deepEqual(retryResult.stillFailed, []);
        assert.equal(persistence.getFailedFinalizations().length, 0);
        assert.equal(manager.getFinishedMatch(created.matchId), null);
        assert.equal(store.matches.get(created.matchId)?.status, "COMPLETED");
    });

    it("periodically retries failed finalizations via background timer, prevents overlap, and caps permanent failures", async () => {
        const store = new InMemoryMatchStore();
        store.failFinalizeCount = 100; // Fail initially

        const infoLogs: string[] = [];
        const released: string[] = [];

        const persistence = new MatchPersistenceService({
            store,
            maxRetries: 0,
            retryIntervalMs: 20,
            maxBackgroundRetryCycles: 2,
            sleep: instantSleep,
            onArchivePersisted: (id) => released.push(id),
            logger: {
                info: (msg) => infoLogs.push(msg),
                warn: () => {},
                error: () => {},
            },
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        // Match A: fails initially, then recovers during background retry
        const matchA = manager.createMatch();
        manager.addPlayer(matchA.matchId, p1);
        manager.addPlayer(matchA.matchId, p2);
        manager.startMatch(matchA.matchId);
        manager.tickMatch(matchA.matchId, 0.6);
        const archiveA = manager.getFinishedMatch(matchA.matchId)!;

        assert.equal(await persistence.finalizeMatch(archiveA), false);
        assert.equal(persistence.getStats().failedFinalizations, 1);

        // Recover DB and start background retry timer
        store.failFinalizeCount = 0;
        persistence.startBackgroundRetry();
        await new Promise((r) => setTimeout(r, 60));
        persistence.stopBackgroundRetry();

        assert.deepEqual(released, [matchA.matchId]);
        assert.equal(persistence.getStats().failedFinalizations, 0);
        assert.equal(persistence.getStats().recoveredFinalizations, 1);
        assert.ok(infoLogs.some((m) => m.includes("recovered")));

        // Match B: permanently fails after maxBackgroundRetryCycles = 2
        const matchB = manager.createMatch();
        manager.addPlayer(matchB.matchId, p1);
        manager.addPlayer(matchB.matchId, p2);
        manager.startMatch(matchB.matchId);
        manager.tickMatch(matchB.matchId, 0.6);
        const archiveB = manager.getFinishedMatch(matchB.matchId)!;

        store.failFinalizeCount = 100;
        assert.equal(await persistence.finalizeMatch(archiveB), false);

        // Run 2 background cycles -> marked permanentlyFailed, 3rd cycle skips it
        await persistence.runBackgroundRetryCycle();
        await persistence.runBackgroundRetryCycle();
        assert.equal(persistence.getStats().permanentlyFailedFinalizations, 1);

        const thirdCycle = await persistence.retryFailedFinalizations();
        assert.deepEqual(thirdCycle.skipped, [matchB.matchId]);
    });

    it("prevents overlapping background retry cycles", async () => {
        const store = new InMemoryMatchStore();
        store.failFinalizeCount = 1;

        const persistence = new MatchPersistenceService({
            store,
            maxRetries: 0,
            sleep: instantSleep,
            logger: noopLogger,
        });

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = manager.createMatch();
        manager.addPlayer(match.matchId, p1);
        manager.addPlayer(match.matchId, p2);
        manager.startMatch(match.matchId);
        manager.tickMatch(match.matchId, 0.6);
        const archive = manager.getFinishedMatch(match.matchId)!;

        // First finalize fails so it enters failedFinalizations
        assert.equal(await persistence.finalizeMatch(archive), false);

        // Slow down store.writeMatchFinalized to test concurrent cycle overlap
        const origWrite = store.writeMatchFinalized.bind(store);
        store.writeMatchFinalized = async (arch) => {
            await new Promise((r) => setTimeout(r, 30));
            return origWrite(arch);
        };

        const [cycle1, cycle2] = await Promise.all([
            persistence.runBackgroundRetryCycle(),
            persistence.runBackgroundRetryCycle(),
        ]);

        assert.equal(cycle1, true);
        assert.equal(cycle2, false);
        assert.equal(persistence.getStats().failedFinalizations, 0);
    });
});
