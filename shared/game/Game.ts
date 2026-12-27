import { Field } from "./objects/Field.ts";
import { Player } from "./objects/Player.ts";
import { Vector2 } from "./math/Vector2.ts";
import { Ball } from "./objects/Ball.ts";
import type { SimulationSnapshot } from "./game/SimulationSnapshot.ts";
import { CollisionSystem } from "./physics/CollisionSystem.ts";
import { MatchState } from "./game/MatchState.ts";
import { GoalDetector } from "./game/GoalDetector.ts";
import { GameState } from "./game/GameState.ts";
import {
    DEFAULT_GOAL_LIMIT,
    DEFAULT_MATCH_DURATION_SECONDS,
    type PlayerInput,
} from "../protocol.ts";
import type { PlayerData, PlayerInputs, Team } from "./game/PlayerData.ts";

export interface GameOptions {
    matchDuration?: number;
    goalLimit?: number;
    goalPauseDuration?: number;
}

export class Game {

    readonly field: Field;
    readonly players = new Map<string, PlayerData>();
    readonly ball: Ball;
    readonly matchState: MatchState;

    private readonly matchDuration: number;
    private readonly goalLimit: number;
    private readonly goalPauseDuration: number;

    /** Decides who touches the ball last each step; see nextContactOrderReversed(). */
    private contactOrderState = 1;

    /** Where the ball was when it last got away, and how long play has been held up there. */
    private stuckAnchor: Vector2 | null = null;
    private stuckSeconds = 0;

    /** Play restarts from kick-off once the ball has been held up this long. */
    static readonly STUCK_BALL_SECONDS = 15;
    /** The ball counts as held up while it stays this close to one spot... */
    static readonly STUCK_BALL_RADIUS = 50;
    /** ...with a player at most this far from it. A ball left alone is not stuck. */
    static readonly STUCK_PLAYER_DISTANCE = 60;

    static readonly PLAYER_BALL_RESTITUTION = 0.2;
    static readonly WALL_RESTITUTION = 0.55;
    static readonly PLAYER_WALL_RESTITUTION = 0.25;

    static readonly MATCH_DURATION = DEFAULT_MATCH_DURATION_SECONDS; // seconds (5 min default)
    static readonly GOAL_LIMIT = DEFAULT_GOAL_LIMIT; // goals (5 goals default)
    static readonly GOAL_PAUSE_DURATION = 4; // seconds

