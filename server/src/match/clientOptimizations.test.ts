import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Input } from "../../../client/src/input/Input.ts";
import { ClientFramePerfMonitor } from "../../../client/src/network/ClientFramePerfMonitor.ts";
import { ClientPerfMonitor } from "../../../client/src/network/ClientPerfMonitor.ts";
import {
    classifyDropLevel,
    classifyFpsLevel,
    classifyPingLevel,
    PerfHud,
} from "../../../client/src/ui/PerfHud.ts";
import { Crowd } from "../../../client/src/render/match/Crowd.ts";
import {
    CROWD,
    ROWS,
    SEATS,
    SEAT_SPACING as SP,
    SECOND_END_ROW,
} from "../../../client/src/render/match/crowdSettings.ts";
import {
    isSoftwareWebGLRenderer,
    RenderQualityController,
} from "../../../client/src/render/match/RenderQualityController.ts";
import {
    TRAIL_HEIGHT,
    TRAIL_WIDTH,
    TrailBuffer,
} from "../../../client/src/render/match/TrailBuffer.ts";
import { PlayerNames } from "../../../client/src/render/match/PlayerNames.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import type { SimulationSnapshot } from "../../../shared/game/game/SimulationSnapshot.ts";
import { Field } from "../../../shared/game/objects/Field.ts";

function makePrng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

/** Exact naive MatchScene trail implementation prior to TrailBuffer optimization. */
class ReferenceNaiveTrail {
    readonly trail = new Float32Array(TRAIL_WIDTH * TRAIL_HEIGHT * 3);
    readonly bytes = new Uint8Array(TRAIL_WIDTH * TRAIL_HEIGHT * 4);

    clear(): void {
        this.trail.fill(0);
    }

    fade(dt: number): void {
        const ballFade = Math.exp(-dt * 2.6);
        const menFade = Math.exp(-dt * 2.2);
        for (let i = 0; i < this.trail.length; i += 3) {
            this.trail[i] *= ballFade;
            this.trail[i + 1] *= menFade;
            this.trail[i + 2] *= menFade;
        }
    }

    dab(x: number, y: number, r: number, channel: number, v: number): void {
        const cx = (x / 1280 + 0.5) * TRAIL_WIDTH;
        const cy = (y / 853.333 + 0.5) * TRAIL_HEIGHT;
        const size = r / 4;
        const right = Math.min(TRAIL_WIDTH - 1, cx + size);
        const top = Math.min(TRAIL_HEIGHT - 1, cy + size);
        for (let j = Math.max(0, Math.floor(cy - size)); j <= top; j++) {
            for (let i = Math.max(0, Math.floor(cx - size)); i <= right; i++) {
                const q = 1 - Math.hypot(i + 0.5 - cx, j + 0.5 - cy) / size;
                const k = (j * TRAIL_WIDTH + i) * 3 + channel;
                if (q > 0) {
                    this.trail[k] = Math.max(
                        this.trail[k],
                        v * Math.min(1, q * 1.6)
                    );
                }
            }
        }
    }

    pack(): void {
        for (let i = 0; i < TRAIL_WIDTH * TRAIL_HEIGHT; i++) {
            for (let k = 0; k < 3; k++) {
                this.bytes[i * 4 + k] = this.trail[i * 3 + k] * 255;
            }
        }
    }
}

/** Exact pre-optimization Crowd algorithm for deterministic byte-equivalence checks. */
class ReferenceCrowd {
    readonly bytes = new Uint8Array(SEATS * ROWS * 4);
    private readonly rng: () => number;
    private readonly places: { x: number; y: number; round: number }[];
    private readonly lively: number[];
    private alive = new Uint8Array(SEATS * ROWS);
    private next = new Uint8Array(SEATS * ROWS);
    private readonly owner = new Uint8Array(SEATS * ROWS);
    private readonly life = new Float32Array(SEATS * ROWS);
    private readonly side = new Float32Array(SEATS * ROWS);
    private readonly rise = new Float32Array(SEATS * ROWS);
    private readonly joys = new Float32Array(SEATS * ROWS);
    private readonly random: Float32Array;
    private time = 0;
    private clock = 0;
    private push = 0;
    private tense = 0;
    private wave = -9;
    private mood = 0;
    private moodGoal = 0;
    private readonly cheer = { on: false, t: 0, team: 0, size: 0 };
    private readonly shot = { end: 0, ago: 9 };
    private readonly close = { end: 0, t: 99, rise: 0 };
    private readonly end = {
        on: false,
        t: 0,
        winner: null as 0 | 1 | null,
        byGoal: false,
        party: 0,
    };

