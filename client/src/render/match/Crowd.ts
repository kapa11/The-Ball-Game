import { DEFAULT_FIELD_VISUAL } from "../field/createFieldVisualDefinition.ts";
import { sampleEllipticalPerimeter } from "../field/ellipsePerimeter.ts";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition.ts";
import { CROWD, ROWS, SEATS, SECOND_END_ROW } from "./crowdSettings.ts";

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

export interface SeatPlace {
    readonly x: number;
    readonly y: number;
    /** Exact unit outward normal from the inner stadium bowl at this seat column. */
    readonly nx: number;
    readonly ny: number;
    readonly round: number;
    readonly behind: number;
    readonly signX: number;
    readonly colOffset: number;
    /** True when this column lies inside a radial access aisle interruption. */
    readonly isAisle: boolean;
}

export interface CrowdTierRowLayout {
    readonly row: number;
    readonly tier: "lower" | "middle" | "upper";
    /** Radial distance outward from the inner stadium bowl ellipse. */
    readonly radialOffset: number;
}

const INV_BALL_REACH_SQ = 1 / (CROWD.ballReach * CROWD.ballReach);

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v: number): number => {
    const c = clamp01(v);
    return c * c * (3 - 2 * c);
};

function resolveSeatCount(rawSeats: number): number {
    return Number.isSafeInteger(rawSeats) && rawSeats > 0 ? rawSeats : SEATS;
}

function buildEllipticalAisleMask(
    seats: number,
    aisleCount: number,
    aisleWidth: number,
    seatSpacing: number
): Uint8Array {
    const mask = new Uint8Array(seats);
    if (
        !Number.isSafeInteger(aisleCount) ||
        aisleCount <= 0 ||
        !Number.isFinite(aisleWidth) ||
        aisleWidth <= 0 ||
        !Number.isFinite(seatSpacing) ||
        seatSpacing <= 0
    ) {
        return mask;
    }

    const colsPerAisle = Math.max(1, Math.round(aisleWidth / seatSpacing));
    const halfLeft = Math.floor((colsPerAisle - 1) / 2);
    const halfRight = colsPerAisle - 1 - halfLeft;

    // Offset aisle centers by half a sector so radial aisles sit cleanly between
    // the two goal axes and frame the elliptical bowl symmetrically.
    const sectorCols = seats / aisleCount;
    for (let a = 0; a < aisleCount; a++) {
        const centerCol = Math.floor((a + 0.5) * sectorCols) % seats;
        for (let offset = -halfLeft; offset <= halfRight; offset++) {
            const col = ((centerCol + offset) % seats + seats) % seats;
            mask[col] = 1;
        }
    }
    return mask;
}

function buildEllipticalSeatPlaces(
    visual: FieldVisualDefinition,
    seats: number
): SeatPlace[] {
    const ell = visual.elliptical;
    const bowlRx = ell?.bowlRadiusX ?? visual.crowd.bowlHalfX;
    const bowlRy = ell?.bowlRadiusY ?? visual.crowd.bowlHalfY;
    const perimeter =
        ell?.bowlPerimeter ?? Math.max(1, visual.crowd.quarterLength * 4);
    const safeSpan = Math.max(1, visual.crowd.behindGoalSpanX);
    const behindGoalStartX = visual.crowd.behindGoalStartX;

    const samples = sampleEllipticalPerimeter(bowlRx, bowlRy, seats, 0.5);
    const aisleMask = buildEllipticalAisleMask(
        seats,
        ell?.radialAisleCount ?? 0,
        ell?.radialAisleWidth ?? 0,
        perimeter / seats
    );

    return samples.map((pt, col) => ({
        x: pt.x,
        y: pt.y,
        nx: pt.nx,
        ny: pt.ny,
        round: Math.min(pt.arcLength, Math.max(0, perimeter - pt.arcLength)),
        behind: clamp01((Math.abs(pt.x) - behindGoalStartX) / safeSpan),
        signX: Math.sign(pt.x),
        colOffset: pt.arcLength,
        isAisle: aisleMask[col] === 1,
    }));
}

