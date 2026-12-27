import type { Seat } from "../scene/BallScene";
import type { computeMatchOutcome } from "./MatchHistoryPanel";

type Outcome = ReturnType<typeof computeMatchOutcome>;

export const OUTCOME_TITLES: Record<Outcome, string> = {
    WIN: "You won",
    LOSS: "You lost",
    DRAW: "It’s a draw",
    ABANDONED: "Match abandoned",
    PLAYING: "Still being played",
};

/** A panel on the ball for every goal, brighter for the winning team. */
export function goalPanels(red: number, blue: number): Seat[] {
    return [
        ...Array.from({ length: red }, (): Seat => ({ team: 1, state: red >= blue ? 2 : 1 })),
        ...Array.from({ length: blue }, (): Seat => ({ team: 2, state: blue >= red ? 2 : 1 })),
    ];
}