    constructor(rng: () => number) {
        this.rng = rng;
        const QL = 922.9115;
        const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
        const smooth = (v: number) => clamp01(v) ** 2 * (3 - 2 * clamp01(v));
        this.places = Array.from({ length: SEATS }, (_, i) => {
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
        this.lively = Array.from({ length: ROWS }, (_, r) => {
            const deep = r + 0.5 - SECOND_END_ROW;
            return deep < 0
                ? 1
                : CROWD.thirdMove * (1 - smooth(deep / CROWD.thirdStillRow));
        });
        const COUNT = SEATS * ROWS;
        this.random = Float32Array.from({ length: COUNT }, () => rng());
        for (let i = 0; i < COUNT; i++) {
            this.alive[i] = rng() < 0.3 ? 1 : 0;
            const blue =
                this.places[i % SEATS].x / 420 + (this.random[i] - 0.5) * 1.5 >
                0;
            this.owner[i] = this.side[i] = blue ? 1 : 0;
            this.life[i] = this.random[(i * 7) % COUNT] * 0.75;
        }
        const ball = { x: 0, y: 0, vx: 0, vy: 0 };
        for (let i = 0; i < 120; i++) this.update(0.05, ball, false);
    }

    set excitement(value: number) {
        this.moodGoal = value;
    }

    goal(team: 0 | 1, size: number): void {
        if (this.end.on) return;
        Object.assign(this.cheer, { on: true, t: 0, team, size });
        this.close.t = 99;
        this.shot.ago = 9;
    }

    finish(winner: 0 | 1 | null, byGoal: boolean): void {
        if (this.end.on) return;
        Object.assign(this.end, { on: true, t: 0, winner, byGoal });
    }

    update(
        dt: number,
        ball: { x: number; y: number; vx: number; vy: number },
        playing: boolean
    ): void {
        const HX = 525;
        const QL = 922.9115;
        const COUNT = SEATS * ROWS;
        const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
        const smooth = (v: number) => clamp01(v) ** 2 * (3 - 2 * clamp01(v));
        const { cheer, random, close: near } = this;
        this.time += dt;
        if (this.end.on) {
            this.celebrate(dt, false);
            return;
        }
        this.mood +=
            (this.moodGoal - this.mood) *
            (1 - Math.exp((-dt * 2) / CROWD.moodSeconds));
        const { mood } = this;
        // watchShots
        const { shot } = this;
        shot.ago += dt;
        if (!playing) {
            shot.ago = 9;
        } else {
            const end = Math.sign(ball.vx);
            const left = end * HX - ball.x;
            const wide = Math.abs(ball.y + (ball.vy * left) / (ball.vx || 1));
            if (
                Math.abs(ball.vx) > CROWD.shotSpeed &&
                wide < CROWD.closeWide &&
                Math.abs(left) < CROWD.shotRange
            ) {
                shot.end = end;
                shot.ago = 0;
            } else if (
                shot.ago < 0.3 &&
                Math.abs(ball.y) < CROWD.closeWide &&
                shot.end * ball.x > HX - CROWD.closeStop &&
                shot.end * ball.vx < CROWD.shotSpeed / 2
            ) {
                shot.ago = 9;
                near.end = shot.end;
                near.t = 0;
                near.rise = CROWD.closeRise + CROWD.closeRiseMood * this.mood;
            }
        }
        if (
            (this.clock += dt) >
            CROWD.generation - CROWD.moodGeneration * mood
        ) {
            this.clock = 0;
            this.generation(ball);
        }
        this.push +=
            ((playing ? -ball.x / HX : 0) * 0.62 - this.push) *
            (1 - Math.exp(-dt * 0.35));
        if (
            cheer.on &&
            (cheer.t += dt) >
                CROWD.goalSeconds + CROWD.bigGoalSeconds * cheer.size
        ) {
            cheer.on = false;
        }
        const end = Math.sign(ball.vx) * HX;
        const isShot =
            playing &&
            Math.abs(ball.vx) > CROWD.shotSpeed &&
            Math.abs(end - ball.x) < CROWD.shotRange &&
            Math.abs(ball.y + (ball.vy * (end - ball.x)) / ball.vx) < 130;
        this.tense +=
            ((isShot ? Math.sign(ball.vx) : 0) - this.tense) *
            (1 - Math.exp(-dt * (isShot ? 5 : 1.1)));
        this.wave += dt;
        if (
            this.wave > 8 &&
            !cheer.on &&
            !isShot &&
            this.rng() < dt * CROWD.waveChance * (1 + mood)
        ) {
            this.wave = 0;
        }
        if (cheer.on) this.wave = 9;

        const up = 1 - Math.exp(-dt * CROWD.lightUp);
        const down = 1 - Math.exp(-dt * CROWD.goDark);
        const turn = 1 - Math.exp(-dt * 2.4);
        near.t += dt;
        const gasped =
            near.rise *
            clamp01(near.t * 3) *
            smooth(1 - (near.t - 0.6) / (CROWD.closeSeconds - 0.6));
        const goalSeconds =
            CROWD.goalSeconds + CROWD.bigGoalSeconds * cheer.size;
        for (let c = 0; c < SEATS; c++) {
            const place = this.places[c];
            const gap = Math.hypot(place.x - ball.x, place.y - ball.y);
            const close = Math.exp(-((gap / CROWD.ballReach) ** 2));
            const behind = clamp01((Math.abs(place.x) - 380) / 180);
            const gasp =
                Math.max(
                    0,
                    this.tense * Math.sign(place.x),
                    near.end * place.x > 0 ? gasped : 0
                ) * behind;
            let passing = 0;
            if (this.wave < 8) {
                const away = (this.wave / 7.5) * 4 * QL - (c + 0.5) * SP;
                passing =
                    Math.exp(-((away / 120) ** 2)) *
                    Math.min(1, this.wave * 2) *
                    Math.min(1, (8 - this.wave) * 2);
            }
            let joy = 0;
            let roll = 0;
            if (cheer.on) {
                const far =
                    cheer.team === 0 ? place.round : 2 * QL - place.round;
                joy =
                    clamp01((cheer.t - far / 1150) * 2.2) *
                    clamp01((goalSeconds - 1.3 - cheer.t) / 2.2);
                const beat =
                    0.5 +
                    0.5 *
                        Math.cos(
                            ((far - cheer.t * 620) / (2 * QL)) * Math.PI * 4
                        );
                roll = joy * cheer.size * CROWD.bigGoalRoll * beat * beat;
            }
            for (let r = 0; r < ROWS; r++) {
                const lively = this.lively[r];
                if (lively <= 0) break;
                const k = r * SEATS + c;
                const bob =
                    0.5 +
                    0.5 *
                        Math.sin(this.time * 3.6 + random[k] * 6.3 + c * 0.12);
                const up_ =
                    mood *
                    clamp01(
                        (CROWD.moodUp * mood - random[(k * 5) % COUNT]) * 8 + 1
                    );
                const want = Math.max(
                    this.alive[k] * (0.72 + 0.28 * close),
                    joy * (CROWD.goalLight + 0.48 * bob),
                    passing * (CROWD.waveLight + 0.3 * bob),
                    gasp * (CROWD.shotLight + 0.4 * bob),
                    close * CROWD.ballLight * bob,
                    up_ * (CROWD.moodLight + 0.25 * bob),
                    roll
                );
                const lean = Math.max(
                    this.alive[k] * (0.5 + 0.5 * close),
                    0.08 + close * CROWD.ballLean * bob,
                    joy * (0.45 + 0.55 * bob),
                    passing * 0.85,
                    gasp * (0.55 + 0.45 * bob),
                    up_ * CROWD.moodLean * bob,
                    roll
                );
                this.joys[k] += (joy - this.joys[k]) * up * lively;
                this.life[k] +=
                    (want - this.life[k]) *
                    (want > this.life[k] ? up : down) *
                    lively;
                this.rise[k] +=
                    (lean * lively - this.rise[k]) *
                    (lean > this.rise[k] ? up : down);
                const turned =
                    joy > 0.25 &&
                    cheer.t <
                        CROWD.goalColour +
                            CROWD.goalColourBack * random[(k * 13) % COUNT];
                this.side[k] +=
                    ((turned ? cheer.team : this.owner[k]) - this.side[k]) *
                    turn *
                    lively;
            }
        }
        this.write();
    }

    celebrate(dt: number, still: boolean): void {
        const QL = 922.9115;
        const COUNT = SEATS * ROWS;
        const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
        const smooth = (v: number) => clamp01(v) ** 2 * (3 - 2 * clamp01(v));
        const { end, owner, random } = this;
        if (!end.on) return;
        end.t += dt;
        const { winner, byGoal, t } = end;
        end.party = still ? 0 : smooth(t / 1.5) * (winner === null ? 0.35 : 1);
        const turn = 1 - Math.exp(-dt * 3.5);
        for (let c = 0; c < SEATS; c++) {
            const far =
                (winner === 0
                    ? this.places[c].round
                    : 2 * QL - this.places[c].round) /
                (2 * QL);
            const angle =
                ((c + 0.5) / SEATS) * CROWD.winWaves - t * CROWD.winWaveSpeed;
            const beat = 0.5 + 0.5 * Math.sin(angle * Math.PI * 2);
            for (let r = 0; r < ROWS; r++) {
                const k = r * SEATS + c;
                const lively = still ? 0 : this.lively[r];
                const change = Math.max(still ? 1 : 0.35, lively);
                const wait = still
                    ? 0
                    : (byGoal ? far : random[k]) * CROWD.winSpread;
                const here = smooth((t - wait) / 0.7);
                const lost = winner !== null && owner[k] !== winner;
                const stays =
                    lost && random[(k * 11) % COUNT] < CROWD.winStay;
                const bob = still
                    ? 0.5
                    : beat ** 1.5 * (0.75 + 0.25 * random[k]);
                const joining = stays ? 0 : here * (winner === null ? 0.6 : 1);
                const want = Math.max(
                    joining * (CROWD.winLight + 0.35 * bob),
                    lost ? 0.04 : 0.35
                );
                const lean = joining * bob * lively;
                this.joys[k] += (joining - this.joys[k]) * turn * change;
                this.life[k] += (want - this.life[k]) * turn * change;
                this.rise[k] +=
                    (lean - this.rise[k]) * (1 - Math.exp(-dt * 9));
                const side =
                    winner === null || stays || here < 0.3 ? owner[k] : winner;
                this.side[k] += (side - this.side[k]) * turn * change;
            }
        }
        this.write();
    }

    private generation(ball: { x: number; y: number }): void {
        const HX = 525;
        const { alive, next, owner, random } = this;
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
                if (next[k] && !alive[k]) owner[k] = blue >= 2 ? 1 : 0;
                if (this.rng() < 0.16) {
                    owner[k] =
                        this.places[c].x / 620 +
                            this.push +
                            (random[k] - 0.5) * 0.34 >
                        0
                            ? 1
                            : 0;
                }
            }
        }
        this.alive = next;
        this.next = alive;

        const starts =
            CROWD.starts +
            near * CROWD.startsNearGoal +
            this.mood * CROWD.moodStarts;
        for (let j = 0; j < starts; j++) {
            let c = Math.floor(this.rng() * SEATS);
            if (this.rng() < 0.35 + near * 0.3) {
                for (let q = 0; q < 6; q++) {
                    const d = Math.floor(this.rng() * SEATS);
                    const gapD = Math.hypot(
                        this.places[d].x - ball.x,
                        this.places[d].y - ball.y
                    );
                    const gapC = Math.hypot(
                        this.places[c].x - ball.x,
                        this.places[c].y - ball.y
                    );
                    if (gapD < gapC) c = d;
                }
            }
            const r = Math.floor(this.rng() ** 1.5 * (ROWS - 3));
            for (let y = 0; y < 3; y++) {
                for (let x = 0; x < 4; x++) {
                    if (this.rng() < 0.5) {
                        this.alive[(r + y) * SEATS + ((c + x) % SEATS)] = 1;
                    }
                }
            }
        }
    }

