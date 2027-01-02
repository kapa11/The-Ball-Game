import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs, Team } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { RegularField } from "../../../shared/game/objects/Field.ts";
import type { PlayField } from "../../../shared/game/objects/PlayField.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import {
    assessGoalkeeperThreat,
    BotManager,
    computeBallTravelTime,
    computeDefensiveTarget,
    computeGoalkeeperTarget,
    computeNearPostSealAnchor,
    DEFAULT_BOT_CONFIG,
    estimateKeeperArrivalTime,
    GK_NEAR_POST_ARRIVAL_RADIUS,
    GK_PLAYER_WALL_MARGIN,
    INITIAL_GOALKEEPER_STATE,
    type GoalkeeperMemoryState,
} from "./BotManager.ts";

const DT = 1 / 60;
const BALL_DIAMETER = Ball.BALL_RADIUS * 2;
const NEUTRAL_INPUT: PlayerInput = {
    up: false,
    down: false,
    left: false,
    right: false,
    kick: false,
};

/**
 * Computes a ball position hugging the EllipticalField boundary at parametric
 * angle `theta` (inset by Ball.BALL_RADIUS + 1) and a tangential velocity vector
 * directed toward the target goalpost along the curved wall.
 */
function createEllipticalWallGlideLaunch(
    field: EllipticalField,
    side: "LEFT" | "RIGHT",
    post: "TOP" | "BOTTOM",
    angleOffsetRad: number,
    speed: number
): { pos: Vector2; vel: Vector2 } {
    const alpha = field.goalOpeningHalfAngle;
    let theta: number;
    let dThetaSign: number;

    if (side === "LEFT" && post === "TOP") {
        // Upper arc starts at pi + alpha (left top post) and goes clockwise (increasing theta).
        // Moving toward left top post means decreasing theta.
        theta = Math.PI + alpha + angleOffsetRad;
        dThetaSign = -1;
    } else if (side === "LEFT" && post === "BOTTOM") {
        // Lower arc ends at pi - alpha (left bottom post).
        // Moving toward left bottom post means increasing theta.
        theta = Math.PI - alpha - angleOffsetRad;
        dThetaSign = 1;
    } else if (side === "RIGHT" && post === "TOP") {
        // Upper arc ends at 2*pi - alpha (right top post).
        // Moving toward right top post means increasing theta.
        theta = Math.PI * 2 - alpha - angleOffsetRad;
        dThetaSign = 1;
    } else {
        // Lower arc starts at alpha (right bottom post).
        // Moving toward right bottom post means decreasing theta.
        theta = alpha + angleOffsetRad;
        dThetaSign = -1;
    }

    const rx = field.radiusX;
    const ry = field.radiusY;
    const wallX = field.center.x + rx * Math.cos(theta);
    const wallY = field.center.y + ry * Math.sin(theta);

    // Exact inward normal of ellipse (cos(t)/rx, sin(t)/ry) negated.
    const inX = -Math.cos(theta) / rx;
    const inY = -Math.sin(theta) / ry;
    const inLen = Math.hypot(inX, inY);
    const nx = inX / inLen;
    const ny = inY / inLen;

    // Exact unit tangent in the travel direction along the arc.
    const tx = -rx * Math.sin(theta) * dThetaSign;
    const ty = ry * Math.cos(theta) * dThetaSign;
    const tLen = Math.hypot(tx, ty);

    const inset = Ball.BALL_RADIUS + 1.5;
    return {
        pos: new Vector2(wallX + nx * inset, wallY + ny * inset),
        vel: new Vector2((tx / tLen) * speed, (ty / tLen) * speed),
    };
}

