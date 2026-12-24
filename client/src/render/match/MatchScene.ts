import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Field } from "../../../../shared/game/objects/Field.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import { Crowd } from "./Crowd";
import { goalSize, matchMood } from "./crowdMood";
import { CROWD, crowdDefines, ROWS, SEATS } from "./crowdSettings";
import bakeShader from "./shaders/bake.glsl?raw";
import crowdShader from "./shaders/crowd.glsl?raw";
import floorShader from "./shaders/floor.glsl?raw";
import headShader from "./shaders/head.glsl?raw";
import mainShader from "./shaders/main.glsl?raw";

/*
  Draws a match: the pitch, the players, the ball and the crowd, on one WebGL 2 canvas.
  It knows nothing about the server. Tell it what the match looks like and it draws that.

    const scene = new MatchScene(gameViewport);
    scene.ok                                  false when it can't draw; use the PixiJS drawing instead
    scene.update(dt, snapshot, playerId)      once a frame
    scene.goal("RED", snapshot)               the crowd's reaction, and a wave of light across the pitch
    scene.finish("RED", true)                 the end: the winner, or null for a draw, and whether a goal won it
    scene.destroy()                           frees everything

  The server sends about 20 snapshots a second, so positions are smoothed between them.
  Between two, everything carries on at its last speed, and wrong guesses are eased out.
  That is only for drawing: nothing here is ever sent back or used for the match.

  Inside, the middle of the pitch is 0, 0 and y goes up. The server's y goes down.

  To change the floor, replace glass() in shaders/floor.glsl. To change the crowd, replace
  stands() in shaders/crowd.glsl.
*/

type Point = { x: number; y: number };

/** Something the server moves, and where it is drawn. */
interface Mover extends Point {
    vx: number;
    vy: number;
    /** How fast it is losing speed, per second. */
    slowing: number;
    /** Where the last snapshot had it. */
    at: Point;
    /** How far off the drawing was when it arrived. It fades out. */
    off: Point;
}

interface Man extends Mover {
    team: 0 | 1;
    face: Point;
}

const HX = Field.PITCH_WIDTH / 2;
const HY = Field.PITCH_HEIGHT / 2;
const MIDDLE_X = Field.WORLD_MARGIN_X + HX;
const MIDDLE_Y = Field.WORLD_MARGIN_Y + HY;

/** The sizes that are written into the shaders. If the game's ever change, the shaders must too. */
const SIZES_MATCH =
    Field.PITCH_WIDTH === 1050 &&
    Field.PITCH_HEIGHT === 680 &&
    Field.GOAL_OPENING === 120 &&
    Field.GOAL_DEPTH === 50 &&
    Field.PENALTY_AREA_DEPTH === 165 &&
    Field.GOAL_AREA_DEPTH === 55 &&
    Player.PLAYER_RADIUS === 15 &&
    Ball.BALL_RADIUS === 10;

/** The shader always draws six players. Spare ones wait far away. */
const MEN = 6;
const FAR_AWAY = 100_000;

/**
 * The longest a player or the ball carries on at its last speed without news, in seconds.
 * Snapshots really come 50 to 67 ms apart. Any less than that and everyone stops for a moment before each one.
 */
const CARRY_ON = 0.08;
/** How quickly a wrong guess is put right. */
const SETTLE = 0.05;
/** Further than this in one go isn't running: it is a kick-off, or a gap in the connection. */
const JUMP = 60;

/** How much of the ground is in view at least, in pitch units. */
const VIEW_WIDTH = 1560;
const VIEW_HEIGHT = 980;

/** Without its graphics for this long, in seconds, the scene says it isn't ok. */
const LOST_FOR = 1;

const TRAIL_WIDTH = 320;
const TRAIL_HEIGHT = 213;
const CYAN = [0.1, 0.8, 1];
const WHITE = [0.66, 0.82, 0.88];

const VERTEX =
    "#version 300 es\nout vec2 uv;void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);uv=p*.5+.5;gl_Position=vec4(p,0,1);}";
const FRAME = headShader + floorShader + crowdDefines + crowdShader + mainShader;

interface Program {
    id: WebGLProgram;
    at: (name: string) => WebGLUniformLocation | null;
}

interface Graphics {
    frame: Program;
    lines: WebGLTexture;
    trail: WebGLTexture;
    crowd: WebGLTexture;
}

function multiply(a: number[], b: number[]): number[] {
    const r: number[] = [];
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            r.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
        }
    }
    return r;
}

