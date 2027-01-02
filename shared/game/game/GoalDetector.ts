import { Ball } from "../objects/Ball.ts";
import { DEFAULT_PLAY_FIELD } from "../objects/createField.ts";
import type { GoalSide, PlayField } from "../objects/PlayField.ts";

export class GoalDetector {

    static checkGoal(
        ball: Ball,
        field: PlayField = DEFAULT_PLAY_FIELD
    ): GoalSide | null {
        return field.checkGoal(ball);
    }
}
