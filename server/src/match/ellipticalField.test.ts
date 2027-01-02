import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { GoalDetector } from "../../../shared/game/game/GoalDetector.ts";
import type { PlayerInput } from "../../../shared/protocol.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import {
    SUPPORTED_FIELD_IDS,
    type FieldCornerId,
} from "../../../shared/game/objects/PlayField.ts";
import { EllipticalArc } from "../../../shared/game/physics/boundary/EllipticalArc.ts";
import { LineSegment } from "../../../shared/game/physics/boundary/LineSegment.ts";
import {
    closestPointOnEllipse,
    computeEllipseInwardNormal,
} from "../../../shared/game/physics/geometry/ClosestPointEllipse.ts";
import {
    BotManager,
    canExecuteEndlineUnpinKick,
    computeDefensiveTarget,
    computeRecoverWaypoint,
    computeSupportTarget,
    evaluateShootingAngle,
} from "../bot/BotManager.ts";

function assertClose(
    actual: number,
    expected: number,
    tol = 1e-9,
    label = ""
): void {
    assert.ok(
        Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
        `${label} expected ${expected} ± ${tol}, got ${actual}`
    );
}

describe("Stage 5C — EllipticalField Geometry & Boundary Construction", () => {
    const field = new EllipticalField();

    it("defines exact Galaxy11 dimensions, Y=80..800 vertical extent, chord goal lines, and keeps SUPPORTED_FIELD_IDS unchanged", () => {
        // Scope constraint: EllipticalField is NOT registered in SUPPORTED_FIELD_IDS yet
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular"]);
        assert.equal(field.id, "elliptical");
        assert.equal(field.hasFlatEndlines, false);

        // Exact semi-axes & center
        assert.equal(field.radiusX, 580);
        assert.equal(field.radiusY, 360);
        assert.equal(field.center.x, 700);
        assert.equal(field.center.y, 440);

        // Corrected vertical extent: Y = 80 to Y = 800 (NOT 760)
        assert.equal(field.playableBounds.minY, 80);
        assert.equal(field.playableBounds.maxY, 800);
        assert.equal(field.playableBounds.height, 720);
        assert.equal(field.worldBounds.minY, 80);
        assert.equal(field.worldBounds.maxY, 800);
        assert.equal(field.worldBounds.height, 720);

        // Exact chord goal lines
        const alpha = Math.asin(60 / 360);
        const expectedOffsetX = 580 * Math.cos(alpha);
        assertClose(field.goalOpeningHalfAngle, alpha, 1e-12);
        assertClose(field.goalLineOffsetX, expectedOffsetX, 1e-12);

        assertClose(field.leftGoal.lineX, 700 - expectedOffsetX, 1e-12);
        assertClose(field.rightGoal.lineX, 700 + expectedOffsetX, 1e-12);
        assertClose(field.leftGoal.backX, 700 - expectedOffsetX - 55, 1e-12);
        assertClose(field.rightGoal.backX, 700 + expectedOffsetX + 55, 1e-12);
        assert.equal(field.leftGoal.topY, 380);
        assert.equal(field.leftGoal.bottomY, 500);
        assert.equal(field.leftGoal.width, 120);
        assert.equal(field.leftGoal.depth, 55);
        assert.equal(field.rightGoal.topY, 380);
        assert.equal(field.rightGoal.bottomY, 500);
        assert.equal(field.rightGoal.width, 120);
        assert.equal(field.rightGoal.depth, 55);

        assertClose(field.playableBounds.minX, field.leftGoal.lineX, 1e-12);
        assertClose(field.playableBounds.maxX, field.rightGoal.lineX, 1e-12);
        assertClose(field.worldBounds.minX, field.leftGoal.backX, 1e-12);
        assertClose(field.worldBounds.maxX, field.rightGoal.backX, 1e-12);
    });

    it("constructs an exact 8-shape boundary (2 open EllipticalArcs + 6 goal LineSegments) with zero-gap goalpost junctions and inward normals", () => {
        const shapes = field.boundary.shapes;
        assert.equal(shapes.length, 8);

        const arcs = shapes.filter(
            (s): s is EllipticalArc => s instanceof EllipticalArc
        );
        const segments = shapes.filter(
            (s): s is LineSegment => s instanceof LineSegment
        );
        assert.equal(arcs.length, 2);
        assert.equal(segments.length, 6);

        const [lowerArc, upperArc] = arcs;
        assert.equal(lowerArc.isClosed, false);
        assert.equal(upperArc.isClosed, false);
        assert.equal(lowerArc.normalDirection, "inward");
        assert.equal(upperArc.normalDirection, "inward");

        // Arc endpoints match exact goal line / goalpost coordinates
        assertClose(lowerArc.startPoint.x, field.rightGoal.lineX, 1e-11, "right bottom post x");
        assertClose(lowerArc.startPoint.y, field.rightGoal.bottomY, 1e-11, "right bottom post y");
        assertClose(lowerArc.endPoint.x, field.leftGoal.lineX, 1e-11, "left bottom post x");
        assertClose(lowerArc.endPoint.y, field.leftGoal.bottomY, 1e-11, "left bottom post y");

        assertClose(upperArc.startPoint.x, field.leftGoal.lineX, 1e-11, "left top post x");
        assertClose(upperArc.startPoint.y, field.leftGoal.topY, 1e-11, "left top post y");
        assertClose(upperArc.endPoint.x, field.rightGoal.lineX, 1e-11, "right top post x");
        assertClose(upperArc.endPoint.y, field.rightGoal.topY, 1e-11, "right top post y");

        // Verify zero-gap connectivity between arc endpoints and goal-pocket LineSegments
        const [
            leftTop,
            leftBottom,
            leftBack,
            rightTop,
            rightBottom,
            rightBack,
        ] = segments;

        assert.equal(leftTop.start.x, upperArc.startPoint.x);
        assert.equal(leftTop.start.y, upperArc.startPoint.y);
        assert.equal(leftBottom.end.x, lowerArc.endPoint.x);
        assert.equal(leftBottom.end.y, lowerArc.endPoint.y);
        assert.equal(leftBack.start.x, leftTop.end.x);
        assert.equal(leftBack.start.y, leftTop.end.y);
        assert.equal(leftBack.end.x, leftBottom.start.x);
        assert.equal(leftBack.end.y, leftBottom.start.y);

        assert.equal(rightTop.start.x, upperArc.endPoint.x);
        assert.equal(rightTop.start.y, upperArc.endPoint.y);
        assert.equal(rightBottom.end.x, lowerArc.startPoint.x);
        assert.equal(rightBottom.end.y, lowerArc.startPoint.y);
        assert.equal(rightBack.start.x, rightTop.end.x);
        assert.equal(rightBack.start.y, rightTop.end.y);
        assert.equal(rightBack.end.x, rightBottom.start.x);
        assert.equal(rightBack.end.y, rightBottom.start.y);

        // Verify inward normals of all 6 goal segments point into their respective pockets
        assert.deepEqual(leftTop.inwardNormal, new Vector2(0, 1));
        assert.deepEqual(leftBottom.inwardNormal, new Vector2(0, -1));
        assert.deepEqual(leftBack.inwardNormal, new Vector2(1, 0));
        assert.deepEqual(rightTop.inwardNormal, new Vector2(0, 1));
        assert.deepEqual(rightBottom.inwardNormal, new Vector2(0, -1));
        assert.deepEqual(rightBack.inwardNormal, new Vector2(-1, 0));

        // Verify top/bottom arc extremes contact inward
        const topContact = upperArc.computeContact(new Vector2(700, 80), 10);
        assert.ok(topContact !== null);
        assertClose(topContact.normal.x, 0, 1e-12);
        assertClose(topContact.normal.y, 1, 1e-12);

        const bottomContact = lowerArc.computeContact(new Vector2(700, 800), 10);
        assert.ok(bottomContact !== null);
        assertClose(bottomContact.normal.x, 0, 1e-12);
        assertClose(bottomContact.normal.y, -1, 1e-12);
    });
});