export class MatchScene {
    private readonly canvas = document.createElement("canvas");
    private readonly gl: WebGL2RenderingContext | null;
    private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");
    private graphics: Graphics | null = null;
    private broken = false;
    private lostSince = 0;

    private readonly crowd = new Crowd();
    private readonly men = new Map<string, Man>();
    private readonly ball: Mover = {
        x: 0, y: 0, vx: 0, vy: 0, slowing: Ball.DECELERATION, at: { x: 0, y: 0 }, off: { x: 0, y: 0 },
    };
    private snapshot: SimulationSnapshot | null = null;
    /** How old the snapshot is, and how long ago it arrived, in seconds. */
    private age = 0;
    private sinceNews = 0;
    /** This computer's clock less the server's, in milliseconds, including the quickest trip here. */
    private clockGap = Infinity;
    private time = 0;
    /** The ball's rotation, as the shader wants it: from the world to the ball. */
    private spin = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    /** How dark the pitch is, once the match is over. */
    private dusk = 0;
    private finished = false;
    private readonly wave = { x: 0, r: 0, s: 0, team: 0 };

    private readonly trail = new Float32Array(TRAIL_WIDTH * TRAIL_HEIGHT * 3);
    private readonly trailBytes = new Uint8Array(TRAIL_WIDTH * TRAIL_HEIGHT * 4);
    private readonly menData = new Float32Array(MEN * 4);
    private readonly faceData = new Float32Array(MEN * 2);

    /** The share of the full resolution that is drawn. It drops on slow graphics. */
    private quality = 1;
    private lastFrame = 0;
    private slow = 0;
    /** Seconds since the start. The first frames are always slow. */
    private running = 0;

    constructor(viewport: HTMLElement) {
        this.canvas.className = "tbg-match-scene";
        this.canvas.setAttribute("role", "img");
        this.canvas.setAttribute("aria-label", "The football pitch, from above");
        this.gl = SIZES_MATCH
            ? this.canvas.getContext("webgl2", {
                  antialias: false,
                  alpha: false,
                  powerPreference: "high-performance",
              })
            : null;
        if (!SIZES_MATCH) {
            console.error("MatchScene: the sizes in Field.ts have changed and its shaders haven't.");
        }
        this.setup();
        if (!this.ok) {
            this.free();
            return;
        }
        this.canvas.addEventListener("webglcontextlost", this.onLost);
        this.canvas.addEventListener("webglcontextrestored", this.onRestored);
        viewport.appendChild(this.canvas);
    }

    get ok(): boolean {
        if (this.lostSince && performance.now() - this.lostSince > LOST_FOR * 1000) return false;
        return this.gl !== null && !this.broken;
    }

    /** Hidden while something else draws the match. */
    set hidden(value: boolean) {
        this.canvas.hidden = value;
    }

    /** The score has to be in the snapshot already. */
    goal(team: "RED" | "BLUE", snapshot: SimulationSnapshot): void {
        if (this.still.matches) return;
        const scorers = team === "RED" ? 0 : 1;
        this.crowd.goal(scorers, goalSize(team, snapshot));
        Object.assign(this.wave, { x: scorers ? -HX : HX, r: 0, s: 1, team: scorers });
    }

    finish(winner: "RED" | "BLUE" | null, byGoal: boolean): void {
        this.finished = true;
        this.crowd.finish(winner === null ? null : winner === "RED" ? 0 : 1, byGoal);
    }

    update(dt: number, snapshot: SimulationSnapshot | null, playerId: string | null): void {
        this.watchSpeed();
        const step = Math.min(dt, 0.1);
        const still = this.still.matches;

        const from = { x: this.ball.x, y: this.ball.y };
        this.age += step;
        this.sinceNews += step;
        this.move();
        if (snapshot && snapshot !== this.snapshot) {
            // After moving, so that this frame's own step isn't taken for a wrong guess.
            this.take(snapshot);
            this.sinceNews = step;
            this.move();
        }
        const playing = this.playing;
        for (const man of this.men.values()) this.turn(man, step);
        this.roll(this.ball.x - from.x, this.ball.y - from.y);

        if (still) {
            this.wave.s = 0;
            this.trail.fill(0);
            this.crowd.celebrate(step, true);
        } else {
            this.time += step;
            this.wave.r += 420 * step;
            this.wave.s = Math.max(0, this.wave.s - step * 0.4);
            this.leave(step, from);
            this.crowd.update(step, this.ball, playing);
        }
        if (this.finished) this.dusk += (CROWD.winDusk - this.dusk) * (1 - Math.exp(-step * 2));
        this.draw(playerId);
    }

