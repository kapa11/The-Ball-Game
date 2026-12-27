import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";
import { Ball } from "../../../../shared/game/objects/Ball.ts";
import { Field } from "../../../../shared/game/objects/Field.ts";
import { Player } from "../../../../shared/game/objects/Player.ts";
import { Crowd } from "./Crowd";
import { goalSize, matchMood } from "./crowdMood";
import { CROWD, crowdDefines, ROWS, SEATS } from "./crowdSettings";
import {
    isSoftwareWebGLRenderer,
    RenderQualityController,
} from "./RenderQualityController";
import { TRAIL_HEIGHT, TRAIL_WIDTH, TrailBuffer } from "./TrailBuffer";
import type { ClientRenderStatsSnapshot } from "../../network/ClientFramePerfMonitor";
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

  The client supplies already-interpolated snapshots via SnapshotInterpolator, so this
  renderer simply syncs positions/velocities directly without extra extrapolation or smoothing.

  Inside, the middle of the pitch is 0, 0 and y goes up. The server's y goes down.

  To change the floor, replace glass() in shaders/floor.glsl. To change the crowd, replace
  stands() in shaders/crowd.glsl.
*/

type Point = { x: number; y: number };

/** Something drawn on the pitch from the latest interpolated snapshot. */
interface Mover extends Point {
    vx: number;
    vy: number;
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
    Field.CORNER_RADIUS === 50 &&
    Field.GOAL_OPENING === 120 &&
    Field.GOAL_DEPTH === 50 &&
    Field.PENALTY_AREA_DEPTH === 165 &&
    Field.GOAL_AREA_DEPTH === 55 &&
    Player.PLAYER_RADIUS === 15 &&
    Ball.BALL_RADIUS === 10;

/** The shader always draws six players. Spare ones wait far away. */
const MEN = 6;
const FAR_AWAY = 100_000;

/** Further than this in one frame isn't running: it is a kick-off, or a gap in the connection. */
const JUMP = 60;

/** How much of the ground is in view at least, in pitch units. */
const VIEW_WIDTH = 1560;
const VIEW_HEIGHT = 980;

/** Without its graphics for this long, in seconds, the scene says it isn't ok. */
const LOST_FOR = 1;

const CYAN = [0.1, 0.8, 1];
const WHITE = [0.66, 0.82, 0.88];

let warnedSoftwareRenderer = false;

function readWebGLRenderer(gl: WebGL2RenderingContext | null): string | null {
    if (!gl) return null;
    try {
        const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
        if (debugInfo) {
            const unmasked = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
            if (typeof unmasked === "string" && unmasked.trim().length > 0) {
                return unmasked.trim();
            }
        }
    } catch {
        // Fall through to standard RENDERER parameter when extension is restricted.
    }
    try {
        const renderer = gl.getParameter(gl.RENDERER);
        if (typeof renderer === "string" && renderer.trim().length > 0) {
            return renderer.trim();
        }
    } catch {
        // Ignore inaccessible WebGL parameters.
    }
    return null;
}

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
    private forceCrowdUpload = true;
    private readonly men = new Map<string, Man>();
    private readonly activeIds = new Set<string>();
    private readonly ball: Mover = { x: 0, y: 0, vx: 0, vy: 0 };
    private hasSynced = false;
    private isPlaying = false;
    private time = 0;
    /** The ball's rotation, as the shader wants it: from the world to the ball. */
    private spin = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    /** How dark the pitch is, once the match is over. */
    private dusk = 0;
    private finished = false;
    private readonly wave = { x: 0, r: 0, s: 0, team: 0 };

    private readonly trailBuffer = new TrailBuffer();
    private readonly menData = new Float32Array(MEN * 4);
    private readonly faceData = new Float32Array(MEN * 2);

