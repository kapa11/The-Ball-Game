import { CROWD, ROWS, SEATS, SEAT_SPACING as SP, SECOND_END_ROW } from "./crowdSettings";

/*
  The crowd: Conway's Game of Life, wrapped once round the ground, one cell for each seat.
  The side that is attacking slowly takes seats from the other. It lives in a small
  texture that shaders/crowd.glsl draws. Nothing here affects the match.

  Positions are the scene's: the middle of the pitch is 0, 0 and y goes up.
*/

export interface CrowdBall {
    x: number;
    y: number;
    vx: number;
    vy: number;
}

const HX = 525;
const COUNT = SEATS * ROWS;
/** A quarter of the way round the ground. */
const QL = 922.9115;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const smooth = (v: number): number => clamp01(v) ** 2 * (3 - 2 * clamp01(v));

/** Where each column of seats meets the pitch, and how far round it is from the middle of the right-hand end. */
const PLACES = Array.from({ length: SEATS }, (_, i) => {
    const t = (i + 0.5) * SP;
    const quarter = Math.floor(t / QL);
    const s = quarter % 2 ? QL - (t % QL) : t % QL;
    let x: number;
    let y: number;
    if (s < 238) {
        x = 605;
        y = s;
    } else if (s < 238 + 219.911) {
        const a = (s - 238) / 140;
        x = 465 + Math.cos(a) * 140;
        y = 238 + Math.sin(a) * 140;
    } else {
        x = 465 - (s - 457.911);
        y = 378;
    }
    return {
        x: quarter === 0 || quarter === 3 ? x : -x,
        y: quarter < 2 ? y : -y,
        round: Math.min(t, 4 * QL - t),
    };
});

/** How lively each row is. The third tier is calmer the further back it goes, then still. */
const LIVELY = Array.from({ length: ROWS }, (_, r) => {
    const deep = r + 0.5 - SECOND_END_ROW;
    return deep < 0 ? 1 : CROWD.thirdMove * (1 - smooth(deep / CROWD.thirdStillRow));
});

export class Crowd {
    /** For the texture: light, side (0 orange, 1 blue), how far leaning in, and joy. */
    readonly bytes = new Uint8Array(COUNT * 4);

    private alive = new Uint8Array(COUNT);
    private next = new Uint8Array(COUNT);
    private readonly owner = new Uint8Array(COUNT);
    private readonly life = new Float32Array(COUNT);
    private readonly side = new Float32Array(COUNT);
    private readonly rise = new Float32Array(COUNT);
    private readonly joys = new Float32Array(COUNT);
    private readonly random = Float32Array.from({ length: COUNT }, Math.random);

    private time = 0;
    private clock = 0;
    /** Which way the front line between the sides leans, following the attack. */
    private push = 0;
    /** A shot on its way in: which end, eased. */
    private tense = 0;
    private wave = -9;
    private readonly cheer = { on: false, t: 0, team: 0 };

    constructor() {
        for (let i = 0; i < COUNT; i++) {
            this.alive[i] = Math.random() < 0.3 ? 1 : 0;
            // Blue on the right, orange on the left, mixed along the sides.
            const blue = PLACES[i % SEATS].x / 420 + (this.random[i] - 0.5) * 1.5 > 0;
            this.owner[i] = this.side[i] = blue ? 1 : 0;
            // What the still rows at the back stay as.
            this.life[i] = this.random[(i * 7) % COUNT] * 0.75;
        }
        // Let it settle, so that the match doesn't open on noise.
        const ball = { x: 0, y: 0, vx: 0, vy: 0 };
        for (let i = 0; i < 120; i++) this.update(0.05, ball, false);
    }

    goal(team: 0 | 1): void {
        this.cheer.on = true;
        this.cheer.t = 0;
        this.cheer.team = team;
    }