    destroy(): void {
        this.canvas.removeEventListener("webglcontextlost", this.onLost);
        this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
        this.canvas.remove();
        this.free();
        this.men.clear();
        this.snapshot = null;
    }

    // ---------- the match ----------

    private get playing(): boolean {
        return this.snapshot?.phase === "PLAYING";
    }

    private take(snapshot: SimulationSnapshot): void {
        const first = this.snapshot === null;
        this.snapshot = snapshot;
        this.age = 0;
        if (snapshot.serverTimeMs !== undefined) {
            // Some snapshots take longer to get here. Without this, everything would stutter when they do.
            const gap = performance.now() - snapshot.serverTimeMs;
            this.clockGap = Math.min(gap, this.clockGap + 0.2);
            this.age = (gap - this.clockGap) / 1000;
        }

        this.crowd.excitement = matchMood(snapshot);

        let jumped = this.arrive(this.ball, snapshot.ball, first, Ball.BALL_RADIUS);
        const here = new Set<string>();
        for (const player of snapshot.players) {
            here.add(player.id);
            let man = this.men.get(player.id);
            const isNew = !man;
            if (!man) {
                const team = player.team === "RED" ? 0 : 1;
                man = {
                    x: 0, y: 0, vx: 0, vy: 0, slowing: 0, at: { x: 0, y: 0 }, off: { x: 0, y: 0 },
                    team, face: { x: team ? -1 : 1, y: 0 },
                };
                this.men.set(player.id, man);
            }
            // Stopping: slower than before, and still the same way.
            const { vx, vy } = man;
            const before = Math.hypot(vx, vy);
            const now = Math.hypot(player.vx, player.vy);
            const straight = player.vx * vx - player.vy * vy > 0.99 * before * now;
            man.slowing = straight && now < before - 10 ? Player.DECELERATION : 0;
            jumped = this.arrive(man, player, isNew, Player.PLAYER_RADIUS) || jumped;
        }
        for (const id of this.men.keys()) {
            if (!here.has(id)) this.men.delete(id);
        }
        if (jumped) this.trail.fill(0);
    }

    /** Takes in where the server says something is. Returns whether it had to jump there. */
    private arrive(
        mover: Mover,
        server: Point & { vx: number; vy: number },
        isNew: boolean,
        radius: number
    ): boolean {
        mover.at.x = server.x - MIDDLE_X;
        mover.at.y = MIDDLE_Y - server.y;
        mover.vx = server.vx;
        mover.vy = -server.vy;
        const guess = this.guess(mover, radius);
        mover.off.x = mover.x - guess.x;
        mover.off.y = mover.y - guess.y;
        if (!isNew && Math.hypot(mover.off.x, mover.off.y) <= JUMP) return false;
        mover.off.x = mover.off.y = 0;
        mover.x = guess.x;
        mover.y = guess.y;
        return true;
    }

    /** Where something is by now, if it carried on as it was going. Never through a wall. */
    private guess(mover: Mover, radius: number): Point {
        const { at, vx, vy, slowing } = mover;
        const speed = Math.hypot(vx, vy);
        let ahead = this.playing ? Math.min(this.age, CARRY_ON) : 0;
        if (slowing && speed) {
            // The same distance at an even speed.
            const t = Math.min(ahead, speed / slowing);
            ahead = t - (slowing * t * t) / (2 * speed);
        }
        const inMouth = Math.abs(at.y) < Field.GOAL_OPENING / 2;
        const maxX = Math.max(Math.abs(at.x), inMouth ? HX + Field.GOAL_DEPTH - radius : HX - radius);
        const maxY = Math.max(Math.abs(at.y), HY - radius);
        return {
            x: Math.max(-maxX, Math.min(maxX, at.x + vx * ahead)),
            y: Math.max(-maxY, Math.min(maxY, at.y + vy * ahead)),
        };
    }

    /** Puts everything where it is drawn now. */
    private move(): void {
        const left = Math.exp(-this.sinceNews / SETTLE);
        const place = (mover: Mover, radius: number): void => {
            const guess = this.guess(mover, radius);
            mover.x = guess.x + mover.off.x * left;
            mover.y = guess.y + mover.off.y * left;
        };
        place(this.ball, Ball.BALL_RADIUS);
        for (const man of this.men.values()) place(man, Player.PLAYER_RADIUS);
    }