describe("Stage 5C — EllipticalField Goal Detection, Containment & Clamping", () => {
    const field = new EllipticalField();

    it("detects left/right goals via GoalDetector and prevents false goals through curved walls", () => {
        const ball = new Ball();

        // Centerline: no goal
        ball.physicsPosition = field.getBallKickoffPosition();
        assert.equal(GoalDetector.checkGoal(ball, field), null);

        // Partially crossing left goal line: not a goal yet
        ball.physicsPosition = new Vector2(field.leftGoal.lineX - 5, 440);
        assert.equal(GoalDetector.checkGoal(ball, field), null);

        // Fully over left goal line inside mouth -> LEFT
        ball.physicsPosition = new Vector2(
            field.leftGoal.lineX - ball.radius - 0.5,
            440
        );
        assert.equal(GoalDetector.checkGoal(ball, field), "LEFT");

        // Fully over right goal line inside mouth -> RIGHT
        ball.physicsPosition = new Vector2(
            field.rightGoal.lineX + ball.radius + 0.5,
            480
        );
        assert.equal(GoalDetector.checkGoal(ball, field), "RIGHT");

        // False-goal prevention: beyond lineX but outside goal mouth Y -> null
        ball.physicsPosition = new Vector2(
            field.leftGoal.lineX - ball.radius - 5,
            field.leftGoal.topY - 1
        );
        assert.equal(GoalDetector.checkGoal(ball, field), null);

        ball.physicsPosition = new Vector2(
            field.rightGoal.lineX + ball.radius + 5,
            field.rightGoal.bottomY + 1
        );
        assert.equal(GoalDetector.checkGoal(ball, field), null);
    });

    it("evaluates isPointInsideArena and isInsideGoalPocket using true ellipse geometry rather than AABB", () => {
        // Center, top extreme (Y=80), bottom extreme (Y=800)
        assert.equal(field.isPointInsideArena(new Vector2(700, 440)), true);
        assert.equal(field.isPointInsideArena(new Vector2(700, 80)), true);
        assert.equal(field.isPointInsideArena(new Vector2(700, 800)), true);
        assert.equal(field.isPointInsideArena(new Vector2(700, 79)), false);
        assert.equal(field.isPointInsideArena(new Vector2(700, 801)), false);

        // Inside AABB [128..1272]x[80..800] but OUTSIDE the ellipse -> MUST be false!
        assert.equal(field.isPointInsideArena(new Vector2(200, 120)), false);
        assert.equal(field.isPointInsideArena(new Vector2(1200, 120)), false);
        assert.equal(field.isPointInsideArena(new Vector2(200, 760)), false);
        assert.equal(field.isPointInsideArena(new Vector2(1200, 760)), false);

        // Goal pockets inside vs outside
        assert.equal(
            field.isPointInsideArena(new Vector2(field.leftGoal.lineX - 25, 440)),
            true
        );
        assert.equal(
            field.isPointInsideArena(new Vector2(field.rightGoal.lineX + 25, 440)),
            true
        );
        assert.equal(
            field.isPointInsideArena(new Vector2(field.leftGoal.backX - 1, 440)),
            false
        );
        assert.equal(
            field.isPointInsideArena(new Vector2(field.rightGoal.backX + 1, 440)),
            false
        );
        assert.equal(
            field.isPointInsideArena(new Vector2(field.leftGoal.lineX - 10, 360)),
            false
        );
        assert.equal(field.isPointInsideArena(new Vector2(NaN, 440)), false);

        // isInsideGoalPocket
        const r = Ball.BALL_RADIUS;
        assert.equal(
            field.isInsideGoalPocket(field.leftGoal.lineX - 15, 440, r),
            true
        );
        assert.equal(
            field.isInsideGoalPocket(field.rightGoal.lineX + 15, 440, r),
            true
        );
        assert.equal(
            field.isInsideGoalPocket(field.leftGoal.lineX - 15, 370, r),
            false
        );
        assert.equal(field.isInsideGoalPocket(700, 440, r), false);
    });

    it("recovers curved-wall pinches, deep escapes, goal-pocket escapes, and non-finite positions via containBall", () => {
        const restitution = 0.55;

        // 1. Deep escapes from all four quadrants and extremes
        const deepEscapes: [number, number, number, number][] = [
            [2000, 1500, 300, 250],
            [-400, -250, -350, -200],
            [700, -300, 0, -400],
            [700, 1300, 0, 400],
            [180, 140, -200, -200], // inside AABB but outside curved upper-left wall
        ];
        for (const [x, y, vx, vy] of deepEscapes) {
            const ball = new Ball();
            ball.physicsPosition = new Vector2(x, y);
            ball.velocity = new Vector2(vx, vy);
            field.containBall(ball, restitution);

            assert.equal(
                field.isPointInsideArena(ball.physicsPosition),
                true,
                `deep escape (${x},${y}) not contained`
            );
            const wall = closestPointOnEllipse(
                ball.physicsPosition,
                field.center,
                field.radiusX,
                field.radiusY
            );
            assertClose(wall.distance, ball.radius, 1e-6, `clearance (${x},${y})`);

            // Velocity should now point inward (non-negative dot with inward normal)
            const inward = computeEllipseInwardNormal(
                wall.x,
                wall.y,
                field.center.x,
                field.center.y,
                field.radiusX,
                field.radiusY
            )!;
            assert.ok(ball.velocity.dot(inward) >= -1e-6);
        }

        // 2. Goal-pocket back-wall & side-wall containment (keeps ball in pocket)
        const pocketBall = new Ball();
        pocketBall.physicsPosition = new Vector2(field.leftGoal.backX - 15, 376);
        pocketBall.velocity = new Vector2(-200, -100);
        field.containBall(pocketBall, restitution);
        assertClose(pocketBall.physicsPosition.x, field.leftGoal.backX + pocketBall.radius, 1e-9);
        assertClose(pocketBall.physicsPosition.y, field.leftGoal.topY + pocketBall.radius, 1e-9);
        assertClose(pocketBall.velocity.x, 200 * restitution, 1e-9);
        assertClose(pocketBall.velocity.y, 100 * restitution, 1e-9);

        // 3. Non-finite position resets cleanly to center
        const nanBall = new Ball();
        nanBall.physicsPosition = new Vector2(NaN, 440);
        nanBall.velocity = new Vector2(100, 100);
        field.containBall(nanBall, restitution);
        assert.equal(nanBall.physicsPosition.x, 700);
        assert.equal(nanBall.physicsPosition.y, 440);
        assert.equal(nanBall.velocity.x, 0);
        assert.equal(nanBall.velocity.y, 0);
    });

    it("clamps visual and tactical points accurately against the curved boundary and goal pockets", () => {
        const r = Ball.BALL_RADIUS;

        // Visual clamp near curved upper-left diagonal (outside ellipse, inside AABB)
        const vDiag = field.clampVisualPoint(500, 300, 200, 120, r);
        assert.equal(field.isPointInsideArena(new Vector2(vDiag.x, vDiag.y)), true);
        const wallDist = closestPointOnEllipse(
            new Vector2(vDiag.x, vDiag.y),
            field.center,
            field.radiusX,
            field.radiusY
        ).distance;
        assertClose(wallDist, r, 1e-6);

        // Visual clamp inside left goal pocket preserves X depth and clamps Y to goal walls
        const vPocket = field.clampVisualPoint(
            field.leftGoal.lineX - 20,
            400,
            field.leftGoal.lineX - 30,
            370, // extrapolated past top goal wall
            r
        );
        assertClose(vPocket.x, field.leftGoal.lineX - 30, 1e-9);
        assertClose(vPocket.y, field.leftGoal.topY + r, 1e-9);

        // Visual clamp entering right goal pocket from goal-mouth Y band
        const vEnter = field.clampVisualPoint(
            field.rightGoal.lineX - 15,
            440,
            field.rightGoal.lineX + 20,
            440,
            r
        );
        assertClose(vEnter.x, field.rightGoal.lineX + 20, 1e-9);
        assertClose(vEnter.y, 440, 1e-9);

        // Playable-position clamping near curved ends, top/bottom extremes, and goal mouths
        const margin = 25;
        const probes = [
            new Vector2(100, 440), // past left goal line
            new Vector2(1300, 440), // past right goal line
            new Vector2(700, 60), // past top extreme
            new Vector2(700, 820), // past bottom extreme
            new Vector2(180, 140), // outside upper-left curve
            new Vector2(1220, 740), // outside lower-right curve
        ];
        for (const p of probes) {
            const clamped = field.clampPlayablePoint(p, margin);
            assert.equal(field.isPointInsideArena(clamped), true);
            assert.ok(clamped.x >= field.leftGoal.lineX + margin - 1e-6);
            assert.ok(clamped.x <= field.rightGoal.lineX - margin + 1e-6);
            const dWall = closestPointOnEllipse(
                clamped,
                field.center,
                field.radiusX,
                field.radiusY
            ).distance;
            assert.ok(
                dWall >= margin - 1e-6,
                `playable clamp (${p.x},${p.y}) left only ${dWall} clearance`
            );
        }
    });

    it("provides valid, symmetric kickoff/late-join spawns inside the ellipse and returns null for all corner queries", () => {
        const kickoffBall = field.getBallKickoffPosition();
        assert.equal(kickoffBall.x, 700);
        assert.equal(kickoffBall.y, 440);

        for (const count of [1, 2, 3, 5]) {
            const red = field.getKickoffSpawnPositions("RED", count);
            const blue = field.getKickoffSpawnPositions("BLUE", count);
            assert.equal(red.length, count);
            assert.equal(blue.length, count);

            for (let i = 0; i < count; i++) {
                assert.equal(field.isPointInsideArena(red[i]), true);
                assert.equal(field.isPointInsideArena(blue[i]), true);
                // Symmetric across field.center.x
                assertClose(
                    red[i].x - field.center.x,
                    -(blue[i].x - field.center.x),
                    1e-9
                );
                assertClose(red[i].y, blue[i].y, 1e-9);
                const dRed = closestPointOnEllipse(
                    red[i],
                    field.center,
                    field.radiusX,
                    field.radiusY
                ).distance;
                assert.ok(dRed >= Player.PLAYER_RADIUS + 19);
            }
        }

        for (let idx = 0; idx < 6; idx++) {
            const rLate = field.getLateJoinSpawnPosition("RED", idx);
            const bLate = field.getLateJoinSpawnPosition("BLUE", idx);
            assert.equal(field.isPointInsideArena(rLate), true);
            assert.equal(field.isPointInsideArena(bLate), true);
        }

        // Null corner behavior
        assert.equal(field.detectCorner(new Vector2(130, 85), 90), null);
        assert.equal(field.detectCorner(new Vector2(1270, 795), 90), null);
        assert.equal(field.detectCorner(new Vector2(700, 440), 90), null);
        const corners: FieldCornerId[] = [
            "TOP_LEFT",
            "TOP_RIGHT",
            "BOTTOM_LEFT",
            "BOTTOM_RIGHT",
        ];
        for (const c of corners) {
            assert.equal(field.getCornerPoint(c), null);
        }
    });
});