    private write(): void {
        const COUNT = SEATS * ROWS;
        for (let i = 0; i < COUNT; i++) {
            this.bytes[i * 4] = this.life[i] * 255;
            this.bytes[i * 4 + 1] = this.side[i] * 255;
            this.bytes[i * 4 + 2] = this.rise[i] * 255;
            this.bytes[i * 4 + 3] = this.joys[i] * 255;
        }
    }
}

describe("Phase 2 — TrailBuffer lossless pixel equivalence", () => {
    it("produces bit-for-bit identical RGBA8 bytes as the naive full-frame trail across movement, fade-out, and clear", () => {
        const opt = new TrailBuffer();
        const ref = new ReferenceNaiveTrail();
        const gpuTexture = new Uint8Array(TRAIL_WIDTH * TRAIL_HEIGHT * 4);
        const dt = 1 / 60;

        // Initial upload sync.
        const initialDirty = opt.consumeDirtyRange();
        assert.deepEqual(initialDirty, { minRow: 0, maxRow: TRAIL_HEIGHT - 1 });
        gpuTexture.set(opt.bytes);

        // Simulate 120 frames of active play (moving ball + 6 players across pitch).
        for (let frame = 0; frame < 120; frame++) {
            const t = frame * dt;
            opt.fade(dt);
            ref.fade(dt);

            const bx = Math.cos(t * 2.1) * 420;
            const by = Math.sin(t * 1.7) * 260;
            opt.dab(bx, by, 9, 0, 0.95);
            ref.dab(bx, by, 9, 0, 0.95);

            for (let p = 0; p < 6; p++) {
                const px = Math.sin(t * (1.1 + p * 0.2) + p) * 460;
                const py = Math.cos(t * (0.9 + p * 0.15) + p) * 290;
                const ch = 1 + (p % 2);
                opt.dab(px, py, 20, ch, 0.72);
                ref.dab(px, py, 20, ch, 0.72);
            }

            ref.pack();
            const dirty = opt.consumeDirtyRange();
            assert.ok(dirty !== null, "active play must produce a dirty row range");

            // Apply ONLY the dirty sub-rectangle to the simulated GPU texture.
            const startByte = dirty.minRow * TRAIL_WIDTH * 4;
            const endByte = (dirty.maxRow + 1) * TRAIL_WIDTH * 4;
            gpuTexture.set(opt.bytes.subarray(startByte, endByte), startByte);

            // Both CPU bytes and dirty-uploaded GPU texture must match naive reference bit-for-bit.
            assert.deepEqual(opt.bytes, ref.bytes);
            assert.deepEqual(gpuTexture, ref.bytes);
        }

        // Fade completely out with zero new dabs — verify zero ghosting and eventual idle skip.
        for (let frame = 0; frame < 240; frame++) {
            opt.fade(dt);
            ref.fade(dt);
            ref.pack();
            const dirty = opt.consumeDirtyRange();
            if (dirty !== null) {
                const startByte = dirty.minRow * TRAIL_WIDTH * 4;
                const endByte = (dirty.maxRow + 1) * TRAIL_WIDTH * 4;
                gpuTexture.set(opt.bytes.subarray(startByte, endByte), startByte);
            }
            assert.deepEqual(opt.bytes, ref.bytes);
            assert.deepEqual(gpuTexture, ref.bytes);
        }

        assert.equal(opt.getActiveRowCount(), 0);
        assert.equal(opt.consumeDirtyRange(), null, "idle trail must skip GPU uploads");

        // Stamp then clear() — verify dirty upload clears GPU cleanly with no ghosts.
        opt.dab(0, 0, 20, 1, 0.8);
        opt.consumeDirtyRange();
        opt.clear();
        ref.clear();
        ref.pack();
        const clearDirty = opt.consumeDirtyRange();
        assert.ok(clearDirty !== null);
        const startByte = clearDirty.minRow * TRAIL_WIDTH * 4;
        const endByte = (clearDirty.maxRow + 1) * TRAIL_WIDTH * 4;
        gpuTexture.set(opt.bytes.subarray(startByte, endByte), startByte);
        assert.deepEqual(gpuTexture, ref.bytes);

        // Context restore forces a full upload range.
        opt.markAllDirty();
        assert.deepEqual(opt.consumeDirtyRange(), {
            minRow: 0,
            maxRow: TRAIL_HEIGHT - 1,
        });
    });
});