    /** Turns a player to where they run. Standing still, they keep looking the same way. */
    private turn(man: Man, dt: number): void {
        const speed = Math.hypot(man.vx, man.vy);
        if (speed < 5) return;
        const ease = 1 - Math.exp(-dt * 7);
        man.face.x += (man.vx / speed - man.face.x) * ease;
        man.face.y += (man.vy / speed - man.face.y) * ease;
    }

    private roll(mx: number, my: number): void {
        const l = Math.hypot(mx, my);
        const a = l / Ball.BALL_RADIUS;
        if (a <= 1e-5 || l > JUMP) return;
        // The matrix goes from the world to the ball, so undo this step's turn on the right.
        const ux = -my / l;
        const uy = mx / l;
        const c = Math.cos(a);
        const s = -Math.sin(a);
        const k = 1 - c;
        this.spin = multiply(this.spin, [
            c + ux * ux * k, ux * uy * k, uy * s,
            ux * uy * k, c + uy * uy * k, -ux * s,
            -uy * s, ux * s, c,
        ]);
    }

    // ---------- where the ball and players have been ----------

    private dab(x: number, y: number, r: number, channel: number, v: number): void {
        const cx = (x / 1280 + 0.5) * TRAIL_WIDTH;
        const cy = (y / 853.333 + 0.5) * TRAIL_HEIGHT;
        const size = r / 4;
        const right = Math.min(TRAIL_WIDTH - 1, cx + size);
        const top = Math.min(TRAIL_HEIGHT - 1, cy + size);
        for (let j = Math.max(0, Math.floor(cy - size)); j <= top; j++) {
            for (let i = Math.max(0, Math.floor(cx - size)); i <= right; i++) {
                const q = 1 - Math.hypot(i + 0.5 - cx, j + 0.5 - cy) / size;
                const k = (j * TRAIL_WIDTH + i) * 3 + channel;
                if (q > 0) this.trail[k] = Math.max(this.trail[k], v * Math.min(1, q * 1.6));
            }
        }
    }

    private leave(dt: number, from: Point): void {
        const { trail, ball } = this;
        const ballFade = Math.exp(-dt * 2.6);
        const menFade = Math.exp(-dt * 2.2);
        for (let i = 0; i < trail.length; i += 3) {
            trail[i] *= ballFade;
            trail[i + 1] *= menFade;
            trail[i + 2] *= menFade;
        }
        if (Math.hypot(ball.x - from.x, ball.y - from.y) < JUMP) {
            const v = Math.min(1, Math.hypot(ball.vx, ball.vy) / 200);
            for (let k = 0; k <= 3; k++) {
                this.dab(from.x + ((ball.x - from.x) * k) / 3, from.y + ((ball.y - from.y) * k) / 3, 9, 0, v);
            }
        }
        for (const man of this.men.values()) {
            this.dab(man.x, man.y, 20, 1 + man.team, Math.min(1, Math.hypot(man.vx, man.vy) / 200) * 0.8);
        }
    }

    // ---------- drawing ----------