/** Where each column of seats meets the pitch, derived from the field's bowl geometry. */
function buildSeatPlaces(
    visual: FieldVisualDefinition,
    seats: number
): SeatPlace[] {
    if (visual.shape === "ellipse") {
        return buildEllipticalSeatPlaces(visual, seats);
    }

    const {
        bowlHalfX,
        bowlHalfY,
        bowlCornerRadius,
        bowlCornerArcLength,
        quarterLength: ql,
        seatSpacing: sp,
        behindGoalStartX,
        behindGoalSpanX,
    } = visual.crowd;
    const arcEnd = bowlHalfY + bowlCornerArcLength;
    const outerX = bowlHalfX + bowlCornerRadius;
    const outerY = bowlHalfY + bowlCornerRadius;
    const safeSpan = Math.max(1, behindGoalSpanX);

    return Array.from({ length: seats }, (_, i) => {
        const colOffset = (i + 0.5) * sp;
        const quarter = Math.floor(colOffset / ql);
        const s = quarter % 2 ? ql - (colOffset % ql) : colOffset % ql;
        let x: number;
        let y: number;
        let nx: number;
        let ny: number;
        if (s < bowlHalfY) {
            x = outerX;
            y = s;
            nx = 1;
            ny = 0;
        } else if (s < arcEnd && bowlCornerRadius > 0) {
            const a = (s - bowlHalfY) / bowlCornerRadius;
            nx = Math.cos(a);
            ny = Math.sin(a);
            x = bowlHalfX + nx * bowlCornerRadius;
            y = bowlHalfY + ny * bowlCornerRadius;
        } else {
            x = bowlHalfX - (s - arcEnd);
            y = outerY;
            nx = 0;
            ny = 1;
        }
        const signXMult = quarter === 0 || quarter === 3 ? 1 : -1;
        const signYMult = quarter < 2 ? 1 : -1;
        const px = signXMult * x;
        const py = signYMult * y;
        return {
            x: px,
            y: py,
            nx: signXMult * nx,
            ny: signYMult * ny,
            round: Math.min(colOffset, 4 * ql - colOffset),
            behind: clamp01((Math.abs(px) - behindGoalStartX) / safeSpan),
            signX: Math.sign(px),
            colOffset,
            isAisle: false,
        };
    });
}

function buildTierRowLayouts(
    visual: FieldVisualDefinition
): readonly CrowdTierRowLayout[] {
    const tiers = visual.elliptical?.tiers;
    if (!tiers) {
        // Default 3-tier rhythm matching crowdSettings.ts (ROW = 13, WALK = 12).
        const out: CrowdTierRowLayout[] = [];
        for (let r = 0; r < ROWS; r++) {
            const tier: "lower" | "middle" | "upper" =
                r < 4 ? "lower" : r < SECOND_END_ROW ? "middle" : "upper";
            const walkways = tier === "lower" ? 0 : tier === "middle" ? 1 : 2;
            out.push({
                row: r,
                tier,
                radialOffset: 7 + walkways * 12 + (r + 0.5) * 13,
            });
        }
        return out;
    }

    const out: CrowdTierRowLayout[] = [];
    let row = 0;
    for (const tierDef of tiers) {
        const span = tierDef.outerOffset - tierDef.innerOffset;
        const rowStep = tierDef.rowCount > 0 ? span / tierDef.rowCount : 13;
        for (let i = 0; i < tierDef.rowCount && row < ROWS; i++) {
            out.push({
                row,
                tier: tierDef.name,
                radialOffset: tierDef.innerOffset + (i + 0.5) * rowStep,
            });
            row += 1;
        }
    }
    return out;
}

/** How lively each row is. The third tier is calmer the further back it goes, then still. */
const LIVELY = Float32Array.from({ length: ROWS }, (_, r) => {
    const deep = r + 0.5 - SECOND_END_ROW;
    return deep < 0 ? 1 : CROWD.thirdMove * (1 - smooth(deep / CROWD.thirdStillRow));
});