describe("Phase 2 — Crowd lossless byte equivalence", () => {
    it("produces identical 284x24 RGBA8 texture bytes during play, shots, goals, and end celebrations", () => {
        const opt = new Crowd(makePrng(42));
        const ref = new ReferenceCrowd(makePrng(42));
        assert.deepEqual(opt.bytes, ref.bytes);
        assert.equal(opt.dirty, true);
        opt.dirty = false;

        // Play sequence including fast shot, mood rise, and goal celebration.
        opt.excitement = 0.75;
        ref.excitement = 0.75;
        for (let step = 0; step < 45; step++) {
            const ball = {
                x: -100 + step * 12,
                y: Math.sin(step * 0.2) * 80,
                vx: 260,
                vy: 20,
            };
            opt.update(1 / 30, ball, true);
            ref.update(1 / 30, ball, true);
            assert.equal(opt.dirty, true);
            opt.dirty = false;
            assert.deepEqual(opt.bytes, ref.bytes);
        }

        opt.goal(0, 0.85);
        ref.goal(0, 0.85);
        for (let step = 0; step < 30; step++) {
            const ball = { x: 540, y: 10, vx: 0, vy: 0 };
            opt.update(1 / 30, ball, false);
            ref.update(1 / 30, ball, false);
            assert.deepEqual(opt.bytes, ref.bytes);
        }

        // Match end celebration (both animated and reduced-motion still mode).
        opt.finish(1, true);
        ref.finish(1, true);
        for (let step = 0; step < 25; step++) {
            opt.celebrate(1 / 30, false);
            ref.celebrate(1 / 30, false);
            assert.deepEqual(opt.bytes, ref.bytes);
        }
        opt.celebrate(1 / 30, true);
        ref.celebrate(1 / 30, true);
        assert.deepEqual(opt.bytes, ref.bytes);
    });
});

describe("Phase 4 — Q + Shift composite switching & modifier hygiene", () => {
    const SWITCH_KEYS = ["KeyQ", "ShiftLeft", "ShiftRight"] as const;

    it("triggers once on Q, ShiftLeft, or ShiftRight, never repeats while held, and never double-switches on chords", () => {
        let nowMs = 100;
        const input = new Input({
            bindListeners: false,
            now: () => nowMs,
        });

        // 1. KeyQ single press -> true on frame 1, false while held on frame 2.
        input.applyKeyEvent("keydown", { code: "KeyQ" });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), true);
        assert.equal(input.getLastKeyEventAtMs(), 100);
        input.endFrame();

        nowMs = 116;
        input.applyKeyEvent("keydown", { code: "KeyQ" }); // OS key repeat
        assert.equal(input.isAnyPressed(SWITCH_KEYS), false);
        input.endFrame();

        input.applyKeyEvent("keyup", { code: "KeyQ" });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), false);
        input.endFrame();

        // 2. ShiftLeft single press, then staggered KeyQ while ShiftLeft stays held -> only 1 switch total!
        nowMs = 200;
        input.applyKeyEvent("keydown", { code: "ShiftLeft", shiftKey: true });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), true);
        input.endFrame();

        nowMs = 216;
        input.applyKeyEvent("keydown", { code: "KeyQ", shiftKey: true });
        assert.equal(
            input.isAnyPressed(SWITCH_KEYS),
            false,
            "pressing Q while ShiftLeft is already held must not double-switch"
        );
        input.endFrame();

        // Releasing ShiftLeft while KeyQ is still held must not trigger either.
        input.applyKeyEvent("keyup", { code: "ShiftLeft" });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), false);
        input.endFrame();

        // Releasing KeyQ resets composite state; ShiftRight then triggers cleanly.
        input.applyKeyEvent("keyup", { code: "KeyQ" });
        input.endFrame();

        nowMs = 300;
        input.applyKeyEvent("keydown", { code: "ShiftRight", shiftKey: true });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), true);
        input.endFrame();

        // 3. Simultaneous Q + ShiftLeft on the same frame triggers exactly once.
        input.applyKeyEvent("keyup", { code: "ShiftRight" });
        input.endFrame();
        input.applyKeyEvent("keydown", { code: "KeyQ", shiftKey: true });
        input.applyKeyEvent("keydown", { code: "ShiftLeft", shiftKey: true });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), true);
        input.endFrame();
        assert.equal(input.isAnyPressed(SWITCH_KEYS), false);

        // 4. Modifier combos (Ctrl+Shift, Alt+Shift, Meta+Shift) are ignored cleanly.
        input.reset();
        input.applyKeyEvent("keydown", { code: "ShiftLeft", ctrlKey: true, shiftKey: true });
        input.applyKeyEvent("keydown", { code: "ShiftLeft", altKey: true, shiftKey: true });
        input.applyKeyEvent("keydown", { code: "KeyQ", metaKey: true });
        assert.equal(input.isAnyPressed(SWITCH_KEYS), false);
        assert.equal(input.getLastKeyEventAtMs(), null);

        // 5. Destroy clears keys and timestamps cleanly.
        input.applyKeyEvent("keydown", { code: "KeyW" });
        assert.equal(input.isDown("KeyW"), true);
        input.destroy();
        assert.equal(input.isDown("KeyW"), false);
        assert.equal(input.getLastKeyEventAtMs(), null);
    });
});

