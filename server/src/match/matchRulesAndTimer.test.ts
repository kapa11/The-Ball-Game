import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import {
    DEFAULT_GOAL_LIMIT,
    DEFAULT_MATCH_DURATION_SECONDS,
    type RoomStatePayload,
} from "../../../shared/protocol.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";
import { RoomManager } from "../room/RoomManager.ts";

const host: AuthenticatedPlayerIdentity = {
    playerId: "11111111-1111-4111-8111-111111111111",
    userId: "aaaa1111-1111-4111-8111-111111111111",
    username: "host_user",
    displayName: "Host",
};

const guest: AuthenticatedPlayerIdentity = {
    playerId: "22222222-2222-4222-8222-222222222222",
    userId: "bbbb2222-2222-4222-8222-222222222222",
    username: "guest_user",
    displayName: "Guest",
};

function scoreGoal(game: Game, scoringTeam: "RED" | "BLUE"): void {
    const centreY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
    const targetX =
        scoringTeam === "RED"
            ? Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20 // inside right goal => RED scores (scoreLeft++)
            : Field.WORLD_MARGIN_X - 20; // inside left goal => BLUE scores (scoreRight++)

    game.ball.physicsPosition = new Vector2(targetX, centreY);
    game.ball.velocity = new Vector2(0, 0);
}

describe("Room Lobby Match Settings (Host-Only & Synchronized)", () => {
    it("initializes rooms with default 5 min / 5 goals and allows host to update & sync", async () => {
        const broadcasts: RoomStatePayload[] = [];
        const rm = new RoomManager({
            hooks: {
                onRoomUpdated: (room) => broadcasts.push(room),
            },
        });

        const created = await rm.createRoom(host, {
            roomName: "Champions Pitch",
            password: "secret",
            maxPlayers: 4,
        });
        assert.deepEqual(created.settings, {
            durationSeconds: DEFAULT_MATCH_DURATION_SECONDS,
            goalLimit: DEFAULT_GOAL_LIMIT,
            fillWithBots: false,
            fieldId: "regular",
        });

        await rm.joinRoom(guest, { roomName: "Champions Pitch", password: "secret" });

        const updated = rm.updateSettings(host.playerId, {
            durationSeconds: 180,
            goalLimit: 3,
        });
        assert.deepEqual(updated.settings, {
            durationSeconds: 180,
            goalLimit: 3,
            fillWithBots: false,
            fieldId: "regular",
        });

        // Broadcast was emitted with the updated settings for all room members
        const latestBroadcast = broadcasts[broadcasts.length - 1];
        assert.deepEqual(latestBroadcast.settings, {
            durationSeconds: 180,
            goalLimit: 3,
            fillWithBots: false,
            fieldId: "regular",
        });

        // Reconnecting player receives the current room settings
        rm.handlePlayerDisconnect(guest.playerId);
        const restored = rm.handlePlayerReconnect(guest);
        assert.ok(restored);
        assert.deepEqual(restored.settings, {
            durationSeconds: 180,
            goalLimit: 3,
            fillWithBots: false,
            fieldId: "regular",
        });

        rm.shutdown();
    });

    it("rejects settings changes from non-host players and invalid values", async () => {
        const rm = new RoomManager();
        await rm.createRoom(host, {
            roomName: "Strict Room",
            password: "secret",
            maxPlayers: 2,
        });
        await rm.joinRoom(guest, { roomName: "Strict Room", password: "secret" });

        // Non-host rejected
        assert.throws(
            () =>
                rm.updateSettings(guest.playerId, {
                    durationSeconds: 120,
                    goalLimit: 3,
                }),
            /Only the room host/i
        );

        // Invalid durations rejected
        assert.throws(
            () => rm.updateSettings(host.playerId, { durationSeconds: 30 }),
            /duration/i
        );
        assert.throws(
            () => rm.updateSettings(host.playerId, { durationSeconds: 9999 }),
            /duration/i
        );
        assert.throws(
            () => rm.updateSettings(host.playerId, { durationSeconds: 120.5 }),
            /duration/i
        );

        // Invalid goal limits rejected
        assert.throws(
            () => rm.updateSettings(host.playerId, { goalLimit: 0 }),
            /goal limit/i
        );
        assert.throws(
            () => rm.updateSettings(host.playerId, { goalLimit: 25 }),
            /goal limit/i
        );
        assert.throws(
            () => rm.updateSettings(host.playerId, { goalLimit: 2.5 }),
            /goal limit/i
        );

        rm.shutdown();
    });

    it("locks settings when the match starts and passes them to MatchManager", async () => {
        const rm = new RoomManager();
        await rm.createRoom(host, {
            roomName: "Locked Room",
            password: "secret",
            maxPlayers: 2,
        });
        await rm.joinRoom(guest, { roomName: "Locked Room", password: "secret" });
        rm.updateSettings(host.playerId, { durationSeconds: 240, goalLimit: 7 });
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);

        const prepared = rm.prepareMatchStart(host.playerId);
        assert.deepEqual(prepared.settings, {
            durationSeconds: 240,
            goalLimit: 7,
            fillWithBots: false,
            fieldId: "regular",
        });

        rm.markMatchStarted(prepared.roomId, "match-uuid-1");

        assert.throws(
            () =>
                rm.updateSettings(host.playerId, {
                    durationSeconds: 120,
                    goalLimit: 2,
                }),
            /locked/i
        );

        rm.shutdown();
    });
});