/** Number of front rows that animate during play (rows beyond this have LIVELY === 0). */
const ACTIVE_ROWS = (() => {
    let r = 0;
    while (r < ROWS && LIVELY[r] > 0) r++;
    return r;
})();

export class Crowd {
    /** Seat columns once round the ground (crowd texture width). */
    readonly seats: number;
    /** Seat rows from front to back (crowd texture height). */
    readonly rows = ROWS;
    /** Total number of seats (`seats * rows`). */
    readonly count: number;
    /** For the texture: light, side (0 orange, 1 blue), how far leaning in, and joy. */
    readonly bytes: Uint8Array;
    /** True whenever `bytes` has changed since the last GPU upload. */
    dirty = true;

    private readonly rng: () => number;
    private readonly hx: number;
    private readonly ql: number;
    private readonly initTeamSplitScaleX: number;
    private readonly genTeamSplitScaleX: number;
    private readonly shotAimHalfWidth: number;
    private readonly places: SeatPlace[];
    private readonly tierRows: readonly CrowdTierRowLayout[];
    private readonly hasAisleColumns: boolean;
    private readonly isAisleCol: Uint8Array;
    private alive: Uint8Array;
    private next: Uint8Array;
    private readonly owner: Uint8Array;
    private readonly life: Float32Array;
    private readonly side: Float32Array;
    private readonly rise: Float32Array;
    private readonly joys: Float32Array;
    private readonly random: Float32Array;
    private readonly bobPhase: Float32Array;
    private readonly moodRand: Float32Array;
    private readonly colourRand: Float32Array;

    private time = 0;
    private clock = 0;
    /** Which way the front line between the sides leans, following the attack. */
    private push = 0;
    /** A shot on its way in: which end, eased. */
    private tense = 0;
    private wave = -9;
    /** The match's mood, eased, and where it is heading. */
    private mood = 0;
    private moodGoal = 0;
    private readonly cheer = { on: false, t: 0, team: 0, size: 0 };
    /** The last shot at a goal: which end, and how long ago. */
    private readonly shot = { end: 0, ago: 9 };
    private readonly close = { end: 0, t: 99, rise: 0 };
    /** The end of the match. No winner is a draw. */
    private readonly end = { on: false, t: 0, winner: null as 0 | 1 | null, byGoal: false, party: 0 };