describe("Phase 1 — ClientFramePerfMonitor & Phase 3 — RenderQualityController", () => {
    it("tracks frame intervals, FPS, JS update time, pipeline delays, long tasks, and excludes hidden-tab gaps", () => {
        const monitor = new ClientFramePerfMonitor();
        assert.equal(monitor.attachLongTaskObserver(), false); // Node has no PerformanceObserver

        // Simulate 10 healthy 16 ms frames + 1 slow 40 ms frame + 1 hidden-tab 2000 ms gap.
        let t = 1000;
        monitor.recordFrame(t, 1.5, 4.0);
        for (let i = 0; i < 10; i++) {
            t += 16;
            monitor.recordFrame(t, 2.0, 5.0);
        }
        t += 40;
        monitor.recordFrame(t, 12.0, 28.0);
        t += 2000; // hidden tab gap -> excluded from frameIntervalMs
        monitor.recordFrame(t, 1.8, 3.0);

        monitor.recordInputToSendDelay(6.5);
        monitor.recordLongTask(72.4);

        const snap = monitor.getSnapshot({
            quality: 0.88,
            canvasWidth: 1689,
            canvasHeight: 950,
            devicePixelRatio: 1.5,
            contextLostCount: 1,
            glRenderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)",
            isSoftwareRenderer: false,
        });

        assert.equal(snap.frameIntervalMs.totalFrames, 11);
        assert.equal(snap.frameIntervalMs.over16_7msCount, 1);
        assert.equal(snap.frameIntervalMs.over33_3msCount, 1);
        assert.equal(snap.frameIntervalMs.max, 40);
        assert.ok(snap.frameIntervalMs.avgFps > 50 && snap.frameIntervalMs.avgFps < 60);
        assert.equal(snap.updateDurationMs.max, 12.0);
        assert.equal(snap.snapshotToRenderMs.max, 28.0);
        assert.equal(snap.inputToSendMs.latest, 6.5);
        assert.deepEqual(snap.longTasks, { count: 1, maxDurationMs: 72.4 });
        assert.deepEqual(snap.render, {
            quality: 0.88,
            canvasWidth: 1689,
            canvasHeight: 950,
            devicePixelRatio: 1.5,
            contextLostCount: 1,
            glRenderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)",
            isSoftwareRenderer: false,
        });

        monitor.reset();
        monitor.destroy();
        const afterReset = monitor.getSnapshot();
        assert.equal(afterReset.frameIntervalMs.totalFrames, 0);
        assert.equal(afterReset.longTasks.count, 0);
        assert.equal(afterReset.render.devicePixelRatio, 1);
        assert.equal(afterReset.render.glRenderer, null);
        assert.equal(afterReset.render.isSoftwareRenderer, false);
    });

    it("detects known software WebGL renderers without false-positiving on hardware GPUs", () => {
        const softwareRenderers = [
            "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
            "Google SwiftShader",
            "llvmpipe (LLVM 15.0.7, 256 bits)",
            "softpipe",
            "lavapipe",
            "Mesa OffScreen",
            "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
            "Software Adapter",
            "Software Rasterizer",
        ];
        for (const r of softwareRenderers) {
            assert.equal(
                isSoftwareWebGLRenderer(r),
                true,
                `Expected software renderer detection for: ${r}`
            );
        }

        const hardwareOrMaskedRenderers = [
            "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)",
            "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)",
            "ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)",
            "Apple M2",
            "Apple GPU",
            "Mesa Intel(R) UHD Graphics 620 (KBL GT2)",
            "Adreno (TM) 740",
            "Mali-G78",
            "WebKit WebGL",
            "Mozilla",
            "",
            null,
        ];
        for (const r of hardwareOrMaskedRenderers) {
            assert.equal(
                isSoftwareWebGLRenderer(r),
                false,
                `Must not misclassify hardware/masked renderer as software: ${String(r)}`
            );
        }
    });

    it("retains native 1.0 quality on capable hardware, steps down on slow frames, recovers smoothly, and backs off to prevent oscillation", () => {
        // 1. Capable hardware across 60 Hz, 120 Hz, and 144 Hz stays permanently at native 1.0.
        for (const frameGapSec of [1 / 60, 1 / 120, 1 / 144]) {
            const healthy = new RenderQualityController();
            for (let i = 0; i < 600; i++) healthy.recordGapSec(frameGapSec);
            assert.equal(healthy.value, 1);
        }

        const qc = new RenderQualityController();
        assert.equal(qc.value, 1);

        // Warmup 2.5 s at 16 ms -> stays 1.0.
        for (let i = 0; i < 160; i++) qc.recordGapSec(0.016);
        assert.equal(qc.value, 1);

        // Hidden-tab 2.0 s gap is ignored.
        qc.recordGapSec(2.0);
        assert.equal(qc.value, 1);

        // Sustained 40 ms GPU stall -> steps down below 1.0.
        for (let i = 0; i < 40; i++) qc.recordGapSec(0.04);
        assert.ok(qc.value < 1, `expected quality step-down, got ${qc.value}`);
        const droppedQuality = qc.value;

        // Sustained 16 ms smooth frames for 6 s -> recovers upward cleanly.
        for (let i = 0; i < 400; i++) qc.recordGapSec(0.016);
        assert.ok(
            qc.value > droppedQuality,
            `expected quality recovery from ${droppedQuality}, got ${qc.value}`
        );

        // If slow frames immediately return after recovery, hysteresis doubles the recovery hold
        // so quality does not rapidly oscillate back up after only 5.5 s.
        for (let i = 0; i < 40; i++) qc.recordGapSec(0.04);
        const reDropped = qc.value;
        for (let i = 0; i < 340; i++) qc.recordGapSec(0.016); // ~5.44 s (< 10 s backed-off hold)
        assert.equal(
            qc.value,
            reDropped,
            "Expected recovery hold backoff to prevent oscillation after rapid re-drop"
        );

        // Continued sustained smooth frames bring quality all the way back to native 1.0
        // even after the recovery hold has backed off up to the 30 s ceiling.
        for (let i = 0; i < 6500; i++) qc.recordGapSec(0.016);
        assert.equal(qc.value, 1);
    });
});