    private program(fragment: string): Program {
        const gl = this.gl!;
        const id = gl.createProgram();
        for (const [type, source] of [
            [gl.VERTEX_SHADER, VERTEX],
            [gl.FRAGMENT_SHADER, fragment.trim()],
        ] as const) {
            const shader = gl.createShader(type);
            if (!shader) break;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(id, shader);
            // It goes when the program does.
            gl.deleteShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
                throw new Error(gl.getShaderInfoLog(shader) ?? "Shader error");
            }
        }
        gl.linkProgram(id);
        if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) {
            throw new Error(gl.getProgramInfoLog(id) ?? "Shader error");
        }
        const found = new Map<string, WebGLUniformLocation | null>();
        return {
            id,
            at: (name) => {
                if (!found.has(name)) found.set(name, gl.getUniformLocation(id, name));
                return found.get(name) ?? null;
            },
        };
    }

    private texture(w: number, h: number, mips: boolean): WebGLTexture {
        const gl = this.gl!;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        return texture;
    }

    /** Draws the pitch markings and their glow into a texture, once. */
    private bake(): WebGLTexture {
        const gl = this.gl!;
        const [w, h] = [2560, 1706];
        const program = this.program(bakeShader);
        const texture = this.texture(w, h, true);
        const buffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, w, h);
        gl.useProgram(program.id);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(buffer);
        gl.deleteProgram(program.id);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.generateMipmap(gl.TEXTURE_2D);
        return texture;
    }

    private setup(): void {
        const { gl } = this;
        if (!gl) return;
        try {
            const frame = this.program(FRAME);
            const lines = this.bake();
            const trail = this.texture(TRAIL_WIDTH, TRAIL_HEIGHT, false);
            const crowd = this.texture(SEATS, ROWS, false);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            this.graphics = { frame, lines, trail, crowd };
        } catch (error) {
            console.error("MatchScene can't draw here:", error);
            this.broken = true;
        }
    }

    private readonly onLost = (event: Event): void => {
        event.preventDefault();
        this.graphics = null;
        this.lostSince = performance.now();
    };

    private readonly onRestored = (): void => {
        this.lostSince = 0;
        this.setup();
    };

    private free(): void {
        const { gl, graphics } = this;
        if (gl && graphics) {
            gl.deleteProgram(graphics.frame.id);
            for (const t of [graphics.lines, graphics.trail, graphics.crowd]) gl.deleteTexture(t);
        }
        this.graphics = null;
        // Browsers only allow so many at once, and would keep this one until the next clean-up.
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
    }

    /** Draws at a lower resolution if frames take longer than about 26 ms, to keep it smooth. */
    private watchSpeed(): void {
        const now = performance.now();
        const gap = (now - this.lastFrame) / 1000;
        this.lastFrame = now;
        if (gap >= 0.3) return;
        this.running += gap;
        this.slow = this.slow * 0.95 + gap * 0.05;
        if (this.slow > 0.026 && this.quality > 0.55 && this.running > 2) {
            this.quality -= 0.12;
            this.slow = 0.016;
        }
    }

    private size(): void {
        const { canvas } = this;
        const box = canvas.getBoundingClientRect();
        const scale = Math.min(devicePixelRatio || 1, 2) * this.quality;
        const w = Math.max(2, Math.round(box.width * scale));
        const h = Math.max(2, Math.round(box.height * scale));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
    }

    private draw(playerId: string | null): void {
        const { gl, graphics, canvas, ball, wave, trail, trailBytes, menData, faceData } = this;
        if (!gl || !graphics || gl.isContextLost()) return;
        this.size();
        const { at, id } = graphics.frame;
        const { width, height } = canvas;
        gl.useProgram(id);
        gl.viewport(0, 0, width, height);

        for (let i = 0; i < TRAIL_WIDTH * TRAIL_HEIGHT; i++) {
            for (let k = 0; k < 3; k++) trailBytes[i * 4 + k] = trail[i * 3 + k] * 255;
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, graphics.lines);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, graphics.trail);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TRAIL_WIDTH, TRAIL_HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, trailBytes);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, graphics.crowd);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SEATS, ROWS, gl.RGBA, gl.UNSIGNED_BYTE, this.crowd.bytes);
        gl.uniform1i(at("uA"), 0);
        gl.uniform1i(at("uTrail"), 1);
        gl.uniform1i(at("uCrowd"), 2);

        const men = [...this.men];
        for (let i = 0; i < MEN; i++) {
            const [key, man] = men[i] ?? [];
            const length = man ? Math.hypot(man.face.x, man.face.y) || 1 : 1;
            menData.set(man ? [man.x, man.y, man.team, key === playerId ? 1 : 0] : [FAR_AWAY, 0, 0, 0], i * 4);
            faceData.set(man ? [man.face.x / length, man.face.y / length] : [1, 0], i * 2);
        }
        gl.uniform2f(at("uMid"), width / 2, height / 2);
        gl.uniform1f(at("uZoom"), Math.min(width / VIEW_WIDTH, height / VIEW_HEIGHT));
        gl.uniform1f(at("uTime"), this.time);
        gl.uniform3fv(at("uGlow"), CYAN);
        gl.uniform3fv(at("uEdge"), WHITE);
        gl.uniform4fv(at("uMen"), menData);
        gl.uniform2fv(at("uFace"), faceData);
        gl.uniform3f(at("uBall"), this.snapshot ? ball.x : FAR_AWAY, ball.y, 0);
        gl.uniformMatrix3fv(at("uSpin"), true, this.spin);
        gl.uniform2fv(at("uMood"), this.crowd.feeling);
        gl.uniform1f(at("uDusk"), this.dusk);
        gl.uniform4f(at("uWave"), wave.x, wave.r, wave.s, wave.team);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
}