    constructor(
        rng: () => number = Math.random,
        visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL
    ) {
        this.rng = rng;
        this.seats = resolveSeatCount(visual.crowd.seats);
        this.count = this.seats * ROWS;
        this.bytes = new Uint8Array(this.count * 4);
        this.alive = new Uint8Array(this.count);
        this.next = new Uint8Array(this.count);
        this.owner = new Uint8Array(this.count);
        this.life = new Float32Array(this.count);
        this.side = new Float32Array(this.count);
        this.rise = new Float32Array(this.count);
        this.joys = new Float32Array(this.count);
        this.bobPhase = new Float32Array(this.count);
        this.moodRand = new Float32Array(this.count);
        this.colourRand = new Float32Array(this.count);

        // Use the authoritative chord goal-line X offset (identical to halfWidth
        // on RegularField, exact chord goal line on EllipticalField).
        const goalOffsetX = visual.goals.rightLineX - visual.pitch.centerX;
        this.hx =
            Number.isFinite(goalOffsetX) && goalOffsetX > 0
                ? goalOffsetX
                : visual.pitch.halfWidth;
        this.ql = visual.crowd.quarterLength;
        this.initTeamSplitScaleX = Math.max(1, visual.crowd.initTeamSplitScaleX);
        this.genTeamSplitScaleX = Math.max(1, visual.crowd.genTeamSplitScaleX);
        this.shotAimHalfWidth = visual.crowd.shotAimHalfWidth;
        this.places = buildSeatPlaces(visual, this.seats);
        this.tierRows = buildTierRowLayouts(visual);
        this.isAisleCol = new Uint8Array(this.seats);
        let anyAisles = false;
        for (let c = 0; c < this.seats; c++) {
            if (this.places[c].isAisle) {
                this.isAisleCol[c] = 1;
                anyAisles = true;
            }
        }
        this.hasAisleColumns = anyAisles;
        this.random = Float32Array.from({ length: this.count }, () => rng());
        for (let i = 0; i < this.count; i++) {
            const col = i % this.seats;
            const initialAlive = rng() < 0.3 ? 1 : 0;
            this.alive[i] = this.isAisleCol[col] ? 0 : initialAlive;
            // Blue on the right, orange on the left, mixed along the sides.
            const blue =
                this.places[col].x / this.initTeamSplitScaleX +
                    (this.random[i] - 0.5) * 1.5 >
                0;
            this.owner[i] = this.side[i] = blue ? 1 : 0;
            // What the still rows at the back stay as (aisle columns stay unlit).
            this.life[i] = this.isAisleCol[col]
                ? 0
                : this.random[(i * 7) % this.count] * 0.75;
            this.bobPhase[i] = this.random[i] * 6.3 + col * 0.12;
            this.moodRand[i] = this.random[(i * 5) % this.count];
            this.colourRand[i] = this.random[(i * 13) % this.count];
        }
        // Populate static back rows once, then settle so the match doesn't open on noise.
        this.writeAll();
        const ball = { x: 0, y: 0, vx: 0, vy: 0 };
        for (let i = 0; i < 120; i++) this.update(0.05, ball, false);
    }

    /** Read-only per-column inner-bowl seat coordinates, outward normals, and aisle flags. */
    getSeatColumns(): readonly SeatPlace[] {
        return this.places;
    }

    /** Read-only radial offset and tier assignment for each seating row. */
    getTierRowLayouts(): readonly CrowdTierRowLayout[] {
        return this.tierRows;
    }

    /** How excited the match should make everyone, 0 to 1. */
    set excitement(value: number) {
        this.moodGoal = value;
    }

