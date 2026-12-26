import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import {
    BotManager,
    computeCornerRetreatTarget,
    DEFAULT_BOT_CONFIG,
    detectPitchCorner,
    getCornerInwardDirection,
    getCornerPoint,
    selectCornerYieldBot,
    type PitchCornerId,
} from "./BotManager.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "../match/MatchManager.ts";

const PITCH_MIN_X = Field.WORLD_MARGIN_X;
const PITCH_MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
const PITCH_MIN_Y = Field.WORLD_MARGIN_Y;
const PITCH_MAX_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT;
const CENTER_X = PITCH_MIN_X + Field.PITCH_WIDTH / 2;
const CENTER_Y = PITCH_MIN_Y + Field.PITCH_HEIGHT / 2;
const DT = 1 / 60;

const ALL_CORNERS: readonly PitchCornerId[] = [
    "TOP_LEFT",
    "TOP_RIGHT",
    "BOTTOM_LEFT",
    "BOTTOM_RIGHT",
];

function cornerBallPos(corner: PitchCornerId, inset = Ball.BALL_RADIUS + 2): Vector2 {
    const vertex = getCornerPoint(corner);
    const inward = getCornerInwardDirection(corner);
    // Move strictly along both axes by `inset` into the pitch.
    return new Vector2(
        vertex.x + Math.sign(inward.x) * inset,
        vertex.y + Math.sign(inward.y) * inset
    );
}

function setupTwoBotCornerGame(
    corner: PitchCornerId,
    options?: {
        redOffset?: Vector2;
        blueOffset?: Vector2;
        ballInset?: number;
    }
): {
    game: Game;
    aiIds: Set<string>;
    inputs: PlayerInputs;
    ballPos: Vector2;
} {
    const game = new Game({ matchDuration: 300, goalLimit: 5 });
    game.addPlayer("bot:red:1", "RED");
    game.addPlayer("bot:blue:1", "BLUE");
    game.matchState.state = GameState.PLAYING;

    const ballPos = cornerBallPos(corner, options?.ballInset ?? Ball.BALL_RADIUS + 2);
    const inward = getCornerInwardDirection(corner);
    game.ball.physicsPosition = new Vector2(ballPos.x, ballPos.y);
    game.ball.velocity = new Vector2(0, 0);

    const redPos = options?.redOffset
        ? ballPos.add(options.redOffset)
        : ballPos.add(new Vector2(Math.sign(inward.x) * 28, Math.sign(inward.y) * 14));
    const bluePos = options?.blueOffset
        ? ballPos.add(options.blueOffset)
        : ballPos.add(new Vector2(Math.sign(inward.x) * 14, Math.sign(inward.y) * 32));

    game.players.get("bot:red:1")!.body.physicsPosition = redPos;
    game.players.get("bot:red:1")!.body.velocity = new Vector2(0, 0);
    game.players.get("bot:blue:1")!.body.physicsPosition = bluePos;
    game.players.get("bot:blue:1")!.body.velocity = new Vector2(0, 0);

    return {
        game,
        aiIds: new Set(["bot:red:1", "bot:blue:1"]),
        inputs: new Map(),
        ballPos,
    };
}

