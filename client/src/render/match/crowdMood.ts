import type { SimulationSnapshot } from "../../../../shared/game/game/SimulationSnapshot.ts";

/*
  How excited the crowd should be, worked out from the score, the goal target and the
  clock alone. So everyone in the match sees about the same crowd, also after rejoining.

  Two things excite a crowd: how much the next goal could change, and how much the last
  one just did. All results are 0 (the crowd's normal level) to 1.
*/

const MOOD = {
    // ---- Between goals. How close the match is, by the size of the lead.
    level: 1,
    oneGoalLead: 0.85,
    twoGoalLead: 0.35,
    // What a close match adds, before that.
    perGoal: 0.1,
    goalsCounted: 5,
    lastMinutes: 0.4,
    matchPoint: 0.25,

    // ---- A goal, by what it did.
    equaliser: 0.85,
    takesLead: 0.7,
    /** Still behind, but only by one. */
    closesIn: 0.55,
    twoAhead: 0.35,
    /** Any other goal. */
    ordinary: 0.15,
    // What makes it bigger.
    lateGoal: 0.25,
    bringsMatchPoint: 0.15,
    lateGoalThatExtendsLead: 0,

    /** When the last minutes start: this many seconds, or this share of a short match. */
    lateSeconds: 90,
    lateShare: 0.35,
};

type Match = Pick<
    SimulationSnapshot,
    "score" | "goalLimit" | "durationSeconds" | "remainingSeconds"
>;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** 0 until the last minutes, then up to 1 at the end. */
function lateness(match: Match): number {
    const last = Math.min(MOOD.lateSeconds, match.durationSeconds * MOOD.lateShare);
    return clamp01(1 - match.remainingSeconds / last);
}

/** The mood between goals. */
export function matchMood(match: Match): number {
    const { left, right } = match.score;
    const close = [MOOD.level, MOOD.oneGoalLead, MOOD.twoGoalLead][Math.abs(left - right)] ?? 0;
    const matchPoint = match.goalLimit > 1 && Math.max(left, right) >= match.goalLimit - 1;
    return clamp01(
        close *
            (MOOD.perGoal * Math.min(MOOD.goalsCounted, left + right) +
                MOOD.lastMinutes * lateness(match) +
                (matchPoint ? MOOD.matchPoint : 0))
    );
}

/** How big a goal was. The score already includes it. */
export function goalSize(team: "RED" | "BLUE", match: Match): number {
    const { left, right } = match.score;
    const own = team === "RED" ? left : right;
    const lead = team === "RED" ? left - right : right - left;
    const base =
        lead === 0 ? MOOD.equaliser
        : lead === 1 ? MOOD.takesLead
        : lead === -1 ? MOOD.closesIn
        : lead === 2 ? MOOD.twoAhead
        : MOOD.ordinary;
    const late = lateness(match) * (lead > 1 ? MOOD.lateGoalThatExtendsLead : MOOD.lateGoal);
    const matchPoint = own === match.goalLimit - 1 && lead <= 2 ? MOOD.bringsMatchPoint : 0;
    return clamp01(base + late + matchPoint);
}
