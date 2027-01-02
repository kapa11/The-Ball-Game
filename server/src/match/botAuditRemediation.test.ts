import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import type {
    PlayerInput,
    SwitchControlAck,
} from "../../../shared/protocol.ts";
import { InputTransmitter } from "../../../client/src/input/InputTransmitter.ts";
import { ClientControlSwitcher } from "../../../client/src/network/ClientControlSwitcher.ts";
import { ClientPerfMonitor } from "../../../client/src/network/ClientPerfMonitor.ts";
import { InputAckTracker } from "../../../client/src/network/InputAckTracker.ts";
import { LocalBallShadow } from "../../../client/src/network/LocalBallShadow.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import {
    BotManager,
    canExecuteEndlineUnpinKick,
    detectPitchCorner,
    evaluateShootingAngle,
} from "../bot/BotManager.ts";
import { DrizzleMatchPersistenceStore } from "../db/matchRepository.ts";
import { matches, matchPlayers } from "../db/schema.ts";
import { RoomManager } from "../room/RoomManager.ts";
import {
    RoomSocketCoordinator,
    type ManagedRoomSocket,
} from "../room/RoomSocketCoordinator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
    type MatchArchiveRecord,
} from "./MatchManager.ts";
import {
    registerMatchSocketHandlers,
    type MatchEventSocket,
} from "./matchSocketHandlers.ts";

const PITCH_MIN_X = Field.WORLD_MARGIN_X;
const PITCH_MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
const PITCH_MIN_Y = Field.WORLD_MARGIN_Y;
const PITCH_MAX_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT;
const CENTER_X = PITCH_MIN_X + Field.PITCH_WIDTH / 2;
const CENTER_Y = PITCH_MIN_Y + Field.PITCH_HEIGHT / 2;
const GOAL_TOP_Y = PITCH_MIN_Y + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
const GOAL_BOTTOM_Y = GOAL_TOP_Y + Field.GOAL_WIDTH;
const DT = 1 / 60;

const NEUTRAL: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