describe("Phase 2.1 — Corner Deadlock Recovery", () => {
    it("1. does not trigger recovery when the ball is near a corner but moving normally", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const { game, aiIds, inputs } = setupTwoBotCornerGame("TOP_LEFT");

        // Move the ball normally back and forth across the corner region (well past 1.5x ball radius)
        // for 240 ticks (4 seconds) with both bots nearby.
        const startX = PITCH_MIN_X + 12;
        const startY = PITCH_MIN_Y + 12;
        for (let tick = 1; tick <= 240; tick++) {
            const phase = (tick % 40) / 40;
            const travel = phase < 0.5 ? phase * 2 : (1 - phase) * 2; // 0..1..0
            // 45px sweep stays inside cornerDangerMargin (70px) while clearly exceeding 1.5*R (15px)
            game.ball.physicsPosition = new Vector2(
                startX + travel * 45,
                startY + travel * 45
            );
            game.ball.velocity = new Vector2(90, 90);
            bm.updateMatchBots("m-moving", game, aiIds, inputs, tick, DT);

            const dl = bm.getCornerDeadlockState("m-moving")!;
            assert.equal(
                dl.recoveryActive,
                false,
                `Recovery must not trigger for a normally moving corner ball (tick ${tick})`
            );
        }
    });

    it("2 & 3. does not trigger before 3 seconds (180 ticks) and triggers at 3 seconds when trapped in a corner", () => {
        assert.equal(DEFAULT_BOT_CONFIG.cornerDeadlockDurationTicks, 180);
        assert.equal(
            DEFAULT_BOT_CONFIG.cornerDeadlockMovementThreshold,
            Ball.BALL_RADIUS * 1.5
        );

        const bm = new BotManager({ reactionDelayTicks: 0 });
        const { game, aiIds, inputs, ballPos } = setupTwoBotCornerGame("TOP_RIGHT");

        // Keep ball oscillating slightly (< 1.5x ball radius = 15px) for 179 ticks (< 3s)
        for (let tick = 1; tick <= 179; tick++) {
            const jitter = (tick % 3) * 1.5; // max 3px displacement << 15px
            game.ball.physicsPosition = new Vector2(
                ballPos.x - jitter,
                ballPos.y + jitter
            );
            game.ball.velocity = new Vector2(0, 0);
            bm.updateMatchBots("m-3sec", game, aiIds, inputs, tick, DT);

            const dl = bm.getCornerDeadlockState("m-3sec")!;
            assert.equal(
                dl.recoveryActive,
                false,
                `Must not trigger before 180 ticks (failed at tick ${tick})`
            );
            assert.equal(dl.trappedTicks, tick);
        }

        // Tick 180 (exact 3.0s at 60 Hz): recovery MUST trigger now!
        game.ball.physicsPosition = new Vector2(ballPos.x, ballPos.y);
        bm.updateMatchBots("m-3sec", game, aiIds, inputs, 180, DT);

        const dl = bm.getCornerDeadlockState("m-3sec")!;
        assert.equal(dl.recoveryActive, true);
        assert.ok(dl.yieldingBotId !== null);
        assert.equal(
            dl.recoveryTicksRemaining,
            DEFAULT_BOT_CONFIG.cornerRecoveryDurationTicks
        );
    });

    it("4, 5 & 6. selects only one least-favourably-positioned bot to yield, keeps the other free to challenge, and prevents immediate re-chasing", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        // Ball in TOP_RIGHT corner: place bot:blue:1 close on the goal-side able to clear inward,
        // and bot:red:1 further back pinning directly into the corner endline.
        const { game, aiIds, inputs } = setupTwoBotCornerGame("TOP_RIGHT", {
            redOffset: new Vector2(-42, 30),
            blueOffset: new Vector2(2, 22),
        });

        // Verify pure selector picks bot:red:1 (least favourably positioned) over bot:blue:1
        const chosenPure = selectCornerYieldBot(
            "TOP_RIGHT",
            game.ball.physicsPosition,
            [game.players.get("bot:red:1")!, game.players.get("bot:blue:1")!]
        );
        assert.equal(chosenPure?.id, "bot:red:1");

        // Trigger deadlock at tick 180
        for (let tick = 1; tick <= 180; tick++) {
            bm.updateMatchBots("m-yield", game, aiIds, inputs, tick, DT);
        }

        const dl = bm.getCornerDeadlockState("m-yield")!;
        assert.equal(dl.recoveryActive, true);
        assert.equal(dl.yieldingBotId, "bot:red:1");

        const statesAtTrigger = bm.getMatchBotStates("m-yield");
        const yieldingStates = statesAtTrigger.filter((s) => s.role === "RECOVER");
        assert.equal(yieldingStates.length, 1, "Exactly one bot must yield");
        assert.equal(yieldingStates[0].botId, "bot:red:1");

        const otherState = statesAtTrigger.find((s) => s.botId === "bot:blue:1")!;
        assert.notEqual(
            otherState.role,
            "RECOVER",
            "The other bot must remain free to challenge/clear the ball"
        );
        assert.ok(
            otherState.role === "PRESS_ATTACK" || otherState.role === "CLEAR_BALL",
            `Expected non-yielding bot to attack/clear, got ${otherState.role}`
        );

        // Step physics for 45 ticks (0.75s, crossing multiple 10-tick roleUpdateIntervalTicks)
        // while keeping the ball trapped in the corner:
        // - Yielding bot MUST stay in RECOVER (does NOT immediately resume chasing!)
        // - Yielding bot MUST NEVER kick
        // - Yielding bot MUST physically move AWAY from the corner ball
        const pinnedBall = new Vector2(
            game.ball.physicsPosition.x,
            game.ball.physicsPosition.y
        );
        const startDistYielding = game.players
            .get("bot:red:1")!
            .body.physicsPosition.sub(pinnedBall)
            .length();

        for (let tick = 181; tick <= 225; tick++) {
            game.ball.physicsPosition = new Vector2(pinnedBall.x, pinnedBall.y);
            game.ball.velocity = new Vector2(0, 0);
            bm.updateMatchBots("m-yield", game, aiIds, inputs, tick, DT);

            const redInput = inputs.get("bot:red:1")!;
            assert.equal(
                redInput.kick,
                false,
                "Yielding bot must never kick during recovery"
            );

            // Advance only the yielding bot's player physics to observe its retreat motion
            game.players.get("bot:red:1")!.body.update(DT, redInput);

            const redState = bm
                .getMatchBotStates("m-yield")
                .find((s) => s.botId === "bot:red:1")!;
            assert.equal(
                redState.role,
                "RECOVER",
                `Yielding bot must not resume chasing during recovery (tick ${tick})`
            );
            assert.equal(redState.fsmState, "RECOVER");
        }

        const endDistYielding = game.players
            .get("bot:red:1")!
            .body.physicsPosition.sub(pinnedBall)
            .length();
        assert.ok(
            endDistYielding > startDistYielding + 40,
            `Expected yielding bot to move away from ball (start=${startDistYielding.toFixed(1)}, end=${endDistYielding.toFixed(1)})`
        );
    });

    it("7. ends recovery immediately when the ball escapes the corner danger region or moves far from trapped anchor", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const { game, aiIds, inputs, ballPos } = setupTwoBotCornerGame("BOTTOM_LEFT");

        for (let tick = 1; tick <= 180; tick++) {
            bm.updateMatchBots("m-escape", game, aiIds, inputs, tick, DT);
        }
        assert.equal(bm.getCornerDeadlockState("m-escape")!.recoveryActive, true);

        // Ball escapes outside the corner danger region
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.ball.velocity = new Vector2(180, -100);
        bm.updateMatchBots("m-escape", game, aiIds, inputs, 181, DT);

        const dlAfterEscape = bm.getCornerDeadlockState("m-escape")!;
        assert.equal(dlAfterEscape.recoveryActive, false);
        assert.equal(dlAfterEscape.yieldingBotId, null);
        assert.equal(dlAfterEscape.trappedTicks, 0);
        assert.equal(
            dlAfterEscape.cooldownTicksRemaining,
            DEFAULT_BOT_CONFIG.cornerRecoveryCooldownTicks
        );

        // Both bots resume normal non-RECOVER roles immediately
        for (const s of bm.getMatchBotStates("m-escape")) {
            assert.notEqual(s.role, "RECOVER");
        }

        // Also verify escape via distance threshold (>= cornerRecoveryEscapeDistance) while still inside corner margin
        const bm2 = new BotManager({
            reactionDelayTicks: 0,
            cornerDangerMargin: 90,
            cornerRecoveryEscapeDistance: 40,
        });
        const setup2 = setupTwoBotCornerGame("BOTTOM_LEFT", { ballInset: 12 });
        for (let tick = 1; tick <= 180; tick++) {
            bm2.updateMatchBots("m-escape-dist", setup2.game, setup2.aiIds, setup2.inputs, tick, DT);
        }
        assert.equal(bm2.getCornerDeadlockState("m-escape-dist")!.recoveryActive, true);

        // Move ball 50px diagonally inward (still within 90px margin, but >= 40px escape threshold)
        setup2.game.ball.physicsPosition = new Vector2(
            ballPos.x + 36,
            ballPos.y - 36
        );
        bm2.updateMatchBots("m-escape-dist", setup2.game, setup2.aiIds, setup2.inputs, 181, DT);
        assert.equal(bm2.getCornerDeadlockState("m-escape-dist")!.recoveryActive, false);
    });

    it("8. ends recovery when its timeout expires and enforces re-trigger cooldown", () => {
        const recoveryTicks = DEFAULT_BOT_CONFIG.cornerRecoveryDurationTicks; // 120
        const cooldownTicks = DEFAULT_BOT_CONFIG.cornerRecoveryCooldownTicks; // 150
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const { game, aiIds, inputs } = setupTwoBotCornerGame("BOTTOM_RIGHT");

        // Trigger at tick 180
        for (let tick = 1; tick <= 180; tick++) {
            bm.updateMatchBots("m-timeout", game, aiIds, inputs, tick, DT);
        }
        assert.equal(bm.getCornerDeadlockState("m-timeout")!.recoveryActive, true);

        // Still active for the next (recoveryTicks - 1) ticks
        for (let offset = 1; offset < recoveryTicks; offset++) {
            bm.updateMatchBots("m-timeout", game, aiIds, inputs, 180 + offset, DT);
            assert.equal(
                bm.getCornerDeadlockState("m-timeout")!.recoveryActive,
                true,
                `Expected recovery active at offset ${offset}`
            );
        }

        // At offset === recoveryTicks: timeout expires, yielding bot released, cooldown active
        const endTick = 180 + recoveryTicks;
        bm.updateMatchBots("m-timeout", game, aiIds, inputs, endTick, DT);
        const dlAtEnd = bm.getCornerDeadlockState("m-timeout")!;
        assert.equal(dlAtEnd.recoveryActive, false);
        assert.equal(dlAtEnd.yieldingBotId, null);
        assert.equal(dlAtEnd.trappedTicks, 0);
        assert.equal(dlAtEnd.cooldownTicksRemaining, cooldownTicks);
        for (const s of bm.getMatchBotStates("m-timeout")) {
            assert.notEqual(s.role, "RECOVER");
        }

        // During cooldown ticks (ball still pinned in same corner), recovery MUST NOT re-trigger
        for (let c = 1; c <= cooldownTicks; c++) {
            bm.updateMatchBots("m-timeout", game, aiIds, inputs, endTick + c, DT);
            const dlCool = bm.getCornerDeadlockState("m-timeout")!;
            assert.equal(dlCool.recoveryActive, false);
            assert.equal(dlCool.trappedTicks, 0);
        }

        // After cooldown finishes, a full new 180-tick deadlock is required before re-triggering
        for (let t = 1; t < 180; t++) {
            bm.updateMatchBots(
                "m-timeout",
                game,
                aiIds,
                inputs,
                endTick + cooldownTicks + t,
                DT
            );
            assert.equal(
                bm.getCornerDeadlockState("m-timeout")!.recoveryActive,
                false
            );
        }
        bm.updateMatchBots(
            "m-timeout",
            game,
            aiIds,
            inputs,
            endTick + cooldownTicks + 180,
            DT
        );
        assert.equal(
            bm.getCornerDeadlockState("m-timeout")!.recoveryActive,
            true
        );
    });

    it("9. resets deadlock tracking whenever the ball moves meaningfully or leaves the corner region", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const { game, aiIds, inputs, ballPos } = setupTwoBotCornerGame("TOP_LEFT");

        // Accumulate 140 ticks in the corner
        for (let tick = 1; tick <= 140; tick++) {
            bm.updateMatchBots("m-reset", game, aiIds, inputs, tick, DT);
        }
        assert.equal(bm.getCornerDeadlockState("m-reset")!.trappedTicks, 140);

        // Move ball by 20px (> 1.5 * Ball.BALL_RADIUS = 15px) while staying inside corner danger margin
        game.ball.physicsPosition = new Vector2(ballPos.x + 20, ballPos.y);
        bm.updateMatchBots("m-reset", game, aiIds, inputs, 141, DT);
        assert.equal(bm.getCornerDeadlockState("m-reset")!.trappedTicks, 0);
        assert.equal(bm.getCornerDeadlockState("m-reset")!.recoveryActive, false);

        // Accumulate 100 ticks at new spot, then move ball out of corner completely
        for (let tick = 142; tick <= 241; tick++) {
            bm.updateMatchBots("m-reset", game, aiIds, inputs, tick, DT);
        }
        assert.equal(bm.getCornerDeadlockState("m-reset")!.trappedTicks, 100);

        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        bm.updateMatchBots("m-reset", game, aiIds, inputs, 242, DT);
        const dlOut = bm.getCornerDeadlockState("m-reset")!;
        assert.equal(dlOut.trackedCorner, null);
        assert.equal(dlOut.trappedTicks, 0);
        assert.equal(dlOut.recoveryActive, false);
    });

    it("10. never triggers recovery during GOAL_SCORED, RESETTING, FINISHED, or kickoff reaction delay", () => {
        const bm = new BotManager({ reactionDelayTicks: 10 });
        const { game, aiIds, inputs } = setupTwoBotCornerGame("TOP_LEFT");

        // Kickoff reaction delay: 10 ticks do not advance trappedTicks
        for (let tick = 1; tick <= 10; tick++) {
            bm.updateMatchBots("m-phases", game, aiIds, inputs, tick, DT);
            assert.equal(bm.getCornerDeadlockState("m-phases")!.trappedTicks, 0);
            assert.equal(bm.getCornerDeadlockState("m-phases")!.recoveryActive, false);
        }

        // Non-PLAYING phases: 250 ticks each must never trigger recovery
        for (const phase of [
            GameState.GOAL_SCORED,
            GameState.RESETTING,
            GameState.FINISHED,
        ]) {
            game.matchState.state = phase;
            for (let tick = 1; tick <= 250; tick++) {
                bm.updateMatchBots("m-phases", game, aiIds, inputs, 10 + tick, DT);
                const dl = bm.getCornerDeadlockState("m-phases")!;
                assert.equal(dl.recoveryActive, false);
                assert.equal(dl.trappedTicks, 0);
            }
        }
    });

    it("11. handles all four pitch corners symmetrically with valid inward retreat targets", () => {
        for (const corner of ALL_CORNERS) {
            const bm = new BotManager({ reactionDelayTicks: 0 });
            const { game, aiIds, inputs, ballPos } = setupTwoBotCornerGame(corner);

            assert.equal(detectPitchCorner(ballPos), corner);

            const matchId = `m-corner-${corner}`;
            for (let tick = 1; tick <= 180; tick++) {
                bm.updateMatchBots(matchId, game, aiIds, inputs, tick, DT);
            }

            const dl = bm.getCornerDeadlockState(matchId)!;
            assert.equal(dl.recoveryActive, true, `Recovery failed for ${corner}`);
            assert.equal(dl.trackedCorner, corner);
            assert.ok(dl.yieldingBotId !== null);

            const yieldingState = bm
                .getMatchBotStates(matchId)
                .find((s) => s.botId === dl.yieldingBotId)!;
            assert.equal(yieldingState.role, "RECOVER");
            assert.equal(yieldingState.fsmState, "RECOVER");

            // Retreat target must lie strictly inside playable pitch and away from the corner ball
            const retreatTarget = new Vector2(
                yieldingState.target.x,
                yieldingState.target.y
            );
            const distFromBall = retreatTarget.sub(ballPos).length();
            assert.ok(
                distFromBall >= 120,
                `Expected retreat target well away from ball at ${corner}, got ${distFromBall.toFixed(1)}`
            );
            assert.ok(
                retreatTarget.x >= PITCH_MIN_X + Player.PLAYER_RADIUS &&
                    retreatTarget.x <= PITCH_MAX_X - Player.PLAYER_RADIUS
            );
            assert.ok(
                retreatTarget.y >= PITCH_MIN_Y + Player.PLAYER_RADIUS &&
                    retreatTarget.y <= PITCH_MAX_Y - Player.PLAYER_RADIUS
            );

            // Also verify direct helper returns a pitch-interior target aligned with corner inward vector
            const directRetreat = computeCornerRetreatTarget(
                corner,
                ballPos,
                game.players.get(dl.yieldingBotId)!.body.physicsPosition
            );
            assert.ok(
                directRetreat.sub(ballPos).dot(getCornerInwardDirection(corner)) > 0
            );
        }
    });

    it("12. leaves normal bot behaviour outside corner deadlocks unaffected and respects human controller switching", () => {
        // A. Midfield deadlock / stationary ball far from corners MUST NEVER trigger corner recovery
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:blue:1", "BLUE");
        game.matchState.state = GameState.PLAYING;
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            CENTER_X - 25,
            CENTER_Y
        );
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            CENTER_X + 25,
            CENTER_Y
        );
        const aiIds = new Set(["bot:red:1", "bot:blue:1"]);
        const inputs: PlayerInputs = new Map();

        for (let tick = 1; tick <= 240; tick++) {
            game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
            bm.updateMatchBots("m-midfield", game, aiIds, inputs, tick, DT);
            const dl = bm.getCornerDeadlockState("m-midfield")!;
            assert.equal(dl.trackedCorner, null);
            assert.equal(dl.recoveryActive, false);
        }
        for (const s of bm.getMatchBotStates("m-midfield")) {
            assert.notEqual(s.role, "RECOVER");
        }

        // B. Controller switching into a currently yielding bot cleanly cancels recovery
        //    without interfering with human control.
        const mm = new MatchManager({
            autoTick: false,
            switchCooldownMs: 0,
            botConfig: { reactionDelayTicks: 0 },
        });
        const human: AuthenticatedPlayerIdentity = {
            playerId: "00000000-0000-4000-8000-000000000401",
            userId: "10000000-0000-4000-8000-000000000401",
            username: "switcher",
            displayName: "Switcher",
        };
        const created = mm.createMatch({ fillWithBots: true });
        mm.addPlayer(created.matchId, human, "RED");
        mm.fillRemainingSlotsWithBots(created.matchId, 4); // 2v2: RED = human + bot:red:1, BLUE = bot:blue:1 + bot:blue:2
        mm.startMatch(created.matchId);

        const matchGame = (
            mm as unknown as { activeMatches: Map<string, { game: Game }> }
        ).activeMatches.get(created.matchId)!.game;

        const ballPos = cornerBallPos("TOP_RIGHT");
        matchGame.players.get(human.playerId)!.body.physicsPosition = new Vector2(
            CENTER_X,
            CENTER_Y
        );
        matchGame.players.get("bot:blue:2")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 80,
            CENTER_Y
        );

        // Pin bot:red:1 (further/pinning into endline) and bot:blue:1 (closer/goal-side) on TOP_RIGHT corner
        for (let tick = 1; tick <= 180; tick++) {
            matchGame.ball.physicsPosition = new Vector2(ballPos.x, ballPos.y);
            matchGame.ball.velocity = new Vector2(0, 0);
            matchGame.players.get("bot:red:1")!.body.physicsPosition = ballPos.add(
                new Vector2(-42, 30)
            );
            matchGame.players.get("bot:red:1")!.body.velocity = new Vector2(0, 0);
            matchGame.players.get("bot:blue:1")!.body.physicsPosition = ballPos.add(
                new Vector2(2, 22)
            );
            matchGame.players.get("bot:blue:1")!.body.velocity = new Vector2(0, 0);
            mm.tickMatch(created.matchId, DT);
        }

        const yieldingBefore = mm
            .getMatchBotStates(created.matchId)
            .find((b) => b.botId === "bot:red:1")!;
        assert.equal(yieldingBefore.role, "RECOVER");

        // Human presses Q to take control of bot:red:1 while it is yielding
        const sw = mm.switchPlayerControl(human.playerId);
        assert.equal(sw.ok, true);
        if (sw.ok) {
            assert.equal(sw.controlledEntityId, "bot:red:1");
        }

        // Next tick: bot:red:1 is human-controlled (not in BotManager states) and accepts human input cleanly
        mm.updatePlayerInput(
            human.playerId,
            { up: false, down: true, left: false, right: false, kick: false },
            1,
            sw.ok ? sw.controlEpoch : 0
        );
        mm.tickMatch(created.matchId, DT);
        assert.equal(
            mm.getMatchBotStates(created.matchId).some((b) => b.botId === "bot:red:1"),
            false,
            "Human-controlled bot entity must no longer be managed by BotManager"
        );
    });
});