    /** For the shader: the mood, and how far the end-of-match party has got. */
    get feeling(): [mood: number, party: number] {
        return [this.mood, this.end.party];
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

    update(dt: number, ball: CrowdBall, playing: boolean): void {
        const { cheer, close: near } = this;
        this.time += dt;
        if (this.end.on) {
            this.celebrate(dt, false);
            return;
        }
        this.mood += (this.moodGoal - this.mood) * (1 - Math.exp((-dt * 2) / CROWD.moodSeconds));
        const { mood } = this;
        this.watchShots(dt, ball, playing);
        if ((this.clock += dt) > CROWD.generation - CROWD.moodGeneration * mood) {
            this.clock = 0;
            this.generation(ball);
        }
        // After a goal the ball lies in the net, but nobody is attacking.
        this.push += ((playing ? -ball.x / this.hx : 0) * 0.62 - this.push) * (1 - Math.exp(-dt * 0.35));
        if (cheer.on && (cheer.t += dt) > CROWD.goalSeconds + CROWD.bigGoalSeconds * cheer.size) cheer.on = false;

        // A shot on its way in lifts the stand behind that goal, and a slow Mexican wave goes round when play is quiet.
        const end = Math.sign(ball.vx) * this.hx;
        const shot =
            playing &&
            Math.abs(ball.vx) > CROWD.shotSpeed &&
            Math.abs(end - ball.x) < CROWD.shotRange &&
            Math.abs(ball.y + (ball.vy * (end - ball.x)) / ball.vx) < this.shotAimHalfWidth;
        this.tense +=
            ((shot ? Math.sign(ball.vx) : 0) - this.tense) * (1 - Math.exp(-dt * (shot ? 5 : 1.1)));
        this.wave += dt;
        if (this.wave > 8 && !cheer.on && !shot && this.rng() < dt * CROWD.waveChance * (1 + mood)) this.wave = 0;
        if (cheer.on) this.wave = 9;

        const up = 1 - Math.exp(-dt * CROWD.lightUp);
        const down = 1 - Math.exp(-dt * CROWD.goDark);
        const turn = 1 - Math.exp(-dt * 2.4);
        // Up quickly, a held breath, and slowly back down.
        near.t += dt;
        const gasped = near.rise * clamp01(near.t * 3) * smooth(1 - (near.t - 0.6) / (CROWD.closeSeconds - 0.6));
        const goalSeconds = CROWD.goalSeconds + CROWD.bigGoalSeconds * cheer.size;
        const timePhase = this.time * 3.6;
        const waveActive = this.wave < 8;
        const ql = this.ql;
        const waveHead = (this.wave / 7.5) * 4 * ql;
        const waveEnv = waveActive ? Math.min(1, this.wave * 2) * Math.min(1, (8 - this.wave) * 2) : 0;
        const moodUpScaled = CROWD.moodUp * mood;
        const {
            seats,
            alive,
            owner,
            life,
            side,
            rise,
            joys,
            bytes,
            bobPhase,
            moodRand,
            colourRand,
            places,
        } = this;

        for (let c = 0; c < seats; c++) {
            if (this.hasAisleColumns && this.isAisleCol[c] === 1) {
                continue;
            }
            const place = places[c];
            const dx = place.x - ball.x;
            const dy = place.y - ball.y;
            const close = Math.exp(-(dx * dx + dy * dy) * INV_BALL_REACH_SQ);
            const gasp =
                Math.max(0, this.tense * place.signX, near.end * place.x > 0 ? gasped : 0) * place.behind;
            let passing = 0;
            if (waveActive) {
                const away = waveHead - place.colOffset;
                passing = Math.exp(-((away * away) / 14400)) * waveEnv;
            }
            let joy = 0;
            let roll = 0;
            if (cheer.on) {
                // Round the ground from the net that was hit.
                const far = cheer.team === 0 ? place.round : 2 * ql - place.round;
                joy = clamp01((cheer.t - far / 1150) * 2.2) * clamp01((goalSeconds - 1.3 - cheer.t) / 2.2);
                // After a bigger goal the cheer keeps going round, in both directions from that net.
                const beat = 0.5 + 0.5 * Math.cos(((far - cheer.t * 620) / (2 * ql)) * Math.PI * 4);
                roll = joy * cheer.size * CROWD.bigGoalRoll * beat * beat;
            }
            const passingLean = passing * 0.85;
            const aliveLightScale = 0.72 + 0.28 * close;
            const aliveLeanScale = 0.5 + 0.5 * close;
            const closeLight = close * CROWD.ballLight;
            const closeLean = close * CROWD.ballLean;

            for (let r = 0; r < ACTIVE_ROWS; r++) {
                const lively = LIVELY[r];
                const k = r * seats + c;
                const bob = 0.5 + 0.5 * Math.sin(timePhase + bobPhase[k]);
                // The more it matters, the more fans are on their feet.
                const up_ = mood * clamp01((moodUpScaled - moodRand[k]) * 8 + 1);
                const aliveVal = alive[k];
                const want = Math.max(
                    aliveVal * aliveLightScale,
                    joy * (CROWD.goalLight + 0.48 * bob),
                    passing * (CROWD.waveLight + 0.3 * bob),
                    gasp * (CROWD.shotLight + 0.4 * bob),
                    closeLight * bob,
                    up_ * (CROWD.moodLight + 0.25 * bob),
                    roll
                );
                const lean = Math.max(
                    aliveVal * aliveLeanScale,
                    0.08 + closeLean * bob,
                    joy * (0.45 + 0.55 * bob),
                    passingLean,
                    gasp * (0.55 + 0.45 * bob),
                    up_ * CROWD.moodLean * bob,
                    roll
                );
                const nextJoy = joys[k] + (joy - joys[k]) * up * lively;
                const prevLife = life[k];
                const nextLife = prevLife + (want - prevLife) * (want > prevLife ? up : down) * lively;
                const prevRise = rise[k];
                const nextRise = prevRise + (lean * lively - prevRise) * (lean > prevRise ? up : down);
                const turned = joy > 0.25 && cheer.t < CROWD.goalColour + CROWD.goalColourBack * colourRand[k];
                const nextSide = side[k] + ((turned ? cheer.team : owner[k]) - side[k]) * turn * lively;

                joys[k] = nextJoy;
                life[k] = nextLife;
                rise[k] = nextRise;
                side[k] = nextSide;

                const o = k * 4;
                bytes[o] = nextLife * 255;
                bytes[o + 1] = nextSide * 255;
                bytes[o + 2] = nextRise * 255;
                bytes[o + 3] = nextJoy * 255;
            }
        }
        this.dirty = true;
    }

    /** Remembers shots at a goal, and notices when one comes to nothing close to the line. */
    private watchShots(dt: number, ball: CrowdBall, playing: boolean): void {
        const { shot, close } = this;
        shot.ago += dt;
        if (!playing) {
            shot.ago = 9;
            return;
        }
        const end = Math.sign(ball.vx);
        const left = end * this.hx - ball.x;
        const wide = Math.abs(ball.y + (ball.vy * left) / (ball.vx || 1));
        if (Math.abs(ball.vx) > CROWD.shotSpeed && wide < CROWD.closeWide && Math.abs(left) < CROWD.shotRange) {
            shot.end = end;
            shot.ago = 0;
        } else if (
            shot.ago < 0.3 &&
            Math.abs(ball.y) < CROWD.closeWide &&
            shot.end * ball.x > this.hx - CROWD.closeStop &&
            shot.end * ball.vx < CROWD.shotSpeed / 2
        ) {
            shot.ago = 9;
            close.end = shot.end;
            close.t = 0;
            close.rise = CROWD.closeRise + CROWD.closeRiseMood * this.mood;
        }
    }

    /** The end of the match. Still is for reduced motion: only the colours change, once. */
    celebrate(dt: number, still: boolean): void {
        const { seats, count, end, owner, random, life, side, rise, joys, bytes, places, ql } = this;
        if (!end.on) return;
        end.t += dt;
        const { winner, byGoal, t } = end;
        end.party = still ? 0 : smooth(t / 1.5) * (winner === null ? 0.35 : 1);
        const turn = 1 - Math.exp(-dt * 3.5);
        const riseRate = 1 - Math.exp(-dt * 9);
        for (let c = 0; c < seats; c++) {
            if (this.hasAisleColumns && this.isAisleCol[c] === 1) {
                continue;
            }
            const far = (winner === 0 ? places[c].round : 2 * ql - places[c].round) / (2 * ql);
            const angle = ((c + 0.5) / seats) * CROWD.winWaves - t * CROWD.winWaveSpeed;
            const beat = 0.5 + 0.5 * Math.sin(angle * Math.PI * 2);
            const beatPow = beat ** 1.5;
            for (let r = 0; r < ROWS; r++) {
                const k = r * seats + c;
                const lively = still ? 0 : LIVELY[r];
                // The colour reaches the back rows too, where nothing else moves.
                const change = Math.max(still ? 1 : 0.35, lively);
                const wait = still ? 0 : (byGoal ? far : random[k]) * CROWD.winSpread;
                const here = smooth((t - wait) / 0.7);
                const lost = winner !== null && owner[k] !== winner;
                const stays = lost && random[(k * 11) % count] < CROWD.winStay;
                const bob = still ? 0.5 : beatPow * (0.75 + 0.25 * random[k]);
                const joining = stays ? 0 : here * (winner === null ? 0.6 : 1);
                const want = Math.max(joining * (CROWD.winLight + 0.35 * bob), lost ? 0.04 : 0.35);
                const lean = joining * bob * lively;
                const nextJoy = joys[k] + (joining - joys[k]) * turn * change;
                const nextLife = life[k] + (want - life[k]) * turn * change;
                const nextRise = rise[k] + (lean - rise[k]) * riseRate;
                const targetSide = winner === null || stays || here < 0.3 ? owner[k] : winner;
                const nextSide = side[k] + (targetSide - side[k]) * turn * change;

                joys[k] = nextJoy;
                life[k] = nextLife;
                rise[k] = nextRise;
                side[k] = nextSide;

                const o = k * 4;
                bytes[o] = nextLife * 255;
                bytes[o + 1] = nextSide * 255;
                bytes[o + 2] = nextRise * 255;
                bytes[o + 3] = nextJoy * 255;
            }
        }
        this.dirty = true;
    }

    private gap(c: number, ball: CrowdBall): number {
        return Math.hypot(this.places[c].x - ball.x, this.places[c].y - ball.y);
    }

    private generation(ball: CrowdBall): void {
        const { seats, alive, next, owner, random, places, hx, genTeamSplitScaleX } = this;
        // Louder when the ball is close to a goal.
        const near = Math.max(0, 1 - (hx - Math.abs(ball.x)) / 260);
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < seats; c++) {
                let n = 0;
                let blue = 0;
                for (let y = -1; y <= 1; y++) {
                    const row = r + y;
                    if (row < 0 || row >= ROWS) continue;
                    for (let x = -1; x <= 1; x++) {
                        if (!x && !y) continue;
                        const k = row * seats + ((c + x + seats) % seats);
                        if (alive[k]) {
                            n++;
                            blue += owner[k];
                        }
                    }
                }
                const k = r * seats + c;
                if (this.hasAisleColumns && this.isAisleCol[c] === 1) {
                    next[k] = 0;
                    if (this.rng() < 0.16) {
                        owner[k] = places[c].x / genTeamSplitScaleX + this.push + (random[k] - 0.5) * 0.34 > 0 ? 1 : 0;
                    }
                    continue;
                }
                next[k] = n === 3 || (n === 2 && alive[k]) ? 1 : 0;
                // Newborns join their parents' side, and the front line follows the attack.
                if (next[k] && !alive[k]) owner[k] = blue >= 2 ? 1 : 0;
                if (this.rng() < 0.16) {
                    owner[k] = places[c].x / genTeamSplitScaleX + this.push + (random[k] - 0.5) * 0.34 > 0 ? 1 : 0;
                }
            }
        }
        this.alive = next;
        this.next = alive;