describe("Goalkeeper Positioning — Near-Post Geometry, Threat Assessment & Interception", () => {
    it("seals the near post with a gap strictly smaller than ball diameter for both teams, both fields, and both posts", () => {
        const fields: PlayField[] = [new RegularField(), new EllipticalField()];
        const teams: Team[] = ["RED", "BLUE"];
        const posts = ["TOP", "BOTTOM"] as const;

        for (const field of fields) {
            for (const team of teams) {
                const own = team === "RED" ? field.leftGoal : field.rightGoal;
                const attackDirX = team === "RED" ? 1 : -1;

                for (const post of posts) {
                    const postPoint = new Vector2(
                        own.lineX,
                        post === "TOP" ? own.topY : own.bottomY
                    );
                    const anchor = computeNearPostSealAnchor(team, post, field);

                    assert.equal(
                        field.isPointInsideArena(anchor),
                        true,
                        `${field.id}/${team}/${post} seal anchor must lie inside arena`
                    );
                    assert.ok(
                        (anchor.x - own.lineX) * attackDirX >=
                            GK_PLAYER_WALL_MARGIN - 1e-6,
                        `${field.id}/${team}/${post} seal anchor must stay pitch-side of goal line`
                    );

                    const centerDist = anchor.sub(postPoint).length();
                    const clearGap = centerDist - Player.PLAYER_RADIUS;
                    const worstCaseClearGap =
                        clearGap + GK_NEAR_POST_ARRIVAL_RADIUS;

                    assert.ok(
                        clearGap < BALL_DIAMETER,
                        `${field.id}/${team}/${post} clear gap (${clearGap.toFixed(2)}) must be < ball diameter (${BALL_DIAMETER})`
                    );
                    assert.ok(
                        worstCaseClearGap < BALL_DIAMETER,
                        `${field.id}/${team}/${post} worst-case clear gap with arrival radius (${worstCaseClearGap.toFixed(2)}) must still be < ball diameter (${BALL_DIAMETER})`
                    );
                }
            }
        }
    });

    it("selects near post using both ball position and projected trajectory (not ball Y alone)", () => {
        const field = new EllipticalField();
        const own = field.leftGoal;
        const keeperPos = new Vector2(own.lineX + 20, own.center.y);
        const keeperVel = new Vector2(0, 0);

        // Ball is slightly ABOVE goal center (y = centerY - 8), which raw Y alone
        // would assign to TOP, but velocity drives it strongly down toward the BOTTOM post.
        const ballPos = new Vector2(own.lineX + 160, own.center.y - 8);
        const ballVel = new Vector2(-180, 260);

        const threat = assessGoalkeeperThreat(
            "RED",
            ballPos,
            ballVel,
            keeperPos,
            keeperVel,
            field,
            DEFAULT_BOT_CONFIG.maxDefensiveRadius
        );

        assert.ok(
            threat.effectiveY > own.center.y + 30,
            `Expected trajectory-projected effectiveY > ${own.center.y + 30}, got ${threat.effectiveY.toFixed(1)}`
        );
        assert.equal(
            threat.selectedPost,
            "BOTTOM",
            "Projected downward trajectory must select BOTTOM post even when current ball Y is slightly above center"
        );

        // Symmetric check for BLUE defending right goal: ball slightly below center moving up-right
        const blueOwn = field.rightGoal;
        const blueThreat = assessGoalkeeperThreat(
            "BLUE",
            new Vector2(blueOwn.lineX - 160, blueOwn.center.y + 8),
            new Vector2(180, -260),
            new Vector2(blueOwn.lineX - 20, blueOwn.center.y),
            new Vector2(0, 0),
            field,
            DEFAULT_BOT_CONFIG.maxDefensiveRadius
        );
        assert.equal(blueThreat.selectedPost, "TOP");
    });

    it("transitions smoothly and continuously from central normal positioning to near-post seal without abrupt jumps", () => {
        const field = new EllipticalField();
        const own = field.leftGoal;
        const keeperPos = new Vector2(own.lineX + 25, own.center.y);
        const keeperVel = new Vector2(0, 0);
        const ballVel = new Vector2(-40, -20);

        let prevState: GoalkeeperMemoryState = INITIAL_GOALKEEPER_STATE;
        let prevTarget: Vector2 | null = null;
        const weights: number[] = [];

        // Sweep ball smoothly from center (y = 440) upward toward the upper post (y = 330)
        // at fixed X = lineX + 120.
        for (let step = 0; step <= 22; step++) {
            const ballPos = new Vector2(own.lineX + 120, own.center.y - step * 5);
            const normalTarget = computeDefensiveTarget(
                "RED",
                ballPos,
                DEFAULT_BOT_CONFIG,
                field
            );
            const res = computeGoalkeeperTarget(
                "RED",
                ballPos,
                ballVel,
                keeperPos,
                keeperVel,
                normalTarget,
                field,
                DEFAULT_BOT_CONFIG.maxDefensiveRadius,
                prevState
            );
            weights.push(res.threat.nearPostWeight);

            if (prevTarget !== null) {
                const delta = res.target.sub(prevTarget).length();
                assert.ok(
                    delta < 12,
                    `Expected smooth target progression at step ${step}, got sudden jump of ${delta.toFixed(2)} units`
                );
            }

            prevTarget = res.target;
            prevState = {
                mode: res.mode,
                lockedNearPost: res.selectedPost,
            };
        }

        assert.equal(weights[0], 0, "Central ball should have zero near-post weight");
        assert.ok(
            weights[weights.length - 1] > 0.9,
            `Wide close ball should smoothly reach near-full seal weight, got ${weights[weights.length - 1].toFixed(2)}`
        );
        // Verify monotonic non-decreasing weight progression as ball moves wider.
        for (let i = 1; i < weights.length; i++) {
            assert.ok(
                weights[i] >= weights[i - 1] - 1e-6,
                `Expected monotonic smooth weight ramp at step ${i}: ${weights[i - 1].toFixed(3)} -> ${weights[i].toFixed(3)}`
            );
        }
    });

    it("keeps goalkeeper calm on central approaches, receding balls, and harmless lateral passes", () => {
        const field = new EllipticalField();
        const own = field.leftGoal;
        const keeperPos = new Vector2(own.lineX + 45, own.center.y);
        const keeperVel = new Vector2(0, 0);

        // 1. Slow central approach -> NORMAL, centered around ownGoalCenter.y
        const centralPos = new Vector2(own.lineX + 260, own.center.y + 4);
        const centralVel = new Vector2(-40, 0);
        const centralNormal = computeDefensiveTarget(
            "RED",
            centralPos,
            DEFAULT_BOT_CONFIG,
            field
        );
        const centralRes = computeGoalkeeperTarget(
            "RED",
            centralPos,
            centralVel,
            keeperPos,
            keeperVel,
            centralNormal,
            field
        );
        assert.equal(centralRes.mode, "NORMAL");
        assert.ok(Math.abs(centralRes.target.y - own.center.y) < 10);

        // 2. Ball moving away from own goal -> receding, NORMAL, nearPostWeight === 0
        const recedingPos = new Vector2(own.lineX + 140, own.topY - 55);
        const recedingVel = new Vector2(210, -40);
        const recedingNormal = computeDefensiveTarget(
            "RED",
            recedingPos,
            DEFAULT_BOT_CONFIG,
            field
        );
        const recedingRes = computeGoalkeeperTarget(
            "RED",
            recedingPos,
            recedingVel,
            keeperPos,
            keeperVel,
            recedingNormal,
            field
        );
        assert.equal(recedingRes.threat.isReceding, true);
        assert.equal(recedingRes.threat.nearPostWeight, 0);
        assert.equal(recedingRes.mode, "NORMAL");

        // 3. Harmless lateral pass across the edge of the box (no toward-goal velocity)
        const lateralPos = new Vector2(own.lineX + 240, own.topY - 30);
        const lateralVel = new Vector2(0, 220);
        const lateralNormal = computeDefensiveTarget(
            "RED",
            lateralPos,
            DEFAULT_BOT_CONFIG,
            field
        );
        const lateralRes = computeGoalkeeperTarget(
            "RED",
            lateralPos,
            lateralVel,
            keeperPos,
            keeperVel,
            lateralNormal,
            field
        );
        assert.equal(lateralRes.threat.shotThreat, false);
        assert.equal(lateralRes.threat.wallGlideThreat, false);
        assert.equal(lateralRes.threat.isHarmlessLateralPass, true);
        assert.ok(
            lateralRes.threat.nearPostWeight <= 0.35,
            `Expected damped weight for harmless lateral pass, got ${lateralRes.threat.nearPostWeight.toFixed(2)}`
        );
    });

    it("prioritises validated far-post shot interception over near-post holding and rejects kinematically unreachable shots", () => {
        const fields: PlayField[] = [new RegularField(), new EllipticalField()];

        for (const field of fields) {
            const own = field.leftGoal;
            const keeperPos = new Vector2(own.lineX + 25, own.center.y);
            const keeperVel = new Vector2(0, 0);

            // 1. Reachable diagonal shot from upper flank aimed at the BOTTOM (far) post.
            const ballPos = new Vector2(own.lineX + 280, own.topY - 40);
            const farPostAim = new Vector2(own.lineX, own.bottomY - 18);
            const shotVel = farPostAim.sub(ballPos).normalize().scale(340);
            const normalTarget = computeDefensiveTarget(
                "RED",
                ballPos,
                DEFAULT_BOT_CONFIG,
                field
            );

            const interceptRes = computeGoalkeeperTarget(
                "RED",
                ballPos,
                shotVel,
                keeperPos,
                keeperVel,
                normalTarget,
                field,
                DEFAULT_BOT_CONFIG.maxDefensiveRadius,
                { mode: "NEAR_POST", lockedNearPost: "TOP" }
            );

            assert.equal(
                interceptRes.threat.shotThreat,
                true,
                `${field.id}: diagonal far-post shot must be classified as shotThreat`
            );
            assert.equal(
                interceptRes.threat.interceptionFeasible,
                true,
                `${field.id}: reachable diagonal shot must pass kinematic arrival validation`
            );
            assert.equal(
                interceptRes.mode,
                "INTERCEPT",
                `${field.id}: INTERCEPT must override NEAR_POST on incoming far-post shot`
            );
            assert.ok(
                interceptRes.target.y > own.center.y,
                `${field.id}: keeper must dive toward lower far-post trajectory (y > ${own.center.y}), got ${interceptRes.target.y.toFixed(1)}`
            );
            assert.ok(
                interceptRes.threat.ballArrivalTimeSec !== null &&
                    interceptRes.threat.keeperArrivalTimeSec !== null &&
                    interceptRes.threat.keeperArrivalTimeSec <=
                        interceptRes.threat.ballArrivalTimeSec + 0.13
            );

            // 2. Kinematically UNREACHABLE rocket: keeper is 175 units out of position
            //    moving away while a 620 u/s shot is 70 units from the far post.
            const outOfPosKeeper = new Vector2(own.lineX + 140, own.topY - 60);
            const movingAwayVel = new Vector2(Player.MAX_SPEED, -60);
            const rocketPos = new Vector2(own.lineX + 75, own.bottomY - 16);
            const rocketVel = new Vector2(-620, 0);
            const rocketNormal = computeDefensiveTarget(
                "RED",
                rocketPos,
                DEFAULT_BOT_CONFIG,
                field
            );
            const unreachableRes = computeGoalkeeperTarget(
                "RED",
                rocketPos,
                rocketVel,
                outOfPosKeeper,
                movingAwayVel,
                rocketNormal,
                field
            );

            assert.equal(unreachableRes.threat.shotThreat, true);
            assert.equal(
                unreachableRes.threat.interceptionFeasible,
                false,
                `${field.id}: impossible shot must NOT be marked interceptionFeasible`
            );
            assert.equal(unreachableRes.threat.interceptTarget, null);
            assert.notEqual(
                unreachableRes.mode,
                "INTERCEPT",
                `${field.id}: keeper must not enter INTERCEPT when arrival time proves interception is impossible`
            );
            assert.ok(
                unreachableRes.threat.ballArrivalTimeSec !== null &&
                    unreachableRes.threat.keeperArrivalTimeSec !== null &&
                    unreachableRes.threat.keeperArrivalTimeSec >
                        unreachableRes.threat.ballArrivalTimeSec + 0.12
            );

            // 3. Slow shot that stops short due to Ball.DECELERATION -> no shotThreat.
            const weakPos = new Vector2(own.lineX + 350, own.center.y);
            const weakVel = new Vector2(-110, 0); // stopping distance = 110^2 / 200 = 60.5 << 350
            assert.equal(computeBallTravelTime(350, 110), null);
            const weakThreat = assessGoalkeeperThreat(
                "RED",
                weakPos,
                weakVel,
                keeperPos,
                keeperVel,
                field
            );
            assert.equal(weakThreat.shotThreat, false);
        }

        // Direct kinematic helper validation: braking increases arrival time vs moving toward target.
        const from = new Vector2(150, 440);
        const to = new Vector2(150, 380);
        const tRest = estimateKeeperArrivalTime(from, new Vector2(0, 0), to);
        const tToward = estimateKeeperArrivalTime(from, new Vector2(0, -150), to);
        const tAway = estimateKeeperArrivalTime(from, new Vector2(0, 150), to);
        assert.ok(tToward < tRest && tRest < tAway);
    });

    it("prevents post-selection oscillation via hysteresis when the ball hovers near goal centerline", () => {
        const field = new EllipticalField();
        const own = field.leftGoal;
        const keeperPos = new Vector2(own.lineX + 20, own.center.y);
        const keeperVel = new Vector2(0, 0);

        // First lock onto TOP post cleanly.
        let state: GoalkeeperMemoryState = INITIAL_GOALKEEPER_STATE;
        const lockBall = new Vector2(own.lineX + 120, own.center.y - 45);
        const lockRes = computeGoalkeeperTarget(
            "RED",
            lockBall,
            new Vector2(-20, 0),
            keeperPos,
            keeperVel,
            computeDefensiveTarget("RED", lockBall, DEFAULT_BOT_CONFIG, field),
            field,
            DEFAULT_BOT_CONFIG.maxDefensiveRadius,
            state
        );
        assert.equal(lockRes.selectedPost, "TOP");
        state = { mode: lockRes.mode, lockedNearPost: lockRes.selectedPost };

        // Now oscillate around centerY - 22 ± 5 (strictly inside TOP lock hysteresis band,
        // never crossing release or opposite switch) -> must stay locked TOP with zero flips.
        let switches = 0;
        let lastPost = state.lockedNearPost;
        for (let tick = 0; tick < 60; tick++) {
            const dy = -22 + (tick % 2 === 0 ? -4 : 4);
            const ballPos = new Vector2(own.lineX + 130, own.center.y + dy);
            const res = computeGoalkeeperTarget(
                "RED",
                ballPos,
                new Vector2(0, 0),
                keeperPos,
                keeperVel,
                computeDefensiveTarget("RED", ballPos, DEFAULT_BOT_CONFIG, field),
                field,
                DEFAULT_BOT_CONFIG.maxDefensiveRadius,
                state
            );
            if (res.selectedPost !== lastPost) {
                switches += 1;
                lastPost = res.selectedPost;
            }
            state = { mode: res.mode, lockedNearPost: res.selectedPost };
        }
        assert.equal(switches, 0, "Expected zero post flips within hysteresis band");

        // Also oscillate across centerY ± 14 from neutral -> must stay central (null), never flipping.
        state = INITIAL_GOALKEEPER_STATE;
        for (let tick = 0; tick < 60; tick++) {
            const dy = tick % 2 === 0 ? -14 : 14;
            const ballPos = new Vector2(own.lineX + 140, own.center.y + dy);
            const res = computeGoalkeeperTarget(
                "RED",
                ballPos,
                new Vector2(0, 0),
                keeperPos,
                keeperVel,
                computeDefensiveTarget("RED", ballPos, DEFAULT_BOT_CONFIG, field),
                field,
                DEFAULT_BOT_CONFIG.maxDefensiveRadius,
                state
            );
            assert.equal(
                res.selectedPost,
                null,
                `Tick ${tick}: small ±14 centerline oscillation must not snap to either post`
            );
            state = { mode: res.mode, lockedNearPost: res.selectedPost };
        }
    });
});