describe("Authoritative Match Timer, Goal Limits & Single Completion", () => {
    it("tracks remaining time from server timestamps and ends match when time expires", () => {
        let currentTimeMs = 1_700_000_000_000;
        let completedCount = 0;
        let finalRed = -1;
        let finalBlue = -1;

        const mm = new MatchManager({
            autoTick: false,
            now: () => currentTimeMs,
            hooks: {
                onMatchCompleted: (summary) => {
                    completedCount++;
                    finalRed = summary.redScore;
                    finalBlue = summary.blueScore;
                },
            },
        });

        const created = mm.createMatch({ durationSeconds: 120, goalLimit: 5 });
        mm.addPlayer(created.matchId, host, "RED");
        mm.addPlayer(created.matchId, guest, "BLUE");
        mm.startMatch(created.matchId);

        // Advance server clock by 45 seconds
        currentTimeMs += 45_000;
        const midSnap = mm.tickMatch(created.matchId, 1 / 60);
        assert.ok(midSnap);
        assert.equal(midSnap.phase, GameState.PLAYING);
        assert.equal(midSnap.durationSeconds, 120);
        assert.equal(midSnap.remainingSeconds, 75);
        assert.equal(midSnap.goalLimit, 5);

        // Reconnecting player receives the exact current match clock
        mm.removePlayer(guest.playerId);
        currentTimeMs += 15_000; // now 60s elapsed => 60s remaining
        mm.addPlayer(created.matchId, guest, "BLUE");
        const reconnectSnap = mm.getCurrentSnapshot(created.matchId);
        assert.ok(reconnectSnap);
        assert.equal(reconnectSnap.remainingSeconds, 60);

        // Advance past duration (120s total)
        currentTimeMs += 60_000;
        const endSnap = mm.tickMatch(created.matchId, 1 / 60);
        assert.ok(endSnap);
        assert.equal(endSnap.phase, GameState.FINISHED);
        assert.equal(endSnap.remainingSeconds, 0);
        assert.equal(completedCount, 1);
        assert.equal(finalRed, 0);
        assert.equal(finalBlue, 0);

        // Extra ticks / duplicate completeMatch calls do not double-complete
        assert.equal(mm.tickMatch(created.matchId, 1 / 60), null);
        assert.equal(mm.completeMatch(created.matchId), null);
        assert.equal(completedCount, 1);

        mm.shutdown();
    });

    it("ends the match immediately when RED reaches the goal limit", () => {
        let currentTimeMs = 1_700_000_000_000;
        let completedCount = 0;
        let finalScore: { red: number; blue: number } | null = null;

        const mm = new MatchManager({
            autoTick: false,
            now: () => currentTimeMs,
            hooks: {
                onMatchCompleted: (summary) => {
                    completedCount++;
                    finalScore = {
                        red: summary.redScore,
                        blue: summary.blueScore,
                    };
                },
            },
        });

        const created = mm.createMatch({ durationSeconds: 300, goalLimit: 2 });
        mm.addPlayer(created.matchId, host, "RED");
        mm.addPlayer(created.matchId, guest, "BLUE");
        mm.startMatch(created.matchId);

        const activeGame = (mm as unknown as { activeMatches: Map<string, { game: Game }> })
            .activeMatches.get(created.matchId)!.game;

        // Goal 1 for RED -> enters GOAL_SCORED pause, match continues
        scoreGoal(activeGame, "RED");
        currentTimeMs += 1_000;
        const snap1 = mm.tickMatch(created.matchId, 1 / 60);
        assert.equal(snap1?.score.left, 1);
        assert.equal(snap1?.phase, GameState.GOAL_SCORED);
        assert.equal(completedCount, 0);

        // Advance past goal pause (4s) -> resets to PLAYING
        activeGame.matchState.goalPauseTime = Game.GOAL_PAUSE_DURATION;
        mm.tickMatch(created.matchId, 1 / 60); // -> RESETTING
        mm.tickMatch(created.matchId, 1 / 60); // -> PLAYING

        // Goal 2 for RED (reaches goalLimit: 2) -> immediately FINISHED
        scoreGoal(activeGame, "RED");
        currentTimeMs += 5_000;
        const snap2 = mm.tickMatch(created.matchId, 1 / 60);
        assert.equal(snap2?.score.left, 2);
        assert.equal(snap2?.score.right, 0);
        assert.equal(snap2?.phase, GameState.FINISHED);
        assert.equal(completedCount, 1);
        assert.deepEqual(finalScore, { red: 2, blue: 0 });

        mm.shutdown();
    });

    it("ends the match immediately when BLUE reaches the goal limit and handles simultaneous expiry deterministically", () => {
        let currentTimeMs = 1_700_000_000_000;
        let completedCount = 0;
        let finalScore: { red: number; blue: number } | null = null;

        const mm = new MatchManager({
            autoTick: false,
            now: () => currentTimeMs,
            hooks: {
                onMatchCompleted: (summary) => {
                    completedCount++;
                    finalScore = {
                        red: summary.redScore,
                        blue: summary.blueScore,
                    };
                },
            },
        });

        const created = mm.createMatch({ durationSeconds: 60, goalLimit: 1 });
        mm.addPlayer(created.matchId, host, "RED");
        mm.addPlayer(created.matchId, guest, "BLUE");
        mm.startMatch(created.matchId);

        const activeGame = (mm as unknown as { activeMatches: Map<string, { game: Game }> })
            .activeMatches.get(created.matchId)!.game;

        // Simultaneous BLUE winning goal + timer hitting 60s
        scoreGoal(activeGame, "BLUE");
        currentTimeMs += 60_000;
        const snap = mm.tickMatch(created.matchId, 1 / 60);

        assert.equal(snap?.phase, GameState.FINISHED);
        assert.equal(snap?.score.left, 0);
        assert.equal(snap?.score.right, 1);
        assert.equal(completedCount, 1);
        assert.deepEqual(finalScore, { red: 0, blue: 1 });

        mm.shutdown();
    });
});