describe("P0 — PlayerNames Label Creation, Positioning, Updates & Cleanup", () => {
    class FakeElement {
        readonly tagName: string;
        className = "";
        hidden = false;
        private _textContent = "";
        readonly dataset: Record<string, string> = {};
        readonly attrs = new Map<string, string>();
        readonly children: FakeElement[] = [];
        parent: FakeElement | null = null;
        clientWidth = 0;
        clientHeight = 0;
        transformWriteCount = 0;
        private _transform = "";
        private _fontSize = "";
        readonly style: {
            transform: string;
            fontSize: string;
        };

        constructor(tagName: string) {
            this.tagName = tagName;
            const self = this;
            this.style = {
                get transform(): string {
                    return self._transform;
                },
                set transform(value: string) {
                    self._transform = value;
                    self.transformWriteCount += 1;
                },
                get fontSize(): string {
                    return self._fontSize;
                },
                set fontSize(value: string) {
                    self._fontSize = value;
                },
            };
        }

        get textContent(): string {
            return this._textContent;
        }
        set textContent(v: string) {
            this._textContent = v;
        }
        get offsetWidth(): number {
            return this._textContent.length * 8;
        }
        appendChild(child: FakeElement): FakeElement {
            child.parent = this;
            this.children.push(child);
            return child;
        }
        remove(): void {
            if (!this.parent) return;
            const idx = this.parent.children.indexOf(this);
            if (idx >= 0) this.parent.children.splice(idx, 1);
            this.parent = null;
        }
        setAttribute(name: string, value: string): void {
            this.attrs.set(name, value);
        }
        toggleAttribute(name: string, force?: boolean): boolean {
            const on = force !== undefined ? force : !this.attrs.has(name);
            if (on) this.attrs.set(name, "");
            else this.attrs.delete(name);
            return on;
        }
        hasAttribute(name: string): boolean {
            return this.attrs.has(name);
        }
    }

    function makeSnapshot(
        players: SimulationSnapshot["players"],
        ball = { x: Field.WORLD_MARGIN_X + 525, y: Field.WORLD_MARGIN_Y + 340, vx: 0, vy: 0 }
    ): SimulationSnapshot {
        return {
            players,
            ball,
            score: { left: 0, right: 0 },
            timer: 0,
            durationSeconds: 300,
            remainingSeconds: 300,
            goalLimit: 5,
            tick: 1,
            serverTimeMs: 100,
            phase: GameState.PLAYING,
        };
    }

    it("renders human and bot labels immediately on first frame, tracks movement/zoom/resize/switching/reconnects, and cleans up", () => {
        const g = globalThis as Record<string, unknown>;
        const prevDocument = g.document;
        const prevWindow = g.window;
        const prevResizeObserver = g.ResizeObserver;

        const resizeRef: {
            cb:
                | ((
                      entries: Array<{
                          contentRect: { width: number; height: number };
                      }>
                  ) => void)
                | null;
        } = { cb: null };
        let disconnected = false;
        let windowResizeListeners = 0;

        g.document = {
            createElement: (tag: string) => new FakeElement(tag),
        };
        g.window = {
            addEventListener: (_type: string, _fn: unknown) => {
                windowResizeListeners += 1;
            },
            removeEventListener: (_type: string, _fn: unknown) => {
                windowResizeListeners -= 1;
            },
        };
        g.ResizeObserver = class {
            constructor(cb: NonNullable<typeof resizeRef.cb>) {
                resizeRef.cb = cb;
            }
            observe(): void {}
            disconnect(): void {
                disconnected = true;
            }
        };

        try {
            const viewport = new FakeElement("div");
            viewport.clientWidth = 1200;
            viewport.clientHeight = 800;

            const names = new PlayerNames(viewport as unknown as HTMLElement);
            const layer = viewport.children[0];
            assert.equal(layer.className, "tbg-match-names");

            names.setPlayers([
                {
                    playerId: "h-1",
                    displayName: "Vihaan",
                    username: "vihaan",
                    team: "RED",
                    connected: true,
                    isBot: false,
                },
                {
                    playerId: "bot:red:1",
                    displayName: "Bot Red 1",
                    username: "bot_red_1",
                    team: "RED",
                    connected: true,
                    isBot: true,
                },
                {
                    playerId: "bot:blue:2",
                    displayName: "Bot Blue 2",
                    username: "bot_blue_2",
                    team: "BLUE",
                    connected: true,
                    isBot: true,
                },
            ]);

            const midX = Field.WORLD_MARGIN_X + Field.PITCH_WIDTH / 2;
            const midY = Field.WORLD_MARGIN_Y + Field.PITCH_HEIGHT / 2;
            const snap1 = makeSnapshot(
                [
                    { id: "h-1", team: "RED", x: midX - 200, y: midY, vx: 0, vy: 0 },
                    { id: "bot:red:1", team: "RED", x: midX - 350, y: midY - 120, vx: 0, vy: 0 },
                    { id: "bot:blue:2", team: "BLUE", x: midX + 250, y: midY + 100, vx: 0, vy: 0 },
                ],
                { x: midX, y: midY - 200, vx: 0, vy: 0 }
            );

            // 1. First frame MUST immediately set translate(...) transforms (regression check for NaN comparison bug).
            names.update(snap1, "h-1", 1.0);
            assert.equal(layer.children.length, 3);

            const byText = new Map(layer.children.map((el) => [el.textContent, el]));
            const humanEl = byText.get("Vihaan")!;
            const bot1El = byText.get("Bot 1")!;
            const bot2El = byText.get("Bot 2")!;
            assert.ok(humanEl && bot1El && bot2El, "Expected human name plus Bot 1 and Bot 2 labels");
            assert.equal(humanEl.dataset.team, "red");
            assert.equal(bot2El.dataset.team, "blue");
            assert.equal(humanEl.hasAttribute("data-own"), true);
            assert.equal(bot1El.hasAttribute("data-own"), false);

            // Exact expected transform for human at (midX - 200, midY) in 1200x800 viewport at zoom=1.0:
            // manX = 600 - 200 = 400, width = 6 * 8 = 48 -> left = 376.0, top = 400 + 25 = 425.0
            assert.equal(humanEl.style.transform, "translate(376.0px, 425.0px)");
            assert.equal(humanEl.transformWriteCount, 1);

            // 2. Repeating identical frame skips redundant DOM transform writes.
            names.update(snap1, "h-1", 1.0);
            assert.equal(humanEl.transformWriteCount, 1);

            // 3. Moving the player updates the transform smoothly.
            const snapMoved = makeSnapshot(
                [
                    { id: "h-1", team: "RED", x: midX - 180, y: midY + 10, vx: 0, vy: 0 },
                    { id: "bot:red:1", team: "RED", x: midX - 350, y: midY - 120, vx: 0, vy: 0 },
                    { id: "bot:blue:2", team: "BLUE", x: midX + 250, y: midY + 100, vx: 0, vy: 0 },
                ],
                { x: midX, y: midY - 200, vx: 0, vy: 0 }
            );
            names.update(snapMoved, "h-1", 1.0);
            assert.equal(humanEl.style.transform, "translate(396.0px, 435.0px)");
            assert.equal(humanEl.transformWriteCount, 2);

            // 4. Switching controlled entity moves data-own without moving labels off their entities.
            names.update(snapMoved, "bot:red:1", 1.0);
            assert.equal(humanEl.hasAttribute("data-own"), false);
            assert.equal(bot1El.hasAttribute("data-own"), true);

            // 5. Camera zoom change and viewport resize reposition labels cleanly.
            viewport.clientWidth = 1600;
            viewport.clientHeight = 900;
            resizeRef.cb?.([{ contentRect: { width: 1600, height: 900 } }]);
            names.update(snapMoved, "bot:red:1", 1.2);
            // manX = 800 + (-180 * 1.2) = 584, left = 584 - 24 = 560.0, top = 450 + (10 * 1.2) + (25 * 1.2) = 492.0
            assert.equal(humanEl.style.transform, "translate(560.0px, 492.0px)");

            // 6. Reconnect / updated display name re-centers immediately.
            names.setPlayer({ playerId: "h-1", displayName: "CaptainVihaan", isBot: false });
            names.update(snapMoved, "bot:red:1", 1.2);
            assert.equal(humanEl.textContent, "CaptainVihaan");
            // width = 13 * 8 = 104 -> left = 584 - 52 = 532.0
            assert.equal(humanEl.style.transform, "translate(532.0px, 492.0px)");

            // 7. Player leaving snapshot removes its DOM label.
            const snapLeft = makeSnapshot(
                [
                    { id: "h-1", team: "RED", x: midX - 180, y: midY + 10, vx: 0, vy: 0 },
                    { id: "bot:red:1", team: "RED", x: midX - 350, y: midY - 120, vx: 0, vy: 0 },
                ],
                { x: midX, y: midY - 200, vx: 0, vy: 0 }
            );
            names.update(snapLeft, "bot:red:1", 1.2);
            assert.equal(layer.children.length, 2);

            // 8. Destroy cleans up observer, listener, and DOM layer.
            names.destroy();
            assert.equal(disconnected, true);
            assert.equal(windowResizeListeners, 0);
            assert.equal(viewport.children.length, 0);
        } finally {
            g.document = prevDocument;
            g.window = prevWindow;
            g.ResizeObserver = prevResizeObserver;
        }
    });
});