describe("Goalkeeper Positioning — End-to-End Authoritative Physics Simulations", () => {
    it("blocks all four EllipticalField curved-wall glides (upper/lower x RED/BLUE) in live Game + BotManager physics", () => {
        const scenarios: ReadonlyArray<{
            team: Team;
            side: "LEFT" | "RIGHT";
            post: "TOP" | "BOTTOM";
            speed: number;
        }> = [
            { team: "RED", side: "LEFT", post: "TOP", speed: 380 },
            { team: "RED", side: "LEFT", post: "BOTTOM", speed: 380 },
            { team: "BLUE", side: "RIGHT", post: "TOP", speed: 380 },
            { team: "BLUE", side: "RIGHT", post: "BOTTOM", speed: 380 },
            { team: "RED", side: "LEFT", post: "TOP", speed: 480 },
            { team: "BLUE", side: "RIGHT", post: "BOTTOM", speed: 480 },
        ];

        for (const sc of scenarios) {
            // Non-vacuous control: verify the exact same elliptical wall-glide
            // launch genuinely scores against an unguarded goal (and even against
            // a static center-parked keeper at the old default standoff).
            const controlField = new EllipticalField();
            const controlGame = new Game({ field: controlField });
            const dummyId = `static:${sc.team.toLowerCase()}:gk`;
            controlGame.addPlayer(dummyId, sc.team);
            controlGame.resetForKickoff();
            const controlOwn =
                sc.team === "RED"
                    ? controlField.leftGoal
                    : controlField.rightGoal;
            const controlDirX = sc.team === "RED" ? 1 : -1;
            controlGame.players.get(dummyId)!.body.physicsPosition =
                new Vector2(controlOwn.lineX + controlDirX * 24, controlOwn.center.y);
            const controlLaunch = createEllipticalWallGlideLaunch(
                controlField,
                sc.side,
                sc.post,
                0.62,
                sc.speed
            );
            controlGame.ball.physicsPosition = controlLaunch.pos;
            controlGame.ball.velocity = controlLaunch.vel;
            const neutralInputs: PlayerInputs = new Map([
                [dummyId, { ...NEUTRAL_INPUT }],
            ]);
            for (let tick = 0; tick < 180; tick++) {
                controlGame.step(DT, neutralInputs);
            }
            const controlConceded =
                sc.team === "RED"
                    ? controlGame.matchState.scoreRight
                    : controlGame.matchState.scoreLeft;
            assert.equal(
                controlConceded,
                1,
                `${sc.team}/${sc.post} control check: wall glide must score against static center-parked keeper`
            );

            const field = new EllipticalField();
            const game = new Game({ field });
            const botManager = new BotManager({
                reactionDelayTicks: 0,
                movementDecisionIntervalTicks: 2,
            });

            // 2 bots on the defending team: bot:1 is the goalkeeper starting at center goal;
            // bot:2 is far upfield so ONLY the goalkeeper can save the wall glide.
            const keeperId = `bot:${sc.team.toLowerCase()}:gk`;
            const forwardId = `bot:${sc.team.toLowerCase()}:fwd`;
            game.addPlayer(keeperId, sc.team);
            game.addPlayer(forwardId, sc.team);
            game.resetForKickoff();

            const own = sc.team === "RED" ? field.leftGoal : field.rightGoal;
            const attackDirX = sc.team === "RED" ? 1 : -1;

            // Start goalkeeper centered in front of goal (where the old AI used to park).
            game.players.get(keeperId)!.body.physicsPosition = new Vector2(
                own.lineX + attackDirX * 24,
                own.center.y
            );
            // Keep teammate far away in the opponent half so it cannot interfere.
            game.players.get(forwardId)!.body.physicsPosition = new Vector2(
                field.center.x + attackDirX * 320,
                field.center.y
            );

            // Launch ball hugging the elliptical boundary ~0.62 rad (~35 deg) from the post
            // (~310 units along the arc) travelling straight down the wall into the near post.
            const launch = createEllipticalWallGlideLaunch(
                field,
                sc.side,
                sc.post,
                0.62,
                sc.speed
            );
            game.ball.physicsPosition = launch.pos;
            game.ball.velocity = launch.vel;

            const aiIds = new Set([keeperId, forwardId]);
            const inputs: PlayerInputs = new Map();
            let sawNearPostOrIntercept = false;
            let sawMatchedPost = false;
            let minKeeperToBallDist = Infinity;

            for (let tick = 0; tick < 180; tick++) {
                botManager.updateMatchBots(
                    `glide-${sc.side}-${sc.post}`,
                    game,
                    aiIds,
                    inputs,
                    tick,
                    DT
                );
                const gkState = botManager
                    .getMatchBotStates(`glide-${sc.side}-${sc.post}`)
                    .find((s) => s.botId === keeperId);
                if (
                    gkState &&
                    (gkState.goalkeeperMode === "NEAR_POST" ||
                        gkState.goalkeeperMode === "INTERCEPT")
                ) {
                    sawNearPostOrIntercept = true;
                }
                if (gkState && gkState.nearPost === sc.post) {
                    sawMatchedPost = true;
                }

                game.step(DT, inputs);

                const gkPos = game.players.get(keeperId)!.body.physicsPosition;
                const d = gkPos.sub(game.ball.physicsPosition).length();
                if (d < minKeeperToBallDist) {
                    minKeeperToBallDist = d;
                }
            }

            const conceded =
                sc.team === "RED"
                    ? game.matchState.scoreRight
                    : game.matchState.scoreLeft;
            assert.equal(
                conceded,
                0,
                `${sc.team}/${sc.post} elliptical wall glide must be saved (conceded=${conceded}, minDist=${minKeeperToBallDist.toFixed(1)})`
            );
            assert.equal(
                sawNearPostOrIntercept,
                true,
                `${sc.team}/${sc.post} goalkeeper must activate NEAR_POST or INTERCEPT`
            );
            assert.equal(
                sawMatchedPost,
                true,
                `${sc.team}/${sc.post} goalkeeper must select near post ${sc.post}`
            );
            assert.ok(
                minKeeperToBallDist <= Player.PLAYER_RADIUS + Ball.BALL_RADIUS + 8,
                `${sc.team}/${sc.post} goalkeeper must physically intercept/block the ball (minDist=${minKeeperToBallDist.toFixed(1)})`
            );
        }
    });

    it("dives across and blocks a diagonal far-post shot in live Game + BotManager physics", () => {
        const field = new EllipticalField();
        const game = new Game({ field });
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            movementDecisionIntervalTicks: 2,
        });

        game.addPlayer("bot:red:gk", "RED");
        game.addPlayer("bot:red:fwd", "RED");
        game.resetForKickoff();

        const own = field.leftGoal;
        // Keeper starts near the TOP post; shot is fired from upper flank toward BOTTOM (far) post.
        game.players.get("bot:red:gk")!.body.physicsPosition = new Vector2(
            own.lineX + 20,
            own.topY + 24
        );
        game.players.get("bot:red:fwd")!.body.physicsPosition = new Vector2(
            field.center.x + 300,
            field.center.y
        );

        const shotOrigin = new Vector2(own.lineX + 340, own.topY - 35);
        const farPostTarget = new Vector2(own.lineX, own.bottomY - 22);
        const shotVel = farPostTarget
            .sub(shotOrigin)
            .normalize()
            .scale(330);

        // Non-vacuous control: verify this diagonal shot scores against a keeper
        // that stays parked at the near (TOP) post.
        const controlGame = new Game({ field: new EllipticalField() });
        controlGame.addPlayer("static:gk", "RED");
        controlGame.resetForKickoff();
        controlGame.players.get("static:gk")!.body.physicsPosition =
            new Vector2(own.lineX + 20, own.topY + 24);
        controlGame.ball.physicsPosition = new Vector2(shotOrigin.x, shotOrigin.y);
        controlGame.ball.velocity = new Vector2(shotVel.x, shotVel.y);
        const staticInputs: PlayerInputs = new Map([
            ["static:gk", { ...NEUTRAL_INPUT }],
        ]);
        for (let tick = 0; tick < 120; tick++) {
            controlGame.step(DT, staticInputs);
        }
        assert.equal(
            controlGame.matchState.scoreRight,
            1,
            "Control check: far-post shot must score when keeper stays glued to near post"
        );

        game.ball.physicsPosition = shotOrigin;
        game.ball.velocity = shotVel;

        const aiIds = new Set(["bot:red:gk", "bot:red:fwd"]);
        const inputs: PlayerInputs = new Map();
        let enteredIntercept = false;

        for (let tick = 0; tick < 120; tick++) {
            botManager.updateMatchBots("far-post-shot", game, aiIds, inputs, tick, DT);
            const gk = botManager
                .getMatchBotStates("far-post-shot")
                .find((s) => s.botId === "bot:red:gk");
            if (gk?.goalkeeperMode === "INTERCEPT") {
                enteredIntercept = true;
            }
            game.step(DT, inputs);
        }

        assert.equal(enteredIntercept, true, "Goalkeeper must enter INTERCEPT mode");
        assert.equal(
            game.matchState.scoreRight,
            0,
            "Goalkeeper must dive across from near post and save the far-post shot"
        );
    });

    it("exempts active goalkeeper from teammate separation so a nearby clearer cannot push it off the near post", () => {
        const field = new EllipticalField();
        const game = new Game({ field });
        const botManager = new BotManager({
            reactionDelayTicks: 0,
            minTeammateSeparation: 75,
        });

        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        game.resetForKickoff();

        const own = field.leftGoal;
        const sealAnchor = computeNearPostSealAnchor("RED", "TOP", field);

        // Keeper already sealed at top post; teammate stands 30 units directly below it
        // (well inside sepThreshold = 56.25), while a ball approaches along the upper wall.
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            sealAnchor.x,
            sealAnchor.y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            sealAnchor.x + 10,
            sealAnchor.y + 28
        );
        const launch = createEllipticalWallGlideLaunch(field, "LEFT", "TOP", 0.3, 280);
        game.ball.physicsPosition = launch.pos;
        game.ball.velocity = launch.vel;

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const inputs: PlayerInputs = new Map();
        botManager.updateMatchBots("sep-test", game, aiIds, inputs, 0, DT);

        const states = botManager.getMatchBotStates("sep-test");
        const keeper = states.find((s) => s.role === "GOALKEEPER_SWEEPER");
        assert.ok(keeper, "Expected a GOALKEEPER_SWEEPER bot");
        const topPost = new Vector2(own.lineX, own.topY);
        const targetDistToPost = Math.hypot(
            keeper!.target.x - topPost.x,
            keeper!.target.y - topPost.y
        );
        const targetClearGap = targetDistToPost - Player.PLAYER_RADIUS;

        assert.ok(
            targetClearGap < BALL_DIAMETER,
            `Nearby teammate must not push goalkeeper target off near post (clearGap=${targetClearGap.toFixed(2)})`
        );
    });

    it("handles 1v1, 2v2, and 3v3 configurations cleanly on both EllipticalField and RegularField without breaking offence", () => {
        // 1. 1v1 on EllipticalField: sole defending bot wakes up early for curved-wall glide,
        //    saves it, and does NOT camp goal when ball is in opponent half.
        const ellField = new EllipticalField();
        const game1v1 = new Game({ field: ellField });
        const bm1v1 = new BotManager({ reactionDelayTicks: 0 });
        game1v1.addPlayer("bot:red:1", "RED");
        game1v1.addPlayer("bot:blue:1", "BLUE");
        game1v1.resetForKickoff();

        const own = ellField.leftGoal;
        game1v1.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            own.lineX + 28,
            own.center.y
        );
        game1v1.players.get("bot:blue:1")!.body.physicsPosition = new Vector2(
            ellField.center.x + 250,
            ellField.center.y
        );
        const launch = createEllipticalWallGlideLaunch(
            ellField,
            "LEFT",
            "TOP",
            0.55,
            340
        );
        game1v1.ball.physicsPosition = launch.pos;
        game1v1.ball.velocity = launch.vel;

        const ai1v1 = new Set(["bot:red:1", "bot:blue:1"]);
        const inputs1v1: PlayerInputs = new Map();
        let redTookKeeper = false;
        for (let tick = 0; tick < 150; tick++) {
            bm1v1.updateMatchBots("m-1v1", game1v1, ai1v1, inputs1v1, tick, DT);
            const redState = bm1v1
                .getMatchBotStates("m-1v1")
                .find((s) => s.botId === "bot:red:1");
            if (redState?.role === "GOALKEEPER_SWEEPER") {
                redTookKeeper = true;
            }
            game1v1.step(DT, inputs1v1);
        }
        assert.equal(redTookKeeper, true, "1v1 bot must drop into GOALKEEPER_SWEEPER on curved-wall glide");
        assert.equal(game1v1.matchState.scoreRight, 0, "1v1 bot must save curved-wall glide");

        // Now place ball calmly in opponent half -> sole RED bot must return to PRESS_ATTACK.
        game1v1.ball.physicsPosition = new Vector2(ellField.center.x + 150, ellField.center.y);
        game1v1.ball.velocity = new Vector2(0, 0);
        bm1v1.updateMatchBots("m-1v1", game1v1, ai1v1, inputs1v1, 200, DT);
        const redOffence = bm1v1
            .getMatchBotStates("m-1v1")
            .find((s) => s.botId === "bot:red:1");
        assert.equal(
            redOffence?.role,
            "PRESS_ATTACK",
            "1v1 bot must resume offensive PRESS_ATTACK when threat is cleared"
        );

        // 2. 2v2 and 3v3 on both RegularField and EllipticalField: verify clean role allocation,
        //    zero NaNs, active offensive attacking, and zero arena escapes over 240 ticks.
        for (const field of [new RegularField(), new EllipticalField()]) {
            for (const teamSize of [2, 3] as const) {
                const game = new Game({ field });
                const bm = new BotManager({ reactionDelayTicks: 0 });
                const aiIds = new Set<string>();
                for (let i = 1; i <= teamSize; i++) {
                    const rId = `bot:red:${i}`;
                    const bId = `bot:blue:${i}`;
                    game.addPlayer(rId, "RED");
                    game.addPlayer(bId, "BLUE");
                    aiIds.add(rId);
                    aiIds.add(bId);
                }
                game.resetForKickoff();

                const inputs: PlayerInputs = new Map();
                let sawRedAttack = false;
                let sawRedKeeper = false;
                let sawRedSupport = false;

                for (let tick = 0; tick < 240; tick++) {
                    if (game.matchState.state !== GameState.PLAYING) {
                        game.resetForKickoff();
                    }
                    bm.updateMatchBots(
                        `sim-${field.id}-${teamSize}v${teamSize}`,
                        game,
                        aiIds,
                        inputs,
                        tick,
                        DT
                    );
                    const states = bm.getMatchBotStates(
                        `sim-${field.id}-${teamSize}v${teamSize}`
                    );
                    for (const s of states) {
                        assert.ok(
                            Number.isFinite(s.target.x) &&
                                Number.isFinite(s.target.y),
                            `${field.id} ${teamSize}v${teamSize}: finite bot targets`
                        );
                        if (s.team === "RED") {
                            if (s.role === "PRESS_ATTACK") sawRedAttack = true;
                            if (s.role === "GOALKEEPER_SWEEPER") sawRedKeeper = true;
                            if (s.role === "SUPPORT_SPACING") sawRedSupport = true;
                        }
                    }
                    game.step(DT, inputs);
                    assert.equal(
                        field.isPointInsideArena(game.ball.physicsPosition),
                        true
                    );
                }

                assert.equal(sawRedAttack, true, `${field.id} ${teamSize}v${teamSize} must preserve offensive PRESS_ATTACK`);
                assert.equal(sawRedKeeper, true, `${field.id} ${teamSize}v${teamSize} must allocate GOALKEEPER_SWEEPER`);
                if (teamSize === 3) {
                    assert.equal(sawRedSupport, true, `${field.id} 3v3 must allocate SUPPORT_SPACING`);
                }
            }
        }
    });

    it("preserves clean controller switching while goalkeeper positioning is actively sealing a near post", () => {
        const field = new EllipticalField();
        const game = new Game({ field });
        const bm = new BotManager({ reactionDelayTicks: 0 });

        game.addPlayer("human:red:0", "RED");
        game.addPlayer("bot:red:1", "RED");
        game.addPlayer("bot:red:2", "RED");
        game.resetForKickoff();

        const own = field.leftGoal;
        game.players.get("bot:red:1")!.body.physicsPosition = new Vector2(
            own.lineX + 22,
            own.center.y
        );
        game.players.get("bot:red:2")!.body.physicsPosition = new Vector2(
            field.center.x + 120,
            field.center.y
        );
        game.players.get("human:red:0")!.body.physicsPosition = new Vector2(
            own.lineX + 90,
            own.center.y + 10
        );

        const launch = createEllipticalWallGlideLaunch(field, "LEFT", "TOP", 0.45, 300);
        game.ball.physicsPosition = launch.pos;
        game.ball.velocity = launch.vel;

        const aiIds = new Set(["bot:red:1", "bot:red:2"]);
        const humanInput: PlayerInput = {
            up: false,
            down: true,
            left: false,
            right: true,
            kick: false,
        };
        const inputs: PlayerInputs = new Map([["human:red:0", { ...humanInput }]]);

        // Tick 0..4: bot:red:1 actively seals TOP post as GOALKEEPER_SWEEPER.
        for (let tick = 0; tick < 5; tick++) {
            inputs.set("human:red:0", { ...humanInput });
            bm.updateMatchBots("switch-gk", game, aiIds, inputs, tick, DT);
            game.step(DT, inputs);
        }

        const beforeSwitch = bm
            .getMatchBotStates("switch-gk")
            .find((s) => s.botId === "bot:red:1");
        assert.equal(beforeSwitch?.role, "GOALKEEPER_SWEEPER");
        assert.equal(beforeSwitch?.fsmState, "COVER_TRIANGLE");
        assert.equal(beforeSwitch?.goalkeeperMode, "NEAR_POST");
        assert.equal(beforeSwitch?.nearPost, "TOP");

        // Dynamic controller switch (Q/Shift): human takes over bot:red:1; AI assumes human:red:0.
        aiIds.delete("bot:red:1");
        aiIds.add("human:red:0");
        const sentinelHumanInput: PlayerInput = {
            up: true,
            down: false,
            left: true,
            right: false,
            kick: true,
        };
        inputs.set("bot:red:1", { ...sentinelHumanInput });

        bm.updateMatchBots("switch-gk", game, aiIds, inputs, 5, DT);

        // Human-controlled entity's input must NEVER be overwritten by BotManager.
        assert.deepEqual(inputs.get("bot:red:1"), sentinelHumanInput);

        // Newly AI-controlled entity immediately assumes GOALKEEPER_SWEEPER and tracks the threat cleanly.
        const afterStates = bm.getMatchBotStates("switch-gk");
        assert.equal(
            afterStates.some((s) => s.botId === "bot:red:1"),
            false,
            "Human-controlled entity must be pruned from BotManager state"
        );
        const newGk = afterStates.find((s) => s.botId === "human:red:0");
        assert.ok(newGk, "Newly AI-controlled entity must be registered immediately");
        assert.equal(newGk!.role, "GOALKEEPER_SWEEPER");
        assert.equal(newGk!.fsmState, "COVER_TRIANGLE");
        assert.equal(newGk!.goalkeeperMode, "NEAR_POST");
        assert.equal(newGk!.nearPost, "TOP");
        assert.ok(
            Number.isFinite(newGk!.target.x) && Number.isFinite(newGk!.target.y)
        );
    });
});
