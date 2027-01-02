import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LocalBallShadow } from "../../../client/src/network/LocalBallShadow.ts";
import { LocalPlayerPredictor } from "../../../client/src/network/LocalPlayerPredictor.ts";
import { SnapshotInterpolator } from "../../../client/src/network/SnapshotInterpolator.ts";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs, Team } from "../../../shared/game/game/PlayerData.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { GoalDetector } from "../../../shared/game/game/GoalDetector.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import {
    createField,
    DEFAULT_FIELD_ID,
    DEFAULT_PLAY_FIELD,
    isValidFieldId,
    normalizeFieldId,
} from "../../../shared/game/objects/createField.ts";
import { Field, RegularField } from "../../../shared/game/objects/Field.ts";
import type {
    FieldCornerId,
    FieldId,
    GoalGeometry,
    GoalSide,
    PlayField,
    RectBounds,
} from "../../../shared/game/objects/PlayField.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { Boundary } from "../../../shared/game/physics/boundary/Boundary.ts";
import { LineSegment } from "../../../shared/game/physics/boundary/LineSegment.ts";
import {
    BotManager,
    canExecuteEndlineUnpinKick,
    computeAttackTarget,
    computeClearancePlan,
    computeDefensiveTarget,
    computeSupportTarget,
    detectPitchCorner,
    evaluateShootingAngle,
    getTeamGoalGeometry,
} from "../bot/BotManager.ts";

/**
 * Test-only PlayField with shifted, smaller dimensions, no discrete corners,
 * and `hasFlatEndlines = false`. Proves simulation, GoalDetector, BotManager,
 * and client prediction/interpolation genuinely consume the injected PlayField
 * rather than static `Field.*` constants.
 */
class TestCustomField implements PlayField {
    readonly id: FieldId = "regular";
    readonly playableBounds: RectBounds;
    readonly worldBounds: RectBounds;
    readonly center: Vector2;
    readonly boundary: Boundary;
    readonly leftGoal: GoalGeometry;
    readonly rightGoal: GoalGeometry;
    readonly hasFlatEndlines: boolean;
    containBallCalls = 0;

    constructor(options?: {
        minX?: number;
        minY?: number;
        width?: number;
        height?: number;
        goalWidth?: number;
        goalDepth?: number;
        hasFlatEndlines?: boolean;
    }) {
        const minX = options?.minX ?? 2000;
        const minY = options?.minY ?? 1000;
        const width = options?.width ?? 600;
        const height = options?.height ?? 400;
        const goalWidth = options?.goalWidth ?? 100;
        const goalDepth = options?.goalDepth ?? 40;
        const maxX = minX + width;
        const maxY = minY + height;
        const centerX = minX + width / 2;
        const centerY = minY + height / 2;
        const goalTop = centerY - goalWidth / 2;
        const goalBottom = centerY + goalWidth / 2;

        this.hasFlatEndlines = options?.hasFlatEndlines ?? false;
        this.center = new Vector2(centerX, centerY);
        this.playableBounds = { minX, maxX, minY, maxY, width, height };
        this.worldBounds = {
            minX: minX - goalDepth,
            maxX: maxX + goalDepth,
            minY,
            maxY,
            width: width + 2 * goalDepth,
            height,
        };
        this.leftGoal = {
            side: "LEFT",
            lineX: minX,
            backX: minX - goalDepth,
            topY: goalTop,
            bottomY: goalBottom,
            center: new Vector2(minX, centerY),
            width: goalWidth,
            depth: goalDepth,
        };
        this.rightGoal = {
            side: "RIGHT",
            lineX: maxX,
            backX: maxX + goalDepth,
            topY: goalTop,
            bottomY: goalBottom,
            center: new Vector2(maxX, centerY),
            width: goalWidth,
            depth: goalDepth,
        };

        const b = new Boundary();
        // Top and bottom walls
        b.addShape(new LineSegment(new Vector2(minX, minY), new Vector2(maxX, minY)));
        b.addShape(new LineSegment(new Vector2(minX, maxY), new Vector2(maxX, maxY)));
        // Left walls + goal pocket
        b.addShape(new LineSegment(new Vector2(minX, minY), new Vector2(minX, goalTop)));
        b.addShape(new LineSegment(new Vector2(minX, goalBottom), new Vector2(minX, maxY)));
        b.addShape(new LineSegment(new Vector2(minX, goalTop), new Vector2(minX - goalDepth, goalTop)));
        b.addShape(new LineSegment(new Vector2(minX - goalDepth, goalBottom), new Vector2(minX, goalBottom)));
        b.addShape(new LineSegment(new Vector2(minX - goalDepth, goalTop), new Vector2(minX - goalDepth, goalBottom)));
        // Right walls + goal pocket
        b.addShape(new LineSegment(new Vector2(maxX, minY), new Vector2(maxX, goalTop)));
        b.addShape(new LineSegment(new Vector2(maxX, goalBottom), new Vector2(maxX, maxY)));
        b.addShape(new LineSegment(new Vector2(maxX, goalTop), new Vector2(maxX + goalDepth, goalTop)));
        b.addShape(new LineSegment(new Vector2(maxX, goalBottom), new Vector2(maxX + goalDepth, goalBottom)));
        b.addShape(new LineSegment(new Vector2(maxX + goalDepth, goalTop), new Vector2(maxX + goalDepth, goalBottom)));
        this.boundary = b;
    }