    update(dt: number, ball: CrowdBall, playing: boolean): void {
        const { cheer, random } = this;
        this.time += dt;
        if ((this.clock += dt) > CROWD.generation) {
            this.clock = 0;
            this.generation(ball);
        }
        this.push += ((-ball.x / HX) * 0.62 - this.push) * (1 - Math.exp(-dt * 0.35));
        if (cheer.on && (cheer.t += dt) > CROWD.goalSeconds) cheer.on = false;

        // A shot on its way in lifts the stand behind that goal, and a slow Mexican wave goes round when play is quiet.
        const end = Math.sign(ball.vx) * HX;
        const shot =
            playing &&
            Math.abs(ball.vx) > CROWD.shotSpeed &&
            Math.abs(end - ball.x) < CROWD.shotRange &&
            Math.abs(ball.y + (ball.vy * (end - ball.x)) / ball.vx) < 130;
        this.tense +=
            ((shot ? Math.sign(ball.vx) : 0) - this.tense) * (1 - Math.exp(-dt * (shot ? 5 : 1.1)));
        this.wave += dt;
        if (this.wave > 8 && !cheer.on && !shot && Math.random() < dt * CROWD.waveChance) this.wave = 0;
        if (cheer.on) this.wave = 9;

        const up = 1 - Math.exp(-dt * CROWD.lightUp);
        const down = 1 - Math.exp(-dt * CROWD.goDark);
        const turn = 1 - Math.exp(-dt * 2.4);
        for (let c = 0; c < SEATS; c++) {
            const place = PLACES[c];
            const close = Math.exp(-((this.gap(c, ball) / CROWD.ballReach) ** 2));
            const behind = clamp01((Math.abs(place.x) - 380) / 180);
            const gasp = Math.max(0, this.tense * Math.sign(place.x)) * behind;
            let passing = 0;
            if (this.wave < 8) {
                const away = (this.wave / 7.5) * 4 * QL - (c + 0.5) * SP;
                passing =
                    Math.exp(-((away / 120) ** 2)) *
                    Math.min(1, this.wave * 2) *
                    Math.min(1, (8 - this.wave) * 2);
            }
            let joy = 0;
            if (cheer.on) {
                // Round the ground from the net that was hit.
                const far = cheer.team === 0 ? place.round : 2 * QL - place.round;
                joy = clamp01((cheer.t - far / 1150) * 2.2) * clamp01((CROWD.goalSeconds - 1.3 - cheer.t) / 2.2);
            }
            for (let r = 0; r < ROWS; r++) {
                const lively = LIVELY[r];
                if (lively <= 0) break;
                const k = r * SEATS + c;
                const bob = 0.5 + 0.5 * Math.sin(this.time * 3.6 + random[k] * 6.3 + c * 0.12);
                const want = Math.max(
                    this.alive[k] * (0.72 + 0.28 * close),
                    joy * (CROWD.goalLight + 0.48 * bob),
                    passing * (CROWD.waveLight + 0.3 * bob),
                    gasp * (CROWD.shotLight + 0.4 * bob),
                    close * CROWD.ballLight * bob
                );
                const lean = Math.max(
                    this.alive[k] * (0.5 + 0.5 * close),
                    0.08 + close * CROWD.ballLean * bob,
                    joy * (0.45 + 0.55 * bob),
                    passing * 0.85,
                    gasp * (0.55 + 0.45 * bob)
                );
                this.joys[k] += (joy - this.joys[k]) * up * lively;
                this.life[k] += (want - this.life[k]) * (want > this.life[k] ? up : down) * lively;
                this.rise[k] += (lean * lively - this.rise[k]) * (lean > this.rise[k] ? up : down);
                this.side[k] +=
                    ((joy > 0.25 ? cheer.team : this.owner[k]) - this.side[k]) * turn * lively;
            }
        }
        this.write();
    }

    private gap(c: number, ball: CrowdBall): number {
        return Math.hypot(PLACES[c].x - ball.x, PLACES[c].y - ball.y);
    }

    private generation(ball: CrowdBall): void {
        const { alive, next, owner, random } = this;
        // Louder when the ball is close to a goal.
        const near = Math.max(0, 1 - (HX - Math.abs(ball.x)) / 260);
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < SEATS; c++) {
                let n = 0;
                let blue = 0;
                for (let y = -1; y <= 1; y++) {
                    const row = r + y;
                    if (row < 0 || row >= ROWS) continue;
                    for (let x = -1; x <= 1; x++) {
                        if (!x && !y) continue;
                        const k = row * SEATS + ((c + x + SEATS) % SEATS);
                        if (alive[k]) {
                            n++;
                            blue += owner[k];
                        }
                    }
                }
                const k = r * SEATS + c;
                next[k] = n === 3 || (n === 2 && alive[k]) ? 1 : 0;
                // Newborns join their parents' side, and the front line follows the attack.
                if (next[k] && !alive[k]) owner[k] = blue >= 2 ? 1 : 0;
                if (Math.random() < 0.16) {
                    owner[k] = PLACES[c].x / 620 + this.push + (random[k] - 0.5) * 0.34 > 0 ? 1 : 0;
                }
            }
        }
        this.alive = next;
        this.next = alive;

        // Life settles into still shapes, so a few fans always start something new, mostly near the ball.
        for (let j = 0; j < CROWD.starts + near * CROWD.startsNearGoal; j++) {
            let c = Math.floor(Math.random() * SEATS);
            if (Math.random() < 0.35 + near * 0.3) {
                for (let q = 0; q < 6; q++) {
                    const d = Math.floor(Math.random() * SEATS);
                    if (this.gap(d, ball) < this.gap(c, ball)) c = d;
                }
            }
            const r = Math.floor(Math.random() ** 1.5 * (ROWS - 3));
            for (let y = 0; y < 3; y++) {
                for (let x = 0; x < 4; x++) {
                    if (Math.random() < 0.5) this.alive[(r + y) * SEATS + ((c + x) % SEATS)] = 1;
                }
            }
        }
    }

    private write(): void {
        const { bytes, life, side, rise, joys } = this;
        for (let i = 0; i < COUNT; i++) {
            bytes[i * 4] = life[i] * 255;
            bytes[i * 4 + 1] = side[i] * 255;
            bytes[i * 4 + 2] = rise[i] * 255;
            bytes[i * 4 + 3] = joys[i] * 255;
        }
    }
}