function makeHuman(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000050${n}`,
        userId: `10000000-0000-4000-8000-00000000050${n}`,
        username: `audit${n}`,
        displayName: `Audit ${n}`,
    };
}

function getGame(mm: MatchManager, matchId: string): Game {
    return (
        mm as unknown as { activeMatches: Map<string, { game: Game }> }
    ).activeMatches.get(matchId)!.game;
}

class FakeEventSocket implements MatchEventSocket {
    public readonly id: string;
    public connected = true;
    public readonly emitted: Array<{ event: string; payload: unknown }> = [];
    public readonly rooms = new Set<string>();
    private readonly handlers = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(id: string) {
        this.id = id;
    }

    public on(event: string, listener: (...args: unknown[]) => void): this {
        const list = this.handlers.get(event) ?? [];
        list.push(listener);
        this.handlers.set(event, list);
        return this;
    }

    public trigger(event: string, ...args: unknown[]): void {
        for (const listener of this.handlers.get(event) ?? []) {
            listener(...args);
        }
    }

    public emit(event: string, payload?: unknown): void {
        this.emitted.push({ event, payload });
    }

    public async join(channel: string): Promise<void> {
        this.rooms.add(channel);
    }

    public async leave(channel: string): Promise<void> {
        this.rooms.delete(channel);
    }

    public disconnect(): void {
        this.connected = false;
    }
}

describe("Audit Remediation — Major Findings #1, #2, #3", () => {
    it("Major #1: LocalPlayerPredictor.switchEntity immediately resyncs to new entity on the exact same reconciled snapshot tick", () => {
        let nowMs = 5_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => nowMs,
            switchCooldownMs: 0,
        });
        const h1 = makeHuman(1);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 4); // 2v2: RED = h1 + bot:red:1
        mm.startMatch(created.matchId);

        const game = getGame(mm, created.matchId);
        game.ball.physicsPosition = new Vector2(640, CENTER_Y);
        game.players.get(h1.playerId)!.body.physicsPosition = new Vector2(220, CENTER_Y);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(600, CENTER_Y);

        // Advance to snapshot tick N (e.g. tick 1)
        nowMs += 17;
        const snapN = mm.tickMatch(created.matchId, DT)!;
        const tickN = snapN.tick;

        const predictor = new LocalPlayerPredictor();
        const ballShadow = new LocalBallShadow();

        // Predictor reconciles snapshot tick N for entity A (h1)
        predictor.syncFromAuthoritativeSnapshot(snapN, h1.playerId, nowMs);
        ballShadow.syncFromAuthoritativeSnapshot(snapN, nowMs);
        predictor.update(DT, { ...NEUTRAL, right: true }, 1, nowMs);
        assert.equal(predictor.getPredictedState()!.id, h1.playerId);
        assert.equal(predictor.getLastReconciledTick(), tickN);
        assert.ok(predictor.getPendingInputCount() > 0);
        ballShadow.update(DT, nowMs, predictor.getRenderedPosition());
        assert.equal(ballShadow.getShadowBlendAlpha(), 0, "h1 is far from ball");

        // Switch control to bot:red:1 and resync using the EXACT SAME snapshot tick N!
        predictor.switchEntity("bot:red:1", snapN, nowMs);
        ballShadow.notifyLocalPlayerSwitched();

        const afterSwitch = predictor.getPredictedState()!;
        assert.equal(
            afterSwitch.id,
            "bot:red:1",
            "Predictor must immediately track entity B on the same snapshot tick"
        );
        assert.equal(afterSwitch.team, "RED");
        const authBot = snapN.players.find((p) => p.id === "bot:red:1")!;
        assert.equal(afterSwitch.x, authBot.x);
        assert.equal(afterSwitch.y, authBot.y);
        assert.equal(afterSwitch.vx, authBot.vx);
        assert.equal(afterSwitch.vy, authBot.vy);
        assert.equal(predictor.getPendingInputCount(), 0);
        assert.equal(predictor.getLastReconciledTick(), tickN);

        // LocalBallShadow must now initialize blend alpha from bot:red:1's position (~40 units from ball -> alpha = 1)
        ballShadow.update(DT, nowMs, predictor.getRenderedPosition());
        assert.equal(
            ballShadow.getShadowBlendAlpha(),
            1,
            "LocalBallShadow must align with entity B's close proximity immediately"
        );
    });

    it("Major #2: empty corner ball never accumulates deadlock ticks; requires a full 3s congestion window after bots arrive", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:blue:1", "BLUE");
        game.matchState.state = GameState.PLAYING;

        const cornerBall = new Vector2(
            PITCH_MIN_X + Ball.BALL_RADIUS + 2,
            PITCH_MIN_Y + Ball.BALL_RADIUS + 2
        );
        const aiIds = new Set(["bot:red:1", "bot:blue:1"]);
        const inputs: PlayerInputs = new Map();

        // Phase 1: Ball sits stationary in TOP_LEFT corner for 200 ticks with NO players nearby
        for (let tick = 1; tick <= 200; tick++) {
            game.ball.physicsPosition = new Vector2(cornerBall.x, cornerBall.y);
            game.ball.velocity = new Vector2(0, 0);
            game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
                CENTER_X,
                CENTER_Y
            );
            game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
                CENTER_X + 100,
                CENTER_Y
            );
            bm.updateMatchBots("m-empty-corner", game, aiIds, inputs, tick, DT);

            const dl = bm.getCornerDeadlockState("m-empty-corner")!;
            assert.equal(dl.trappedTicks, 0);
            assert.equal(dl.recoveryActive, false);
        }

        // Phase 2: Two bots arrive in the corner at tick 201 -> MUST NOT trigger immediately!
        for (let offset = 1; offset <= 179; offset++) {
            const tick = 200 + offset;
            game.ball.physicsPosition = new Vector2(cornerBall.x, cornerBall.y);
            game.ball.velocity = new Vector2(0, 0);
            game.players.get("bot:red:1")!.body.physicsPosition = cornerBall.add(
                new Vector2(28, 12)
            );
            game.players.get("bot:blue:1")!.body.physicsPosition = cornerBall.add(
                new Vector2(14, 30)
            );
            bm.updateMatchBots("m-empty-corner", game, aiIds, inputs, tick, DT);

            const dl = bm.getCornerDeadlockState("m-empty-corner")!;
            assert.equal(
                dl.recoveryActive,
                false,
                `Must not trigger before 180 congested ticks (offset=${offset})`
            );
            assert.equal(dl.trappedTicks, offset);
        }

        // Phase 3: Tick 380 (180th continuous congested tick = 3.0s) triggers recovery!
        bm.updateMatchBots("m-empty-corner", game, aiIds, inputs, 380, DT);
        const dlTriggered = bm.getCornerDeadlockState("m-empty-corner")!;
        assert.equal(dlTriggered.recoveryActive, true);
        assert.ok(dlTriggered.yieldingBotId !== null);
    });

    it("Major #3: ClientPerfMonitor.resetInputAckTracking clears ack sequence watermark while preserving RTT & jitter history", () => {
        const perf = new ClientPerfMonitor();
        const entityA = "player-a";
        const entityB = "bot:red:1";

        // Record RTT samples
        perf.recordRtt(42);
        perf.recordRtt(48);

        // Drive inputs and snapshots up to seq = 150 on entity A
        let t = 1_000;
        let serverTime = 10_000;
        for (let seq = 1; seq <= 150; seq++) {
            perf.recordInputSent(seq, t);
            t += 35;
            serverTime += 33.33;
            perf.recordSnapshotReceived(
                {
                    players: [
                        {
                            id: entityA,
                            team: "RED",
                            x: 300,
                            y: CENTER_Y,
                            vx: 0,
                            vy: 0,
                            lastProcessedInputSeq: seq,
                            lastProcessedInputTicks: 1,
                        },
                        {
                            id: entityB,
                            team: "RED",
                            x: 500,
                            y: CENTER_Y,
                            vx: 0,
                            vy: 0,
                            lastProcessedInputSeq: 0,
                            lastProcessedInputTicks: 0,
                        },
                    ],
                    ball: { x: CENTER_X, y: CENTER_Y, vx: 0, vy: 0 },
                    score: { left: 0, right: 0 },
                    timer: 1,
                    durationSeconds: 300,
                    remainingSeconds: 299,
                    goalLimit: 5,
                    tick: seq * 2,
                    serverTimeMs: serverTime,
                    phase: GameState.PLAYING,
                },
                entityA,
                t
            );
        }

        const beforeSwitch = perf.getSnapshot();
        assert.equal(beforeSwitch.rttMs.count, 2);
        assert.ok(beforeSwitch.snapshotJitterMs.count > 100);
        assert.equal(beforeSwitch.inputAckDelayMs.latest, 35);

        // Switch entities -> reset input ack tracking ONLY
        perf.resetInputAckTracking();
        const rightAfterReset = perf.getSnapshot();
        assert.equal(rightAfterReset.rttMs.count, 2, "RTT history preserved");
        assert.equal(
            rightAfterReset.snapshotJitterMs.count,
            beforeSwitch.snapshotJitterMs.count,
            "Snapshot jitter history preserved"
        );
        assert.equal(rightAfterReset.trackedPendingSeqCount, 0);
        assert.equal(rightAfterReset.inputAckDelayMs.latest, null);

        // Send seq = 1 on entity B and acknowledge it 52ms later -> MUST measure immediately!
        t += 20;
        perf.recordInputSent(1, t);
        t += 52;
        serverTime += 33.33;
        perf.recordSnapshotReceived(
            {
                players: [
                    {
                        id: entityA,
                        team: "RED",
                        x: 300,
                        y: CENTER_Y,
                        vx: 0,
                        vy: 0,
                        lastProcessedInputSeq: 0,
                        lastProcessedInputTicks: 0,
                    },
                    {
                        id: entityB,
                        team: "RED",
                        x: 510,
                        y: CENTER_Y,
                        vx: 50,
                        vy: 0,
                        lastProcessedInputSeq: 1,
                        lastProcessedInputTicks: 1,
                    },
                ],
                ball: { x: CENTER_X, y: CENTER_Y, vx: 0, vy: 0 },
                score: { left: 0, right: 0 },
                timer: 2,
                durationSeconds: 300,
                remainingSeconds: 298,
                goalLimit: 5,
                tick: 302,
                serverTimeMs: serverTime,
                phase: GameState.PLAYING,
            },
            entityB,
            t
        );

        const afterSwitchAck = perf.getSnapshot();
        assert.equal(
            afterSwitchAck.inputAckDelayMs.latest,
            52,
            "inputAckDelayMs must resume measuring immediately at seq = 1"
        );
        assert.equal(afterSwitchAck.rttMs.count, 2);
    });
});

describe("Audit Remediation — Minor Findings #1, #2, #3, #5", () => {
    it("Minor #1: hands a departed human's original entity to the computer once an adopting teammate switches away or disconnects", () => {
        // Case A: h2 adopts h1's entity, h1 disconnects, then h2 switches away -> the computer takes h1's entity over
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);
        const h3 = makeHuman(3); // BLUE human keeps match alive when RED humans leave
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "RED");
        mm.addPlayer(created.matchId, h3, "BLUE");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        assert.equal(mm.switchPlayerControl(h1.playerId).ok, true); // h1 -> bot:red:1
        const sw2 = mm.switchPlayerControl(h2.playerId); // h2 -> h1.playerId
        assert.equal(sw2.ok, true);
        if (sw2.ok) assert.equal(sw2.controlledEntityId, h1.playerId);

        // h1 leaves: h1.playerId stays alive while h2 controls it
        mm.removePlayer(h1.playerId);
        assert.equal(getGame(mm, created.matchId).players.has(h1.playerId), true);

        // h2 switches away from h1.playerId -> with bots on, the computer keeps the team at full strength
        const sw2Away = mm.switchPlayerControl(h2.playerId);
        assert.equal(sw2Away.ok, true);
        assert.equal(
            getGame(mm, created.matchId).players.has(h1.playerId),
            true,
            "Departed human's original entity must stay on the pitch once released"
        );
        const ctrlSnap = mm.getMatchControlSnapshot(created.matchId)!;
        assert.equal(ctrlSnap.entityControllers.get(h1.playerId)?.type, "BOT");
        assert.equal(ctrlSnap.aiControlledEntityIds.has(h1.playerId), true);

        // Stepping BotManager makes it play
        mm.tickMatch(created.matchId, DT);
        assert.equal(
            mm.getMatchBotStates(created.matchId).some((b) => b.botId === h1.playerId),
            true
        );

        // Case B: h1 reconnects (taking h1.playerId back), cross-swap happens again,
        // h1 leaves, then h2 ALSO disconnects -> the computer plays both
        mm.addPlayer(created.matchId, h1);
        assert.equal(getGame(mm, created.matchId).players.has(h1.playerId), true);
        // Ensure h2 is on its own entity first or switch h1 off h1.playerId
        assert.equal(mm.switchPlayerControl(h1.playerId).ok, true);
        // Position h1.playerId closest to ball so h2 switches to h1.playerId
        const g = getGame(mm, created.matchId);
        g.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        g.players.get(h1.playerId)!.body.physicsPosition = new Vector2(CENTER_X - 10, CENTER_Y);
        for (const [id, p] of g.players) {
            if (p.team === "RED" && id !== h1.playerId) {
                p.body.physicsPosition = new Vector2(PITCH_MIN_X + 80, PITCH_MIN_Y + 80);
            }
        }
        const h2AdoptsH1 = mm.switchPlayerControl(h2.playerId);
        assert.equal(h2AdoptsH1.ok, true);
        if (h2AdoptsH1.ok) assert.equal(h2AdoptsH1.controlledEntityId, h1.playerId);

        mm.removePlayer(h1.playerId);
        assert.equal(g.players.has(h1.playerId), true);

        mm.removePlayer(h2.playerId);
        assert.equal(
            g.players.has(h1.playerId),
            true,
            "Adopted departed-human entity must stay when adopter disconnects"
        );
        assert.equal(g.players.has(h2.playerId), true);
        const snapAfterBoth = mm.getMatchControlSnapshot(created.matchId)!;
        assert.equal(snapAfterBoth.aiControlledEntityIds.has(h1.playerId), true);
        assert.equal(snapAfterBoth.aiControlledEntityIds.has(h2.playerId), true);
    });

    it("Minor #1 (voluntary leave): removes an adopted human's original entity once the adopting teammate switches away", () => {
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        const g = getGame(mm, created.matchId);
        // h1 switches to bot:red:1, then h2 adopts h1's original entity.
        assert.equal(mm.switchPlayerControl(h1.playerId).ok, true);
        g.ball.physicsPosition = new Vector2(PITCH_MIN_X + 200, PITCH_MIN_Y + 200);
        g.players.get(h1.playerId)!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 210,
            PITCH_MIN_Y + 200
        );
        for (const [id, p] of g.players) {
            if (p.team === "RED" && id !== h1.playerId) {
                p.body.physicsPosition = new Vector2(PITCH_MIN_X + 60, PITCH_MIN_Y + 60);
            }
        }
        const adopt = mm.switchPlayerControl(h2.playerId);
        assert.equal(adopt.ok, true);
        if (adopt.ok) assert.equal(adopt.controlledEntityId, h1.playerId);

        // h1 voluntarily leaves: entity stays while h2 actively controls it.
        mm.removePlayer(h1.playerId, { voluntary: true });
        assert.equal(g.players.has(h1.playerId), true);

        // Once h2 switches away, h1's permanently departed entity is cleanly removed.
        const switchAway = mm.switchPlayerControl(h2.playerId);
        assert.equal(switchAway.ok, true);
        assert.equal(g.players.has(h1.playerId), false);
        const ctrlSnap = mm.getMatchControlSnapshot(created.matchId)!;
        assert.equal(ctrlSnap.entityControllers.has(h1.playerId), false);
        assert.equal(ctrlSnap.aiControlledEntityIds.has(h1.playerId), false);
    });

    it("Minor #2: urgentDanger triggers role allocation only on rising edge of entering danger zone", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            roleUpdateIntervalTicks: 10,
            defensiveDangerRadius: 240,
        });
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        const humanId = makeHuman(1).playerId;
        game.addPlayer(humanId, "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        game.matchState.state = GameState.PLAYING;

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        // Tick 1: ball at midfield -> initial allocation (count = 1)
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 120,
            CENTER_Y
        );
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 200,
            CENTER_Y - 50
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 220,
            CENTER_Y + 50
        );
        bm.updateMatchBots("m-danger", game, aiIds, inputs, 1, DT);
        assert.equal(bm.getTeamAllocationCount("m-danger", "RED"), 1);

        // Tick 3 (before 10-tick interval): ball enters RED danger zone -> immediate rising-edge allocation!
        // Human is right next to ball so clearerBotId remains null.
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 125, CENTER_Y);
        bm.updateMatchBots("m-danger", game, aiIds, inputs, 3, DT);
        assert.equal(
            bm.getTeamAllocationCount("m-danger", "RED"),
            2,
            "Entering danger zone must trigger immediate allocation"
        );

        // Ticks 4..9: ball STAYS inside danger zone with clearerBotId === null -> MUST NOT reallocate every tick!
        for (let tick = 4; tick <= 9; tick++) {
            bm.updateMatchBots("m-danger", game, aiIds, inputs, tick, DT);
            assert.equal(
                bm.getTeamAllocationCount("m-danger", "RED"),
                2,
                `Remaining in danger zone must respect roleUpdateIntervalTicks (failed at tick ${tick})`
            );
        }

        // Tick 10: ball leaves danger zone (still < 10 ticks since tick 3)
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        bm.updateMatchBots("m-danger", game, aiIds, inputs, 10, DT);
        assert.equal(bm.getTeamAllocationCount("m-danger", "RED"), 2);

        // Tick 11: ball re-enters danger zone -> rising edge triggers immediate allocation again!
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 125, CENTER_Y);
        bm.updateMatchBots("m-danger", game, aiIds, inputs, 11, DT);
        assert.equal(
            bm.getTeamAllocationCount("m-danger", "RED"),
            3,
            "Re-entering danger zone must trigger immediate allocation again"
        );
    });

    it("Minor #3: allows safe lateral/inward endline unpin kicks for both teams while blocking own-goal kicks", () => {
        // 1. RED own left endline, ball above goal mouth (safe lateral UP away from goal mouth)
        const redBallTop = new Vector2(PITCH_MIN_X + Ball.BALL_RADIUS, GOAL_TOP_Y - 120);
        const redSafeBot = new Vector2(PITCH_MIN_X + 16, redBallTop.y + 24);
        const redSafeEval = evaluateShootingAngle("RED", redSafeBot, redBallTop);
        assert.equal(
            canExecuteEndlineUnpinKick("RED", redSafeBot, redBallTop, redSafeEval),
            true
        );
        // Unsafe RED bot ABOVE ball kicking DOWN toward own goal mouth -> rejected!
        const redUnsafeBot = new Vector2(PITCH_MIN_X + 16, redBallTop.y - 24);
        const redUnsafeEval = evaluateShootingAngle("RED", redUnsafeBot, redBallTop);
        assert.equal(
            canExecuteEndlineUnpinKick("RED", redUnsafeBot, redBallTop, redUnsafeEval),
            false
        );

        // 2. BLUE own right endline, ball below goal mouth (safe lateral DOWN away from goal mouth)
        const blueBallBottom = new Vector2(
            PITCH_MAX_X - Ball.BALL_RADIUS,
            GOAL_BOTTOM_Y + 120
        );
        const blueSafeBot = new Vector2(PITCH_MAX_X - 16, blueBallBottom.y - 24);
        const blueSafeEval = evaluateShootingAngle("BLUE", blueSafeBot, blueBallBottom);
        assert.equal(
            canExecuteEndlineUnpinKick("BLUE", blueSafeBot, blueBallBottom, blueSafeEval),
            true
        );
        // Unsafe BLUE bot BELOW ball kicking UP toward own goal mouth -> rejected!
        const blueUnsafeBot = new Vector2(PITCH_MAX_X - 16, blueBallBottom.y + 24);
        const blueUnsafeEval = evaluateShootingAngle("BLUE", blueUnsafeBot, blueBallBottom);
        assert.equal(
            canExecuteEndlineUnpinKick("BLUE", blueUnsafeBot, blueBallBottom, blueUnsafeEval),
            false
        );

        // 3. Ball in front of own goal mouth -> NEVER allowed by endline unpin exception!
        const mouthBall = new Vector2(PITCH_MAX_X - Ball.BALL_RADIUS, CENTER_Y);
        const mouthBot = new Vector2(PITCH_MAX_X - 16, CENTER_Y - 24);
        const mouthEval = evaluateShootingAngle("BLUE", mouthBot, mouthBall);
        assert.equal(
            canExecuteEndlineUnpinKick("BLUE", mouthBot, mouthBall, mouthEval),
            false
        );

        // 4. Verify BotManager actually emits kick: true for BLUE defending its own endline
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        game.addPlayer("bot:blue:1", "BLUE");
        game.matchState.state = GameState.PLAYING;
        game.ball.physicsPosition = new Vector2(blueBallBottom.x, blueBallBottom.y);
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            blueSafeBot.x,
            blueSafeBot.y
        );
        const inputs: PlayerInputs = new Map();
        bm.updateMatchBots("m-endline", game, new Set(["bot:blue:1"]), inputs, 1, DT);
        assert.equal(
            inputs.get("bot:blue:1")!.kick,
            true,
            "Defending bot must execute safe lateral unpin kick on own endline"
        );
    });

    it("Minor #5: enforces strict controlEpoch once epoch > 0 and rejects reconnect when no entity is available", async () => {
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.addPlayer(created.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 6);
        mm.startMatch(created.matchId);

        // Epoch 0: omitted controlEpoch and explicit 0 both accepted; wrong epoch rejected
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, up: true }, 1),
            true
        );
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, up: true }, 2, 0),
            true
        );
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, up: true }, 3, 1),
            false
        );

        // Switch h1 -> epoch becomes 1
        const sw = mm.switchPlayerControl(h1.playerId);
        assert.equal(sw.ok, true);
        if (!sw.ok) throw new Error("unreachable");
        assert.equal(sw.controlEpoch, 1);

        // Epoch > 0: omitted controlEpoch MUST be rejected; stale epoch 0 MUST be rejected; epoch 1 accepted!
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, right: true }, 1),
            false,
            "Omitted controlEpoch must be rejected once epoch > 0"
        );
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, right: true }, 1, 0),
            false,
            "Stale controlEpoch must be rejected"
        );
        assert.equal(
            mm.updatePlayerInput(h1.playerId, { ...NEUTRAL, right: true }, 1, 1),
            true,
            "Matching controlEpoch must be accepted"
        );

        // Reconnect no-available-entity fallback:
        // h2 adopts h1.playerId; h1 disconnects; reserve BOTH remaining AI RED entities via match internals
        // (simulating all AI entities temporarily unavailable) -> addPlayer must throw and NOT mark h1 connected!
        const sw2 = mm.switchPlayerControl(h2.playerId);
        assert.equal(sw2.ok, true);
        mm.removePlayer(h1.playerId);

        const internalMatch = (
            mm as unknown as {
                activeMatches: Map<
                    string,
                    {
                        aiControlledEntityIds: Set<string>;
                        entitySwitchReservations: Map<string, string>;
                        participants: Map<string, { connected: boolean }>;
                    }
                >;
            }
        ).activeMatches.get(created.matchId)!;

        // Reserve all AI entities on RED so none are eligible for reconnect
        for (const aiId of internalMatch.aiControlledEntityIds) {
            if (getGame(mm, created.matchId).players.get(aiId)?.team === "RED") {
                internalMatch.entitySwitchReservations.set(aiId, h2.playerId);
            }
        }

        assert.throws(
            () => mm.addPlayer(created.matchId, h1),
            /No available entity/i
        );
        assert.equal(
            internalMatch.participants.get(h1.playerId)!.connected,
            false,
            "Failed reconnect must never mark player connected without a controlled entity"
        );
        assert.equal(mm.getPlayerMatchId(h1.playerId), null);

        // Release reservations -> reconnect succeeds cleanly!
        internalMatch.entitySwitchReservations.clear();
        const rejoined = mm.addPlayer(created.matchId, h1);
        assert.equal(rejoined.participant.connected, true);
        assert.ok(mm.getHumanControlState(h1.playerId)!.controlledEntityId !== null);
    });
});

describe("Audit Remediation — Coverage Gaps A, B, C, D", () => {
    it("Gap A: End-to-end ClientControlSwitcher orchestrates accepted & rejected switches across all client subsystems", async () => {
        let nowMs = 10_000;
        const mm = new MatchManager({
            autoTick: false,
            monotonicNow: () => nowMs,
            switchCooldownMs: 0,
        });
        const h1 = makeHuman(1);
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 4); // RED: h1 + bot:red:1
        mm.startMatch(created.matchId);

        const g = getGame(mm, created.matchId);
        g.ball.physicsPosition = new Vector2(640, CENTER_Y);
        g.players.get(h1.playerId)!.body.physicsPosition = new Vector2(220, CENTER_Y);
        g.players.get("bot:red:1")!.body.physicsPosition = new Vector2(605, CENTER_Y);

        const controlState: { controlledEntityId: string | null; controlEpoch: number } = {
            controlledEntityId: h1.playerId,
            controlEpoch: 0,
        };
        const sentPackets: Array<{ seq: number; controlEpoch: number; input: PlayerInput }> = [];
        const inputAckTracker = new InputAckTracker();
        const perfMonitor = new ClientPerfMonitor();
        const predictor = new LocalPlayerPredictor();
        const ballShadow = new LocalBallShadow();

        const transmitter = new InputTransmitter((input, seq) => {
            sentPackets.push({ seq, controlEpoch: controlState.controlEpoch, input });
            perfMonitor.recordInputSent(seq, nowMs);
            mm.updatePlayerInput(h1.playerId, input, seq, controlState.controlEpoch);
            return true;
        });

        let latestSnapshot = mm.tickMatch(created.matchId, DT)!;
        const appliedEvents: string[] = [];
        const rejectedEvents: string[] = [];
        let forceReject: SwitchControlAck | null = null;

        const switcher = new ClientControlSwitcher({
            isActive: () => true,
            sendSwitchRequest: async () =>
                forceReject ?? mm.switchPlayerControl(h1.playerId),
            getLatestSnapshot: () => latestSnapshot,
            getNowMs: () => nowMs,
            inputTransmitter: transmitter,
            inputAckTracker,
            perfMonitor,
            localPlayerPredictor: predictor,
            localBallShadow: ballShadow,
            onControlApplied: (info) => appliedEvents.push(info.controlledEntityId),
            onSwitchRejected: (info) => rejectedEvents.push(info.code),
        });

        // Pre-switch gameplay: send 5 inputs, record RTT, reconcile snapshots
        perfMonitor.recordRtt(38);
        for (let i = 0; i < 5; i++) {
            nowMs += 20;
            transmitter.sendIfNeeded(
                { ...NEUTRAL, right: i % 2 === 0, up: i % 2 === 1 },
                nowMs
            );
            nowMs += 17;
            latestSnapshot = mm.tickMatch(created.matchId, DT)!;
            inputAckTracker.updateFromSnapshot(latestSnapshot, controlState.controlledEntityId);
            perfMonitor.recordSnapshotReceived(
                latestSnapshot,
                controlState.controlledEntityId,
                nowMs
            );
            predictor.syncFromAuthoritativeSnapshot(
                latestSnapshot,
                controlState.controlledEntityId,
                nowMs
            );
            ballShadow.syncFromAuthoritativeSnapshot(latestSnapshot, nowMs);
            predictor.update(DT, { ...NEUTRAL, right: true }, transmitter.getLastSeq(), nowMs);
            ballShadow.update(DT, nowMs, predictor.getRenderedPosition());
        }

        assert.equal(inputAckTracker.getLastAcknowledgedSeq(), 5);
        assert.equal(predictor.getPredictedState()!.id, h1.playerId);
        assert.equal(ballShadow.getShadowBlendAlpha(), 0);

        // 1. Rejected switch must leave all client state untouched!
        forceReject = {
            ok: false,
            code: "NO_ELIGIBLE_BOT",
            error: "No AI teammate available to switch to",
        };
        await switcher.requestSwitch(controlState);
        assert.deepEqual(rejectedEvents, ["NO_ELIGIBLE_BOT"]);
        assert.equal(controlState.controlledEntityId, h1.playerId);
        assert.equal(controlState.controlEpoch, 0);
        assert.equal(inputAckTracker.getLastAcknowledgedSeq(), 5);
        assert.equal(predictor.getPredictedState()!.id, h1.playerId);

        // 2. Accepted switch on the EXACT SAME snapshot tick resets all subsystems and reseeds predictor!
        forceReject = null;
        await switcher.requestSwitch(controlState);
        assert.deepEqual(appliedEvents, ["bot:red:1"]);
        assert.equal(controlState.controlledEntityId, "bot:red:1");
        assert.equal(controlState.controlEpoch, 1);
        assert.equal(inputAckTracker.getLastAcknowledgedSeq(), 0);
        assert.equal(perfMonitor.getSnapshot().rttMs.count, 1, "RTT preserved");
        assert.equal(perfMonitor.getSnapshot().inputAckDelayMs.latest, null);
        assert.equal(
            predictor.getPredictedState()!.id,
            "bot:red:1",
            "Predictor immediately tracks bot:red:1 on same snapshot tick"
        );

        // Next render frame immediately aligns ball shadow from bot:red:1's position
        ballShadow.update(DT, nowMs, predictor.getRenderedPosition());
        assert.equal(ballShadow.getShadowBlendAlpha(), 1);

        // Even holding the EXACT SAME input 15 ms later (well below 100 ms heartbeat),
        // InputTransmitter.resetState() forces immediate non-heartbeat retransmission under controlEpoch = 1!
        nowMs += 15;
        const heldSameInput = { ...NEUTRAL, right: true };
        const sentSeq = transmitter.sendIfNeeded(heldSameInput, nowMs);
        assert.equal(sentSeq, 6, "Monotonic seq 6 transmitted immediately after resetState()");
        const lastSent = sentPackets[sentPackets.length - 1];
        assert.equal(lastSent.seq, 6);
        assert.equal(lastSent.controlEpoch, 1);

        nowMs += 25;
        latestSnapshot = mm.tickMatch(created.matchId, DT)!;
        inputAckTracker.updateFromSnapshot(latestSnapshot, controlState.controlledEntityId);
        perfMonitor.recordSnapshotReceived(
            latestSnapshot,
            controlState.controlledEntityId,
            nowMs
        );
        assert.equal(inputAckTracker.getLastAcknowledgedSeq(), 6);
        assert.equal(perfMonitor.getSnapshot().inputAckDelayMs.latest, 25);
    });

    it("Gap B: live-physics Game.step() simulation frees a corner-trapped ball and an endline-pinned ball without manual overrides", () => {
        // Scenario 1: Corner battle under real Game.step() physics
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:blue:1", "BLUE");
        game.matchState.state = GameState.PLAYING;

        // As deep in the rounded corner as the ball fits.
        const deepest =
            Field.CORNER_RADIUS -
            (Field.CORNER_RADIUS - Ball.BALL_RADIUS) / Math.SQRT2;
        const cornerPos = new Vector2(
            PITCH_MAX_X - deepest,
            PITCH_MIN_Y + deepest
        );
        game.ball.physicsPosition = new Vector2(cornerPos.x, cornerPos.y);
        game.ball.velocity = new Vector2(0, 0);
        game.players.get("bot:red:1")!.body.physicsPosition = cornerPos.add(
            new Vector2(-34, 24)
        );
        game.players.get("bot:blue:1")!.body.physicsPosition = cornerPos.add(
            new Vector2(-8, 30)
        );

        const aiIds = new Set(["bot:red:1", "bot:blue:1"]);
        const inputs: PlayerInputs = new Map();
        let escapedCorner = false;

        for (let tick = 1; tick <= 420; tick++) {
            bm.updateMatchBots("m-live-corner", game, aiIds, inputs, tick, DT);
            game.step(DT, inputs);
            assert.equal(
                Field.isPointInsideArena(game.ball.physicsPosition),
                true,
                `Ball must stay inside arena while escaping corner (tick ${tick})`
            );
            if (detectPitchCorner(game.ball.physicsPosition) === null) {
                escapedCorner = true;
                break;
            }
        }
        assert.equal(
            escapedCorner,
            true,
            `Expected ball to escape TOP_RIGHT corner under real physics (ended at ${game.ball.physicsPosition.x.toFixed(1)}, ${game.ball.physicsPosition.y.toFixed(1)})`
        );

        // Scenario 2: Endline-pinned ball with single defending BLUE bot under real Game.step() physics
        const bm2 = new BotManager({ reactionDelayTicks: 0 });
        const game2 = new Game({ matchDuration: 300, goalLimit: 5 });
        game2.addPlayer("bot:blue:1", "BLUE");
        game2.matchState.state = GameState.PLAYING;
        const startBall = new Vector2(PITCH_MAX_X - Ball.BALL_RADIUS, GOAL_BOTTOM_Y + 120);
        game2.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
        game2.ball.velocity = new Vector2(0, 0);
        game2.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 18,
            startBall.y - 26
        );
        const inputs2: PlayerInputs = new Map();

        let maxDisplacement = 0;
        for (let tick = 1; tick <= 120; tick++) {
            bm2.updateMatchBots(
                "m-live-endline",
                game2,
                new Set(["bot:blue:1"]),
                inputs2,
                tick,
                DT
            );
            game2.step(DT, inputs2);
            maxDisplacement = Math.max(
                maxDisplacement,
                game2.ball.physicsPosition.sub(startBall).length()
            );
        }
        assert.ok(
            maxDisplacement >= 60,
            `Expected defending bot to unpin ball from own endline under real physics (maxDisplacement=${maxDisplacement.toFixed(1)})`
        );
    });

    it("Gap C: Socket.IO match:switchPlayer and message handlers enforce active-socket auth, ignore client payloads, and validate epochs", async () => {
        const rm = new RoomManager();
        const coordinator = new RoomSocketCoordinator(rm);
        const mm = new MatchManager({ autoTick: false, switchCooldownMs: 0 });
        const h1 = makeHuman(1);
        const h2 = makeHuman(2);

        const s1Old = new FakeEventSocket("sock-1-old");
        await coordinator.handleConnection(s1Old, h1);
        registerMatchSocketHandlers(s1Old, {
            playerId: h1.playerId,
            roomSocketCoordinator: coordinator,
            matchManager: mm,
        });

        const callSwitch = (
            sock: FakeEventSocket,
            payload?: unknown
        ): SwitchControlAck => {
            const box: { ack: SwitchControlAck | null } = { ack: null };
            const cb = (ack: SwitchControlAck) => {
                box.ack = ack;
            };
            if (payload !== undefined) {
                sock.trigger("match:switchPlayer", payload, cb);
            } else {
                sock.trigger("match:switchPlayer", cb);
            }
            if (!box.ack) {
                assert.fail("Expected SwitchControlAck callback");
            }
            return box.ack;
        };

        // 1. Not in match -> NOT_IN_MATCH
        const notInMatchAck = callSwitch(s1Old);
        assert.equal(notInMatchAck.ok, false);
        if (!notInMatchAck.ok) {
            assert.equal(notInMatchAck.code, "NOT_IN_MATCH");
        }

        // Start a 2v2 bot match (RED = h1 + bot:red:1, BLUE = bot:blue:1 + bot:blue:2)
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, h1, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 4);
        mm.startMatch(created.matchId);

        // 2. Client supplies malicious targetEntityId (opponent bot) -> MUST be ignored; server picks teammate bot:red:1!
        const validSwitchAck = callSwitch(s1Old, { targetEntityId: "bot:blue:1" });
        assert.equal(validSwitchAck.ok, true);
        if (validSwitchAck.ok) {
            assert.equal(validSwitchAck.controlledEntityId, "bot:red:1");
            assert.equal(validSwitchAck.controlEpoch, 1);
        }

        // 3. Socket takeover: s1New supersedes s1Old -> s1Old switch MUST fail with STALE_CONNECTION!
        const s1New = new FakeEventSocket("sock-1-new");
        await coordinator.handleConnection(s1New, h1);
        registerMatchSocketHandlers(s1New, {
            playerId: h1.playerId,
            roomSocketCoordinator: coordinator,
            matchManager: mm,
        });

        const staleAck = callSwitch(s1Old);
        assert.equal(staleAck.ok, false);
        if (!staleAck.ok) {
            assert.equal(staleAck.code, "STALE_CONNECTION");
        }

        // 4. Message handler rejects malformed & omitted controlEpoch once epoch > 0, and accepts valid epoch
        const beforePos = getGame(mm, created.matchId).players.get("bot:red:1")!
            .body.physicsPosition.x;
        // Malformed non-numeric controlEpoch -> ignored
        s1New.trigger("message", {
            type: "input",
            seq: 1,
            controlEpoch: "1",
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        });
        // Omitted controlEpoch -> ignored (epoch is 1 > 0)
        s1New.trigger("message", {
            type: "input",
            seq: 1,
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        });
        mm.tickMatch(created.matchId, DT);
        assert.equal(
            getGame(mm, created.matchId).players.get("bot:red:1")!.body
                .physicsPosition.x,
            beforePos
        );

        // Valid epoch 1 -> accepted and moves bot:red:1 right!
        s1New.trigger("message", {
            type: "input",
            seq: 1,
            controlEpoch: 1,
            up: false,
            down: false,
            left: false,
            right: true,
            kick: false,
        });
        mm.tickMatch(created.matchId, DT);
        assert.ok(
            getGame(mm, created.matchId).players.get("bot:red:1")!.body
                .physicsPosition.x > beforePos
        );

        // 5. 1v1 human-vs-bot (no teammate bot) -> NO_ELIGIBLE_BOT
        const s2 = new FakeEventSocket("sock-2");
        await coordinator.handleConnection(s2, h2);
        registerMatchSocketHandlers(s2, {
            playerId: h2.playerId,
            roomSocketCoordinator: coordinator,
            matchManager: mm,
        });
        const m1v1 = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(m1v1.matchId, h2, "RED");
        mm.fillRemainingSlotsWithBots(m1v1.matchId, 2);
        mm.startMatch(m1v1.matchId);

        const noBotAck = callSwitch(s2);
        assert.equal(noBotAck.ok, false);
        if (!noBotAck.ok) {
            assert.equal(noBotAck.code, "NO_ELIGIBLE_BOT");
        }

        rm.shutdown();
    });

    it("Gap D: DrizzleMatchPersistenceStore strictly excludes bot IDs from all DB queries even if called directly", async () => {
        const insertedByTable: Array<{ table: unknown; rows: unknown[] }> = [];
        let updateCount = 0;

        const makeInsertChain = (table: unknown) => ({
            values(val: unknown) {
                const rows = Array.isArray(val) ? val : [val];
                insertedByTable.push({ table, rows });
                return {
                    onConflictDoNothing() {
                        return Promise.resolve([]);
                    },
                    onConflictDoUpdate() {
                        return {
                            returning() {
                                return Promise.resolve([{ id: "match-1" }]);
                            },
                            then(resolve: (v: unknown) => void) {
                                resolve([]);
                            },
                        };
                    },
                };
            },
        });

        const fakeTx = {
            insert: (table: unknown) => makeInsertChain(table),
            update: () => {
                updateCount += 1;
                return {
                    set: () => ({
                        where: () => Promise.resolve([]),
                    }),
                };
            },
        };

        const fakeDb = {
            transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) =>
                fn(fakeTx),
            insert: fakeTx.insert,
            update: fakeTx.update,
        };

        const store = new DrizzleMatchPersistenceStore(fakeDb as never);
        const humanId = makeHuman(1).playerId;
        const now = new Date();

        // 1. writeMatchStart with mixed human + bot participants
        await store.writeMatchStart({
            matchId: "00000000-0000-4000-8000-000000009999",
            createdAt: now,
            startedAt: now,
            redScore: 0,
            blueScore: 0,
            participants: [
                { playerId: humanId, team: "RED", joinedAt: now },
                { playerId: "bot:red:1", team: "RED", joinedAt: now },
                { playerId: "bot:blue:1", team: "BLUE", joinedAt: now },
            ],
        });

        // 2. Direct bot writeParticipantLeft & writeParticipantRejoined MUST be complete no-ops
        await store.writeParticipantLeft(
            "00000000-0000-4000-8000-000000009999",
            "bot:red:1",
            now
        );
        await store.writeParticipantRejoined(
            "00000000-0000-4000-8000-000000009999",
            { playerId: "bot:blue:1", team: "BLUE", joinedAt: now }
        );
        assert.equal(updateCount, 0, "Bot departure must never issue a DB UPDATE");

        // 3. writeMatchFinalized with mixed human + bot archive participants
        const archive: MatchArchiveRecord = {
            matchId: "00000000-0000-4000-8000-000000009999",
            status: "COMPLETED",
            redScore: 3,
            blueScore: 1,
            settings: {
                durationSeconds: 300,
                goalLimit: 5,
                fillWithBots: true,
                fieldId: "regular",
            },
            createdAt: now,
            startedAt: now,
            endedAt: new Date(now.getTime() + 60_000),
            abandonReason: null,
            participants: [
                {
                    playerId: humanId,
                    username: "audit1",
                    displayName: "Audit 1",
                    team: "RED",
                    joinedAt: now,
                    leftAt: null,
                    connected: true,
                },
                {
                    playerId: "bot:red:1",
                    username: "bot_red_1",
                    displayName: "Bot Red 1",
                    team: "RED",
                    joinedAt: now,
                    leftAt: null,
                    connected: true,
                    isBot: true,
                },
                {
                    playerId: "bot:blue:1",
                    username: "bot_blue_1",
                    displayName: "Bot Blue 1",
                    team: "BLUE",
                    joinedAt: now,
                    leftAt: null,
                    connected: true,
                    isBot: true,
                },
            ],
        };
        const fin = await store.writeMatchFinalized(archive);
        assert.equal(fin.applied, true);

        const matchPlayerInserts = insertedByTable.filter(
            (entry) => entry.table === matchPlayers
        );
        assert.equal(matchPlayerInserts.length, 2, "Start + finalize match_players inserts");
        for (const insert of matchPlayerInserts) {
            const rows = insert.rows as Array<{ playerId: string }>;
            assert.equal(rows.length, 1);
            assert.equal(rows[0].playerId, humanId);
            assert.equal(
                rows.some((r) => r.playerId.startsWith("bot:")),
                false,
                "Bot IDs must NEVER appear in match_players DB writes"
            );
        }

        const matchInserts = insertedByTable.filter(
            (entry) => entry.table === matches
        );
        assert.equal(matchInserts.length, 2, "Start + finalize matches inserts");
        for (const insert of matchInserts) {
            const rows = insert.rows as Array<{ fieldId?: string }>;
            assert.equal(rows[0].fieldId, "regular");
        }
    });
});