    checkGoal(ball: Ball): GoalSide | null {
        const { x, y } = ball.physicsPosition;
        const r = ball.radius;
        if (x + r < this.leftGoal.lineX && y >= this.leftGoal.topY && y <= this.leftGoal.bottomY) {
            return "LEFT";
        }
        if (x - r > this.rightGoal.lineX && y >= this.rightGoal.topY && y <= this.rightGoal.bottomY) {
            return "RIGHT";
        }
        return null;
    }

    isPointInsideArena(pos: Vector2): boolean {
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return false;
        const { minX, maxX, minY, maxY } = this.playableBounds;
        if (pos.x >= minX && pos.x <= maxX && pos.y >= minY && pos.y <= maxY) {
            return true;
        }
        const inGoalY = pos.y >= this.leftGoal.topY && pos.y <= this.leftGoal.bottomY;
        return (
            inGoalY &&
            ((pos.x >= this.leftGoal.backX && pos.x <= minX) ||
                (pos.x >= maxX && pos.x <= this.rightGoal.backX))
        );
    }

    isInsideGoalPocket(x: number, y: number, radius: number): boolean {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius)) {
            return false;
        }
        const r = Math.max(0, radius);
        const inLeft =
            x >= this.leftGoal.backX &&
            x < this.playableBounds.minX + r &&
            y >= this.leftGoal.topY + r &&
            y <= this.leftGoal.bottomY - r;
        const inRight =
            x > this.playableBounds.maxX - r &&
            x <= this.rightGoal.backX &&
            y >= this.rightGoal.topY + r &&
            y <= this.rightGoal.bottomY - r;
        return inLeft || inRight;
    }

    containBall(ball: Ball, restitution: number): void {
        this.containBallCalls += 1;
        const r = ball.radius;
        const cx = Math.max(
            this.playableBounds.minX + r,
            Math.min(this.playableBounds.maxX - r, ball.physicsPosition.x)
        );
        const cy = Math.max(
            this.playableBounds.minY + r,
            Math.min(this.playableBounds.maxY - r, ball.physicsPosition.y)
        );
        ball.physicsPosition = new Vector2(cx, cy);
        ball.velocity = new Vector2(
            ball.velocity.x * -restitution,
            ball.velocity.y * -restitution
        );
        ball.clampSpeed();
    }

    clampVisualPoint(
        originX: number,
        originY: number,
        targetX: number,
        targetY: number,
        radius: number
    ): { x: number; y: number } {
        const pitchLeft = this.playableBounds.minX + radius;
        const pitchRight = this.playableBounds.maxX - radius;
        const pitchTop = this.playableBounds.minY + radius;
        const pitchBottom = this.playableBounds.maxY - radius;
        const goalLeftBack = this.leftGoal.backX + radius;
        const goalRightBack = this.rightGoal.backX - radius;
        const goalTop = this.leftGoal.topY + radius;
        const goalBottom = this.leftGoal.bottomY - radius;

        const clampNum = (v: number, lo: number, hi: number) =>
            v < lo ? lo : v > hi ? hi : v;

        if (originX < pitchLeft || originX > pitchRight) {
            const x = clampNum(targetX, goalLeftBack, goalRightBack);
            const y =
                x < pitchLeft || x > pitchRight
                    ? clampNum(targetY, goalTop, goalBottom)
                    : clampNum(targetY, pitchTop, pitchBottom);
            return { x, y };
        }
        if (
            (targetX < pitchLeft || targetX > pitchRight) &&
            originY >= goalTop &&
            originY <= goalBottom
        ) {
            return {
                x: clampNum(targetX, goalLeftBack, goalRightBack),
                y: clampNum(targetY, goalTop, goalBottom),
            };
        }
        return {
            x: clampNum(targetX, pitchLeft, pitchRight),
            y: clampNum(targetY, pitchTop, pitchBottom),
        };
    }

    clampPlayablePoint(pos: Vector2, margin: number, _cornerMargin?: number): Vector2 {
        const m = Math.max(0, margin);
        return new Vector2(
            Math.max(this.playableBounds.minX + m, Math.min(this.playableBounds.maxX - m, pos.x)),
            Math.max(this.playableBounds.minY + m, Math.min(this.playableBounds.maxY - m, pos.y))
        );
    }

    getBallKickoffPosition(): Vector2 {
        return new Vector2(this.center.x, this.center.y);
    }

    getKickoffSpawnPositions(team: Team, count: number): Vector2[] {
        const x = team === "RED" ? this.playableBounds.minX + 80 : this.playableBounds.maxX - 80;
        const result: Vector2[] = [];
        for (let i = 0; i < count; i++) {
            const dy = count <= 1 ? 0 : -60 + (120 * i) / (count - 1);
            result.push(new Vector2(x, this.center.y + dy));
        }
        return result;
    }

    getLateJoinSpawnPosition(team: Team, existingTeamCount: number): Vector2 {
        const x = team === "RED" ? this.playableBounds.minX + 80 : this.playableBounds.maxX - 80;
        return new Vector2(x, this.center.y + existingTeamCount * 30);
    }

    detectCorner(_pos: Vector2, _margin: number): FieldCornerId | null {
        return null;
    }

    getCornerPoint(_corner: FieldCornerId): Vector2 | null {
        return null;
    }
}

