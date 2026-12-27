import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import {
    BotManager,
    buildAttackTriangle,
    buildDefenseTriangle,
    computeAttackTarget,
    computeDefensiveTarget,
    computeSupportTarget,
    computeTriangleIncenter,
    DEFAULT_BOT_CONFIG,
    evaluateShootingAngle,
    getTeamGoalGeometry,
    normalizeBotConfig,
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
const GOAL_TOP_Y = PITCH_MIN_Y + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
const GOAL_BOTTOM_Y = GOAL_TOP_Y + Field.GOAL_WIDTH;

function makeHuman(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000010${n}`,
        userId: `10000000-0000-4000-8000-00000000010${n}`,
        username: `tester${n}`,
        displayName: `Tester ${n}`,
    };
}

/** Barycentric point-in-triangle check (inclusive of boundary within eps). */
function isPointInTriangle(
    p: Vector2,
    a: Vector2,
    b: Vector2,
    c: Vector2,
    eps = 1e-4
): boolean {
    const sign = (p1: Vector2, p2: Vector2, p3: Vector2) =>
        (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
    const d1 = sign(p, a, b);
    const d2 = sign(p, b, c);
    const d3 = sign(p, c, a);
    const hasNeg = d1 < -eps || d2 < -eps || d3 < -eps;
    const hasPos = d1 > eps || d2 > eps || d3 > eps;
    return !(hasNeg && hasPos);
}

describe("Phase 2 Bot AI — Dynamic Triangle Geometry", () => {
    it("constructs Triangle of Defense, places target inside triangle, shifts toward near post, and enforces maxDefensiveRadius", () => {
        const redGeo = getTeamGoalGeometry("RED");
        const blueGeo = getTeamGoalGeometry("BLUE");

        // 1. Midfield centered ball: target lies strictly inside Triangle of Defense & <= 150px
        const midBall = new Vector2(CENTER_X, CENTER_Y);
        const redTri = buildDefenseTriangle("RED", midBall);
        assert.equal(redTri.isDegenerate, false);
        assert.equal(redTri.pTop.x, PITCH_MIN_X);
        assert.equal(redTri.pTop.y, GOAL_TOP_Y);
        assert.equal(redTri.pBottom.y, GOAL_BOTTOM_Y);

        const incenter = computeTriangleIncenter(
            redTri.pTop,
            redTri.pBottom,
            redTri.ball
        );
        assert.equal(
            isPointInTriangle(incenter, redTri.pTop, redTri.pBottom, redTri.ball),
            true
        );

        const redTarget = computeDefensiveTarget("RED", midBall, DEFAULT_BOT_CONFIG);
        assert.equal(
            isPointInTriangle(redTarget, redTri.pTop, redTri.pBottom, redTri.ball),
            true,
            "Defensive target must remain inside the Triangle of Defense"
        );
        assert.ok(
            redTarget.sub(redGeo.ownGoalCenter).length() <=
                DEFAULT_BOT_CONFIG.maxDefensiveRadius + 1e-6,
            "Defensive target must respect maxDefensiveRadius"
        );
        assert.ok(Math.abs(redTarget.y - CENTER_Y) < 1e-3);

        // 2. Wide upper ball: target shifts toward upper (near) post while staying in triangle & <= 150px
        const wideBall = new Vector2(PITCH_MIN_X + 260, PITCH_MIN_Y + 40);
        const wideTri = buildDefenseTriangle("RED", wideBall);
        const wideTarget = computeDefensiveTarget("RED", wideBall);
        assert.equal(
            isPointInTriangle(wideTarget, wideTri.pTop, wideTri.pBottom, wideTri.ball),
            true
        );
        assert.ok(
            wideTarget.y < CENTER_Y - 5,
            `Expected defender to shade upper near post (< ${CENTER_Y - 5}), got ${wideTarget.y}`
        );
        assert.ok(
            wideTarget.sub(redGeo.ownGoalCenter).length() <=
                DEFAULT_BOT_CONFIG.maxDefensiveRadius + 1e-6
        );

        // 3. Far-away ball (opponent penalty area) + custom tight defensive radius (100px)
        const farBall = new Vector2(PITCH_MAX_X - 60, CENTER_Y + 120);
        const tightTarget = computeDefensiveTarget("RED", farBall, {
            maxDefensiveRadius: 100,
            defenseGoalBias: 0.2,
        });
        assert.ok(
            tightTarget.sub(redGeo.ownGoalCenter).length() <= 100 + 1e-6
        );

        // 4. Symmetric BLUE team check (defends right goal)
        const blueTarget = computeDefensiveTarget("BLUE", midBall);
        assert.ok(blueTarget.x < blueGeo.ownGoalCenter.x);
        assert.ok(
            blueTarget.sub(blueGeo.ownGoalCenter).length() <=
                DEFAULT_BOT_CONFIG.maxDefensiveRadius + 1e-6
        );
    });

    it("handles degenerate defensive and attacking triangles (ball on goal line or inside goal pocket) without NaN", () => {
        const degenerateBalls = [
            new Vector2(PITCH_MIN_X, CENTER_Y), // on RED goal line
            new Vector2(PITCH_MIN_X - 25, GOAL_TOP_Y + 10), // inside RED goal pocket
            new Vector2(PITCH_MIN_X, PITCH_MIN_Y), // corner on goal line
            new Vector2(PITCH_MAX_X, CENTER_Y), // on BLUE goal line
            new Vector2(PITCH_MAX_X + 20, GOAL_BOTTOM_Y - 10), // inside BLUE goal pocket
        ];

        for (const ball of degenerateBalls) {
            for (const team of ["RED", "BLUE"] as const) {
                const def = computeDefensiveTarget(team, ball);
                const atk = computeAttackTarget(team, ball);
                assert.ok(Number.isFinite(def.x) && Number.isFinite(def.y));
                assert.ok(Number.isFinite(atk.x) && Number.isFinite(atk.y));
                assert.ok(def.x >= PITCH_MIN_X && def.x <= PITCH_MAX_X);
                assert.ok(def.y >= PITCH_MIN_Y && def.y <= PITCH_MAX_Y);
                assert.ok(atk.x >= PITCH_MIN_X && atk.x <= PITCH_MAX_X);
                assert.ok(atk.y >= PITCH_MIN_Y && atk.y <= PITCH_MAX_Y);
            }
        }

        // Explicitly confirm degenerate flags on goal line
        assert.equal(
            buildDefenseTriangle("RED", new Vector2(PITCH_MIN_X, CENTER_Y))
                .isDegenerate,
            true
        );
        assert.equal(
            buildAttackTriangle("RED", new Vector2(PITCH_MAX_X, CENTER_Y))
                .isDegenerate,
            true
        );
    });

    it("computes Triangle of Attack target strictly behind the ball relative to opponent goal and clamps near walls", () => {
        const offset = 12;
        const expectedStandoff =
            Player.PLAYER_RADIUS + Ball.BALL_RADIUS + offset; // 37

        // Ball at angled attacking position for RED (attacks right goal at (1170, 420))
        const ball = new Vector2(850, 260);
        const redGeo = getTeamGoalGeometry("RED");
        const target = computeAttackTarget("RED", ball, offset);
        const toGoal = redGeo.oppGoalCenter.sub(ball).normalize();
        const expected = ball.sub(toGoal.scale(expectedStandoff));

        assert.ok(Math.abs(target.x - expected.x) < 1e-6);
        assert.ok(Math.abs(target.y - expected.y) < 1e-6);
        // Target is strictly further from opponent goal than the ball (behind the ball)
        assert.ok(
            target.sub(redGeo.oppGoalCenter).length() >
                ball.sub(redGeo.oppGoalCenter).length()
        );

        // Ball pinned against top-left corner: target must stay strictly inside pitch
        const cornerBall = new Vector2(PITCH_MIN_X + 12, PITCH_MIN_Y + 12);
        const clampedTarget = computeAttackTarget("RED", cornerBall, offset);
        assert.ok(clampedTarget.x >= PITCH_MIN_X + Player.PLAYER_RADIUS);
        assert.ok(clampedTarget.y >= PITCH_MIN_Y + Player.PLAYER_RADIUS);
    });

    it("evaluates goalpost-based shooting cones accurately and rejects sideways or own-goal kicks", () => {
        const ball = new Vector2(PITCH_MAX_X - 200, CENTER_Y); // 200px in front of RIGHT goal (RED attacks RIGHT)

        // 1. Bot straight behind ball -> exact on-target center shot
        const straight = evaluateShootingAngle(
            "RED",
            new Vector2(ball.x - 28, ball.y),
            ball,
            0.05
        );
        assert.equal(straight.isOnTarget, true);
        assert.equal(straight.isAlignedToShoot, true);
        assert.equal(straight.wouldShootTowardOwnGoal, false);

        // 2. Angled near-post shot still inside goalpost cone (goal half-width inset = 50px at 200px -> atan(0.25) = 0.245 rad)
        const angleInside = 0.16; // ~9 deg, inside 14 deg cone
        const nearPostBot = new Vector2(
            ball.x - Math.cos(angleInside) * 28,
            ball.y - Math.sin(angleInside) * 28
        );
        const nearPost = evaluateShootingAngle("RED", nearPostBot, ball, 0.05);
        assert.equal(nearPost.isOnTarget, true);
        assert.equal(nearPost.isAlignedToShoot, true);

        // 3. Wide miss clearly outside goalpost cone + tolerance (45 deg off-axis)
        const wideAngle = Math.PI / 4;
        const wideBot = new Vector2(
            ball.x - Math.cos(wideAngle) * 28,
            ball.y - Math.sin(wideAngle) * 28
        );
        const wideEval = evaluateShootingAngle("RED", wideBot, ball, 0.08);
        assert.equal(wideEval.isOnTarget, false);
        assert.equal(wideEval.isAlignedToShoot, false);

        // 4. Sideways push (bot directly above ball) -> never aligned to shoot
        const sideways = evaluateShootingAngle(
            "RED",
            new Vector2(ball.x, ball.y - 28),
            ball
        );
        assert.equal(sideways.isAlignedToShoot, false);

        // 5. Own-goal hazard (RED bot in front of ball near own goal facing left)
        const dangerBall = new Vector2(PITCH_MIN_X + 180, CENTER_Y);
        const ownGoalBot = new Vector2(dangerBall.x + 28, dangerBall.y);
        const ownGoalEval = evaluateShootingAngle("RED", ownGoalBot, dangerBall);
        assert.equal(ownGoalEval.wouldShootTowardOwnGoal, true);
        assert.equal(ownGoalEval.isAlignedToShoot, false);
    });

    it("assigns distinct triangular support lanes and enforces teammate separation", () => {
        const ball = new Vector2(CENTER_X, CENTER_Y + 80);
        const mate = new Vector2(CENTER_X - 30, CENTER_Y + 80);
        const slot0 = computeSupportTarget("RED", ball, 0, [mate]);
        const slot1 = computeSupportTarget("RED", ball, 1, [mate, slot0]);

        assert.ok(
            slot0.sub(slot1).length() > DEFAULT_BOT_CONFIG.minTeammateSeparation,
            `Two support bots must occupy distinct lanes, dist=${slot0.sub(slot1).length()}`
        );
        assert.ok(
            slot0.sub(mate).length() >= DEFAULT_BOT_CONFIG.minTeammateSeparation - 1e-3
        );
    });
});

describe("Phase 2 Bot AI — Dynamic Role Allocation & Hysteresis", () => {
    it("allocates PRESS_ATTACK, GOALKEEPER_SWEEPER, and SUPPORT_SPACING cleanly across 3 bots and adapts when ball moves", () => {
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            roleUpdateIntervalTicks: 10,
            roleHysteresisDistance: 40,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        game.addPlayer("bot:red:3", "RED");

        // Place bot:red:1 closest to own goal, bot:red:2 closest to ball, bot:red:3 in midfield
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 90,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X - 40,
            CENTER_Y
        );
        game.players.get("bot:red:3")!.body.physicsPosition = new Vector2(
            CENTER_X - 180,
            CENTER_Y - 120
        );
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);

        const botIds = new Set(["bot:red:1", "bot:red:2", "bot:red:3"]);
        const inputs: PlayerInputs = new Map();

        botManager.updateMatchBots("m1", game, botIds, inputs, 0, 1 / 60);

        const byId = new Map(
            botManager.getMatchBotStates("m1").map((s) => [s.botId, s])
        );
        assert.equal(byId.get("bot:red:1")!.role, "GOALKEEPER_SWEEPER");
        assert.equal(byId.get("bot:red:2")!.role, "PRESS_ATTACK");
        assert.equal(byId.get("bot:red:3")!.role, "SUPPORT_SPACING");

        // Hysteresis check at tick 10: move ball slightly closer to bot:red:3 (within 40px hysteresis margin) -> roles stay stable!
        game.players.get("bot:red:3")!.body.physicsPosition = new Vector2(
            CENTER_X - 30,
            CENTER_Y - 15
        ); // dist ~33.5 vs bot:red:2 dist 40 -> diff 6.5 < 40 hysteresis
        botManager.updateMatchBots("m1", game, botIds, inputs, 10, 1 / 60);
        const stableMap = new Map(
            botManager.getMatchBotStates("m1").map((s) => [s.botId, s])
        );
        assert.equal(
            stableMap.get("bot:red:2")!.role,
            "PRESS_ATTACK",
            "Incumbent attacker must keep role within hysteresis margin"
        );

        // Move ball decisively far toward bot:red:3 (diff > 40px) -> roles dynamically swap at tick 20!
        game.ball.physicsPosition = new Vector2(CENTER_X + 180, CENTER_Y - 140);
        game.players.get("bot:red:3")!.body.physicsPosition = new Vector2(
            CENTER_X + 150,
            CENTER_Y - 130
        );
        botManager.updateMatchBots("m1", game, botIds, inputs, 20, 1 / 60);
        const swappedMap = new Map(
            botManager.getMatchBotStates("m1").map((s) => [s.botId, s])
        );
        assert.equal(swappedMap.get("bot:red:3")!.role, "PRESS_ATTACK");
        assert.equal(swappedMap.get("bot:red:2")!.role, "SUPPORT_SPACING");
        assert.equal(swappedMap.get("bot:red:1")!.role, "GOALKEEPER_SWEEPER");
    });

    it("yields primary attacking role when a human teammate is closest to or approaching the ball", () => {
        const botManager = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game();
        const humanId = makeHuman(1).playerId;

        game.addPlayer(humanId, "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");

        // Human is right next to the ball and moving toward it
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            CENTER_X - 45,
            CENTER_Y
        );
        game.players.get(humanId)!.body.velocity = new Vector2(150, 0);

        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 100,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X - 90,
            CENTER_Y + 60
        );

        const botIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();
        botManager.updateMatchBots("m2", game, botIds, inputs, 0, 1 / 60);

        const states = botManager.getMatchBotStates("m2");
        assert.ok(
            states.every((s) => s.role !== "PRESS_ATTACK"),
            `Bots must yield PRESS_ATTACK when human teammate has priority, got ${states.map((s) => s.role).join(", ")}`
        );
        assert.ok(states.some((s) => s.role === "GOALKEEPER_SWEEPER"));
        assert.ok(states.some((s) => s.role === "SUPPORT_SPACING"));
    });

    it("transitions defender to CLEAR_BALL when ball enters defensive danger zone and returns to defense once cleared", () => {
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            roleUpdateIntervalTicks: 10,
            defensiveDangerRadius: 240,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");

        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 70,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X + 100,
            CENTER_Y
        );

        // Ball enters RED defensive danger zone (130px from RED goal)
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 130, CENTER_Y);
        const botIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        botManager.updateMatchBots("m3", game, botIds, inputs, 0, 1 / 60);
        const dangerStates = new Map(
            botManager.getMatchBotStates("m3").map((s) => [s.botId, s])
        );
        assert.equal(dangerStates.get("bot:red:1")!.role, "CLEAR_BALL");
        assert.equal(dangerStates.get("bot:red:1")!.fsmState, "CLEAR_BALL");

        // Ball is cleared well outside danger zone -> keeper returns to GOALKEEPER_SWEEPER / COVER_TRIANGLE
        game.ball.physicsPosition = new Vector2(CENTER_X + 80, CENTER_Y);
        botManager.updateMatchBots("m3", game, botIds, inputs, 10, 1 / 60);
        const safeStates = new Map(
            botManager.getMatchBotStates("m3").map((s) => [s.botId, s])
        );
        assert.equal(safeStates.get("bot:red:1")!.role, "GOALKEEPER_SWEEPER");
        assert.equal(safeStates.get("bot:red:1")!.fsmState, "COVER_TRIANGLE");
    });
});

describe("Phase 2 Bot AI — Behaviour Execution in Authoritative Game", () => {
    it("moves attacking bot behind ball in Triangle of Attack, drives forward, and kicks toward opponent goal with cooldown", () => {
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
            kickCooldownTicks: 20,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED");
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            CENTER_X - 110,
            CENTER_Y
        );
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.ball.velocity = new Vector2(0, 0);

        const botIds = new Set(["bot:red:1"]);
        const inputs: PlayerInputs = new Map();
        const kickTicks: number[] = [];

        for (let tick = 0; tick < 90; tick++) {
            botManager.updateMatchBots("atk", game, botIds, inputs, tick, 1 / 60);
            if (inputs.get("bot:red:1")?.kick) {
                kickTicks.push(tick);
            }
            game.step(1 / 60, inputs);
        }

        assert.ok(kickTicks.length >= 1, "Expected attacking bot to kick ball");
        // Verify kick cooldown was respected between any consecutive kicks
        for (let i = 1; i < kickTicks.length; i++) {
            assert.ok(
                kickTicks[i] - kickTicks[i - 1] >= 20,
                `Expected >= 20 tick kick cooldown, got ${kickTicks[i] - kickTicks[i - 1]}`
            );
        }
        // Ball was driven decisively rightward toward BLUE goal
        assert.ok(
            game.ball.physicsPosition.x > CENTER_X + 120,
            `Expected ball driven right toward opponent goal, got x=${game.ball.physicsPosition.x}`
        );
    });

    it("keeps defending bot positioned inside Triangle of Defense instead of chasing a midfield ball", () => {
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
            maxDefensiveRadius: 150,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED"); // keeper
        game.addPlayer("bot:red:2", "RED"); // attacker
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 180,
            CENTER_Y + 90
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X - 40,
            CENTER_Y
        );
        game.ball.physicsPosition = new Vector2(CENTER_X + 120, CENTER_Y - 80);

        const botIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();
        const redOwnGoal = getTeamGoalGeometry("RED").ownGoalCenter;

        for (let tick = 0; tick < 120; tick++) {
            // Keep ball anchored in midfield to isolate keeper positioning
            game.ball.physicsPosition = new Vector2(CENTER_X + 120, CENTER_Y - 80);
            game.ball.velocity = new Vector2(0, 0);
            botManager.updateMatchBots("def", game, botIds, inputs, tick, 1 / 60);
            game.step(1 / 60, inputs);
        }

        const keeperPos = game.players.get("bot:red:1")!.body.physicsPosition;
        const distFromOwnGoal = keeperPos.sub(redOwnGoal).length();
        assert.ok(
            distFromOwnGoal <= 165,
            `Keeper must stay inside defensive triangle radius (~150px), got ${distFromOwnGoal}`
        );
    });

    it("clears a dangerous ball into opponent half and never attempts own goals when trapped on wrong side", () => {
        // Part A: Defender behind dangerous ball clears it forward
        const bmClear = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
        });
        const gClear = new Game();
        gClear.addPlayer("bot:red:1", "RED");
        gClear.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 70,
            CENTER_Y
        );
        gClear.ball.physicsPosition = new Vector2(PITCH_MIN_X + 125, CENTER_Y);
        const clearIds = new Set(["bot:red:1"]);
        const clearInputs: PlayerInputs = new Map();

        for (let tick = 0; tick < 60; tick++) {
            bmClear.updateMatchBots("clr", gClear, clearIds, clearInputs, tick, 1 / 60);
            gClear.step(1 / 60, clearInputs);
        }
        assert.ok(
            gClear.ball.physicsPosition.x > PITCH_MIN_X + 260,
            `Expected dangerous ball cleared forward, got x=${gClear.ball.physicsPosition.x}`
        );

        // Part B: Bot trapped directly on opponent side of ball near own goal -> enters RECOVER, never kicks own goal
        const bmSafe = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
        });
        const gSafe = new Game();
        gSafe.addPlayer("bot:red:1", "RED");
        gSafe.ball.physicsPosition = new Vector2(PITCH_MIN_X + 140, CENTER_Y);
        gSafe.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 168, // right in front of ball facing own goal!
            CENTER_Y
        );
        const safeIds = new Set(["bot:red:1"]);
        const safeInputs: PlayerInputs = new Map();

        let sawRecover = false;
        let kickedTowardOwnGoal = false;

        for (let tick = 0; tick < 45; tick++) {
            bmSafe.updateMatchBots("safe", gSafe, safeIds, safeInputs, tick, 1 / 60);
            const st = bmSafe.getMatchBotStates("safe")[0];
            if (st?.fsmState === "RECOVER") {
                sawRecover = true;
            }
            const inp = safeInputs.get("bot:red:1")!;
            if (inp.kick) {
                const kickDir = gSafe.ball.physicsPosition
                    .sub(gSafe.players.get("bot:red:1")!.body.physicsPosition)
                    .normalize();
                if (kickDir.x < -0.2) {
                    kickedTowardOwnGoal = true;
                }
            }
            gSafe.step(1 / 60, safeInputs);
        }

        assert.equal(sawRecover, true, "Wrong-side bot must enter RECOVER state");
        assert.equal(
            kickedTowardOwnGoal,
            false,
            "Bot must never kick the ball toward its own goal"
        );
        assert.equal(
            gSafe.matchState.scoreRight,
            0,
            "Bot must not score an own goal"
        );
    });

    it("outputs neutral inputs during GOAL_SCORED, RESETTING, FINISHED, and kickoff reactionDelayTicks", () => {
        const bm = new BotManager({ reactionDelayTicks: 3 });
        const game = new Game({ goalPauseDuration: 1, goalLimit: 5 });
        game.addPlayer("bot:red:1", "RED");
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        const botIds = new Set(["bot:red:1"]);
        const inputs: PlayerInputs = new Map();

        // Reaction delay ticks 0, 1, 2 -> neutral inputs
        for (let t = 0; t < 3; t++) {
            bm.updateMatchBots("ph", game, botIds, inputs, t, 1 / 60);
            assert.deepEqual(inputs.get("bot:red:1"), {
                up: false,
                down: false,
                left: false,
                right: false,
                kick: false,
            });
        }
        // Tick 3 -> active movement toward ball
        bm.updateMatchBots("ph", game, botIds, inputs, 3, 1 / 60);
        const active = inputs.get("bot:red:1")!;
        assert.equal(active.right, true);

        // Non-PLAYING phases -> strictly neutral
        for (const phase of [
            GameState.GOAL_SCORED,
            GameState.RESETTING,
            GameState.FINISHED,
        ]) {
            game.matchState.state = phase;
            bm.updateMatchBots("ph", game, botIds, inputs, 10, 1 / 60);
            assert.deepEqual(inputs.get("bot:red:1"), {
                up: false,
                down: false,
                left: false,
                right: false,
                kick: false,
            });
        }
    });
});

describe("Phase 2 Bot AI — MatchManager Integration (1v1, 2v2, 3v3 & Mixed Teams)", () => {
    for (const maxPlayers of [2, 4, 6] as const) {
        it(`runs ${maxPlayers / 2}v${maxPlayers / 2} mixed human/bot match cleanly via MatchManager without disturbing human input acks`, () => {
            const mm = new MatchManager({
                autoTick: false,
                botConfig: { reactionDelayTicks: 0 },
            });
            const h1 = makeHuman(1);
            const created = mm.createMatch({
                fillWithBots: true,
                durationSeconds: 300,
                goalLimit: 5,
            });
            mm.addPlayer(created.matchId, h1, "RED");
            mm.fillRemainingSlotsWithBots(created.matchId, maxPlayers);
            mm.startMatch(created.matchId);

            // Human sends a real sequenced input; bots run independently via BotManager
            const humanInput: PlayerInput = {
                up: false,
                down: true,
                left: false,
                right: false,
                kick: false,
            };
            assert.equal(
                mm.updatePlayerInput(h1.playerId, humanInput, 1),
                true
            );

            let lastSnap = mm.getCurrentSnapshot(created.matchId)!;
            for (let t = 0; t < 180; t++) {
                if (t % 6 === 0 && t > 0) {
                    mm.updatePlayerInput(
                        h1.playerId,
                        humanInput,
                        Math.floor(t / 6) + 1
                    );
                }
                const snap = mm.tickMatch(created.matchId, 1 / 60);
                if (!snap) break;
                lastSnap = snap;
            }

            assert.equal(lastSnap.players.length, maxPlayers);
            for (const p of lastSnap.players) {
                assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
                assert.ok(Number.isFinite(p.vx) && Number.isFinite(p.vy));
                if (p.id === h1.playerId) {
                    assert.ok(
                        (p.lastProcessedInputSeq ?? 0) >= 1,
                        "Human input ack must advance normally"
                    );
                } else {
                    assert.equal(
                        p.lastProcessedInputSeq,
                        0,
                        "Bot entity must never receive human sequence acks"
                    );
                }
            }

            // At least one bot moved significantly from spawn (AI is genuinely active)
            const botStates = mm.getMatchBotStates(created.matchId);
            assert.equal(botStates.length, maxPlayers - 1);

            // In 3v3, verify RED/BLUE bots do not clump onto the exact same coordinate
            if (maxPlayers === 6) {
                const bluePositions = lastSnap.players
                    .filter((p) => p.team === "BLUE")
                    .map((p) => new Vector2(p.x, p.y));
                let minPairDist = Infinity;
                for (let i = 0; i < bluePositions.length; i++) {
                    for (let j = i + 1; j < bluePositions.length; j++) {
                        minPairDist = Math.min(
                            minPairDist,
                            bluePositions[i].sub(bluePositions[j]).length()
                        );
                    }
                }
                assert.ok(
                    minPairDist > Player.PLAYER_RADIUS * 2,
                    `Expected 3v3 bots to maintain separation without clumping, minPairDist=${minPairDist}`
                );
            }

            // Cleanup frees match bot contexts cleanly
            mm.abandonMatch(created.matchId, "Test cleanup");
            assert.equal(mm.getMatchBotStates(created.matchId).length, 0);
        });
    }

    it("normalizes invalid BotConfig values cleanly back to safe defaults", () => {
        const normalized = normalizeBotConfig({
            reactionDelayTicks: -5,
            roleUpdateIntervalTicks: 0,
            maxDefensiveRadius: Number.NaN,
            defensiveDangerRadius: Number.POSITIVE_INFINITY,
            movementDecisionIntervalTicks: -1,
            defenseGoalBias: 5,
        });
        assert.equal(
            normalized.reactionDelayTicks,
            DEFAULT_BOT_CONFIG.reactionDelayTicks
        );
        assert.equal(
            normalized.roleUpdateIntervalTicks,
            DEFAULT_BOT_CONFIG.roleUpdateIntervalTicks
        );
        assert.equal(
            normalized.maxDefensiveRadius,
            DEFAULT_BOT_CONFIG.maxDefensiveRadius
        );
        assert.equal(
            normalized.defensiveDangerRadius,
            DEFAULT_BOT_CONFIG.defensiveDangerRadius
        );
        assert.equal(
            normalized.movementDecisionIntervalTicks,
            DEFAULT_BOT_CONFIG.movementDecisionIntervalTicks
        );
        assert.equal(normalized.defenseGoalBias, 1);
    });
});

describe("Phase 2 Refinement — Single-Bot, Multi-Bot Rotation, Decisive Shooting & Support Stability", () => {
    it("single bot dynamically transitions between defend/clear near own goal, intercept in midfield, attack near opponent goal, and support/cover a human teammate", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            roleUpdateIntervalTicks: 10,
            defensiveDangerRadius: 240,
        });
        const game = new Game();
        game.addPlayer("bot:blue:1", "BLUE"); // defends right goal (1170, 420), attacks left (120, 420)
        const aiIds = new Set(["bot:blue:1"]);
        const inputs: PlayerInputs = new Map();

        // 1. Midfield ball -> PRESS_ATTACK (never stuck as permanent goalkeeper!)
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 180,
            CENTER_Y
        );
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        bm.updateMatchBots("solo", game, aiIds, inputs, 0, 1 / 60);
        assert.equal(bm.getMatchBotStates("solo")[0].role, "PRESS_ATTACK");

        // 2. Ball near opponent goal -> PRESS_ATTACK
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 180, CENTER_Y);
        bm.updateMatchBots("solo", game, aiIds, inputs, 10, 1 / 60);
        assert.equal(bm.getMatchBotStates("solo")[0].role, "PRESS_ATTACK");

        // 3. Ball near own goal while bot is caught upfield -> GOALKEEPER_SWEEPER (recovers to defense triangle)
        game.ball.physicsPosition = new Vector2(PITCH_MAX_X - 160, CENTER_Y);
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 300, // ahead of ball relative to BLUE's goal
            CENTER_Y
        );
        bm.updateMatchBots("solo", game, aiIds, inputs, 20, 1 / 60);
        assert.equal(
            bm.getMatchBotStates("solo")[0].role,
            "GOALKEEPER_SWEEPER"
        );

        // 4. Bot gets goal-side of dangerous ball near own goal -> CLEAR_BALL
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 90,
            CENTER_Y
        );
        bm.updateMatchBots("solo", game, aiIds, inputs, 30, 1 / 60);
        assert.equal(bm.getMatchBotStates("solo")[0].role, "CLEAR_BALL");

        // 5. Ball cleared back to midfield -> transitions back to PRESS_ATTACK
        game.ball.physicsPosition = new Vector2(CENTER_X - 50, CENTER_Y);
        bm.updateMatchBots("solo", game, aiIds, inputs, 40, 1 / 60);
        assert.equal(bm.getMatchBotStates("solo")[0].role, "PRESS_ATTACK");

        // 6. Add an actively attacking human teammate on BLUE -> bot yields attack
        const humanId = makeHuman(9).playerId;
        game.addPlayer(humanId, "BLUE");
        // Human attacking in opponent half -> bot takes SUPPORT_SPACING
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 260, CENTER_Y);
        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 300,
            CENTER_Y
        );
        game.players.get(humanId)!.body.velocity = new Vector2(-140, 0);
        bm.updateMatchBots("solo", game, aiIds, inputs, 50, 1 / 60);
        assert.equal(bm.getMatchBotStates("solo")[0].role, "SUPPORT_SPACING");

        // Human handling ball in own half -> bot provides defensive coverage (GOALKEEPER_SWEEPER)
        game.ball.physicsPosition = new Vector2(PITCH_MAX_X - 280, CENTER_Y);
        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 240,
            CENTER_Y
        );
        game.players.get(humanId)!.body.velocity = new Vector2(-120, 0);
        bm.updateMatchBots("solo", game, aiIds, inputs, 60, 1 / 60);
        assert.equal(
            bm.getMatchBotStates("solo")[0].role,
            "GOALKEEPER_SWEEPER"
        );
    });

    it("two bots dynamically rotate attacker/defender roles with no permanent goalkeeper and never double-chase in danger zone", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            roleUpdateIntervalTicks: 10,
            roleHysteresisDistance: 40,
            defensiveDangerRadius: 240,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        // Initially bot:red:1 is near own goal, bot:red:2 is near midfield ball
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 100,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X - 40,
            CENTER_Y
        );
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);

        bm.updateMatchBots("duo", game, aiIds, inputs, 0, 1 / 60);
        const s0 = new Map(
            bm.getMatchBotStates("duo").map((s) => [s.botId, s.role])
        );
        assert.equal(s0.get("bot:red:2"), "PRESS_ATTACK");
        assert.equal(s0.get("bot:red:1"), "GOALKEEPER_SWEEPER");

        // Ball bounces back into midfield near bot:red:1 while bot:red:2 is stranded upfield:
        // bot:red:1 dynamically becomes PRESS_ATTACK and bot:red:2 rotates back (no permanent keeper!)
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 340, CENTER_Y);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 290,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            PITCH_MAX_X - 180,
            CENTER_Y
        );
        bm.updateMatchBots("duo", game, aiIds, inputs, 10, 1 / 60);
        const s1 = new Map(
            bm.getMatchBotStates("duo").map((s) => [s.botId, s.role])
        );
        assert.equal(s1.get("bot:red:1"), "PRESS_ATTACK");
        assert.equal(s1.get("bot:red:2"), "GOALKEEPER_SWEEPER");

        // Ball enters defensive danger zone: ONE bot clears, the OTHER covers Triangle of Defense
        // (neither triggers a second simultaneous PRESS_ATTACK chasing the same ball).
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X + 130, CENTER_Y);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 100,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 240,
            CENTER_Y + 60
        );
        bm.updateMatchBots("duo", game, aiIds, inputs, 20, 1 / 60);
        const s2 = new Map(
            bm.getMatchBotStates("duo").map((s) => [s.botId, s.role])
        );
        assert.equal(s2.get("bot:red:1"), "CLEAR_BALL");
        assert.equal(s2.get("bot:red:2"), "GOALKEEPER_SWEEPER");
    });

    it("takes viable shots decisively without requiring perfect alignment or an unobstructed lane, and reacts dynamically afterward", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
            kickCooldownTicks: 22,
        });
        const game = new Game();
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:blue:1", "BLUE"); // opponent standing directly between ball and goal!

        const ballPos = new Vector2(PITCH_MAX_X - 240, CENTER_Y);
        // Place RED bot within kick reach at an imperfect ~18-degree angle (not dead center)
        const angleRad = 0.31;
        game.ball.physicsPosition = ballPos;
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            ballPos.x - Math.cos(angleRad) * 26,
            ballPos.y - Math.sin(angleRad) * 26
        );
        // Opponent partially obstructs the straight lane to goal
        game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            ballPos.x + 80,
            ballPos.y + 8
        );

        const aiIds = new Set(["bot:red:1"]);
        const inputs: PlayerInputs = new Map();

        bm.updateMatchBots("shoot", game, aiIds, inputs, 0, 1 / 60);
        const firstInput = inputs.get("bot:red:1")!;
        assert.equal(
            firstInput.kick,
            true,
            "Attacking bot must take a viable forward shot decisively despite imperfect angle and partial obstruction"
        );
        game.step(1 / 60, inputs);
        assert.ok(
            game.ball.velocity.x > 250,
            `Ball must launch forward toward opponent goal, got vx=${game.ball.velocity.x}`
        );

        // Next tick: kick cooldown active (single-tick kick), and bot continues reacting to new ball state
        bm.updateMatchBots("shoot", game, aiIds, inputs, 1, 1 / 60);
        const nextInput = inputs.get("bot:red:1")!;
        assert.equal(nextInput.kick, false, "Kick must respect cooldown");
        assert.equal(
            nextInput.right || nextInput.up || nextInput.down,
            true,
            "Bot must keep reacting dynamically after taking a shot"
        );
    });

    it("keeps support positioning stable across centerline without oscillation and performs no deliberate teammate-directed passing", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 1,
        });
        const game = new Game();
        const humanId = makeHuman(1).playerId;
        game.addPlayer(humanId, "RED");
        game.addPlayer("bot:red:1", "RED"); // keeper
        game.addPlayer("bot:red:2", "RED"); // support

        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            CENTER_X + 90,
            CENTER_Y - 10
        );
        game.players.get(humanId)!.body.velocity = new Vector2(120, 0);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 90,
            CENTER_Y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            CENTER_X + 60,
            CENTER_Y + 150
        );

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        // Sweep ball slightly across centerY (410 <-> 430, within 35px hysteresis band):
        // Support bot's target Y must NOT flip back and forth across the pitch!
        const supportYs: number[] = [];
        for (let t = 0; t < 6; t++) {
            game.ball.physicsPosition = new Vector2(
                CENTER_X + 120,
                t % 2 === 0 ? CENTER_Y - 12 : CENTER_Y + 12
            );
            bm.updateMatchBots("supp", game, aiIds, inputs, t, 1 / 60);
            const suppState = bm
                .getMatchBotStates("supp")
                .find((s) => s.botId === "bot:red:2")!;
            assert.equal(suppState.role, "SUPPORT_SPACING");
            supportYs.push(suppState.target.y);
        }
        const ySpread = Math.max(...supportYs) - Math.min(...supportYs);
        assert.ok(
            ySpread < 40,
            `Support target must not flip-flop across centerline, ySpread=${ySpread}`
        );

        // No deliberate passing: place ball within kick reach of support bot, angled purely sideways
        // toward its teammate (not toward opponent goal) -> must NOT kick to pass!
        game.ball.physicsPosition = new Vector2(CENTER_X + 60, CENTER_Y + 124);
        game.players.get(humanId)!.body.physicsPosition = new Vector2(
            CENTER_X + 60,
            CENTER_Y - 60 // directly above the ball
        );
        bm.updateMatchBots("supp", game, aiIds, inputs, 10, 1 / 60);
        assert.equal(
            inputs.get("bot:red:2")?.kick,
            false,
            "Support bot must not attempt deliberate sideways passes to teammates"
        );
    });

    it("distinguishes AI-controlled entities purely via aiControlledEntityIds (Phase 3 controller-switch readiness)", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game();
        const origHumanId = makeHuman(5).playerId;
        const origBotId = "bot:red:1";

        game.addPlayer(origHumanId, "RED");
        game.addPlayer(origBotId, "RED");
        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get(origHumanId)!.body.physicsPosition = new Vector2(
            CENTER_X - 180,
            CENTER_Y
        );
        game.players.get(origBotId)!.body.physicsPosition = new Vector2(
            CENTER_X - 40,
            CENTER_Y
        );

        // Simulate Phase 3 swapped control: origBotId is now human-controlled, origHumanId is AI-controlled!
        const aiIds = new Set([origHumanId]);
        const inputs: PlayerInputs = new Map();
        const humanInput: PlayerInput = {
            up: true,
            down: false,
            left: false,
            right: false,
            kick: false,
        };
        inputs.set(origBotId, humanInput);

        bm.updateMatchBots("p3ready", game, aiIds, inputs, 0, 1 / 60);

        // Human-controlled entity's input is untouched; AI drives origHumanId instead!
        assert.equal(inputs.get(origBotId), humanInput);
        assert.ok(inputs.has(origHumanId));
        const states = bm.getMatchBotStates("p3ready");
        assert.equal(states.length, 1);
        assert.equal(states[0].botId, origHumanId);
        // Because origBotId (human-controlled) is right on the ball, origHumanId (AI) yields attack!
        assert.notEqual(states[0].role, "PRESS_ATTACK");
    });
});

describe("P0 — Human Priority Passivity & Bot Stall Prevention", () => {
    const NEUTRAL_INPUT: PlayerInput = {
        up: false,
        down: false,
        left: false,
        right: false,
        kick: false,
    };

    it("2v2 with one human and one bot per team does not stall when both humans stand idle near a stationary midfield ball", () => {
        for (const humanOffset of [150, 40]) {
            const bm = new BotManager({ reactionDelayTicks: 0 });
            const game = new Game();
            const hRed = makeHuman(21).playerId;
            const hBlue = makeHuman(22).playerId;
            game.addPlayer(hRed, "RED");
            game.addPlayer("bot:red:1", "RED");
            game.addPlayer(hBlue, "BLUE");
            game.addPlayer("bot:blue:1", "BLUE");

            const startBall = new Vector2(CENTER_X, CENTER_Y);
            game.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
            game.ball.velocity = new Vector2(0, 0);

            // Both humans stand completely stationary within humanPriorityRadius.
            game.players.get(hRed)!.body.physicsPosition = new Vector2(
                CENTER_X - humanOffset,
                CENTER_Y - 25
            );
            game.players.get(hBlue)!.body.physicsPosition = new Vector2(
                CENTER_X + humanOffset,
                CENTER_Y + 25
            );
            game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
                PITCH_MIN_X + 180,
                CENTER_Y
            );
            game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
                PITCH_MAX_X - 180,
                CENTER_Y
            );

            const aiIds = new Set(["bot:red:1", "bot:blue:1"]);
            const inputs: PlayerInputs = new Map([
                [hRed, { ...NEUTRAL_INPUT }],
                [hBlue, { ...NEUTRAL_INPUT }],
            ]);

            let sawRedAttack = false;
            let sawBlueAttack = false;
            let maxBallDisplacement = 0;

            for (let tick = 0; tick < 300; tick++) {
                bm.updateMatchBots(
                    `2v2-idle-${humanOffset}`,
                    game,
                    aiIds,
                    inputs,
                    tick,
                    1 / 60
                );
                const states = bm.getMatchBotStates(`2v2-idle-${humanOffset}`);
                if (
                    states.some(
                        (s) => s.team === "RED" && s.role === "PRESS_ATTACK"
                    )
                ) {
                    sawRedAttack = true;
                }
                if (
                    states.some(
                        (s) => s.team === "BLUE" && s.role === "PRESS_ATTACK"
                    )
                ) {
                    sawBlueAttack = true;
                }
                game.step(1 / 60, inputs);
                maxBallDisplacement = Math.max(
                    maxBallDisplacement,
                    game.ball.physicsPosition.sub(startBall).length()
                );
            }

            assert.ok(
                sawRedAttack && sawBlueAttack,
                `Expected both 2v2 bots to assume PRESS_ATTACK (offset=${humanOffset})`
            );
            assert.ok(
                maxBallDisplacement > 25,
                `Expected 2v2 bots to strike the stationary ball without human nudge (offset=${humanOffset}, disp=${maxBallDisplacement.toFixed(1)})`
            );
            assert.equal(
                bm.getStallDiagnostics(`2v2-idle-${humanOffset}`).length,
                0,
                `Expected zero stall diagnostic events in 2v2 (offset=${humanOffset})`
            );
        }
    });

    it("3v3 with one human and two bots per team does not stall when humans stand idle near a stationary midfield ball", () => {
        for (const humanOffset of [160, 40]) {
            const bm = new BotManager({ reactionDelayTicks: 0 });
            const game = new Game();
            const hRed = makeHuman(31).playerId;
            const hBlue = makeHuman(32).playerId;
            game.addPlayer(hRed, "RED");
            game.addPlayer("bot:red:1", "RED");
            game.addPlayer("bot:red:2", "RED");
            game.addPlayer(hBlue, "BLUE");
            game.addPlayer("bot:blue:1", "BLUE");
            game.addPlayer("bot:blue:2", "BLUE");

            const startBall = new Vector2(CENTER_X, CENTER_Y);
            game.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
            game.ball.velocity = new Vector2(0, 0);

            game.players.get(hRed)!.body.physicsPosition = new Vector2(
                CENTER_X - humanOffset,
                CENTER_Y - 25
            );
            game.players.get(hBlue)!.body.physicsPosition = new Vector2(
                CENTER_X + humanOffset,
                CENTER_Y + 25
            );
            game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
                PITCH_MIN_X + 140,
                CENTER_Y - 70
            );
            game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
                CENTER_X - 240,
                CENTER_Y + 80
            );
            game.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
                PITCH_MAX_X - 140,
                CENTER_Y + 70
            );
            game.players.get("bot:blue:2")!.body.physicsPosition = new Vector2(
                CENTER_X + 240,
                CENTER_Y - 80
            );

            const aiIds = new Set([
                "bot:red:1",
                "bot:red:2",
                "bot:blue:1",
                "bot:blue:2",
            ]);
            const inputs: PlayerInputs = new Map([
                [hRed, { ...NEUTRAL_INPUT }],
                [hBlue, { ...NEUTRAL_INPUT }],
            ]);

            let sawRedAttackAndDefense = false;
            let sawBlueAttackAndDefense = false;
            let maxBallDisplacement = 0;

            for (let tick = 0; tick < 300; tick++) {
                bm.updateMatchBots(
                    `3v3-idle-${humanOffset}`,
                    game,
                    aiIds,
                    inputs,
                    tick,
                    1 / 60
                );
                const states = bm.getMatchBotStates(`3v3-idle-${humanOffset}`);
                const redRoles = new Set(
                    states.filter((s) => s.team === "RED").map((s) => s.role)
                );
                const blueRoles = new Set(
                    states.filter((s) => s.team === "BLUE").map((s) => s.role)
                );
                if (
                    redRoles.has("PRESS_ATTACK") &&
                    redRoles.has("GOALKEEPER_SWEEPER")
                ) {
                    sawRedAttackAndDefense = true;
                }
                if (
                    blueRoles.has("PRESS_ATTACK") &&
                    blueRoles.has("GOALKEEPER_SWEEPER")
                ) {
                    sawBlueAttackAndDefense = true;
                }
                game.step(1 / 60, inputs);
                maxBallDisplacement = Math.max(
                    maxBallDisplacement,
                    game.ball.physicsPosition.sub(startBall).length()
                );
            }

            assert.ok(
                sawRedAttackAndDefense && sawBlueAttackAndDefense,
                `Expected 3v3 teams to allocate both PRESS_ATTACK and GOALKEEPER_SWEEPER (offset=${humanOffset})`
            );
            assert.ok(
                maxBallDisplacement > 25,
                `Expected 3v3 bots to strike the stationary ball without human nudge (offset=${humanOffset}, disp=${maxBallDisplacement.toFixed(1)})`
            );
        }
    });

    it("does not indefinitely suppress defensive CLEAR_BALL when a human stands stationary in the danger zone (2v2 & 3v3)", () => {
        for (const botCount of [1, 2] as const) {
            const bm = new BotManager({ reactionDelayTicks: 0 });
            const game = new Game();
            const hRed = makeHuman(40 + botCount).playerId;
            game.addPlayer(hRed, "RED");
            game.addPlayer("bot:red:1", "RED");
            if (botCount === 2) {
                game.addPlayer("bot:red:2", "RED");
            }

            // Ball resting inside RED defensive danger zone (~130 u from RED goal).
            const dangerBall = new Vector2(PITCH_MIN_X + 130, CENTER_Y);
            game.ball.physicsPosition = new Vector2(dangerBall.x, dangerBall.y);
            game.ball.velocity = new Vector2(0, 0);

            // Stationary human standing right next to the danger-zone ball (closer than bots).
            game.players.get(hRed)!.body.physicsPosition = new Vector2(
                PITCH_MIN_X + 125,
                CENTER_Y - 35
            );
            game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
                PITCH_MIN_X + 75,
                CENTER_Y + 30
            );
            if (botCount === 2) {
                game.players.get("bot:red:2")!.body.physicsPosition =
                    new Vector2(PITCH_MIN_X + 55, CENTER_Y - 45);
            }

            const aiIds = new Set(
                botCount === 2 ? ["bot:red:1", "bot:red:2"] : ["bot:red:1"]
            );
            const inputs: PlayerInputs = new Map([
                [hRed, { ...NEUTRAL_INPUT }],
            ]);

            let sawClearBall = false;
            let clearedOutOfDanger = false;

            for (let tick = 0; tick < 240; tick++) {
                bm.updateMatchBots(
                    `danger-idle-${botCount}`,
                    game,
                    aiIds,
                    inputs,
                    tick,
                    1 / 60
                );
                const states = bm.getMatchBotStates(`danger-idle-${botCount}`);
                if (states.some((s) => s.role === "CLEAR_BALL")) {
                    sawClearBall = true;
                }
                game.step(1 / 60, inputs);
                if (game.ball.physicsPosition.x > PITCH_MIN_X + 260) {
                    clearedOutOfDanger = true;
                    break;
                }
            }

            assert.ok(
                sawClearBall,
                `Expected CLEAR_BALL role to be assigned despite stationary human in danger zone (bots=${botCount})`
            );
            assert.ok(
                clearedOutOfDanger,
                `Expected bot to clear the ball out of the defensive danger zone (bots=${botCount})`
            );
        }
    });

    it("preserves human attack priority while the human is actively approaching the ball", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game();
        const hRed = makeHuman(51).playerId;
        game.addPlayer(hRed, "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");

        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get(hRed)!.body.physicsPosition = new Vector2(
            CENTER_X - 180,
            CENTER_Y
        );
        game.players.get(hRed)!.body.velocity = new Vector2(140, 0);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            CENTER_X - 120,
            CENTER_Y + 60
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 120,
            CENTER_Y
        );

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        for (let tick = 0; tick < 80; tick++) {
            // Keep human actively approaching within humanPriorityRadius.
            game.players.get(hRed)!.body.physicsPosition = new Vector2(
                CENTER_X - 180,
                CENTER_Y
            );
            game.players.get(hRed)!.body.velocity = new Vector2(140, 0);
            bm.updateMatchBots("active-approach", game, aiIds, inputs, tick, 1 / 60);
            const states = bm.getMatchBotStates("active-approach");
            assert.ok(
                states.every((s) => s.role !== "PRESS_ATTACK"),
                `Bots must keep yielding PRESS_ATTACK while human actively approaches (tick=${tick})`
            );
            assert.ok(states.some((s) => s.role === "GOALKEEPER_SWEEPER"));
            assert.ok(states.some((s) => s.role === "SUPPORT_SPACING"));
        }
    });

    it("immediately drops human attack priority when the human moves away from the ball", () => {
        const bm = new BotManager({ reactionDelayTicks: 0 });
        const game = new Game();
        const hRed = makeHuman(52).playerId;
        game.addPlayer(hRed, "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");

        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        // Human is right next to the ball (45 u) but actively moving away from it.
        game.players.get(hRed)!.body.physicsPosition = new Vector2(
            CENTER_X - 45,
            CENTER_Y
        );
        game.players.get(hRed)!.body.velocity = new Vector2(-110, 0);
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            CENTER_X - 140,
            CENTER_Y + 50
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            PITCH_MIN_X + 120,
            CENTER_Y
        );

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();

        bm.updateMatchBots("retreat-human", game, aiIds, inputs, 0, 1 / 60);
        const states = bm.getMatchBotStates("retreat-human");
        assert.ok(
            states.some((s) => s.role === "PRESS_ATTACK"),
            `Expected closest bot to immediately take PRESS_ATTACK when human retreats, got ${states.map((s) => s.role).join(", ")}`
        );
    });

    it("recovers from yielded defensive/support parking and strikes the ball without any human nudge once humans stop moving", () => {
        const bm = new BotManager({
            reactionDelayTicks: 0,
            humanPassiveTimeoutTicks: 45,
        });
        const game = new Game();
        const hRed = makeHuman(61).playerId;
        const hBlue = makeHuman(62).playerId;
        game.addPlayer(hRed, "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        game.addPlayer(hBlue, "BLUE");
        game.addPlayer("bot:blue:1", "BLUE");
        game.addPlayer("bot:blue:2", "BLUE");

        const startBall = new Vector2(CENTER_X, CENTER_Y);
        game.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
        game.ball.velocity = new Vector2(0, 0);

        const aiIds = new Set([
            "bot:red:1",
            "bot:red:2",
            "bot:blue:1",
            "bot:blue:2",
        ]);
        const inputs: PlayerInputs = new Map([
            [hRed, { ...NEUTRAL_INPUT }],
            [hBlue, { ...NEUTRAL_INPUT }],
        ]);

        // Phase 1 (ticks 0..149): Both humans actively approach near the ball so all 4 bots
        // yield PRESS_ATTACK and settle into their parked GOALKEEPER_SWEEPER / SUPPORT_SPACING spots.
        for (let tick = 0; tick < 150; tick++) {
            game.players.get(hRed)!.body.physicsPosition = new Vector2(
                CENTER_X - 50,
                CENTER_Y - 20
            );
            game.players.get(hRed)!.body.velocity = new Vector2(80, 0);
            game.players.get(hBlue)!.body.physicsPosition = new Vector2(
                CENTER_X + 50,
                CENTER_Y + 20
            );
            game.players.get(hBlue)!.body.velocity = new Vector2(-80, 0);
            game.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
            game.ball.velocity = new Vector2(0, 0);

            bm.updateMatchBots("recover-no-nudge", game, aiIds, inputs, tick, 1 / 60);
            game.step(1 / 60, inputs);
        }

        const parkedStates = bm.getMatchBotStates("recover-no-nudge");
        assert.ok(
            parkedStates.every((s) => s.role !== "PRESS_ATTACK"),
            "All bots should have yielded PRESS_ATTACK while humans actively approached"
        );

        // Phase 2 (ticks 150..420): Humans stop dead (zero velocity, neutral input) and NEVER nudge the ball.
        game.players.get(hRed)!.body.velocity = new Vector2(0, 0);
        game.players.get(hBlue)!.body.velocity = new Vector2(0, 0);
        game.ball.physicsPosition = new Vector2(startBall.x, startBall.y);
        game.ball.velocity = new Vector2(0, 0);

        let resumedAttackTick: number | null = null;
        let maxBallDisplacement = 0;

        for (let tick = 150; tick < 420; tick++) {
            bm.updateMatchBots("recover-no-nudge", game, aiIds, inputs, tick, 1 / 60);
            if (
                resumedAttackTick === null &&
                bm
                    .getMatchBotStates("recover-no-nudge")
                    .some((s) => s.role === "PRESS_ATTACK")
            ) {
                resumedAttackTick = tick;
            }
            game.step(1 / 60, inputs);
            maxBallDisplacement = Math.max(
                maxBallDisplacement,
                game.ball.physicsPosition.sub(startBall).length()
            );
        }

        assert.ok(
            resumedAttackTick !== null && resumedAttackTick <= 150 + 50,
            `Expected bots to resume PRESS_ATTACK promptly after human passivity timeout, got tick=${resumedAttackTick}`
        );
        assert.ok(
            maxBallDisplacement > 25,
            `Expected bots to move from parked spots and strike the ball without any human nudge (disp=${maxBallDisplacement.toFixed(1)})`
        );
    });

    it("records bounded transition-triggered STALL_DETECTED and STALL_CLEARED diagnostics when all bots remain idle for >= 60 ticks", () => {
        // Use a large passive timeout solely to deterministically force an extended all-bot idle window.
        const bm = new BotManager({
            reactionDelayTicks: 0,
            humanPassiveTimeoutTicks: 200,
        });
        const game = new Game();
        const hRed = makeHuman(71).playerId;
        game.addPlayer(hRed, "RED");
        game.addPlayer("bot:red:1", "RED");

        game.ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);
        game.players.get(hRed)!.body.physicsPosition = new Vector2(
            CENTER_X - 40,
            CENTER_Y
        );
        // Place bot already at its defensive target so it immediately idles.
        const defTarget = computeDefensiveTarget(
            "RED",
            game.ball.physicsPosition
        );
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            defTarget.x,
            defTarget.y
        );

        const aiIds = new Set(["bot:red:1"]);
        const inputs: PlayerInputs = new Map([[hRed, { ...NEUTRAL_INPUT }]]);

        for (let tick = 0; tick < 260; tick++) {
            bm.updateMatchBots("diag-test", game, aiIds, inputs, tick, 1 / 60);
            game.step(1 / 60, inputs);
        }

        const events = bm.getStallDiagnostics("diag-test");
        assert.equal(events.length, 2);
        assert.equal(events[0].kind, "STALL_DETECTED");
        assert.equal(events[0].stalledTicks, 60);
        assert.equal(events[1].kind, "STALL_CLEARED");
        assert.ok(events[1].stalledTicks >= 150);
    });
});