        // Life settles into still shapes, so a few fans always start something new, mostly near the ball.
        const starts = CROWD.starts + near * CROWD.startsNearGoal + this.mood * CROWD.moodStarts;
        for (let j = 0; j < starts; j++) {
            let c = Math.floor(this.rng() * seats);
            if (this.rng() < 0.35 + near * 0.3) {
                for (let q = 0; q < 6; q++) {
                    const d = Math.floor(this.rng() * seats);
                    if (this.gap(d, ball) < this.gap(c, ball)) c = d;
                }
            }
            const r = Math.floor(this.rng() ** 1.5 * (ROWS - 3));
            for (let y = 0; y < 3; y++) {
                for (let x = 0; x < 4; x++) {
                    const col = (c + x) % seats;
                    if (this.rng() < 0.5 && !(this.hasAisleColumns && this.isAisleCol[col] === 1)) {
                        this.alive[(r + y) * seats + col] = 1;
                    }
                }
            }
        }
    }

    private writeAll(): void {
        const { count, bytes, life, side, rise, joys } = this;
        for (let i = 0; i < count; i++) {
            bytes[i * 4] = life[i] * 255;
            bytes[i * 4 + 1] = side[i] * 255;
            bytes[i * 4 + 2] = rise[i] * 255;
            bytes[i * 4 + 3] = joys[i] * 255;
        }
        this.dirty = true;
    }
}
