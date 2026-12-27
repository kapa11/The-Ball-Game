import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import { LocalBallShadow } from "../../../client/src/network/LocalBallShadow.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

const NEUTRAL: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

function makeHuman(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000030${n}`,
        userId: `10000000-0000-4000-8000-00000000030${n}`,
        username: `switcher${n}`,
        displayName: `Switcher ${n}`,
    };
}

function getGame(mm: MatchManager, matchId: string): Game {
    return (
        mm as unknown as { activeMatches: Map<string, { game: Game }> }
    ).activeMatches.get(matchId)!.game;
}

/**
 * Verifies all core controller-ownership invariants on an active match:
 * 1. Every active simulation entity has exactly one controller.
 * 2. Every connected human controls at most one entity.
 * 3. No two humans control the same entity.
 * 4. Every human controls an entity on their own team.
 * 5. `aiControlledEntityIds` matches `entityControllers[id].type === "BOT"` exactly.
 * 6. No dangling reservations remain when idle.
 */
function assertOwnershipInvariants(
    mm: MatchManager,
    matchId: string,
    expectIdleReservations = true
): void {
    const game = getGame(mm, matchId);
    const snap = mm.getMatchControlSnapshot(matchId);
    assert.ok(snap, "Expected active MatchControlSnapshot");
    const summary = mm.getMatchSummary(matchId)!;

    // 1. Every active entity in Game.players has an explicit controller
    assert.equal(snap.entityControllers.size, game.players.size);
    const humanOwnersSeen = new Map<string, string>();

    for (const [entityId, playerData] of game.players) {
        const ctrl = snap.entityControllers.get(entityId);
        assert.ok(ctrl, `Entity ${entityId} must have a controller`);

        if (ctrl.type === "BOT") {
            assert.equal(
                snap.aiControlledEntityIds.has(entityId),
                true,
                `BOT entity ${entityId} must be in aiControlledEntityIds`
            );
        } else {
            assert.equal(
                snap.aiControlledEntityIds.has(entityId),
                false,
                `HUMAN entity ${entityId} must NOT be in aiControlledEntityIds`
            );
            // 2 & 3. Each human controls at most one entity, and no two humans share an entity
            assert.equal(
                humanOwnersSeen.has(ctrl.humanPlayerId),
                false,
                `Human ${ctrl.humanPlayerId} controls multiple entities`
            );
            humanOwnersSeen.set(ctrl.humanPlayerId, entityId);
            assert.equal(
                snap.humanControlledEntity.get(ctrl.humanPlayerId),
                entityId,
                `Bijection mismatch for human ${ctrl.humanPlayerId}`
            );
            // 4. Same-team enforcement
            const ownerHumanId: string = ctrl.humanPlayerId;
            const matchedPlayer = summary.players.find(
                (p) => p.playerId === ownerHumanId
            );
            if (!matchedPlayer) {
                assert.fail(`Expected participant summary for ${ownerHumanId}`);
            }
            assert.equal(
                playerData.team,
                matchedPlayer.team,
                `Human ${ownerHumanId} must only control entity on own team`
            );
        }
    }

    // Reverse check: aiControlledEntityIds has no stale IDs outside Game.players
    for (const aiId of snap.aiControlledEntityIds) {
        assert.equal(game.players.has(aiId), true);
        assert.equal(snap.entityControllers.get(aiId)?.type, "BOT");
    }

    // Reverse check: every humanControlledEntity entry matches entityControllers
    for (const [humanId, entityId] of snap.humanControlledEntity) {
        const ctrl = snap.entityControllers.get(entityId);
        assert.ok(ctrl && ctrl.type === "HUMAN" && ctrl.humanPlayerId === humanId);
    }

    if (expectIdleReservations) {
        assert.equal(snap.humanSwitchReservations.size, 0);
        assert.equal(snap.entitySwitchReservations.size, 0);
    }
}

describe("Phase 3 — Human/Bot Controller Switching & Invariants", () => {
    it("switches control to closest AI teammate without altering entity ID, position, velocity, or team, and routes human/AI inputs strictly", () => {
        const mm = new MatchManager({
            autoTick: false,
            switchCooldownMs: 0,
            botConfig: { reactionDelayTicks: 0, movementDecisionIntervalTicks: 1 },
        });
        const h1 = makeHuman(1);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6); // RED: h1, bot:red:1, bot:red:2
        mm.startMatch(created.matchId);

        const game = getGame(mm, created.matchId);
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        game.ball.physicsPosition = new Vector2(645, centerY);

        // Place bot:red:2 much closer to the ball than bot:red:1
        game.players.get(h1.playerId)!.body.physicsPosition = new Vector2(220, centerY);
        game.players.get(h1.playerId)!.body.velocity = new Vector2(40, -15);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(250, centerY - 120);
        game.players.get("bot:red:1")!.body.velocity = new Vector2(10, 20);
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(590, centerY);
        game.players.get("bot:red:2")!.body.velocity = new Vector2(85, -30);

        assertOwnershipInvariants(mm, created.matchId);

        const beforeBot2Pos = { ...game.players.get("bot:red:2")!.body.physicsPosition };
        const beforeBot2Vel = { ...game.players.get("bot:red:2")!.body.velocity };
        const beforeHumanPos = { ...game.players.get(h1.playerId)!.body.physicsPosition };
        const beforeHumanVel = { ...game.players.get(h1.playerId)!.body.velocity };

        // Switch 1: must pick closest eligible AI teammate (bot:red:2)
        const res = mm.switchPlayerControl(h1.playerId);
        assert.equal(res.ok, true);
        if (!res.ok) throw new Error("unreachable");
        assert.equal(res.controlledEntityId, "bot:red:2");
        assert.equal(res.previousEntityId, h1.playerId);
        assert.equal(res.controlEpoch, 1);
        assert.equal(res.isBotEntity, true);

        // Invariant 7: Entity IDs, positions, velocities, teams untouched!
        assert.deepEqual(
            { ...game.players.get("bot:red:2")!.body.physicsPosition },
            beforeBot2Pos
        );
        assert.deepEqual(
            { ...game.players.get("bot:red:2")!.body.velocity },
            beforeBot2Vel
        );
        assert.deepEqual(
            { ...game.players.get(h1.playerId)!.body.physicsPosition },
            beforeHumanPos
        );
        assert.deepEqual(
            { ...game.players.get(h1.playerId)!.body.velocity },
            beforeHumanVel
        );
        assert.equal(game.players.get("bot:red:2")!.team, "RED");
        assert.equal(game.players.get(h1.playerId)!.team, "RED");

        assertOwnershipInvariants(mm, created.matchId);

        // Stale controlEpoch=0 input packet from before switch is rejected!
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, up: true }, 1, 0),
            false
        );

        // Fresh controlEpoch=1 input routes exclusively to bot:red:2 (NOT h1's original entity)
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, down: true }, 1, 1),
            true
        );

        // Zero velocities briefly so we can verify exact movement direction after ticks
        game.players.get("bot:red:2")!.body.velocity = new Vector2(0, 0);
        game.players.get(h1.playerId)!.body.velocity = new Vector2(0, 0);

        const snap = mm.tickMatch(created.matchId, 1 / 60)!;
        const bot2Snap = snap.players.find((p) => p.id === "bot:red:2")!;
        const origHumanSnap = snap.players.find((p) => p.id === h1.playerId)!;

        // bot:red:2 moved downward strictly from human input and received human ack seq=1
        assert.ok(bot2Snap.vy > 0, "Newly human-controlled bot must respond to human DOWN input");
        assert.equal(bot2Snap.lastProcessedInputSeq, 1);
        // Original human entity is now AI-controlled (ack stays 0, driven by BotManager)
        assert.equal(origHumanSnap.lastProcessedInputSeq, 0);
        const aiStates = mm.getMatchBotStates(created.matchId);
        assert.ok(
            aiStates.some((s) => s.botId === h1.playerId),
            "Original human entity must now be driven by BotManager"
        );
        assert.ok(
            !aiStates.some((s) => s.botId === "bot:red:2"),
            "Human-controlled bot entity must NOT be driven by BotManager"
        );
    });

    it("enforces concurrency safety: simultaneous requests for the same bot cannot both succeed, and reservations always clean up", async () => {
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);

        // RED team: h1, h2, bot:red:1 (only ONE eligible AI teammate bot!)
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        // Human 1 starts switching and reserves bot:red:1, pausing before commit
        const lockResults: {
            h2DuringLock: ReturnType<typeof mm.switchPlayerControl> | null;
            h1ReentryDuringLock: ReturnType<typeof mm.switchPlayerControl> | null;
        } = {
            h2DuringLock: null,
            h1ReentryDuringLock: null,
        };

        const h1Promise = mm.switchPlayerControlAsync(h1.playerId, {
            onTargetReserved: async (reservedBotId) => {
                assert.equal(reservedBotId, "bot:red:1");

                // While Human 1 holds bot:red:1's reservation:
                // 1) Human 1 cannot start a second concurrent switch
                lockResults.h1ReentryDuringLock = mm.switchPlayerControl(
                    h1.playerId
                );
                // 2) Human 2 simultaneously requesting switch for the only bot MUST be rejected with BOT_RESERVED!
                lockResults.h2DuringLock = mm.switchPlayerControl(h2.playerId);

                releaseBarrier();
                await barrier;
            },
        });

        const h1Result = await h1Promise;

        assert.equal(h1Result.ok, true);
        if (h1Result.ok) {
            assert.equal(h1Result.controlledEntityId, "bot:red:1");
        }
        assert.ok(lockResults.h1ReentryDuringLock);
        assert.equal(lockResults.h1ReentryDuringLock.ok, false);
        if (!lockResults.h1ReentryDuringLock.ok) {
            assert.equal(
                lockResults.h1ReentryDuringLock.code,
                "SWITCH_IN_PROGRESS"
            );
        }
        assert.ok(lockResults.h2DuringLock);
        assert.equal(lockResults.h2DuringLock.ok, false);
        if (!lockResults.h2DuringLock.ok) {
            assert.equal(lockResults.h2DuringLock.code, "BOT_RESERVED");
        }

        // All reservations released cleanly and invariants hold!
        assertOwnershipInvariants(mm, created.matchId, true);

        // Human 2 now retries: bot:red:1 is controlled by Human 1 (NEVER stolen!),
        // so Human 2 gets Human 1's now-AI-controlled original entity instead!
        const h2Retry = mm.switchPlayerControl(h2.playerId);
        assert.equal(h2Retry.ok, true);
        if (h2Retry.ok) {
            assert.notEqual(h2Retry.controlledEntityId, "bot:red:1");
            assert.equal(h2Retry.controlledEntityId, h1.playerId);
        }
        assertOwnershipInvariants(mm, created.matchId, true);

        // Verify reservations clean up even if an unexpected exception occurs mid-transaction
        await assert.rejects(
            () =>
                mm.switchPlayerControlAsync(h1.playerId, {
                    onTargetReserved: async () => {
                        throw new Error("Simulated mid-switch failure");
                    },
                }),
            /Simulated mid-switch failure/
        );
        assertOwnershipInvariants(mm, created.matchId, true);
    });

    it("rejects switching in 1v1 human-vs-bot (no teammate bot) and never allows switching to opponents or human-controlled teammates", () => {
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);

        // 1v1: RED = h1, BLUE = bot:blue:1 (opponent only -> NO eligible teammate bot)
        const m1v1 = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(m1v1.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(m1v1.matchId, 2);
        mm.startMatch(m1v1.matchId);

        const res1v1 = mm.switchPlayerControl(h1.playerId);
        assert.equal(res1v1.ok, false);
        if (!res1v1.ok) {
            assert.equal(res1v1.code, "NO_ELIGIBLE_BOT");
        }
        assertOwnershipInvariants(mm, m1v1.matchId);
        mm.abandonMatch(m1v1.matchId, "done");

        // 2v2 all-human RED team (h1 + h2 on RED, bots only on BLUE): no AI teammate on RED!
        const h2 = makeHuman(2);
        const m2v2 = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(m2v2.matchId, h1, "RED");
        mm.addPlayer(m2v2.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(m2v2.matchId, 4); // BLUE gets 2 bots, RED has 0 bots
        mm.startMatch(m2v2.matchId);

        const resNoTeamBot = mm.switchPlayerControl(h1.playerId);
        assert.equal(resNoTeamBot.ok, false);
        if (!resNoTeamBot.ok) {
            assert.equal(resNoTeamBot.code, "NO_ELIGIBLE_BOT");
        }
        assert.equal(
            mm.getHumanControlState(h1.playerId)!.controlledEntityId,
            h1.playerId
        );
        assert.equal(
            mm.getHumanControlState(h2.playerId)!.controlledEntityId,
            h2.playerId
        );
        assertOwnershipInvariants(mm, m2v2.matchId);
    });

    it("supports repeated consecutive switching across teammate bots without ownership corruption and respects cooldown & match phase", () => {
        let nowMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => nowMs,
            switchCooldownMs: 150,
        });
        const h1 = makeHuman(1);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);

        // Reject before match starts (WAITING)
        const beforeStart = mm.switchPlayerControl(h1.playerId);
        assert.equal(beforeStart.ok, false);
        if (!beforeStart.ok) {
            assert.equal(beforeStart.code, "MATCH_NOT_PLAYING");
        }

        mm.startMatch(created.matchId);
        const game = getGame(mm, created.matchId);

        // Perform 10 repeated switches while advancing ball & clock
        let expectedEpoch = 0;
        for (let i = 0; i < 10; i++) {
            nowMs += 200;
            const prevEntity =
                mm.getHumanControlState(h1.playerId)!.controlledEntityId!;
            const res = mm.switchPlayerControl(h1.playerId);
            assert.equal(res.ok, true);
            if (res.ok) {
                expectedEpoch += 1;
                assert.equal(res.controlEpoch, expectedEpoch);
                assert.equal(res.previousEntityId, prevEntity);
                assert.notEqual(res.controlledEntityId, prevEntity);
            }
            assertOwnershipInvariants(mm, created.matchId);

            // Immediate retry inside 150ms cooldown is rejected cleanly
            const tooFast = mm.switchPlayerControl(h1.playerId);
            assert.equal(tooFast.ok, false);
            if (!tooFast.ok) {
                assert.equal(tooFast.code, "SWITCH_COOLDOWN");
            }
        }

        // Reject during GOAL_SCORED phase
        nowMs += 200;
        game.matchState.state = GameState.GOAL_SCORED;
        const duringGoal = mm.switchPlayerControl(h1.playerId);
        assert.equal(duringGoal.ok, false);
        if (!duringGoal.ok) {
            assert.equal(duringGoal.code, "MATCH_NOT_PLAYING");
        }

        // Reject invalid/unknown human and bot IDs
        assert.equal(mm.switchPlayerControl("unknown-human").ok, false);
        assert.equal(mm.switchPlayerControl("bot:red:1").ok, false);
        assertOwnershipInvariants(mm, created.matchId);
    });

    it("returns controlled bot to AI on human disconnect, protects entity controlled by another human, and avoids stale ownership on reconnect", () => {
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);

        // 3v3: RED = h1, h2, bot:red:1; BLUE = 3 bots
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        // 1. h1 switches to bot:red:1 (h1's original entity becomes AI-controlled)
        const s1 = mm.switchPlayerControl(h1.playerId);
        assert.equal(s1.ok, true);
        if (s1.ok) assert.equal(s1.controlledEntityId, "bot:red:1");

        // 2. h1 disconnects while controlling bot:red:1 (with h2 still connected so match continues)
        const afterDisc = mm.removePlayer(h1.playerId)!;
        assert.equal(afterDisc.status, "PLAYING");

        const snapAfterDisc = mm.getMatchControlSnapshot(created.matchId)!;
        // bot:red:1 MUST immediately return to AI control!
        assert.equal(snapAfterDisc.entityControllers.get("bot:red:1")?.type, "BOT");
        assert.equal(snapAfterDisc.aiControlledEntityIds.has("bot:red:1"), true);
        // No stale human ownership or reservations remain for h1
        assert.equal(snapAfterDisc.humanControlledEntity.has(h1.playerId), false);
        // h1's original entity stays on the pitch, played by the computer
        assert.equal(getGame(mm, created.matchId).players.has(h1.playerId), true);
        assert.equal(snapAfterDisc.aiControlledEntityIds.has(h1.playerId), true);
        assertOwnershipInvariants(mm, created.matchId);

        // Stale input from disconnected h1 is rejected
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, right: true }, 1, 1),
            false
        );

        // 3. h1 reconnects -> gets fresh ownership of their restored entity (NOT stale bot:red:1!)
        mm.addPlayer(created.matchId, h1);
        const restoredCtrl = mm.getHumanControlState(h1.playerId)!;
        assert.equal(restoredCtrl.controlledEntityId, h1.playerId);
        assert.ok(restoredCtrl.controlEpoch > 1);
        assertOwnershipInvariants(mm, created.matchId);

        // 4. Cross-disconnect edge case: h1 switches to bot:red:1, h2 switches to h1's original entity,
        // then h1 disconnects -> bot:red:1 returns to AI, AND h2's controlled entity (h1.playerId) is NOT deleted!
        const sw1 = mm.switchPlayerControl(h1.playerId);
        assert.equal(sw1.ok, true);
        const sw2 = mm.switchPlayerControl(h2.playerId);
        assert.equal(sw2.ok, true);
        if (sw2.ok) assert.equal(sw2.controlledEntityId, h1.playerId);

        mm.removePlayer(h1.playerId);
        assert.equal(
            getGame(mm, created.matchId).players.has(h1.playerId),
            true,
            "Entity actively controlled by another connected human must not be deleted"
        );
        assert.equal(
            mm.getHumanControlState(h2.playerId)!.controlledEntityId,
            h1.playerId
        );
        assert.equal(
            mm.getMatchControlSnapshot(created.matchId)!.aiControlledEntityIds.has(
                "bot:red:1"
            ),
            true
        );
        assertOwnershipInvariants(mm, created.matchId);

        // When h1 reconnects while h2 still controls h1's original entity, h1 gets an
        // eligible AI-controlled RED teammate (either bot:red:1 or h2's now-AI entity)
        // without stealing h1.playerId from h2!
        mm.addPlayer(created.matchId, h1);
        assert.equal(
            mm.getHumanControlState(h2.playerId)!.controlledEntityId,
            h1.playerId
        );
        const h1FallbackEntity =
            mm.getHumanControlState(h1.playerId)!.controlledEntityId;
        assert.notEqual(h1FallbackEntity, h1.playerId);
        assert.ok(
            h1FallbackEntity === "bot:red:1" || h1FallbackEntity === h2.playerId,
            `Expected h1 fallback entity to be an available AI RED teammate, got ${h1FallbackEntity}`
        );
        assertOwnershipInvariants(mm, created.matchId);

        // Abandoning the match releases all control maps and reservations cleanly.
        mm.abandonMatch(created.matchId, "Test end");
        assert.equal(mm.getMatchControlSnapshot(created.matchId), null);
        assert.equal(mm.getHumanControlState(h1.playerId), null);
        assert.equal(mm.getHumanControlState(h2.playerId), null);
    });

    it("integrates cleanly with client LocalPlayerPredictor, SnapshotInterpolator, and LocalBallShadow across a mid-match switch", () => {
        let nowMs = 1_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => nowMs,
            switchCooldownMs: 0,
        });
        const h1 = makeHuman(1);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        const game = getGame(mm, created.matchId);
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        game.ball.physicsPosition = new Vector2(645, centerY);
        game.players.get(h1.playerId)!.body.physicsPosition = new Vector2(220, centerY);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(600, centerY); // right next to ball!

        const predictor = new LocalPlayerPredictor();
        const interpolator = new SnapshotInterpolator();
        const ballShadow = new LocalBallShadow();

        // Tick 1 under original entity (far from ball -> ballShadow alpha = 0)
        let controlledId = h1.playerId;
        nowMs += 16.67;
        const snap1 = mm.tickMatch(created.matchId, 1 / 60)!;
        predictor.syncFromAuthoritativeSnapshot(snap1, controlledId, nowMs);
        interpolator.push(snap1, nowMs);
        ballShadow.syncFromAuthoritativeSnapshot(snap1, nowMs);
        predictor.update(1 / 60, NEUTRAL, 0, nowMs);
        ballShadow.update(1 / 60, nowMs, predictor.getRenderedPosition());
        assert.equal(ballShadow.getShadowBlendAlpha(), 0);

        // Switch control to bot:red:1 (45 units from ball!)
        const sw = mm.switchPlayerControl(h1.playerId);
        assert.equal(sw.ok, true);
        if (!sw.ok) throw new Error("unreachable");
        controlledId = sw.controlledEntityId;
        assert.equal(controlledId, "bot:red:1");

        ballShadow.notifyLocalPlayerSwitched();
        mm.updatePlayerInput(
            h1.playerId,
            { ...NEUTRAL, right: true },
            1,
            sw.controlEpoch
        );

        nowMs += 16.67;
        const snap2 = mm.tickMatch(created.matchId, 1 / 60)!;
        predictor.syncFromAuthoritativeSnapshot(snap2, controlledId, nowMs);
        interpolator.push(snap2, nowMs);
        ballShadow.syncFromAuthoritativeSnapshot(snap2, nowMs);
        predictor.update(1 / 60, { ...NEUTRAL, right: true }, 1, nowMs);
        ballShadow.update(1 / 60, nowMs, predictor.getRenderedPosition());

        // Predictor hard-snapped cleanly to bot:red:1 and ballShadow immediately aligned alpha to 1.0!
        assert.equal(predictor.getPredictedState()!.id, "bot:red:1");
        assert.equal(ballShadow.getShadowBlendAlpha(), 1);
        assert.equal(predictor.getLastAcknowledgedSeq(), 1);
    });
});
