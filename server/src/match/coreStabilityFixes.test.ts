import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { PlayerInputs } from "../../../shared/game/game/PlayerData.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import { Ball } from "../../../shared/game/objects/Ball.ts";
import { Field } from "../../../shared/game/objects/Field.ts";
import { Player } from "../../../shared/game/objects/Player.ts";
import { CollisionSystem } from "../../../shared/game/physics/CollisionSystem.ts";
import { parseRequestUrl } from "../api/http.ts";
import { createMatchesRequestHandler } from "../api/matches.ts";
import { BotManager } from "../bot/BotManager.ts";

const PITCH_MIN_X = Field.WORLD_MARGIN_X;
const PITCH_MAX_X = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH;
const PITCH_MIN_Y = Field.WORLD_MARGIN_Y;
const PITCH_MAX_Y = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT;
const CENTER_X = PITCH_MIN_X + Field.PITCH_WIDTH / 2;
const CENTER_Y = PITCH_MIN_Y + Field.PITCH_HEIGHT / 2;
const DT = 1 / 60;

function makeMockRes(): {
    res: ServerResponse;
    getStatus: () => number;
    getBody: () => unknown;
} {
    let status = 200;
    let body = "";
    const res = {
        headersSent: false,
        writableEnded: false,
        setHeader() {},
        writeHead(code: number) {
            status = code;
            this.headersSent = true;
            return this;
        },
        end(chunk?: string) {
            if (chunk) body += chunk;
            this.writableEnded = true;
        },
    };
    return {
        res: res as unknown as ServerResponse,
        getStatus: () => status,
        getBody: () => (body ? JSON.parse(body) : null),
    };
}

describe("Core Stability Fix #1 — Malformed HTTP URL Safety", () => {
    it("parseRequestUrl returns null for '//' and malformed URLs instead of throwing", () => {
        assert.equal(parseRequestUrl("//"), null);
        assert.equal(parseRequestUrl("//:bad"), null);
        assert.equal(parseRequestUrl("http://[invalid"), null);

        const valid = parseRequestUrl("/api/matches?limit=5");
        assert.ok(valid !== null);
        assert.equal(valid.pathname, "/api/matches");
        assert.equal(valid.searchParams.get("limit"), "5");

        const fallback = parseRequestUrl(undefined);
        assert.ok(fallback !== null);
        assert.equal(fallback.pathname, "/");
    });

    it("matches HTTP handler responds with 400 (never throws) on '//' and malformed percent-encoding", async () => {
        const handler = createMatchesRequestHandler({
            store: {
                findPlayerByUserId: async () => ({
                    id: "00000000-0000-4000-8000-000000000001",
                    username: "tester",
                    displayName: "Tester",
                }),
                getPlayerMatchHistory: async () => ({
                    matches: [],
                    pagination: { limit: 20, offset: 0, total: 0, hasMore: false },
                }),
                getMatchDetail: async () => null,
            },
            validateToken: async () => ({
                id: "10000000-0000-4000-8000-000000000001",
                email: "tester@example.com",
                name: "Tester",
            }),
        });

        // 1. Requesting "//" returns 400 Bad request cleanly
        const mock1 = makeMockRes();
        await handler(
            {
                url: "//",
                method: "GET",
                headers: {},
            } as unknown as IncomingMessage,
            mock1.res
        );
        assert.equal(mock1.getStatus(), 400);
        assert.deepEqual(mock1.getBody(), { error: "Bad request" });

        // 2. Malformed percent-encoding in match ID returns 400 Invalid match ID
        const mock2 = makeMockRes();
        await handler(
            {
                url: "/api/matches/%E0%A4%A",
                method: "GET",
                headers: { authorization: "Bearer valid-token" },
            } as unknown as IncomingMessage,
            mock2.res
        );
        assert.equal(mock2.getStatus(), 400);
        assert.deepEqual(mock2.getBody(), { error: "Invalid match ID" });
    });
});