    /** Adaptive resolution controller that drops on slow GPU frames and recovers cleanly. */
    private readonly qualityController = new RenderQualityController();
    private lastFrame = 0;
    private contextLostCount = 0;
    private readonly glRenderer: string | null;
    private readonly isSoftwareRenderer: boolean;
    private cssWidth = 0;
    private cssHeight = 0;
    private readonly resizeObserver: ResizeObserver | null = null;
    private readonly onWindowResize = () => {
        this.cssWidth = this.canvas.clientWidth;
        this.cssHeight = this.canvas.clientHeight;
    };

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
        this.glRenderer = readWebGLRenderer(this.gl);
        this.isSoftwareRenderer = isSoftwareWebGLRenderer(this.glRenderer);
        if (this.isSoftwareRenderer && !warnedSoftwareRenderer) {
            warnedSoftwareRenderer = true;
            console.warn(
                `[MatchScene] Software WebGL renderer detected (${this.glRenderer}). Enable browser graphics/hardware acceleration for smooth performance.`
            );
        }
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
        this.cssWidth = this.canvas.clientWidth;
        this.cssHeight = this.canvas.clientHeight;
        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver((entries) => {
                const rect = entries[0]?.contentRect;
                if (rect && rect.width > 0 && rect.height > 0) {
                    this.cssWidth = rect.width;
                    this.cssHeight = rect.height;
                } else {
                    this.cssWidth = this.canvas.clientWidth;
                    this.cssHeight = this.canvas.clientHeight;
                }
            });
            this.resizeObserver.observe(this.canvas);
        }
        window.addEventListener("resize", this.onWindowResize);
    }

    get ok(): boolean {
        if (this.lostSince && performance.now() - this.lostSince > LOST_FOR * 1000) return false;
        return this.gl !== null && !this.broken;
    }

    /** Read-only rendering telemetry for opt-in client performance instrumentation. */
    getRenderStats(): ClientRenderStatsSnapshot {
        const dpr =
            typeof devicePixelRatio === "number" &&
            Number.isFinite(devicePixelRatio) &&
            devicePixelRatio > 0
                ? devicePixelRatio
                : 1;
        return {
            quality: this.qualityController.value,
            canvasWidth: this.canvas.width,
            canvasHeight: this.canvas.height,
            devicePixelRatio: dpr,
            contextLostCount: this.contextLostCount,
            glRenderer: this.glRenderer,
            isSoftwareRenderer: this.isSoftwareRenderer,
        };
    }

    /** How many pixels a pitch unit takes. The middle of the pitch is the middle of the canvas. */
    get zoom(): number {
        const w = this.cssWidth || this.canvas.clientWidth;
        const h = this.cssHeight || this.canvas.clientHeight;
        return Math.min(w / VIEW_WIDTH, h / VIEW_HEIGHT);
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
        if (snapshot !== null) {
            this.sync(snapshot);
        }
        const playing = this.isPlaying;
        for (const man of this.men.values()) this.turn(man, step);
        this.roll(this.ball.x - from.x, this.ball.y - from.y);

        if (still) {
            this.wave.s = 0;
            this.trailBuffer.clear();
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
        this.resizeObserver?.disconnect();
        window.removeEventListener("resize", this.onWindowResize);
        this.canvas.removeEventListener("webglcontextlost", this.onLost);
        this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
        this.canvas.remove();
        this.free();
        this.men.clear();
        this.activeIds.clear();
        this.hasSynced = false;
        this.isPlaying = false;
    }

    // ---------- the match ----------

    private sync(snapshot: SimulationSnapshot): void {
        const first = !this.hasSynced;
        this.hasSynced = true;
        this.isPlaying = snapshot.phase === "PLAYING";
        this.crowd.excitement = matchMood(snapshot);

        const nextBallX = snapshot.ball.x - MIDDLE_X;
        const nextBallY = MIDDLE_Y - snapshot.ball.y;
        let jumped =
            first ||
            Math.hypot(nextBallX - this.ball.x, nextBallY - this.ball.y) > JUMP;

        this.ball.x = nextBallX;
        this.ball.y = nextBallY;
        this.ball.vx = snapshot.ball.vx;
        this.ball.vy = -snapshot.ball.vy;

        const here = this.activeIds;
        here.clear();
        for (const player of snapshot.players) {
            here.add(player.id);
            const nextX = player.x - MIDDLE_X;
            const nextY = MIDDLE_Y - player.y;
            let man = this.men.get(player.id);
            if (!man) {
                const team = player.team === "RED" ? 0 : 1;
                man = {
                    x: nextX,
                    y: nextY,
                    vx: player.vx,
                    vy: -player.vy,
                    team,
                    face: { x: team ? -1 : 1, y: 0 },
                };
                this.men.set(player.id, man);
                jumped = true;
            } else {
                if (Math.hypot(nextX - man.x, nextY - man.y) > JUMP) {
                    jumped = true;
                }
                man.x = nextX;
                man.y = nextY;
                man.vx = player.vx;
                man.vy = -player.vy;
                man.team = player.team === "RED" ? 0 : 1;
            }
        }
        for (const id of this.men.keys()) {
            if (!here.has(id)) this.men.delete(id);
        }
        if (jumped) this.trailBuffer.clear();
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

    private leave(dt: number, from: Point): void {
        const { trailBuffer, ball } = this;
        trailBuffer.fade(dt);
        if (Math.hypot(ball.x - from.x, ball.y - from.y) < JUMP) {
            const v = Math.min(1, Math.hypot(ball.vx, ball.vy) / 200);
            for (let k = 0; k <= 3; k++) {
                trailBuffer.dab(
                    from.x + ((ball.x - from.x) * k) / 3,
                    from.y + ((ball.y - from.y) * k) / 3,
                    9,
                    0,
                    v
                );
            }
        }
        for (const man of this.men.values()) {
            trailBuffer.dab(
                man.x,
                man.y,
                20,
                1 + man.team,
                Math.min(1, Math.hypot(man.vx, man.vy) / 200) * 0.8
            );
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
            this.trailBuffer.markAllDirty();
            this.forceCrowdUpload = true;
        } catch (error) {
            console.error("MatchScene can't draw here:", error);
            this.broken = true;
        }
    }

    private readonly onLost = (event: Event): void => {
        event.preventDefault();
        this.contextLostCount += 1;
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

    /** Adjusts resolution down on slow frames and recovers back up once frames stay smooth. */
    private watchSpeed(): void {
        const now = performance.now();
        if (this.lastFrame === 0) {
            this.lastFrame = now;
            return;
        }
        const gap = (now - this.lastFrame) / 1000;
        this.lastFrame = now;
        this.qualityController.recordGapSec(gap);
    }

    private size(): void {
        const { canvas } = this;
        const cssW = this.cssWidth || canvas.clientWidth;
        const cssH = this.cssHeight || canvas.clientHeight;
        if (cssW <= 0 || cssH <= 0) return;
        const scale = Math.min(devicePixelRatio || 1, 2) * this.qualityController.value;
        const w = Math.max(2, Math.round(cssW * scale));
        const h = Math.max(2, Math.round(cssH * scale));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
    }

    private draw(playerId: string | null): void {
        const { gl, graphics, canvas, ball, wave, trailBuffer, menData, faceData } = this;
        if (!gl || !graphics || gl.isContextLost()) return;
        this.size();
        const { at, id } = graphics.frame;
        const { width, height } = canvas;
        gl.useProgram(id);
        gl.viewport(0, 0, width, height);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, graphics.lines);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, graphics.trail);
        const dirtyTrail = trailBuffer.consumeDirtyRange();
        if (dirtyTrail !== null) {
            const dirtyHeight = dirtyTrail.maxRow - dirtyTrail.minRow + 1;
            const byteOffset = dirtyTrail.minRow * TRAIL_WIDTH * 4;
            gl.texSubImage2D(
                gl.TEXTURE_2D,
                0,
                0,
                dirtyTrail.minRow,
                TRAIL_WIDTH,
                dirtyHeight,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                trailBuffer.bytes.subarray(byteOffset, byteOffset + dirtyHeight * TRAIL_WIDTH * 4)
            );
        }
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, graphics.crowd);
        if (this.crowd.dirty || this.forceCrowdUpload) {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SEATS, ROWS, gl.RGBA, gl.UNSIGNED_BYTE, this.crowd.bytes);
            this.crowd.dirty = false;
            this.forceCrowdUpload = false;
        }
        gl.uniform1i(at("uA"), 0);
        gl.uniform1i(at("uTrail"), 1);
        gl.uniform1i(at("uCrowd"), 2);

        let i = 0;
        for (const [key, man] of this.men) {
            if (i >= MEN) break;
            const length = Math.hypot(man.face.x, man.face.y) || 1;
            const mOffset = i * 4;
            menData[mOffset] = man.x;
            menData[mOffset + 1] = man.y;
            menData[mOffset + 2] = man.team;
            menData[mOffset + 3] = key === playerId ? 1 : 0;
            const fOffset = i * 2;
            faceData[fOffset] = man.face.x / length;
            faceData[fOffset + 1] = man.face.y / length;
            i++;
        }
        for (; i < MEN; i++) {
            const mOffset = i * 4;
            menData[mOffset] = FAR_AWAY;
            menData[mOffset + 1] = 0;
            menData[mOffset + 2] = 0;
            menData[mOffset + 3] = 0;
            const fOffset = i * 2;
            faceData[fOffset] = 1;
            faceData[fOffset + 1] = 0;
        }
        gl.uniform2f(at("uMid"), width / 2, height / 2);
        gl.uniform1f(at("uZoom"), Math.min(width / VIEW_WIDTH, height / VIEW_HEIGHT));
        gl.uniform1f(at("uTime"), this.time);
        gl.uniform3fv(at("uGlow"), CYAN);
        gl.uniform3fv(at("uEdge"), WHITE);
        gl.uniform4fv(at("uMen"), menData);
        gl.uniform2fv(at("uFace"), faceData);
        gl.uniform3f(at("uBall"), this.hasSynced ? ball.x : FAR_AWAY, ball.y, 0);
        gl.uniformMatrix3fv(at("uSpin"), true, this.spin);
        gl.uniform2fv(at("uMood"), this.crowd.feeling);
        gl.uniform1f(at("uDusk"), this.dusk);
        gl.uniform4f(at("uWave"), wave.x, wave.r, wave.s, wave.team);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
}