describe("Stage 5C — EllipticalField Game & BotManager Integration", () => {
    const field = new EllipticalField();

    it("routes BotManager recovery detours inward away from curved walls and keeps support/defensive targets inside the ellipse", () => {
        // Ball near upper-left curved wall (280, 210); bot approaching slightly behind it.
        // The outward perpendicular candidate swings outside the ellipse while the inward
        // candidate swings toward center pitch — curved-wall scoring must pick inward!
        const ballPos = new Vector2(280, 210);
        const botPos = new Vector2(268, 200);
        const desiredForward = new Vector2(1, -0.8).normalize();

        const recover = computeRecoverWaypoint(
            botPos,
            ballPos,
            desiredForward,
            field
        );
        assert.equal(field.isPointInsideArena(recover), true);
        // Inward detour moves toward center (larger x + larger y than the ball)
        assert.ok(
            recover.y > ballPos.y,
            `expected curved-wall recovery to arc inward (y > ${ballPos.y}), got (${recover.x.toFixed(1)}, ${recover.y.toFixed(1)})`
        );

        // Support and defensive targets across extreme flank ball positions stay strictly inside ellipse
        const flankBalls = [
            new Vector2(220, 240),
            new Vector2(1180, 640),
            new Vector2(700, 100),
            new Vector2(700, 780),
            new Vector2(field.leftGoal.lineX + 15, 440),
            new Vector2(field.rightGoal.lineX - 15, 440),
        ];
        for (const b of flankBalls) {
            const sup = computeSupportTarget("RED", b, 0, [], undefined, undefined, field);
            const def = computeDefensiveTarget("RED", b, undefined, field);
            assert.equal(field.isPointInsideArena(sup), true);
            assert.equal(field.isPointInsideArena(def), true);
        }

        // Endline unpin kick stays disabled on curved fields (`hasFlatEndlines === false`)
        const shotEval = evaluateShootingAngle(
            "RED",
            new Vector2(field.leftGoal.lineX + 20, 320),
            new Vector2(field.leftGoal.lineX + 8, 300),
            undefined,
            field
        );
        assert.equal(
            canExecuteEndlineUnpinKick(
                "RED",
                new Vector2(field.leftGoal.lineX + 20, 320),
                new Vector2(field.leftGoal.lineX + 8, 300),
                shotEval,
                field
            ),
            false
        );
    });

    it("runs a full Game + BotManager 2v2 simulation on EllipticalField with valid goals, curved wall bounces, and zero escapes", () => {
        // 1. Direct shot into right goal scores cleanly in Game
        const goalGame = new Game({ field });
        goalGame.addPlayer("p1", "RED");
        goalGame.addPlayer("p2", "BLUE");
        goalGame.resetForKickoff();
        goalGame.ball.physicsPosition = new Vector2(field.rightGoal.lineX - 25, 440);
        goalGame.ball.velocity = new Vector2(500, 0);
        const emptyInputs = new Map<string, PlayerInput>();
        for (let i = 0; i < 15 && goalGame.matchState.state === GameState.PLAYING; i++) {
            goalGame.step(1 / 60, emptyInputs);
        }
        assert.equal(goalGame.matchState.scoreLeft, 1);
        assert.equal(goalGame.matchState.state, GameState.GOAL_SCORED);

        // 2. High-speed shot into upper-right curved flank bounces back into pitch without scoring
        const bounceGame = new Game({ field });
        bounceGame.addPlayer("p1", "RED");
        bounceGame.addPlayer("p2", "BLUE");
        bounceGame.resetForKickoff();
        bounceGame.ball.physicsPosition = new Vector2(1050, 260);
        bounceGame.ball.velocity = new Vector2(450, -380);
        for (let i = 0; i < 30; i++) {
            bounceGame.step(1 / 60, emptyInputs);
            assert.equal(bounceGame.matchState.scoreLeft, 0);
            assert.equal(bounceGame.matchState.scoreRight, 0);
            assert.equal(
                field.isPointInsideArena(bounceGame.ball.physicsPosition),
                true
            );
        }

        // 3. 10-second 2v2 BotManager endurance simulation (600 ticks @ 60 Hz)
        const botGame = new Game({ field });
        const botManager = new BotManager();
        const botIds = ["red-1", "red-2", "blue-1", "blue-2"];
        botGame.addPlayer("red-1", "RED");
        botGame.addPlayer("red-2", "RED");
        botGame.addPlayer("blue-1", "BLUE");
        botGame.addPlayer("blue-2", "BLUE");
        botGame.resetForKickoff();

        const aiSet = new Set(botIds);
        for (let tick = 0; tick < 600; tick++) {
            const inputs = new Map<string, PlayerInput>();
            botManager.updateMatchBots("elliptical-sim", botGame, aiSet, inputs, tick, 1 / 60);
            botGame.step(1 / 60, inputs);

            assert.ok(
                Number.isFinite(botGame.ball.physicsPosition.x) &&
                    Number.isFinite(botGame.ball.physicsPosition.y),
                `NaN ball position at tick ${tick}`
            );
            assert.equal(
                field.isPointInsideArena(botGame.ball.physicsPosition),
                true,
                `Ball escaped arena at tick ${tick}: (${botGame.ball.physicsPosition.x}, ${botGame.ball.physicsPosition.y})`
            );
            for (const pData of botGame.players.values()) {
                assert.ok(
                    Number.isFinite(pData.body.physicsPosition.x) &&
                        Number.isFinite(pData.body.physicsPosition.y),
                    `NaN player position at tick ${tick}`
                );
            }
        }
        botManager.cleanupMatch("elliptical-sim");
    });
});
