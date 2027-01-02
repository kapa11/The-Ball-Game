/*
  Everything about how the crowd looks and moves that is worth tuning, for both the
  shader (shaders/crowd.glsl) and the Game of Life behind it (Crowd.ts).

  Distances are in pitch units: the pitch is 1050 by 680, and a seat is 13.
*/

/** Seats once round the ground. */
export const SEATS = 284;
export const SEAT_SPACING = 12.99875;
const ROW = 13;
const WALKWAY = 12;

/** Rows in the first and second tier. */
const FIRST_ROWS = 4;
const SECOND_ROWS = 5;

export const CROWD = {
    // ---- The third tier. All of these are in rows, counted from its front.
    /** Rows in full light. */
    thirdLitRows: 6,
    /** Rows after those, over which the light fades to black. */
    thirdFadeRows: 9,
    /** How much it moves at the front, next to the other tiers' 1. */
    thirdMove: 0.7,
    /** Where the last movement stops. Has to be before the light is gone. */
    thirdStillRow: 11,
    /** Where the window cuts the third tier off, it fades out over this distance instead. */
    windowFade: 22,

    // ---- Small movements, all the time.
    /** How far fans shift about in their seats, and how quickly (1 is about once every 3 seconds). */
    sway: 1.25,
    swayPace: 1.3,
    /** How far fans lean in when they are excited. */
    lean: 1.6,
    /** The share of fans who hold up a light, and how much of the time they don't (0 to 1). */
    lights: 0.14,
    lightRest: 0.965,

    // ---- The Game of Life. A fan who is alive is lit.
    /** Seconds between generations. */
    generation: 0.23,
    /** Groups of fans that start something new each generation, and how many more near a goal. */
    starts: 20,
    startsNearGoal: 18,
    /** How fast a fan lights up and goes dark, per second. Higher is snappier; too high looks like flashing. */
    lightUp: 5,
    goDark: 2.7,

    // ---- Reactions.
    /** The ball: how far away fans notice it, how much they light up, and how much they lean. */
    ballReach: 270,
    ballLight: 0.48,
    ballLean: 0.7,
    /** A shot: how fast the ball must be, how far out it counts, and how much the stand behind the goal lights up. */
    shotSpeed: 150,
    shotRange: 460,
    shotLight: 0.55,
    /** A goal: how much the scorers' fans light up, and for how many seconds. */
    goalLight: 0.52,
    goalSeconds: 6.5,
    /**
     * Fans on the other side take the scorers' colour for this many seconds, then go back one by
     * one over the next few. Play starts again after 4, so most are back by then. However big the
     * goal is, only the cheering lasts longer.
     */
    goalColour: 2,
    goalColourBack: 2.1,
    /** A Mexican wave: chance per second when play is quiet, and how much fans light up as it passes. */
    waveChance: 0.14,
    waveLight: 0.6,

    // ---- What an excited crowd adds to all that. crowdMood.ts says how excited it is.
    /** Seconds for the mood to change most of the way. */
    moodSeconds: 3,
    /** The share of fans who are on their feet, how high, and how much of that shows as light. */
    moodUp: 0.5,
    moodLean: 0.75,
    moodLight: 0.36,
    /** How far towards the end-of-match jump they get. */
    moodJump: 0.6,
    /** Seconds taken off each generation, and more groups that start something new. */
    moodGeneration: 0.05,
    moodStarts: 10,
    /** More sway, and more fans holding up a light. */
    moodSway: 0.45,
    moodLights: 0.22,
    /** A bigger goal: seconds more, and how strongly the cheer keeps rolling round the ground. */
    bigGoalSeconds: 3.5,
    bigGoalRoll: 1,

    // ---- A close call: a shot that hits the frame, just misses, or is stopped near the line.
    /** How wide of the middle of the goal still counts. The posts are at 60. */
    closeWide: 135,
    /** How far from the line it can be stopped. */
    closeStop: 130,
    /** How much the stand behind that goal rises, and how much more in a tense match. */
    closeRise: 0.7,
    closeRiseMood: 0.3,
    /** Seconds until it has sunk back. */
    closeSeconds: 2.6,

    // ---- The end of the match.
    /** Seconds for the winners' colour to get all the way round. */
    winSpread: 1.5,
    /** The share of the other side's fans who stay in their seats, dark and still. */
    winStay: 0.16,
    /** Waves round the ground at once, and how many pass a seat each second. */
    winWaves: 5,
    winWaveSpeed: 0.75,
    /** How high fans jump, next to how far they normally lean, and how lit they are. */
    winJump: 1.9,
    winLight: 0.6,
    winLights: 0.4,
    /** How much darker the pitch gets. The players and the ball don't. */
    winDusk: 0.38,
};

/** How long the end of a match is shown before the results, in seconds. */
export const WIN_SECONDS = 5;
export const DRAW_SECONDS = 3.5;

export const SECOND_END_ROW = FIRST_ROWS + SECOND_ROWS;
export const ROWS = SECOND_END_ROW + CROWD.thirdLitRows + CROWD.thirdFadeRows;

const CROWD_FLOAT_DEFINES = Object.entries({
    ROW,
    WALK: WALKWAY,
    FIRST_END: FIRST_ROWS * ROW,
    SECOND_END: SECOND_END_ROW * ROW,
    THIRD_LIT: CROWD.thirdLitRows * ROW,
    THIRD_FADE: CROWD.thirdFadeRows * ROW,
    THIRD_MOVE: CROWD.thirdMove,
    THIRD_STILL: CROWD.thirdStillRow * ROW,
    WINDOW_FADE: CROWD.windowFade,
    SWAY: CROWD.sway,
    SWAY_PACE: CROWD.swayPace,
    LEAN: CROWD.lean,
    LIGHTS: CROWD.lights,
    MOOD_SWAY: CROWD.moodSway,
    MOOD_JUMP: CROWD.moodJump,
    MOOD_LIGHTS: CROWD.moodLights,
    WIN_JUMP: CROWD.winJump,
    WIN_LIGHTS: CROWD.winLights,
    LIGHT_REST: CROWD.lightRest,
})
    .map(([name, value]) => `const float ${name} = ${value.toFixed(4)};`)
    .join("\n");

/** Builds the GLSL crowd configuration defines using the active field's seat count. */
export function buildCrowdDefines(seats: number = SEATS): string {
    const resolvedSeats =
        Number.isSafeInteger(seats) && seats > 0 ? seats : SEATS;
    return `\nconst int SEATS = ${resolvedSeats}, ROWS = ${ROWS};\n${CROWD_FLOAT_DEFINES}\n`;
}

/** Default RegularField crowd defines (284 seats). */
export const crowdDefines = buildCrowdDefines(SEATS);