describe("Core Stability Fix #2 — Ball Speed Cap, Sub-Stepping & Out-of-Bounds Recovery", () => {
    it("caps stacked kick impulses at Ball.MAX_SPEED", () => {
        const player = new Player();
        const ball = new Ball();
        player.physicsPosition = new Vector2(CENTER_X - 20, CENTER_Y);
        ball.physicsPosition = new Vector2(CENTER_X, CENTER_Y);

        // Apply three stacked kicks in the same direction (3 * 400 = 1200 raw)
        for (let i = 0; i < 3; i++) {
            CollisionSystem.applyKick(player, ball, Player.KICK_IMPULSE);
        }

        const speed = ball.velocity.length();
        assert.ok(
            speed <= Ball.MAX_SPEED + 1e-6,
            `Expected ball speed <= ${Ball.MAX_SPEED}, got ${speed}`
        );
        assert.ok(
            speed >= Ball.MAX_SPEED - 1e-6,
            `Expected stacked kicks to saturate cleanly at ${Ball.MAX_SPEED}, got ${speed}`
        );
    });

    it("prevents high-speed balls (including > 600 u/s and injected spikes) from tunneling through any wall or corner", () => {
        const wallShots: Array<{ label: string; pos: Vector2; vel: Vector2 }> = [
            {
                label: "top wall",
                pos: new Vector2(CENTER_X, PITCH_MIN_Y + 18),
                vel: new Vector2(0, -1600),
            },
            {
                label: "bottom wall",
                pos: new Vector2(CENTER_X, PITCH_MAX_Y - 18),
                vel: new Vector2(0, 1600),
            },
            {
                label: "left upper endline",
                pos: new Vector2(PITCH_MIN_X + 18, PITCH_MIN_Y + 120),
                vel: new Vector2(-1600, 0),
            },
            {
                label: "right lower endline",
                pos: new Vector2(PITCH_MAX_X - 18, PITCH_MAX_Y - 120),
                vel: new Vector2(1600, 0),
            },
            {
                label: "top-right corner diagonal",
                pos: new Vector2(PITCH_MAX_X - 18, PITCH_MIN_Y + 18),
                vel: new Vector2(1200, -1200),
            },
            {
                label: "bottom-left corner diagonal",
                pos: new Vector2(PITCH_MIN_X + 18, PITCH_MAX_Y - 18),
                vel: new Vector2(-1200, 1200),
            },
        ];

        for (const shot of wallShots) {
            const game = new Game({ matchDuration: 300, goalLimit: 5 });
            game.matchState.state = GameState.PLAYING;
            game.ball.physicsPosition = new Vector2(shot.pos.x, shot.pos.y);
            game.ball.velocity = new Vector2(shot.vel.x, shot.vel.y);
            const emptyInputs: PlayerInputs = new Map();

            for (let tick = 0; tick < 30; tick++) {
                game.step(DT, emptyInputs);
                assert.equal(
                    Field.isPointInsideArena(game.ball.physicsPosition),
                    true,
                    `Ball escaped arena on ${shot.label} at tick ${tick} (${game.ball.physicsPosition.x}, ${game.ball.physicsPosition.y})`
                );
                assert.ok(
                    game.ball.physicsPosition.x >= PITCH_MIN_X + Ball.BALL_RADIUS - 1e-3 &&
                        game.ball.physicsPosition.x <= PITCH_MAX_X - Ball.BALL_RADIUS + 1e-3 &&
                        game.ball.physicsPosition.y >= PITCH_MIN_Y + Ball.BALL_RADIUS - 1e-3 &&
                        game.ball.physicsPosition.y <= PITCH_MAX_Y - Ball.BALL_RADIUS + 1e-3,
                    `Ball penetrated wall boundary on ${shot.label}: (${game.ball.physicsPosition.x}, ${game.ball.physicsPosition.y})`
                );
            }
        }
    });

    it("still scores legitimate high-speed shots into both left and right goals", () => {
        // Right goal shot at MAX_SPEED
        const gRight = new Game({ matchDuration: 300, goalLimit: 5 });
        gRight.matchState.state = GameState.PLAYING;
        gRight.ball.physicsPosition = new Vector2(PITCH_MAX_X - 30, CENTER_Y);
        gRight.ball.velocity = new Vector2(Ball.MAX_SPEED, 0);
        const inputs: PlayerInputs = new Map();

        for (let t = 0; t < 20 && gRight.matchState.scoreLeft === 0; t++) {
            gRight.step(DT, inputs);
        }
        assert.equal(gRight.matchState.scoreLeft, 1);

        // Left goal shot at MAX_SPEED
        const gLeft = new Game({ matchDuration: 300, goalLimit: 5 });
        gLeft.matchState.state = GameState.PLAYING;
        gLeft.ball.physicsPosition = new Vector2(PITCH_MIN_X + 30, CENTER_Y);
        gLeft.ball.velocity = new Vector2(-Ball.MAX_SPEED, 0);

        for (let t = 0; t < 20 && gLeft.matchState.scoreRight === 0; t++) {
            gLeft.step(DT, inputs);
        }
        assert.equal(gLeft.matchState.scoreRight, 1);
    });

    it("keeps the ball inside the pitch during a player-wall pinch and resets if ever out of bounds", () => {
        // 1. Player-wall pinch against top wall
        const game = new Game({ matchDuration: 300, goalLimit: 5 });
        game.addPlayer("p1", "RED");
        game.matchState.state = GameState.PLAYING;
        game.ball.physicsPosition = new Vector2(CENTER_X, PITCH_MIN_Y + Ball.BALL_RADIUS);
        game.ball.velocity = new Vector2(0, 0);
        // Place player heavily overlapping the ball from below, driving UP + kicking
        game.players.get("p1")!.body.physicsPosition = new Vector2(
            CENTER_X,
            PITCH_MIN_Y + Ball.BALL_RADIUS + 4
        );
        const inputs: PlayerInputs = new Map([
            ["p1", { up: true, down: false, left: false, right: false, kick: true }],
        ]);

        for (let tick = 0; tick < 30; tick++) {
            game.step(DT, inputs);
            assert.equal(
                Field.isPointInsideArena(game.ball.physicsPosition),
                true,
                `Ball escaped during player-wall pinch at tick ${tick}`
            );
        }

        // 2. Fail-safe recovery if ball is ever placed outside arena or becomes NaN
        game.ball.physicsPosition = new Vector2(PITCH_MIN_X - 80, PITCH_MIN_Y - 80);
        game.ball.velocity = new Vector2(-300, -300);
        game.step(DT, new Map());
        assert.equal(game.ball.physicsPosition.x, CENTER_X);
        assert.equal(game.ball.physicsPosition.y, CENTER_Y);
        assert.equal(game.ball.velocity.length(), 0);

        game.ball.physicsPosition = new Vector2(Number.NaN, Number.NaN);
        game.step(DT, new Map());
        assert.equal(game.ball.physicsPosition.x, CENTER_X);
        assert.equal(game.ball.physicsPosition.y, CENTER_Y);
    });

    it("never allows the ball to leave the arena across simulated high-kick 1v1 bot matches", () => {
        // Simulates 10 matches (up to 6,000 ticks each = 60,000 ticks total) with aggressive
        // fast-cooldown kicks (3 kicks/sec = kickCooldownTicks: 20) to reproduce the original report.
        const bm = new BotManager({
            reactionDelayTicks: 0,
            kickCooldownTicks: 20,
        });

        for (let matchIdx = 0; matchIdx < 10; matchIdx++) {
            const matchId = `stress-${matchIdx}`;
            const game = new Game({ matchDuration: 120, goalLimit: 10 });
            game.addPlayer("bot:red:1", "RED");
            game.addPlayer("bot:blue:1", "BLUE");
            game.matchState.state = GameState.PLAYING;
            // Vary initial ball offsets slightly across matches
            game.ball.physicsPosition = new Vector2(
                CENTER_X + (matchIdx - 5) * 35,
                CENTER_Y + ((matchIdx % 3) - 1) * 90
            );
            const aiIds = new Set(["bot:red:1", "bot:blue:1"]);
            const inputs: PlayerInputs = new Map();

            for (let tick = 1; tick <= 3600; tick++) {
                if ((game.matchState.state as GameState) === GameState.FINISHED) {
                    break;
                }
                bm.updateMatchBots(matchId, game, aiIds, inputs, tick, DT);
                game.step(DT, inputs);
                assert.equal(
                    Field.isPointInsideArena(game.ball.physicsPosition),
                    true,
                    `Ball left arena in match ${matchIdx} tick ${tick}: (${game.ball.physicsPosition.x}, ${game.ball.physicsPosition.y})`
                );
            }
            bm.cleanupMatch(matchId);
        }
    });
});