    constructor(options?: GameOptions) {
        this.matchDuration = options?.matchDuration ?? Game.MATCH_DURATION;
        this.goalLimit = options?.goalLimit ?? Game.GOAL_LIMIT;
        this.goalPauseDuration = options?.goalPauseDuration ?? Game.GOAL_PAUSE_DURATION;

        // Create game objects
        this.field = new Field();
        //this.player = new Player();
        this.ball = new Ball();
        this.matchState = new MatchState();

        // Initial positions
        /*this.player.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + 100, 
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2);*/

        this.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2);
    }

    private getNeutralInput(): PlayerInput {
        return {
            up: false,
            down: false,
            left: false,
            right: false,
            kick: false
        };
    }

    private getTeamSpawnX(team: Team): number {
        return team === "RED"
            ? Field.WORLD_MARGIN_X + 100
            : Field.WORLD_MARGIN_X + Field.PITCH_WIDTH - 100;
    }

    private getTeamFormationYOffsets(teamCount: number): number[] {
        if (teamCount <= 1) {
            return [0];
        }
        if (teamCount === 2) {
            return [-70, 70];
        }
        if (teamCount === 3) {
            return [-100, 0, 100];
        }
        const maxSpan = Math.min(200, (teamCount - 1) * 55);
        const offsets: number[] = [];
        for (let i = 0; i < teamCount; i++) {
            offsets.push(-maxSpan + (2 * maxSpan * i) / (teamCount - 1));
        }
        return offsets;
    }

    private positionTeamForKickoff(team: Team): void {
        const teamPlayers: PlayerData[] = [];
        for (const playerData of this.players.values()) {
            if (playerData.team === team) {
                teamPlayers.push(playerData);
            }
        }
        if (teamPlayers.length === 0) {
            return;
        }

        const spawnX = this.getTeamSpawnX(team);
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
        const offsets = this.getTeamFormationYOffsets(teamPlayers.length);

        for (let i = 0; i < teamPlayers.length; i++) {
            const player = teamPlayers[i].body;
            player.physicsPosition = new Vector2(spawnX, centerY + offsets[i]);
            player.velocity = new Vector2();
            player.acceleration = new Vector2();
        }
    }

    addPlayer(id: string, team: Team): void {
        const player = new Player();

        const spawnX = this.getTeamSpawnX(team);
        const centerY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;

        // Place the newly added player without moving active teammates (important
        // for mid-match reconnects), while ensuring multiple players on the same
        // team do not stack on identical coordinates. Kickoff and post-goal resets
        // apply the exact symmetric team formation via positionTeamForKickoff().
        let existingTeamCount = 0;
        for (const existing of this.players.values()) {
            if (existing.team === team) {
                existingTeamCount++;
            }
        }
        const initialOffsets = [0, -70, 70, -140, 140];
        const yOffset =
            initialOffsets[existingTeamCount] ??
            ((existingTeamCount % 2 === 0 ? 1 : -1) *
                Math.min(200, existingTeamCount * 40));

        player.physicsPosition = new Vector2(spawnX, centerY + yOffset);

        this.players.set(id, {
            id,
            team,
            body: player
        });
    }

    removePlayer(id: string): void {
        this.players.delete(id);
    }

    resetForKickoff(): void {
        this.matchState.scoreLeft = 0;
        this.matchState.scoreRight = 0;
        this.matchState.matchTime = 0;
        this.matchState.goalPauseTime = 0;
        this.resetAfterGoal();
    }

    private checkKick(player: Player, input: PlayerInput) {
        if (!input.kick) {
            return;
        }

        const distanceVector = this.ball.physicsPosition.sub(player.physicsPosition);

        const kickRange = player.radius + this.ball.radius + Player.KICK_RANGE;

        if (distanceVector.lengthSq() <= kickRange * kickRange) {
            CollisionSystem.applyKick(player, this.ball, Player.KICK_IMPULSE);
        }
    }

    private handleGoal(goal: "LEFT" | "RIGHT") {

        if (goal === "LEFT") {
            this.matchState.scoreRight++;
        }
        else {
            this.matchState.scoreLeft++;
        }

        this.ball.velocity = new Vector2();

        for (const playerData of this.players.values()) {
            playerData.body.velocity = new Vector2();
            playerData.body.acceleration = new Vector2();
        }

        if (
            this.matchState.scoreLeft >= this.goalLimit ||
            this.matchState.scoreRight >= this.goalLimit
        ) {
            this.matchState.state = GameState.FINISHED;
        } else {
            this.matchState.state = GameState.GOAL_SCORED;
        }
    }

    /**
     * The last player handled wins a contested ball, so always using joining order
     * favours whichever team joined last. This gives each order half of the steps, in
     * a fixed but irregular pattern: strict alternation would keep favouring one team
     * whenever kicks repeat after an even number of steps, as the bots' do.
     */
    private nextContactOrderReversed(): boolean {
        this.contactOrderState =
            (Math.imul(this.contactOrderState, 1664525) + 1013904223) >>> 0;
        return this.contactOrderState >= 0x80000000;
    }

    private resetBallToCenter(): void {
        this.ball.physicsPosition = new Vector2(
            Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2,
            Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2
        );
        this.ball.velocity = new Vector2();
    }

    /**
     * True once multiple players have continuously held the ball up in one place
     * for STUCK_BALL_SECONDS. Requires at least two nearby players so a single
     * player dribbling or shielding the ball cannot trigger a kickoff reset, and
     * resets immediately if congestion clears.
     */
    private isBallStuck(dt: number): boolean {
        const ball = this.ball.physicsPosition;
        let nearbyPlayers = 0;
        for (const { body } of this.players.values()) {
            if (body.physicsPosition.sub(ball).length() <= Game.STUCK_PLAYER_DISTANCE) {
                nearbyPlayers += 1;
                if (nearbyPlayers >= 2) {
                    break;
                }
            }
        }

        if (nearbyPlayers < 2) {
            this.stuckAnchor = null;
            this.stuckSeconds = 0;
            return false;
        }

        if (
            this.stuckAnchor === null ||
            ball.sub(this.stuckAnchor).length() > Game.STUCK_BALL_RADIUS
        ) {
            this.stuckAnchor = ball;
            this.stuckSeconds = 0;
            return false;
        }

        this.stuckSeconds += dt;
        return this.stuckSeconds >= Game.STUCK_BALL_SECONDS;
    }

    private containBallInsidePitchOrGoal(): void {
        const { x, y } = this.ball.physicsPosition;
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            this.resetBallToCenter();
            return;
        }

        const r = Ball.BALL_RADIUS;
        const left = Field.WORLD_MARGIN_X;
        const right = left + Field.PITCH_WIDTH;
        const top = Field.WORLD_MARGIN_Y;
        const bottom = top + Field.PITCH_HEIGHT;
        const goalTop = top + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
        const goalBottom = goalTop + Field.GOAL_WIDTH;

        const inGoalMouthY = y >= goalTop + r && y <= goalBottom - r;
        const minX = inGoalMouthY ? left - Field.GOAL_DEPTH + r : left + r;
        const maxX = inGoalMouthY ? right + Field.GOAL_DEPTH - r : right - r;
        const clampedX = Math.max(minX, Math.min(maxX, x));

        const inGoalPocket = clampedX < left + r || clampedX > right - r;
        const minY = inGoalPocket ? goalTop + r : top + r;
        const maxY = inGoalPocket ? goalBottom - r : bottom - r;
        const clampedY = Math.max(minY, Math.min(maxY, y));

        let vx = this.ball.velocity.x;
        let vy = this.ball.velocity.y;
        if (clampedX !== x) {
            vx =
                clampedX > x
                    ? Math.abs(vx) * Game.WALL_RESTITUTION
                    : -Math.abs(vx) * Game.WALL_RESTITUTION;
        }
        if (clampedY !== y) {
            vy =
                clampedY > y
                    ? Math.abs(vy) * Game.WALL_RESTITUTION
                    : -Math.abs(vy) * Game.WALL_RESTITUTION;
        }

        this.ball.physicsPosition = new Vector2(clampedX, clampedY);
        this.ball.velocity = new Vector2(vx, vy);

        const cornerCentre = Field.cornerCentreFor(this.ball.physicsPosition);
        const toCentre = cornerCentre?.sub(this.ball.physicsPosition);
        const behindCorner =
            toCentre === undefined ? 0 : toCentre.length() + r - Field.CORNER_RADIUS;
        if (toCentre !== undefined && behindCorner > 0) {
            const inward = toCentre.normalize();
            this.ball.physicsPosition = this.ball.physicsPosition.add(
                inward.scale(behindCorner)
            );
            const outwardSpeed = -this.ball.velocity.dot(inward);
            if (outwardSpeed > 0) {
                this.ball.velocity = this.ball.velocity.add(
                    inward.scale(outwardSpeed * (1 + Game.WALL_RESTITUTION))
                );
            }
        }
        this.ball.clampSpeed();
    }

    private resetAfterGoal() {

        // Reset ball
        this.resetBallToCenter();
        this.stuckAnchor = null;
        this.stuckSeconds = 0;

        // Reset players in deterministic per-team formations (1v1 stays centered).
        this.positionTeamForKickoff("RED");
        this.positionTeamForKickoff("BLUE");

        // Reset state
        this.matchState.goalPauseTime = 0;
        this.matchState.state = GameState.PLAYING;
    }
    
    public getSnapshot(serverTimeMs?: number, tick = 0): SimulationSnapshot {
        const remainingSeconds = Math.max(
            0,
            this.matchDuration - this.matchState.matchTime
        );

        return {
            players: Array.from(this.players.values(), (playerData) => ({
                id: playerData.id,
                team: playerData.team,
                x: playerData.body.physicsPosition.x,
                y: playerData.body.physicsPosition.y,
                vx: playerData.body.velocity.x,
                vy: playerData.body.velocity.y
            })),

            ball: {
                x: this.ball.physicsPosition.x,
                y: this.ball.physicsPosition.y,
                vx: this.ball.velocity.x,
                vy: this.ball.velocity.y,
            },

            score: {
                left: this.matchState.scoreLeft,
                right: this.matchState.scoreRight,
            },

            timer: this.matchState.matchTime,
            durationSeconds: this.matchDuration,
            remainingSeconds,
            goalLimit: this.goalLimit,
            tick,
            ...(serverTimeMs !== undefined ? { serverTimeMs } : {}),
            phase: this.matchState.state,
        };
    }

    step(
        dt: number,
        inputs: PlayerInputs,
        authoritativeElapsedSeconds?: number
    ): void {
        if (this.matchState.state === GameState.FINISHED) {
            return;
        }

        if (authoritativeElapsedSeconds !== undefined) {
            this.matchState.matchTime = Math.max(0, authoritativeElapsedSeconds);
        }

        if (this.matchState.state === GameState.PLAYING) {
            if (authoritativeElapsedSeconds === undefined) {
                this.matchState.matchTime += dt;
            }

            for (const [id, playerData] of this.players) {
                const input = inputs.get(id) ?? this.getNeutralInput();
                playerData.body.update(dt, input);
            }

            // Sub-step ball motion with boundary resolution so high-speed shots
            // cannot tunnel across pitch or goal walls between ticks.
            let goal: "LEFT" | "RIGHT" | null = null;
            CollisionSystem.advanceBallWithBoundaries(
                this.ball,
                this.field.boundary,
                dt,
                Game.WALL_RESTITUTION,
                () => {
                    goal = GoalDetector.checkGoal(this.ball);
                    return goal !== null;
                }
            );

            // Resolve collisions between players
            const playerList = Array.from(this.players.values());

            for (let i = 0; i < playerList.length; i++) {
                for (let j = i + 1; j < playerList.length; j++) {
                    CollisionSystem.resolveBodyCollision(
                        playerList[i].body,
                        playerList[j].body,
                        0.2
                    );
                }
            }

            const contactOrder = this.nextContactOrderReversed()
                ? playerList.slice().reverse()
                : playerList;

            for (const playerData of contactOrder) {
                const input = inputs.get(playerData.id) ?? this.getNeutralInput();

                const ballWasInside = Field.isPointInsideArena(
                    this.ball.physicsPosition
                );
                CollisionSystem.resolveBodyCollision(
                    playerData.body,
                    this.ball,
                    Game.PLAYER_BALL_RESTITUTION
                );
                // Guard against a player-wall pinch pushing the ball center
                // across an outer boundary line before wall resolution runs.
                if (
                    ballWasInside &&
                    !Field.isPointInsideArena(this.ball.physicsPosition)
                ) {
                    this.containBallInsidePitchOrGoal();
                }

                CollisionSystem.resolveBodyBoundaryCollision(
                    playerData.body,
                    this.field.boundary,
                    Game.PLAYER_WALL_RESTITUTION
                );

                this.checkKick(playerData.body, input);
            }

            CollisionSystem.resolveBallBoundaryCollision(this.ball, this.field.boundary, Game.WALL_RESTITUTION);

            if (goal === null) {
                goal = GoalDetector.checkGoal(this.ball);
            }

            if (goal !== null) {
                this.handleGoal(goal);
            } else if (!Field.isPointInsideArena(this.ball.physicsPosition)) {
                // Fail-safe recovery: if the ball ever ends up outside the playable
                // pitch and goal pockets without scoring, return it to center spot.
                this.resetBallToCenter();
            } else if (this.isBallStuck(dt)) {
                // Everyone goes back to kick-off, as after a goal but with no score.
                this.matchState.state = GameState.RESETTING;
            }

            if (this.matchState.matchTime >= this.matchDuration) {
                this.matchState.state = GameState.FINISHED;
            }
        }

        else if (this.matchState.state === GameState.GOAL_SCORED) {
            if (this.matchState.matchTime >= this.matchDuration) {
                this.matchState.state = GameState.FINISHED;
            } else {
                this.matchState.goalPauseTime += dt;

                if (this.matchState.goalPauseTime >= this.goalPauseDuration) {
                    this.matchState.state = GameState.RESETTING;
                }
            }
        }

        else if (this.matchState.state === GameState.RESETTING) {
            if (this.matchState.matchTime >= this.matchDuration) {
                this.matchState.state = GameState.FINISHED;
            } else {
                this.resetAfterGoal();
            }
        }
    }

    update(
        dt: number,
        inputs: PlayerInputs,
        authoritativeElapsedSeconds?: number
    ): SimulationSnapshot {
        this.step(dt, inputs, authoritativeElapsedSeconds);
        return this.getSnapshot();
    }
} 