describe("Permanent Match Performance HUD — Cadence, Rolling Drops, Hysteresis & DOM Lifecycle", () => {
    it("smooths RTT via EMA immediately from the first ping and resets cleanly", () => {
        const net = new ClientPerfMonitor();
        assert.equal(net.getSmoothedRttMs(), null);
        assert.equal(net.getSnapshot().rttMs.smoothed, null);

        net.recordRtt(42);
        assert.equal(net.getSmoothedRttMs(), 42);

        // Single spike to 142 ms is dampened smoothly rather than jumping straight to 142.
        net.recordRtt(142);
        assert.equal(net.getSmoothedRttMs(), 72);
        assert.equal(net.getSnapshot().rttMs.smoothed, 72);

        // Returning to 42 ms decays smoothly back down.
        net.recordRtt(42);
        assert.ok(Math.abs((net.getSmoothedRttMs() ?? 0) - 63) < 1e-6);

        net.reset();
        assert.equal(net.getSmoothedRttMs(), null);
    });

    it("detects actual rAF cadence across 60 Hz, 120 Hz, and 144 Hz and ignores ordinary frame-time jitter", () => {
        for (const [hz, jitterMs] of [
            [60, 1.8],
            [120, 1.0],
            [144, 0.9],
        ] as const) {
            const monitor = new ClientFramePerfMonitor();
            const baseMs = 1000 / hz;
            let t = 1000;
            monitor.recordFrame(t, 1.2);

            // Cold start (< 10 frames) returns null so HUD displays "--".
            for (let i = 0; i < 5; i++) {
                t += baseMs;
                monitor.recordFrame(t, 1.2);
            }
            const cold = monitor.getHudMetrics(t);
            assert.equal(cold.fps, null);
            assert.equal(cold.frameDropPercent, null);

            // Run 4 seconds with variable +/- jitter around the display cadence.
            const frames = hz * 4;
            for (let i = 0; i < frames; i++) {
                const offset = i % 2 === 0 ? jitterMs : -jitterMs;
                t += baseMs + offset;
                monitor.recordFrame(t, 1.5);
            }

            const hud = monitor.getHudMetrics(t);
            assert.ok(hud.fps !== null && Math.abs(hud.fps - hz) < 2.0, `Expected ~${hz} FPS, got ${hud.fps}`);
            assert.ok(
                hud.expectedFrameMs !== null &&
                    Math.abs(hud.expectedFrameMs - baseMs) < 1.2,
                `Expected detected cadence ~${baseMs.toFixed(2)} ms, got ${hud.expectedFrameMs}`
            );
            assert.equal(
                hud.frameDropPercent,
                0,
                `Ordinary +/-${jitterMs} ms jitter at ${hz} Hz must report 0% drops`
            );
        }
    });

    it("measures occasional long frame stalls in a rolling 5-second window and clears them after 5 seconds", () => {
        const monitor = new ClientFramePerfMonitor();
        const baseMs = 1000 / 60;
        let t = 1000;
        monitor.recordFrame(t, 1.0);

        // 2 s of healthy 60 Hz frames.
        for (let i = 0; i < 120; i++) {
            t += baseMs;
            monitor.recordFrame(t, 1.0);
        }
        assert.equal(monitor.getHudMetrics(t).frameDropPercent, 0);

        // Inject 6 significant stalls (45 ms each) interleaved over the next ~1 s.
        for (let i = 0; i < 60; i++) {
            t += i % 10 === 0 ? 45 : baseMs;
            monitor.recordFrame(t, 2.0);
        }
        const duringStalls = monitor.getHudMetrics(t);
        assert.ok(
            duringStalls.frameDropPercent !== null &&
                duringStalls.frameDropPercent > 2.5 &&
                duringStalls.frameDropPercent < 5.0,
            `Expected ~3.3% drops over rolling window, got ${duringStalls.frameDropPercent}`
        );

        // Advance > 5 s of healthy 60 Hz frames -> stalls roll completely out of the 5 s window.
        for (let i = 0; i < 320; i++) {
            t += baseMs;
            monitor.recordFrame(t, 1.0);
        }
        const recovered = monitor.getHudMetrics(t);
        assert.equal(recovered.frameDropPercent, 0);
        assert.ok(recovered.fps !== null && Math.abs(recovered.fps - 60) < 2.0);
    });

    it("keeps detecting 100% drops under sustained performance degradation (> 5 s) on 60 Hz and 120 Hz", () => {
        for (const [hz, degradedMs] of [
            [60, 35],
            [120, 18],
        ] as const) {
            const monitor = new ClientFramePerfMonitor();
            const baseMs = 1000 / hz;
            let t = 1000;
            monitor.recordFrame(t, 1.0);

            // Establish healthy cadence for 2 seconds.
            for (let i = 0; i < hz * 2; i++) {
                t += baseMs;
                monitor.recordFrame(t, 1.0);
            }
            const healthy = monitor.getHudMetrics(t);
            assert.equal(healthy.frameDropPercent, 0);

            // Sustained degradation for > 6 seconds (longer than the 5 s rolling window).
            const degradedFrames = Math.ceil(6500 / degradedMs);
            for (let i = 0; i < degradedFrames; i++) {
                t += degradedMs;
                monitor.recordFrame(t, 8.0);
            }

            const degraded = monitor.getHudMetrics(t);
            assert.equal(
                degraded.frameDropPercent,
                100,
                `Sustained ${degradedMs} ms frames on ${hz} Hz must keep reporting 100% drops`
            );
            assert.ok(
                degraded.expectedFrameMs !== null &&
                    Math.abs(degraded.expectedFrameMs - baseMs) < 1.0,
                `Baseline cadence must stay locked near ${baseMs.toFixed(2)} ms during sustained degradation`
            );
            assert.ok(
                degraded.fps !== null &&
                    degraded.fps < 1000 / degradedMs + 5,
                `Expected degraded FPS near ${(1000 / degradedMs).toFixed(1)}, got ${degraded.fps}`
            );
        }
    });

    it("handles browser tab visibility changes (both brief and long pauses) without bogus dropped frames", () => {
        const monitor = new ClientFramePerfMonitor();
        const baseMs = 1000 / 60;
        let t = 1000;
        monitor.recordFrame(t, 1.0);

        for (let i = 0; i < 120; i++) {
            t += baseMs;
            monitor.recordFrame(t, 1.0);
        }

        // Case 1: Long 10-second hidden-tab pause.
        monitor.handleVisibilityChange(true);
        t += 10_000;
        monitor.handleVisibilityChange(false);
        monitor.recordFrame(t, 1.0);
        for (let i = 0; i < 60; i++) {
            t += baseMs;
            monitor.recordFrame(t, 1.0);
        }
        let hud = monitor.getHudMetrics(t);
        assert.equal(hud.frameDropPercent, 0);
        assert.ok(hud.fps !== null && Math.abs(hud.fps - 60) < 2.0);

        // Case 2: Brief 350 ms visibility switch (below 500 ms hiddenGapThresholdMs).
        monitor.handleVisibilityChange(true);
        t += 350;
        monitor.handleVisibilityChange(false);
        monitor.recordFrame(t, 1.0);
        for (let i = 0; i < 30; i++) {
            t += baseMs;
            monitor.recordFrame(t, 1.0);
        }
        hud = monitor.getHudMetrics(t);
        assert.equal(hud.frameDropPercent, 0);
    });

    it("applies hysteresis thresholds to PING, FPS (60/120/144 Hz), and DROPS to prevent colour flickering", () => {
        // PING hysteresis
        assert.equal(classifyPingLevel(null, "idle"), "idle");
        assert.equal(classifyPingLevel(42, "idle"), "ok");
        assert.equal(classifyPingLevel(82, "ok"), "warn");
        assert.equal(classifyPingLevel(74, "warn"), "warn"); // deadband: stays warn
        assert.equal(classifyPingLevel(66, "warn"), "ok"); // exits warn cleanly
        assert.equal(classifyPingLevel(160, "ok"), "bad");
        assert.equal(classifyPingLevel(140, "bad"), "bad"); // deadband: stays bad
        assert.equal(classifyPingLevel(125, "bad"), "warn");

        // FPS hysteresis across 60 Hz and 120 Hz
        const ms60 = 1000 / 60;
        assert.equal(classifyFpsLevel(60, ms60, "idle"), "ok");
        assert.equal(classifyFpsLevel(50, ms60, "ok"), "warn");
        assert.equal(classifyFpsLevel(53, ms60, "warn"), "warn"); // deadband
        assert.equal(classifyFpsLevel(56, ms60, "warn"), "ok");
        assert.equal(classifyFpsLevel(35, ms60, "warn"), "bad");
        assert.equal(classifyFpsLevel(40, ms60, "bad"), "bad"); // deadband
        assert.equal(classifyFpsLevel(44, ms60, "bad"), "warn");

        const ms120 = 1000 / 120;
        assert.equal(classifyFpsLevel(118, ms120, "idle"), "ok");
        assert.equal(classifyFpsLevel(96, ms120, "ok"), "warn"); // 80% of 120 Hz
        assert.equal(classifyFpsLevel(104, ms120, "warn"), "warn"); // deadband (< 90%)
        assert.equal(classifyFpsLevel(110, ms120, "warn"), "ok"); // >= 90%
        assert.equal(classifyFpsLevel(72, ms120, "warn"), "bad"); // 60% of 120 Hz

        // DROPS hysteresis
        assert.equal(classifyDropLevel(0.4, "idle"), "ok");
        assert.equal(classifyDropLevel(2.5, "ok"), "warn");
        assert.equal(classifyDropLevel(1.6, "warn"), "warn"); // deadband
        assert.equal(classifyDropLevel(1.0, "warn"), "ok");
        assert.equal(classifyDropLevel(9.5, "warn"), "bad");
        assert.equal(classifyDropLevel(7.0, "bad"), "bad"); // deadband
        assert.equal(classifyDropLevel(5.5, "bad"), "warn");
    });

    it("mounts PerfHud, displays '--' when unavailable, throttles lazy reads, dirty-checks DOM writes, and cleans up on destroy", () => {
        class MockHudElement {
            readonly tagName: string;
            className = "";
            readonly dataset: Record<string, string> = {};
            readonly attrs = new Map<string, string>();
            readonly children: MockHudElement[] = [];
            parent: MockHudElement | null = null;
            textWriteCount = 0;
            private _text = "";

            constructor(tagName: string) {
                this.tagName = tagName;
            }
            get textContent(): string {
                return this._text;
            }
            set textContent(v: string) {
                this._text = v;
                this.textWriteCount += 1;
            }
            appendChild(child: MockHudElement): MockHudElement {
                child.parent = this;
                this.children.push(child);
                return child;
            }
            remove(): void {
                if (!this.parent) return;
                const idx = this.parent.children.indexOf(this);
                if (idx >= 0) this.parent.children.splice(idx, 1);
                this.parent = null;
            }
            setAttribute(name: string, value: string): void {
                this.attrs.set(name, value);
            }
        }

        const g = globalThis as Record<string, unknown>;
        const prevDocument = g.document;
        g.document = {
            createElement: (tag: string) => new MockHudElement(tag),
        };

        try {
            const container = new MockHudElement("div");
            const hud = new PerfHud(container as unknown as HTMLElement, {
                updateIntervalMs: 250,
            });

            assert.equal(container.children.length, 1);
            const root = container.children[0];
            assert.equal(root.className, "tbg-perf-hud");
            // Structure: PING item | sep | FPS item | sep | DROPS item
            assert.equal(root.children.length, 5);
            const pingVal = root.children[0].children[1];
            const fpsVal = root.children[2].children[1];
            const dropVal = root.children[4].children[1];

            // Initial state displays "--" with idle level.
            assert.equal(pingVal.textContent, "--");
            assert.equal(fpsVal.textContent, "--");
            assert.equal(dropVal.textContent, "--");
            assert.equal(pingVal.dataset.level, "idle");

            // First update runs immediately; throttled calls within 250 ms do not invoke lazy getter.
            let getterCalls = 0;
            hud.update(() => {
                getterCalls += 1;
                return {
                    pingMs: 42.3,
                    fps: 59.8,
                    frameDropPercent: 0.4,
                    expectedFrameMs: 1000 / 60,
                };
            }, 1000);
            assert.equal(getterCalls, 1);
            assert.equal(pingVal.textContent, "42 ms");
            assert.equal(pingVal.dataset.level, "ok");
            assert.equal(fpsVal.textContent, "60");
            assert.equal(fpsVal.dataset.level, "ok");
            assert.equal(dropVal.textContent, "0.4%");
            assert.equal(dropVal.dataset.level, "ok");

            hud.update(() => {
                getterCalls += 1;
                return {
                    pingMs: 200,
                    fps: 20,
                    frameDropPercent: 50,
                    expectedFrameMs: 1000 / 60,
                };
            }, 1120);
            assert.equal(getterCalls, 1, "Throttled frame must not invoke lazy metrics getter");

            // Repeating identical metrics after 250 ms invokes getter but skips redundant DOM text writes.
            const writesBefore = pingVal.textWriteCount;
            hud.update(
                {
                    pingMs: 42.1,
                    fps: 60.1,
                    frameDropPercent: 0.41,
                    expectedFrameMs: 1000 / 60,
                },
                1300
            );
            assert.equal(pingVal.textWriteCount, writesBefore);

            // High ping + frame drops transition cleanly to warn/bad.
            hud.update(
                {
                    pingMs: 185,
                    fps: 34,
                    frameDropPercent: 12.6,
                    expectedFrameMs: 1000 / 60,
                },
                1600
            );
            assert.equal(pingVal.textContent, "185 ms");
            assert.equal(pingVal.dataset.level, "bad");
            assert.equal(fpsVal.textContent, "34");
            assert.equal(fpsVal.dataset.level, "bad");
            assert.equal(dropVal.textContent, "12.6%");
            assert.equal(dropVal.dataset.level, "bad");

            // Destroy removes element and ignores further updates.
            hud.destroy();
            assert.equal(container.children.length, 0);
            hud.update(
                {
                    pingMs: 10,
                    fps: 60,
                    frameDropPercent: 0,
                    expectedFrameMs: 1000 / 60,
                },
                2000
            );
            assert.equal(pingVal.textContent, "185 ms");
        } finally {
            g.document = prevDocument;
        }
    });
});
