import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
    type MatchArchiveRecord,
} from "./MatchManager.ts";

function makePlayer(index: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000000${index}`,
        userId: `11111111-1111-4111-8111-11111111111${index}`,
        username: `player_${index}`,
        displayName: `Player ${index}`,
    };
}

describe("MatchManager", () => {
    it("enforces WAITING -> PLAYING -> COMPLETED lifecycle and preserves archive after cleanup", () => {
        const completedArchives: MatchArchiveRecord[] = [];
        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 1,
            autoTick: false,
            hooks: {
                onMatchCompleted: (_summary, archive) => {
                    completedArchives.push(archive);
                },
            },
        });

        const created = manager.createMatch();
        assert.equal(created.status, "WAITING");
        assert.match(
            created.matchId,
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        );
        assert.equal(created.startedAt, null);
        assert.equal(created.endedAt, null);

        // WAITING match must not tick or accept inputs
        assert.equal(manager.tickMatch(created.matchId, 0.5), null);

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        manager.addPlayer(created.matchId, p1);
        assert.equal(manager.canStartMatch(created.matchId), false);
        assert.throws(() => manager.startMatch(created.matchId), /At least 2 players/);

        manager.addPlayer(created.matchId, p2);
        assert.equal(manager.canStartMatch(created.matchId), true);

        const started = manager.startMatch(created.matchId);
        assert.equal(started.status, "PLAYING");
        assert.ok(started.startedAt !== null);
        assert.equal(started.endedAt, null);

        // Inputs accepted while PLAYING
        assert.equal(
            manager.updatePlayerInput(p1.playerId, {
                up: true,
                down: false,
                left: false,
                right: false,
                kick: false,
            }),
            true
        );

        // Step simulation past 1s duration
        manager.tickMatch(created.matchId, 0.6);
        const finalSnap = manager.tickMatch(created.matchId, 0.5);
        assert.ok(finalSnap !== null);
        assert.equal(finalSnap.phase, "FINISHED");

        // Match is cleaned up from activeMatches but archived for M5 persistence
        assert.equal(manager.getActiveMatchCount(), 0);
        assert.equal(completedArchives.length, 1);

        const archive = manager.getFinishedMatch(created.matchId);
        assert.ok(archive !== null);
        assert.equal(archive.status, "COMPLETED");
        assert.ok(archive.startedAt !== null);
        assert.ok(archive.endedAt !== null);
        assert.equal(archive.participants.length, 2);

        // Completed match must not accept further inputs or ticks
        assert.equal(
            manager.updatePlayerInput(p1.playerId, {
                up: true,
                down: false,
                left: false,
                right: false,
                kick: true,
            }),
            false
        );
        assert.equal(manager.tickMatch(created.matchId, 0.1), null);
    });

    it("assigns balanced teams even after player disconnects and blocks simultaneous active matches", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            maxPlayersPerTeam: 2,
            autoTick: false,
        });

        const m1 = manager.createMatch();
        const m2 = manager.createMatch();

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);
        const p4 = makePlayer(4);
        const p5 = makePlayer(5);

        assert.equal(manager.addPlayer(m1.matchId, p1).participant.team, "RED");
        assert.equal(manager.addPlayer(m1.matchId, p2).participant.team, "BLUE");
        assert.equal(manager.addPlayer(m1.matchId, p3).participant.team, "RED");

        // Player cannot join a second active match simultaneously
        assert.throws(
            () => manager.addPlayer(m2.matchId, p1),
            /already participating in another active match/
        );

        // Disconnect a RED player (leaves 1 RED, 1 BLUE) -> next player gets RED
        manager.removePlayer(p1.playerId);
        assert.equal(manager.addPlayer(m1.matchId, p4).participant.team, "RED");

        // Now 2 RED, 1 BLUE -> next player gets BLUE (balanced 2v2)
        assert.equal(manager.addPlayer(m1.matchId, p5).participant.team, "BLUE");

        // Match is now full (2v2 with maxPlayersPerTeam=2)
        assert.throws(
            () => manager.addPlayer(m1.matchId, makePlayer(6)),
            /Match is full/
        );
    });

    it("handles WAITING -> ABANDONED and PLAYING -> ABANDONED on disconnect", () => {
        const abandonedReasons: string[] = [];
        const manager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
            hooks: {
                onMatchAbandoned: (_summary, reason) => {
                    abandonedReasons.push(reason);
                },
            },
        });

        // Case A: WAITING -> ABANDONED when sole player leaves
        const waitingMatch = manager.createMatch();
        const p1 = makePlayer(1);
        manager.addPlayer(waitingMatch.matchId, p1);
        manager.removePlayer(p1.playerId);

        const waitingArchive = manager.getFinishedMatch(waitingMatch.matchId);
        assert.ok(waitingArchive !== null);
        assert.equal(waitingArchive.status, "ABANDONED");
        assert.ok(waitingArchive.endedAt !== null);
        assert.equal(waitingArchive.participants[0].connected, false);
        assert.ok(waitingArchive.participants[0].leftAt !== null);

        // Case B: PLAYING -> ABANDONED when all players disconnect
        const playingMatch = manager.createMatch();
        const p2 = makePlayer(2);
        manager.addPlayer(playingMatch.matchId, p1);
        manager.addPlayer(playingMatch.matchId, p2);
        manager.startMatch(playingMatch.matchId);

        // One player disconnects -> match remains PLAYING
        manager.removePlayer(p1.playerId);
        assert.equal(manager.getMatchSummary(playingMatch.matchId)?.status, "PLAYING");

        // Last player disconnects -> match transitions to ABANDONED
        manager.removePlayer(p2.playerId);
        const playingArchive = manager.getFinishedMatch(playingMatch.matchId);
        assert.ok(playingArchive !== null);
        assert.equal(playingArchive.status, "ABANDONED");
        assert.ok(playingArchive.startedAt !== null);
        assert.ok(playingArchive.endedAt !== null);
        assert.equal(manager.getActiveMatchCount(), 0);
        assert.equal(abandonedReasons.length, 2);
    });

    it("supports three consecutive matches without server restart", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const matchIds = new Set<string>();

        for (let i = 0; i < 3; i++) {
            const match = manager.createMatch();
            matchIds.add(match.matchId);

            manager.addPlayer(match.matchId, p1);
            manager.addPlayer(match.matchId, p2);
            manager.startMatch(match.matchId);
            manager.tickMatch(match.matchId, 0.6);

            const archive = manager.getFinishedMatch(match.matchId);
            assert.equal(archive?.status, "COMPLETED");
        }

        assert.equal(matchIds.size, 3);
        assert.equal(manager.getActiveMatchCount(), 0);
    });

    it("emits the final FINISHED snapshot exactly once before onMatchCompleted", () => {
        const events: string[] = [];
        let finishedSnapshotCount = 0;

        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
            hooks: {
                onMatchSnapshot: (_matchId, snapshot) => {
                    if (snapshot.phase === "FINISHED") {
                        finishedSnapshotCount++;
                        events.push("snapshot:FINISHED");
                    }
                },
                onMatchCompleted: () => {
                    events.push("matchCompleted");
                },
            },
        });

        const match = manager.createMatch();
        manager.addPlayer(match.matchId, makePlayer(1));
        manager.addPlayer(match.matchId, makePlayer(2));
        manager.startMatch(match.matchId);

        manager.tickMatch(match.matchId, 0.3);
        manager.tickMatch(match.matchId, 0.3);

        assert.equal(finishedSnapshotCount, 1);
        assert.deepEqual(events, ["snapshot:FINISHED", "matchCompleted"]);
    });

    it("releases finished archive records explicitly via releaseFinishedMatch", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const match = manager.createMatch();
        manager.addPlayer(match.matchId, makePlayer(1));
        manager.addPlayer(match.matchId, makePlayer(2));
        manager.startMatch(match.matchId);
        manager.tickMatch(match.matchId, 0.6);

        assert.ok(manager.getFinishedMatch(match.matchId) !== null);
        assert.equal(manager.releaseFinishedMatch(match.matchId), true);
        assert.equal(manager.getFinishedMatch(match.matchId), null);
        assert.equal(manager.releaseFinishedMatch(match.matchId), false);
        assert.equal(manager.releaseFinishedMatch("non-existent-id"), false);
    });

    it("enforces runtime immutability on archived records including Date isolation", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            matchDurationSeconds: 0.5,
            autoTick: false,
        });

        const match = manager.createMatch();
        manager.addPlayer(match.matchId, makePlayer(1));
        manager.addPlayer(match.matchId, makePlayer(2));
        manager.startMatch(match.matchId);
        manager.tickMatch(match.matchId, 0.6);

        const archive = manager.getFinishedMatch(match.matchId);
        assert.ok(archive !== null);

        const originalCreatedAt = archive.createdAt.getTime();
        const originalStartedAt = archive.startedAt!.getTime();
        const originalEndedAt = archive.endedAt!.getTime();
        const originalJoinedAt = archive.participants[0].joinedAt.getTime();

        // Top-level, array, and participant mutations must throw TypeError
        assert.throws(() => {
            (archive as { redScore: number }).redScore = 99;
        }, TypeError);

        assert.throws(() => {
            (archive.participants as unknown[]).push({});
        }, TypeError);

        assert.throws(() => {
            (archive.participants[0] as { team: string }).team = "BLUE";
        }, TypeError);

        // Mutating returned Date objects must not corrupt the stored archive
        archive.createdAt.setTime(0);
        archive.startedAt!.setTime(0);
        archive.endedAt!.setTime(0);
        archive.participants[0].joinedAt.setTime(0);

        const freshArchive = manager.getFinishedMatch(match.matchId);
        assert.ok(freshArchive !== null);
        assert.equal(freshArchive.createdAt.getTime(), originalCreatedAt);
        assert.equal(freshArchive.startedAt!.getTime(), originalStartedAt);
        assert.equal(freshArchive.endedAt!.getTime(), originalEndedAt);
        assert.equal(freshArchive.participants[0].joinedAt.getTime(), originalJoinedAt);
    });

    it("rejects brand-new players joining a PLAYING match but allows disconnected participants to reconnect", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        const match = manager.createMatch();
        const joined1 = manager.addPlayer(match.matchId, p1);
        manager.addPlayer(match.matchId, p2);
        manager.startMatch(match.matchId);

        // Brand-new player cannot join a PLAYING match
        assert.throws(
            () => manager.addPlayer(match.matchId, p3),
            /Cannot join match in status PLAYING/
        );

        // Existing participant disconnects and reconnects
        manager.removePlayer(p1.playerId);
        assert.equal(manager.getPlayerMatchId(p1.playerId), null);

        const reconnected = manager.addPlayer(match.matchId, p1);
        assert.equal(reconnected.participant.playerId, p1.playerId);
        assert.equal(reconnected.participant.team, joined1.participant.team);
        assert.equal(reconnected.participant.connected, true);
        assert.equal(reconnected.participant.leftAt, null);
        assert.equal(reconnected.match.players.length, 2);
        assert.equal(manager.getPlayerMatchId(p1.playerId), match.matchId);
    });

    it("discards empty WAITING matches cleanly without archiving", () => {
        const manager = new MatchManager({ autoTick: false });

        const emptyMatch = manager.createMatch();
        assert.equal(manager.getActiveMatchCount(), 1);
        assert.equal(manager.discardEmptyMatch(emptyMatch.matchId), true);
        assert.equal(manager.getActiveMatchCount(), 0);
        assert.equal(manager.getFinishedMatch(emptyMatch.matchId), null);

        // Non-empty WAITING match must not be discarded
        const occupiedMatch = manager.createMatch();
        manager.addPlayer(occupiedMatch.matchId, makePlayer(1));
        assert.equal(manager.discardEmptyMatch(occupiedMatch.matchId), false);
        assert.equal(manager.getActiveMatchCount(), 1);
    });

    it("latches kick inputs across kick:false packets, consumes once, and ignores held kick", () => {
        let snapshotCount = 0;
        const manager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
            hooks: {
                onMatchSnapshot: () => {
                    snapshotCount++;
                },
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = manager.createMatch();
        manager.addPlayer(match.matchId, p1);
        manager.addPlayer(match.matchId, p2);
        manager.startMatch(match.matchId);

        // Kick pressed, then immediately overwritten by kick:false + movement before tick
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: true,
        });
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        });

        // Tick 1: latched kick must still be processed and trigger an immediate snapshot
        const snap1 = manager.tickMatch(match.matchId, 1 / 60);
        assert.ok(snap1 !== null);
        assert.equal(snapshotCount, 1);
        // Movement from the second packet was preserved
        const p1AfterTick1 = snap1.players.find((p) => p.id === p1.playerId);
        assert.ok(p1AfterTick1 && p1AfterTick1.vx > 0);

        // Tick 2 without new kick: latched kick was cleared, so no immediate snapshot
        manager.tickMatch(match.matchId, 1 / 60);
        assert.equal(snapshotCount, 1);

        // Holding kick:true across multiple packets and ticks must only trigger once
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: true,
        });
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: true,
        });
        manager.tickMatch(match.matchId, 1 / 60);
        assert.equal(snapshotCount, 2);

        // Still holding kick:true on next tick -> must NOT re-trigger
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: true,
        });
        manager.tickMatch(match.matchId, 1 / 60);
        assert.equal(snapshotCount, 2);

        // Release and press again -> triggers a fresh single kick
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: false,
        });
        manager.updatePlayerInput(p1.playerId, {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: true,
        });
        manager.tickMatch(match.matchId, 1 / 60);
        assert.equal(snapshotCount, 3);
    });

    it("bypasses broadcast throttle on kick without emitting duplicate snapshots", async () => {
        let snapshotCount = 0;
        const manager = new MatchManager({
            minPlayersToStart: 2,
            tickRate: 60,
            broadcastIntervalMs: 5_000, // 5s throttle to isolate immediate kick broadcast
            autoTick: true,
            hooks: {
                onMatchSnapshot: () => {
                    snapshotCount++;
                },
            },
        });

        try {
            const p1 = makePlayer(1);
            const p2 = makePlayer(2);
            const match = manager.createMatch();
            manager.addPlayer(match.matchId, p1);
            manager.addPlayer(match.matchId, p2);
            manager.startMatch(match.matchId);

            // Allow initial throttled broadcast (lastBroadcastTime starts at 0)
            await new Promise((resolve) => setTimeout(resolve, 35));
            const baselineCount = snapshotCount;
            assert.equal(baselineCount, 1);

            // Send kick:true followed immediately by kick:false well inside the 5s throttle
            manager.updatePlayerInput(p1.playerId, {
                up: false,
                down: false,
                left: false,
                right: false,
                kick: true,
            });
            manager.updatePlayerInput(p1.playerId, {
                up: false,
                down: false,
                left: false,
                right: false,
                kick: false,
            });

            // Wait ~50ms (several ticks, still far below 5s throttle)
            await new Promise((resolve) => setTimeout(resolve, 50));

            // Exactly one immediate snapshot emitted for the kick, no duplicate
            assert.equal(snapshotCount, baselineCount + 1);
        } finally {
            manager.shutdown();
        }
    });

    it("omits removed players from subsequent authoritative snapshots and restores them on reconnect", () => {
        const manager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const match = manager.createMatch();
        manager.addPlayer(match.matchId, p1);
        manager.addPlayer(match.matchId, p2);
        manager.startMatch(match.matchId);

        const beforeLeave = manager.tickMatch(match.matchId, 1 / 60);
        assert.ok(beforeLeave !== null);
        assert.deepEqual(
            beforeLeave.players.map((p) => p.id).sort(),
            [p1.playerId, p2.playerId].sort()
        );

        // Remove p2 -> subsequent snapshot must omit p2
        manager.removePlayer(p2.playerId);
        const afterLeave = manager.tickMatch(match.matchId, 1 / 60);
        assert.ok(afterLeave !== null);
        assert.deepEqual(
            afterLeave.players.map((p) => p.id),
            [p1.playerId]
        );

        // Reconnect p2 -> subsequent snapshot restores p2
        manager.addPlayer(match.matchId, p2);
        const afterReconnect = manager.tickMatch(match.matchId, 1 / 60);
        assert.ok(afterReconnect !== null);
        assert.deepEqual(
            afterReconnect.players.map((p) => p.id).sort(),
            [p1.playerId, p2.playerId].sort()
        );
    });
});
