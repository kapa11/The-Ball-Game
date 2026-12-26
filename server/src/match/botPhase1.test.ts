import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import type {
    MaxPlayersOption,
    RoomStatePayload,
} from "../../../shared/protocol.ts";
import type {
    FinalizeMatchWriteResult,
    MatchPersistenceStore,
    MatchStartWriteInput,
    ParticipantRejoinWriteInput,
} from "../db/matchRepository.ts";
import {
    BOT_ID_PREFIX,
    isBotPlayerId,
    MatchManager,
    type AuthenticatedPlayerIdentity,
    type MatchArchiveRecord,
} from "./MatchManager.ts";
import { MatchPersistenceService } from "./MatchPersistenceService.ts";
import { RoomManager } from "../room/RoomManager.ts";

function makeHuman(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000000${n}`,
        userId: `10000000-0000-4000-8000-00000000000${n}`,
        username: `human${n}`,
        displayName: `Human ${n}`,
    };
}

describe("Bot Matches Phase 1 — Room Settings & Start Conditions", () => {
    it("defaults fillWithBots to false, enforces host-only lobby edits, validates boolean, and broadcasts updates", async () => {
        const broadcasts: RoomStatePayload[] = [];
        const rm = new RoomManager({
            hooks: {
                onRoomUpdated: (room) => broadcasts.push(room),
            },
        });
        const host = makeHuman(1);
        const guest = makeHuman(2);

        const created = await rm.createRoom(host, {
            roomName: "Bot Arena",
            password: "secret",
            maxPlayers: 6,
        });
        assert.equal(created.settings.fillWithBots, false);

        await rm.joinRoom(guest, { roomName: "Bot Arena", password: "secret" });

        // Host enables bot filling
        const enabled = rm.updateSettings(host.playerId, { fillWithBots: true });
        assert.equal(enabled.settings.fillWithBots, true);
        assert.equal(broadcasts[broadcasts.length - 1].settings.fillWithBots, true);

        // Bots are NOT inserted into RoomManager.members when toggled on
        assert.equal(enabled.players.length, 2);

        // Non-host cannot modify fillWithBots
        assert.throws(
            () => rm.updateSettings(guest.playerId, { fillWithBots: false }),
            /Only the room host/i
        );

        // Non-boolean values rejected
        assert.throws(
            () => rm.updateSettings(host.playerId, { fillWithBots: "yes" }),
            /boolean/i
        );

        // Host can disable bot filling cleanly
        const disabled = rm.updateSettings(host.playerId, { fillWithBots: false });
        assert.equal(disabled.settings.fillWithBots, false);
        assert.equal(broadcasts[broadcasts.length - 1].settings.fillWithBots, false);

        // Setting is locked once the match starts
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);
        const prepared = rm.prepareMatchStart(host.playerId);
        rm.markMatchStarted(prepared.roomId, "match-lock-1");

        assert.throws(
            () => rm.updateSettings(host.playerId, { fillWithBots: true }),
            /locked/i
        );

        rm.shutdown();
    });

    it("relaxes min-player and two-team rules when fillWithBots is enabled while preserving human-only rules when disabled", async () => {
        const rm = new RoomManager();
        const host = makeHuman(1);
        const guest = makeHuman(2);

        await rm.createRoom(host, {
            roomName: "Solo Practice",
            password: "secret",
            maxPlayers: 6,
        });
        rm.setReady(host.playerId, true);

        // Human-only (fillWithBots = false): 1 human rejected
        assert.throws(
            () => rm.prepareMatchStart(host.playerId),
            /At least 2 players/i
        );

        // Enable bot filling: 1 connected ready human on RED is allowed
        rm.updateSettings(host.playerId, { fillWithBots: true });
        const preparedSolo = rm.prepareMatchStart(host.playerId);
        assert.equal(preparedSolo.maxPlayers, 6);
        assert.equal(preparedSolo.settings.fillWithBots, true);
        assert.equal(preparedSolo.participants.length, 1);
        assert.equal(preparedSolo.participants[0].team, "RED");

        // Unready human still rejected even with fillWithBots = true
        rm.setReady(host.playerId, false);
        assert.throws(
            () => rm.prepareMatchStart(host.playerId),
            /All players must be ready/i
        );
        rm.setReady(host.playerId, true);

        // Humans can still join and switch teams AFTER bot filling is enabled
        const afterJoin = await rm.joinRoom(guest, {
            roomName: "Solo Practice",
            password: "secret",
        });
        assert.equal(afterJoin.players.length, 2);
        assert.equal(afterJoin.settings.fillWithBots, true);

        // Switch guest to RED so both humans are on RED (BLUE empty)
        const afterSwitch = rm.switchTeam(guest.playerId, "RED");
        assert.equal(
            afterSwitch.players.filter((p) => p.team === "RED").length,
            2
        );
        rm.setReady(guest.playerId, true);

        // Allowed when fillWithBots = true (bots will fill BLUE + remaining RED slot)
        const preparedSameTeam = rm.prepareMatchStart(host.playerId);
        assert.equal(preparedSameTeam.participants.length, 2);
        assert.ok(preparedSameTeam.participants.every((p) => p.team === "RED"));

        // Turning fillWithBots back OFF restores strict two-team requirement
        rm.updateSettings(host.playerId, { fillWithBots: false });
        assert.throws(
            () => rm.prepareMatchStart(host.playerId),
            /Both RED and BLUE teams must have at least one player/i
        );

        rm.shutdown();
    });
});

describe("Bot Matches Phase 1 — Bot Registration, Snapshots & Spawn Spacing", () => {
    const cases: Array<{
        label: string;
        maxPlayers: MaxPlayersOption;
        humans: Array<{ id: number; team: "RED" | "BLUE" }>;
        expectedRedBots: number;
        expectedBlueBots: number;
    }> = [
        {
            label: "1v1 with 1 RED human",
            maxPlayers: 2,
            humans: [{ id: 1, team: "RED" }],
            expectedRedBots: 0,
            expectedBlueBots: 1,
        },
        {
            label: "2v2 with 1 RED human",
            maxPlayers: 4,
            humans: [{ id: 1, team: "RED" }],
            expectedRedBots: 1,
            expectedBlueBots: 2,
        },
        {
            label: "2v2 with 1 RED + 1 BLUE human",
            maxPlayers: 4,
            humans: [
                { id: 1, team: "RED" },
                { id: 2, team: "BLUE" },
            ],
            expectedRedBots: 1,
            expectedBlueBots: 1,
        },
        {
            label: "3v3 with 1 RED + 1 BLUE human",
            maxPlayers: 6,
            humans: [
                { id: 1, team: "RED" },
                { id: 2, team: "BLUE" },
            ],
            expectedRedBots: 2,
            expectedBlueBots: 2,
        },
        {
            label: "3v3 with 1 RED human and empty BLUE",
            maxPlayers: 6,
            humans: [{ id: 1, team: "RED" }],
            expectedRedBots: 2,
            expectedBlueBots: 3,
        },
        {
            label: "3v3 full human lobby (0 bots needed)",
            maxPlayers: 6,
            humans: [
                { id: 1, team: "RED" },
                { id: 2, team: "RED" },
                { id: 3, team: "RED" },
                { id: 4, team: "BLUE" },
                { id: 5, team: "BLUE" },
                { id: 6, team: "BLUE" },
            ],
            expectedRedBots: 0,
            expectedBlueBots: 0,
        },
    ];

    for (const tc of cases) {
        it(`fills remaining slots accurately for ${tc.label}`, () => {
            const mm = new MatchManager({ autoTick: false });
            const created = mm.createMatch({ fillWithBots: true });

            for (const h of tc.humans) {
                mm.addPlayer(created.matchId, makeHuman(h.id), h.team);
            }

            const addedBots = mm.fillRemainingSlotsWithBots(
                created.matchId,
                tc.maxPlayers
            );
            const redBots = addedBots.filter((b) => b.team === "RED");
            const blueBots = addedBots.filter((b) => b.team === "BLUE");

            assert.equal(redBots.length, tc.expectedRedBots);
            assert.equal(blueBots.length, tc.expectedBlueBots);
            assert.equal(
                mm.getBotCount(created.matchId),
                tc.expectedRedBots + tc.expectedBlueBots
            );
            assert.equal(
                mm.getConnectedHumanCount(created.matchId),
                tc.humans.length
            );
            assert.equal(mm.getEntityCount(created.matchId), tc.maxPlayers);

            // Deterministic, unique bot IDs in reserved namespace
            const allIds = new Set<string>();
            for (const bot of addedBots) {
                assert.equal(bot.isBot, true);
                assert.equal(isBotPlayerId(bot.playerId), true);
                assert.equal(allIds.has(bot.playerId), false);
                allIds.add(bot.playerId);
            }
            for (const h of tc.humans) {
                const humanId = makeHuman(h.id).playerId;
                assert.equal(allIds.has(humanId), false);
                allIds.add(humanId);
            }

            // Start match and confirm all entities (humans + bots) appear in snapshots
            mm.startMatch(created.matchId);
            const snap = mm.tickMatch(created.matchId, 1 / 60)!;
            assert.equal(snap.players.length, tc.maxPlayers);
            assert.equal(
                snap.players.filter((p) => p.team === "RED").length,
                tc.maxPlayers / 2
            );
            assert.equal(
                snap.players.filter((p) => p.team === "BLUE").length,
                tc.maxPlayers / 2
            );
            for (const bot of addedBots) {
                assert.ok(
                    snap.players.some((p) => p.id === bot.playerId),
                    `Expected bot ${bot.playerId} in snapshot`
                );
                // Bots do not accept human inputs or leak into playerToMatchId
                assert.equal(mm.getPlayerMatchId(bot.playerId), null);
                assert.equal(
                    mm.updatePlayerInput(bot.playerId, {
                        up: true,
                        down: false,
                        left: false,
                        right: false,
                        kick: false,
                    }),
                    false
                );
            }
        });
    }

    it("rejects human IDs using the reserved bot namespace and duplicate custom bot IDs", () => {
        const mm = new MatchManager({ autoTick: false });
        const created = mm.createMatch({ fillWithBots: true });

        assert.throws(
            () =>
                mm.addPlayer(created.matchId, {
                    playerId: `${BOT_ID_PREFIX}red:1`,
                    userId: "u-1",
                    username: "spoof",
                    displayName: "Spoof",
                }),
            /reserved bot namespace/i
        );

        mm.addBot(created.matchId, "RED", { botId: "bot:red:1" });
        assert.throws(
            () => mm.addBot(created.matchId, "RED", { botId: "bot:red:1" }),
            /Duplicate bot ID/i
        );
    });

    it("preserves exact 1v1 spawn positions and applies deterministic per-team spacing for 2v2 and 3v3 at kickoff and after goals", () => {
        const redX = Field.WORLD_MARGIN_X + 100;
        const blueX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - 100;
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // 1v1 exact spawn preservation
        const game1v1 = new Game({ goalPauseDuration: 0.01 });
        game1v1.addPlayer("p1", "RED");
        game1v1.addPlayer("bot:blue:1", "BLUE");
        game1v1.resetForKickoff();
        assert.equal(game1v1.players.get("p1")!.body.physicsPosition.x, redX);
        assert.equal(game1v1.players.get("p1")!.body.physicsPosition.y, centerY);
        assert.equal(game1v1.players.get("bot:blue:1")!.body.physicsPosition.x, blueX);
        assert.equal(game1v1.players.get("bot:blue:1")!.body.physicsPosition.y, centerY);

        // 2v2 deterministic symmetric spacing
        const game2v2 = new Game({ goalPauseDuration: 0.01 });
        game2v2.addPlayer("p1", "RED");
        game2v2.addPlayer("bot:red:1", "RED");
        game2v2.addPlayer("bot:blue:1", "BLUE");
        game2v2.addPlayer("bot:blue:2", "BLUE");
        game2v2.resetForKickoff();
        const red2Ys = [
            game2v2.players.get("p1")!.body.physicsPosition.y,
            game2v2.players.get("bot:red:1")!.body.physicsPosition.y,
        ];
        assert.deepEqual(red2Ys, [centerY - 70, centerY + 70]);

        // 3v3 deterministic symmetric spacing at kickoff AND after a goal reset
        const game3v3 = new Game({ goalPauseDuration: 0.01, goalLimit: 5 });
        game3v3.addPlayer("p1", "RED");
        game3v3.addPlayer("bot:red:1", "RED");
        game3v3.addPlayer("bot:red:2", "RED");
        game3v3.addPlayer("bot:blue:1", "BLUE");
        game3v3.addPlayer("bot:blue:2", "BLUE");
        game3v3.addPlayer("bot:blue:3", "BLUE");
        game3v3.resetForKickoff();

        const expected3v3Ys = [centerY - 100, centerY, centerY + 100];
        assert.deepEqual(
            [
                game3v3.players.get("p1")!.body.physicsPosition.y,
                game3v3.players.get("bot:red:1")!.body.physicsPosition.y,
                game3v3.players.get("bot:red:2")!.body.physicsPosition.y,
            ],
            expected3v3Ys
        );
        assert.deepEqual(
            [
                game3v3.players.get("bot:blue:1")!.body.physicsPosition.y,
                game3v3.players.get("bot:blue:2")!.body.physicsPosition.y,
                game3v3.players.get("bot:blue:3")!.body.physicsPosition.y,
            ],
            expected3v3Ys
        );

        // Move players away, trigger a goal, advance through GOAL_SCORED -> RESETTING -> PLAYING
        game3v3.players.get("p1")!.body.physicsPosition = new Vector2(500, 300);
        game3v3.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            centerY
        );
        game3v3.step(1 / 60, new Map());
        assert.equal(game3v3.matchState.state, GameState.GOAL_SCORED);
        game3v3.step(1 / 60, new Map()); // -> RESETTING
        assert.equal(game3v3.matchState.state, GameState.RESETTING);
        game3v3.step(1 / 60, new Map()); // -> PLAYING (resetAfterGoal)
        assert.equal(game3v3.matchState.state, GameState.PLAYING);

        assert.deepEqual(
            [
                game3v3.players.get("p1")!.body.physicsPosition.y,
                game3v3.players.get("bot:red:1")!.body.physicsPosition.y,
                game3v3.players.get("bot:red:2")!.body.physicsPosition.y,
            ],
            expected3v3Ys
        );
    });
});

describe("Bot Matches Phase 1 — Lifecycle & Abandonment", () => {
    it("prevents starting a bot-only match and abandons immediately when the last human disconnects", () => {
        let abandonedReason: string | null = null;
        let archivedOnAbandon: MatchArchiveRecord | null = null;

        const mm = new MatchManager({
            autoTick: false,
            hooks: {
                onMatchAbandoned: (_summary, reason, archive) => {
                    abandonedReason = reason;
                    archivedOnAbandon = archive;
                },
            },
        });

        // Bot-only match (0 humans) cannot start
        const botOnly = mm.createMatch({ fillWithBots: true });
        mm.addBot(botOnly.matchId, "RED");
        mm.addBot(botOnly.matchId, "BLUE");
        assert.equal(mm.getConnectedHumanCount(botOnly.matchId), 0);
        assert.equal(mm.canStartMatch(botOnly.matchId), false);
        assert.throws(() => mm.startMatch(botOnly.matchId), /human player/i);

        // 2 humans + 4 bots (3v3)
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "BLUE");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        assert.equal(mm.getConnectedHumanCount(created.matchId), 2);
        assert.equal(mm.getBotCount(created.matchId), 4);
        assert.equal(mm.getEntityCount(created.matchId), 6);

        mm.startMatch(created.matchId);

        // Removing a bot ID via removePlayer is a safe no-op
        assert.equal(mm.removePlayer("bot:red:1"), null);
        assert.equal(mm.getBotCount(created.matchId), 4);

        // First human disconnects: 1 human remains -> match stays PLAYING
        const afterFirstLeave = mm.removePlayer(h1.playerId)!;
        assert.equal(afterFirstLeave.status, "PLAYING");
        assert.equal(mm.getConnectedHumanCount(created.matchId), 1);
        assert.equal(abandonedReason, null);

        // Last human disconnects: 0 humans remain despite 4 bots -> match ABANDONS immediately
        const afterLastLeave = mm.removePlayer(h2.playerId)!;
        assert.equal(afterLastLeave.status, "ABANDONED");
        assert.equal(abandonedReason, "All players disconnected");
        assert.equal(mm.getActiveMatchCount(), 1); // only botOnly remains waiting
        assert.ok(archivedOnAbandon);
    });
});

describe("Bot Matches Phase 1 — Database Persistence Safeguards", () => {
    it("excludes all bot entities from match start, leave, rejoin, and finalization DB writes while persisting human participants and scores", async () => {
        const startCalls: MatchStartWriteInput[] = [];
        const leftCalls: Array<{ matchId: string; playerId: string }> = [];
        const rejoinCalls: Array<{ matchId: string; playerId: string }> = [];
        const finalizedArchives: MatchArchiveRecord[] = [];

        const mockStore: MatchPersistenceStore = {
            async writeMatchStart(input) {
                startCalls.push(input);
            },
            async writeParticipantLeft(matchId, playerId) {
                leftCalls.push({ matchId, playerId });
            },
            async writeParticipantRejoined(matchId, participant: ParticipantRejoinWriteInput) {
                rejoinCalls.push({ matchId, playerId: participant.playerId });
            },
            async writeMatchFinalized(archive): Promise<FinalizeMatchWriteResult> {
                finalizedArchives.push(archive);
                return { applied: true, alreadyFinalized: false };
            },
        };

        const released: string[] = [];
        const persistence = new MatchPersistenceService({
            store: mockStore,
            onArchivePersisted: (id) => released.push(id),
        });

        const mm = new MatchManager({
            autoTick: false,
            hooks: {
                onMatchStarted: (summary) => {
                    void persistence.recordMatchStart(summary);
                },
                onMatchCompleted: (_summary, archive) => {
                    void persistence.finalizeMatch(archive);
                },
            },
        });

        const h1 = makeHuman(1);
        const h2 = makeHuman(2);
        const created = mm.createMatch({
            fillWithBots: true,
            goalLimit: 1,
        });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "BLUE");
        const bots = mm.fillRemainingSlotsWithBots(created.matchId, 6);
        assert.equal(bots.length, 4);

        const startedSummary = mm.startMatch(created.matchId);
        // Also await explicit persistence calls directly to inspect store inputs deterministically
        await persistence.recordMatchStart(startedSummary);

        assert.ok(startCalls.length >= 1);
        for (const call of startCalls) {
            assert.equal(call.participants.length, 2);
            assert.deepEqual(
                call.participants.map((p) => p.playerId).sort(),
                [h1.playerId, h2.playerId].sort()
            );
            assert.ok(
                call.participants.every((p) => !isBotPlayerId(p.playerId)),
                "No bot ID may ever reach writeMatchStart"
            );
        }

        // Direct participant leave/rejoin calls for bots are ignored cleanly
        await persistence.recordParticipantLeft(
            created.matchId,
            "bot:red:1",
            new Date()
        );
        await persistence.recordParticipantRejoined(created.matchId, bots[0]);
        assert.equal(leftCalls.length, 0);
        assert.equal(rejoinCalls.length, 0);

        // Score a goal for RED to complete the match (goalLimit = 1)
        const activeGame = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(created.matchId)!.game;
        activeGame.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH + 20,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );
        mm.tickMatch(created.matchId, 1 / 60);

        // Wait for enqueued finalizeMatch to flush
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(finalizedArchives.length, 1);
        const persisted = finalizedArchives[0];
        assert.equal(persisted.status, "COMPLETED");
        assert.equal(persisted.redScore, 1);
        assert.equal(persisted.blueScore, 0);
        assert.equal(persisted.participants.length, 2);
        assert.deepEqual(
            persisted.participants.map((p) => p.playerId).sort(),
            [h1.playerId, h2.playerId].sort()
        );
        assert.ok(
            persisted.participants.every(
                (p) => !p.isBot && !isBotPlayerId(p.playerId)
            ),
            "No bot entity may ever reach writeMatchFinalized"
        );
        assert.deepEqual(released, [created.matchId]);
    });
});