describe("Stage 2 — PlayField Abstraction & RegularField", () => {
    it("RegularField implements PlayField with exact legacy geometry and preserves Field alias", () => {
        assert.equal(Field, RegularField);
        const field = new RegularField();

        assert.equal(field.id, "regular");
        assert.equal(field.hasFlatEndlines, true);
        assert.equal(field.center.x, Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2);
        assert.equal(field.center.y, Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2);

        assert.deepEqual(field.playableBounds, {
            minX: 120,
            maxX: 1170,
            minY: 80,
            maxY: 760,
            width: 1050,
            height: 680,
        });
        assert.deepEqual(field.worldBounds, {
            minX: 70,
            maxX: 1220,
            minY: 80,
            maxY: 760,
            width: 1150,
            height: 680,
        });

        assert.equal(field.leftGoal.lineX, 120);
        assert.equal(field.leftGoal.backX, 70);
        assert.equal(field.leftGoal.topY, 360);
        assert.equal(field.leftGoal.bottomY, 480);
        assert.equal(field.leftGoal.width, 120);
        assert.equal(field.leftGoal.depth, 50);

        assert.equal(field.rightGoal.lineX, 1170);
        assert.equal(field.rightGoal.backX, 1220);
        assert.equal(field.rightGoal.topY, 360);
        assert.equal(field.rightGoal.bottomY, 480);

        // 12 straight wall/goal segments + 4 rounded corners * 8 segments = 44 shapes
        assert.equal(field.boundary.shapes.length, 44);

        // Scalar clampToRoundedCorner matches exact circle projection in corners
        const clampedCorner = Field.clampToRoundedCorner(120, 80, 15);
        const cx = 120 + Field.CORNER_RADIUS;
        const cy = 80 + Field.CORNER_RADIUS;
        const dist = Math.hypot(clampedCorner.x - cx, clampedCorner.y - cy);
        assert.ok(Math.abs(dist - (Field.CORNER_RADIUS - 15)) < 1e-9);
    });

    it("createField factory handles defaults, valid IDs, and invalid IDs safely", () => {
        assert.equal(DEFAULT_FIELD_ID, "regular");
        assert.equal(isValidFieldId("regular"), true);
        assert.equal(isValidFieldId("elliptical"), true);
        assert.equal(isValidFieldId("hexagonal"), false);
        assert.equal(isValidFieldId(""), false);
        assert.equal(isValidFieldId(null), false);
        assert.equal(isValidFieldId(undefined), false);
        assert.equal(isValidFieldId(42), false);

        assert.equal(normalizeFieldId("regular"), "regular");
        assert.equal(normalizeFieldId("elliptical"), "elliptical");
        assert.equal(normalizeFieldId("hexagonal"), "regular");
        assert.equal(normalizeFieldId(undefined), "regular");
        assert.equal(normalizeFieldId(null), "regular");
        assert.equal(normalizeFieldId({}), "regular");

        const defaultField = createField();
        const regularField = createField("regular");
        const ellipticalField = createField("elliptical");
        const fallbackField = createField("unknown-arena");

        assert.ok(defaultField instanceof RegularField);
        assert.ok(regularField instanceof RegularField);
        assert.equal(ellipticalField.id, "elliptical");
        assert.ok(fallbackField instanceof RegularField);
        assert.notEqual(defaultField, regularField);
        assert.notEqual(defaultField, DEFAULT_PLAY_FIELD);
    });

    it("DEFAULT_PLAY_FIELD is deeply immutable including nested vectors, bounds, goals, and boundary shapes", () => {
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.center), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.playableBounds), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.worldBounds), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.leftGoal), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.leftGoal.center), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.rightGoal), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.rightGoal.center), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.boundary), true);
        assert.equal(Object.isFrozen(DEFAULT_PLAY_FIELD.boundary.shapes), true);

        const firstSeg = DEFAULT_PLAY_FIELD.boundary.shapes[0] as LineSegment;
        assert.equal(Object.isFrozen(firstSeg), true);
        assert.equal(Object.isFrozen(firstSeg.start), true);
        assert.equal(Object.isFrozen(firstSeg.end), true);

        assert.throws(() => {
            DEFAULT_PLAY_FIELD.center.x = 0;
        }, TypeError);
        assert.throws(() => {
            DEFAULT_PLAY_FIELD.leftGoal.center.y = 0;
        }, TypeError);
        assert.throws(() => {
            (DEFAULT_PLAY_FIELD.playableBounds as { minX: number }).minX = 0;
        }, TypeError);
        assert.throws(() => {
            DEFAULT_PLAY_FIELD.boundary.addShape(
                new LineSegment(new Vector2(0, 0), new Vector2(1, 1))
            );
        }, TypeError);
        assert.throws(() => {
            DEFAULT_PLAY_FIELD.boundary.shapes.push(
                new LineSegment(new Vector2(0, 0), new Vector2(1, 1))
            );
        }, TypeError);
        assert.throws(() => {
            firstSeg.start.x = 9999;
        }, TypeError);

        // Read-only methods still work cleanly on the frozen default instance
        const kickoff = DEFAULT_PLAY_FIELD.getBallKickoffPosition();
        assert.equal(kickoff.x, DEFAULT_PLAY_FIELD.center.x);
        assert.equal(kickoff.y, DEFAULT_PLAY_FIELD.center.y);
        assert.notEqual(kickoff, DEFAULT_PLAY_FIELD.center);
    });

    it("RegularField.isInsideGoalPocket validates both X depth and radius-adjusted vertical goal-mouth bounds", () => {
        const field = new RegularField();
        const r = Ball.BALL_RADIUS; // 10
        const goalTop = field.leftGoal.topY + r; // 370
        const goalBottom = field.leftGoal.bottomY - r; // 470
        const pitchLeft = field.playableBounds.minX + r; // 130
        const pitchRight = field.playableBounds.maxX - r; // 1160

        // Inside left and right goal pockets
        assert.equal(field.isInsideGoalPocket(95, 420, r), true);
        assert.equal(field.isInsideGoalPocket(pitchLeft - 1, 420, r), true);
        assert.equal(field.isInsideGoalPocket(field.leftGoal.backX + r, 420, r), true);
        assert.equal(field.isInsideGoalPocket(1195, 420, r), true);
        assert.equal(field.isInsideGoalPocket(pitchRight + 1, 420, r), true);
        assert.equal(field.isInsideGoalPocket(field.rightGoal.backX - r, 420, r), true);

        // Beyond goal lines horizontally, but outside vertical goal-mouth range
        assert.equal(field.isInsideGoalPocket(100, 200, r), false);
        assert.equal(field.isInsideGoalPocket(100, 650, r), false);
        assert.equal(field.isInsideGoalPocket(1190, 150, r), false);
        assert.equal(field.isInsideGoalPocket(1190, 700, r), false);

        // Exact goal-mouth vertical boundaries and just outside them
        assert.equal(field.isInsideGoalPocket(100, goalTop, r), true);
        assert.equal(field.isInsideGoalPocket(100, goalBottom, r), true);
        assert.equal(field.isInsideGoalPocket(100, goalTop - 0.5, r), false);
        assert.equal(field.isInsideGoalPocket(100, goalBottom + 0.5, r), false);
        assert.equal(field.isInsideGoalPocket(1190, goalTop, r), true);
        assert.equal(field.isInsideGoalPocket(1190, goalBottom, r), true);
        assert.equal(field.isInsideGoalPocket(1190, goalTop - 0.5, r), false);
        assert.equal(field.isInsideGoalPocket(1190, goalBottom + 0.5, r), false);

        // On playable pitch (at or inside pitch X boundary) or behind back net
        assert.equal(field.isInsideGoalPocket(pitchLeft, 420, r), false);
        assert.equal(field.isInsideGoalPocket(pitchRight, 420, r), false);
        assert.equal(field.isInsideGoalPocket(645, 420, r), false);
        assert.equal(field.isInsideGoalPocket(field.leftGoal.backX - 1, 420, r), false);
        assert.equal(field.isInsideGoalPocket(field.rightGoal.backX + 1, 420, r), false);

        // Non-finite inputs
        assert.equal(field.isInsideGoalPocket(NaN, 420, r), false);
        assert.equal(field.isInsideGoalPocket(100, Infinity, r), false);
    });

    it("RegularField.clampPlayablePoint and BotManager preserve exact straight-wall (+2) and rounded-corner (PLAYER_RADIUS) clearances", () => {
        const field = new RegularField();
        const straightMargin = Player.PLAYER_RADIUS + 2; // 17
        const cornerMargin = Player.PLAYER_RADIUS; // 15

        // Straight wall uses PLAYER_RADIUS + 2 clearance
        const clampedTop = field.clampPlayablePoint(
            new Vector2(645, 0),
            straightMargin,
            cornerMargin
        );
        assert.equal(clampedTop.y, Field.WORLD_MARGIN_Y + Player.PLAYER_RADIUS + 2);

        // Rounded corner uses PLAYER_RADIUS clearance (reach = CORNER_RADIUS - 15 = 35)
        const clampedCorner = field.clampPlayablePoint(
            new Vector2(Field.WORLD_MARGIN_X, Field.WORLD_MARGIN_Y),
            straightMargin,
            cornerMargin
        );
        const cornerCx = Field.WORLD_MARGIN_X + Field.CORNER_RADIUS;
        const cornerCy = Field.WORLD_MARGIN_Y + Field.CORNER_RADIUS;
        const cornerDist = Math.hypot(
            clampedCorner.x - cornerCx,
            clampedCorner.y - cornerCy
        );
        assert.ok(
            Math.abs(cornerDist - (Field.CORNER_RADIUS - Player.PLAYER_RADIUS)) < 1e-9,
            `Expected exact rounded-corner reach=${Field.CORNER_RADIUS - Player.PLAYER_RADIUS}, got ${cornerDist}`
        );

        // Verify BotManager helper produces identical corner reach when targeting deep into top-left corner
        const cornerBall = new Vector2(Field.WORLD_MARGIN_X + 12, Field.WORLD_MARGIN_Y + 12);
        const attackTarget = computeAttackTarget("RED", cornerBall, 20, field);
        const atkDist = Math.hypot(
            attackTarget.x - cornerCx,
            attackTarget.y - cornerCy
        );
        assert.ok(
            Math.abs(atkDist - (Field.CORNER_RADIUS - Player.PLAYER_RADIUS)) < 1e-9,
            `Expected BotManager attackTarget corner reach=${Field.CORNER_RADIUS - Player.PLAYER_RADIUS}, got ${atkDist}`
        );
    });

    it("RegularField.clampVisualPoint enforces pitch walls, rounded corners, and goal pockets", () => {
        const field = new RegularField();
        const r = Ball.BALL_RADIUS;

        // Pitch interior wall clamp
        const clampedTop = field.clampVisualPoint(500, 100, 500, 40, r);
        assert.equal(clampedTop.x, 500);
        assert.equal(clampedTop.y, 80 + r);

        // Rounded corner clamp
        const clampedCorner = field.clampVisualPoint(200, 200, 120, 80, r);
        const cx = 120 + Field.CORNER_RADIUS;
        const cy = 80 + Field.CORNER_RADIUS;
        assert.ok(
            Math.hypot(clampedCorner.x - cx, clampedCorner.y - cy) <=
                Field.CORNER_RADIUS - r + 1e-9
        );

        // Entering left goal through goal mouth
        const enteringLeft = field.clampVisualPoint(150, 420, 40, 420, r);
        assert.equal(enteringLeft.x, 70 + r);
        assert.equal(enteringLeft.y, 420);

        // Staying inside left goal pocket when Y overshoots goal top bar
        const inLeftPocket = field.clampVisualPoint(95, 380, 90, 340, r);
        assert.equal(inLeftPocket.x, 90);
        assert.equal(inLeftPocket.y, 360 + r);

        // Exiting right goal pocket back onto pitch allows full pitch Y range
        const exitingRight = field.clampVisualPoint(1190, 420, 1140, 300, r);
        assert.equal(exitingRight.x, 1140);
        assert.equal(exitingRight.y, 300);
    });

    it("Game and GoalDetector consume an injected PlayField for spawns, resets, goals, and containment", () => {
        const customField = new TestCustomField();
        const game = new Game({ field: customField });

        assert.equal(game.field, customField);
        assert.equal(game.ball.physicsPosition.x, customField.center.x);
        assert.equal(game.ball.physicsPosition.y, customField.center.y);

        game.addPlayer("r1", "RED");
        game.addPlayer("r2", "RED");
        game.addPlayer("b1", "BLUE");
        game.resetForKickoff();

        const r1 = game.players.get("r1")!.body.physicsPosition;
        const r2 = game.players.get("r2")!.body.physicsPosition;
        const b1 = game.players.get("b1")!.body.physicsPosition;

        assert.equal(r1.x, customField.playableBounds.minX + 80);
        assert.equal(r1.y, customField.center.y - 60);
        assert.equal(r2.x, customField.playableBounds.minX + 80);
        assert.equal(r2.y, customField.center.y + 60);
        assert.equal(b1.x, customField.playableBounds.maxX - 80);
        assert.equal(b1.y, customField.center.y);

        // RegularField left goal coordinates must NOT score on customField
        const ball = new Ball();
        ball.physicsPosition = new Vector2(100, 420);
        assert.equal(GoalDetector.checkGoal(ball), "LEFT");
        assert.equal(GoalDetector.checkGoal(ball, customField), null);

        // CustomField right goal scores on customField
        ball.physicsPosition = new Vector2(
            customField.rightGoal.lineX + Ball.BALL_RADIUS + 2,
            customField.center.y
        );
        assert.equal(GoalDetector.checkGoal(ball, customField), "RIGHT");

        // Player-wall pinch pushing ball across customField outer boundary invokes customField.containBall()
        const pinchGame = new Game({ field: customField });
        pinchGame.addPlayer("p_pinch", "RED");
        pinchGame.ball.physicsPosition = new Vector2(
            customField.center.x,
            customField.playableBounds.minY + 1
        );
        pinchGame.ball.velocity = new Vector2(0, 0);
        const pincher = pinchGame.players.get("p_pinch")!.body;
        pincher.physicsPosition = new Vector2(
            customField.center.x,
            customField.playableBounds.minY + 11
        );
        pincher.velocity = new Vector2(0, 0);

        const callsBefore = customField.containBallCalls;
        pinchGame.step(1 / 60, new Map());
        assert.ok(
            customField.containBallCalls > callsBefore,
            `Expected Game player-wall pinch recovery to call customField.containBall(), calls=${customField.containBallCalls}`
        );
        assert.ok(
            customField.isPointInsideArena(pinchGame.ball.physicsPosition),
            "Expected pinched ball to remain contained inside customField"
        );
        assert.ok(
            pinchGame.ball.physicsPosition.y >=
                customField.playableBounds.minY + Ball.BALL_RADIUS - 1e-6,
            `Expected pinched ball contained below top wall, got y=${pinchGame.ball.physicsPosition.y}`
        );

        // Stepping Game with ball outside customField resets it to customField center
        game.ball.physicsPosition = new Vector2(500, 500);
        game.ball.velocity = new Vector2(0, 0);
        game.step(1 / 60, new Map());
        assert.equal(game.ball.physicsPosition.x, customField.center.x);
        assert.equal(game.ball.physicsPosition.y, customField.center.y);

        // Stepping Game with ball crossing customField right goal increments left score
        game.ball.physicsPosition = new Vector2(
            customField.rightGoal.lineX + Ball.BALL_RADIUS + 5,
            customField.center.y
        );
        game.ball.velocity = new Vector2(0, 0);
        game.step(1 / 60, new Map());
        assert.equal(game.matchState.scoreLeft, 1);
        assert.equal(game.matchState.state, GameState.GOAL_SCORED);
    });

    it("BotManager pure helpers and match loop adapt to an injected PlayField", () => {
        const customField = new TestCustomField({ hasFlatEndlines: false });

        const redGeom = getTeamGoalGeometry("RED", customField);
        assert.equal(redGeom.ownGoalCenter.x, customField.leftGoal.lineX);
        assert.equal(redGeom.oppGoalCenter.x, customField.rightGoal.lineX);
        assert.equal(redGeom.oppGoalCenter.y, customField.center.y);

        // Corner detection and flat-endline unpin respect non-rectangular field capabilities
        assert.equal(
            detectPitchCorner(
                new Vector2(customField.playableBounds.minX + 5, customField.playableBounds.minY + 5),
                70,
                customField
            ),
            null
        );
        const shotEval = evaluateShootingAngle(
            "RED",
            new Vector2(customField.playableBounds.minX + 40, customField.center.y - 120),
            new Vector2(customField.playableBounds.minX + 10, customField.center.y - 120),
            undefined,
            customField
        );
        assert.equal(
            canExecuteEndlineUnpinKick(
                "RED",
                new Vector2(customField.playableBounds.minX + 40, customField.center.y - 120),
                new Vector2(customField.playableBounds.minX + 10, customField.center.y - 120),
                shotEval,
                customField
            ),
            false
        );

        // Tactical targets remain strictly within customField playableBounds
        const ballAtCenter = customField.getBallKickoffPosition();
        const defTarget = computeDefensiveTarget("RED", ballAtCenter, undefined, customField);
        const atkTarget = computeAttackTarget("RED", ballAtCenter, undefined, customField);
        const clearPlan = computeClearancePlan("RED", ballAtCenter, customField);
        const supportTarget = computeSupportTarget(
            "RED",
            ballAtCenter,
            0,
            [],
            undefined,
            undefined,
            customField
        );
        for (const pt of [defTarget, atkTarget, clearPlan.approachTarget, supportTarget]) {
            assert.ok(
                pt.x >= customField.playableBounds.minX &&
                    pt.x <= customField.playableBounds.maxX &&
                    pt.y >= customField.playableBounds.minY &&
                    pt.y <= customField.playableBounds.maxY,
                `Expected tactical point (${pt.x}, ${pt.y}) inside customField bounds`
            );
        }

        // Full BotManager execution against a Game using customField
        const game = new Game({ field: customField });
        game.addPlayer("bot_red", "RED");
        game.addPlayer("bot_blue", "BLUE");
        game.resetForKickoff();

        const botManager = new BotManager({ reactionDelayTicks: 0 });
        const aiIds = new Set(["bot_red", "bot_blue"]);
        const inputs: PlayerInputs = new Map();

        for (let tick = 1; tick <= 20; tick++) {
            botManager.updateMatchBots("custom-match", game, aiIds, inputs, tick, 1 / 60);
            game.step(1 / 60, inputs);
        }

        const redBotInput = inputs.get("bot_red");
        const blueBotInput = inputs.get("bot_blue");
        assert.ok(redBotInput && redBotInput.right, "RED bot should steer right toward customField ball");
        assert.ok(blueBotInput && blueBotInput.left, "BLUE bot should steer left toward customField ball");

        const states = botManager.getMatchBotStates("custom-match");
        assert.equal(states.length, 2);
        for (const s of states) {
            assert.ok(
                s.target.x >= customField.playableBounds.minX &&
                    s.target.x <= customField.playableBounds.maxX &&
                    s.target.y >= customField.playableBounds.minY &&
                    s.target.y <= customField.playableBounds.maxY
            );
        }
    });

    it("LocalPlayerPredictor, LocalBallShadow, and SnapshotInterpolator consume injected PlayField", () => {
        const customField = new TestCustomField();
        const cx = customField.center.x;
        const cy = customField.center.y;

        const makeSnap = (
            tick: number,
            serverTimeMs: number,
            px: number,
            py: number,
            pvx: number,
            bx: number,
            by: number,
            bvx: number
        ): SimulationSnapshot => ({
            players: [
                {
                    id: "p1",
                    team: "RED",
                    x: px,
                    y: py,
                    vx: pvx,
                    vy: 0,
                    lastProcessedInputSeq: 0,
                    lastProcessedInputTicks: 0,
                },
            ],
            ball: { x: bx, y: by, vx: bvx, vy: 0 },
            score: { left: 0, right: 0 },
            timer: tick / 60,
            durationSeconds: 300,
            remainingSeconds: 300 - tick / 60,
            goalLimit: 5,
            tick,
            serverTimeMs,
            phase: GameState.PLAYING,
        });

        // 1. LocalPlayerPredictor collides against customField top wall (y = 1000)
        const predictor = new LocalPlayerPredictor({ field: customField });
        predictor.syncFromAuthoritativeSnapshot(
            makeSnap(1, 1000, cx, customField.playableBounds.minY + Player.PLAYER_RADIUS + 5, 0, cx, cy, 0),
            "p1",
            1000
        );
        for (let i = 0; i < 60; i++) {
            predictor.update(
                1 / 60,
                { up: true, down: false, left: false, right: false, kick: false },
                1,
                1000 + i * 16.67
            );
        }
        const predicted = predictor.getPredictedState()!;
        assert.ok(
            predicted.y >= customField.playableBounds.minY + Player.PLAYER_RADIUS - 0.5,
            `Expected predicted player clamped by customField top wall, got y=${predicted.y}`
        );
        assert.ok(predicted.y < customField.playableBounds.minY + Player.PLAYER_RADIUS + 6);

        // 2. LocalBallShadow collides against customField right wall (y outside goal mouth)
        const ballShadow = new LocalBallShadow({ field: customField });
        const nearRightWallY = customField.playableBounds.minY + 40;
        const nearRightWallX = customField.playableBounds.maxX - Ball.BALL_RADIUS - 4;
        ballShadow.syncFromAuthoritativeSnapshot(
            makeSnap(1, 1000, cx, cy, 0, nearRightWallX, nearRightWallY, 600),
            1000
        );
        ballShadow.update(50 / 1000, 1050, null);
        const renderedBall = ballShadow.getRenderedState()!;
        assert.ok(
            renderedBall.x <= customField.playableBounds.maxX - Ball.BALL_RADIUS + 1e-6,
            `Expected shadow ball bounded by customField right wall, got x=${renderedBall.x}`
        );
        assert.ok(renderedBall.vx < 0, "Expected shadow ball to bounce off customField right wall");

        // 3. SnapshotInterpolator clamps extrapolated entities against customField bounds
        const interpolator = new SnapshotInterpolator({
            field: customField,
            interpolationDelayMs: 50,
            maxExtrapolationMs: 100,
        });
        const snap1 = makeSnap(
            1,
            1000,
            customField.playableBounds.maxX - Player.PLAYER_RADIUS - 2,
            nearRightWallY,
            800,
            customField.playableBounds.maxX - Ball.BALL_RADIUS - 2,
            nearRightWallY,
            800
        );
        interpolator.push(snap1, 1000);
        // Sample past snap1 so extrapolation triggers
        const extrap = interpolator.sample(1100);
        assert.ok(extrap !== null);
        assert.equal(
            extrap.players[0].x,
            customField.playableBounds.maxX - Player.PLAYER_RADIUS
        );
        assert.equal(
            extrap.ball.x,
            customField.playableBounds.maxX - Ball.BALL_RADIUS
        );
    });
});
