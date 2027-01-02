import { Graphics } from "pixi.js";
import { DEFAULT_FIELD_VISUAL } from "./field/createFieldVisualDefinition";
import type { FieldVisualDefinition } from "./field/FieldVisualDefinition";

export class FieldRenderer extends Graphics {

    static readonly GRASS_COLOR = 0x4c8527;
    static readonly LINE_COLOR = 0xffffff;
    static readonly LINE_WIDTH = 3;

    private readonly visual: FieldVisualDefinition;

    constructor(visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL) {
        super();
        this.visual = visual;

        this.drawGrass();
        this.drawPitchMarkings();
    }

    private tracePitch(): this {
        const { pitch, goals } = this.visual;
        const left = pitch.left;
        const right = pitch.right;
        const top = pitch.top;
        const bottom = pitch.bottom;
        const goalTop = goals.topY;
        const goalBottom = goals.bottomY;
        const depth = goals.depth;
        const r = pitch.cornerRadius;

        this
            .moveTo(left + r, top)

            .lineTo(right - r, top)
            .arc(right - r, top + r, r, -Math.PI / 2, 0)

            .lineTo(right, goalTop)

            .lineTo(right + depth, goalTop)
            .lineTo(right + depth, goalBottom)
            .lineTo(right, goalBottom)

            .lineTo(right, bottom - r)
            .arc(right - r, bottom - r, r, 0, Math.PI / 2)

            .lineTo(left + r, bottom)
            .arc(left + r, bottom - r, r, Math.PI / 2, Math.PI)

            .lineTo(left, goalBottom)

            .lineTo(left - depth, goalBottom)
            .lineTo(left - depth, goalTop)
            .lineTo(left, goalTop)

            .lineTo(left, top + r)
            .arc(left + r, top + r, r, Math.PI, Math.PI * 1.5);

        return this;
    }

    private drawGrass() {
        const { pitch, markings } = this.visual;
        this
            .tracePitch()
            .fill({ color: FieldRenderer.GRASS_COLOR });

        // Alternate mowing stripes (skip safely when stripes are disabled or invalid)
        const stripeWidth = markings.mowingStripeWidth;
        if (!Number.isFinite(stripeWidth) || stripeWidth <= 0) {
            return;
        }

        for (
            let x = pitch.left;
            x < pitch.right;
            x += stripeWidth * 2
        ) {
            this
                .traceStripe(x, Math.min(pitch.right, x + stripeWidth))
                .fill({
                    color: 0x5b9434,
                    alpha: 1
                });
        }
    }

    /** A stripe from top to bottom, with its ends following the rounded corners. */
    private traceStripe(fromX: number, toX: number): this {
        const { pitch } = this.visual;
        const top = pitch.top;
        const bottom = pitch.bottom;
        const upper: { x: number; y: number }[] = [];
        const lower: { x: number; y: number }[] = [];
        for (let x = fromX; x <= toX; x++) {
            const inset = pitch.cornerInsetAtX(x);
            upper.push({ x, y: top + inset });
            lower.push({ x, y: bottom - inset });
        }
        return this.poly([...upper, ...lower.reverse()]);
    }

    private drawPitchMarkings() {
        this.drawBoundary();
        this.drawHalfwayLine();
        this.drawCentreCircle();
        this.drawPenaltyAreas();
        this.drawGoalAreas();
        this.drawPenaltySpots();
        this.drawGoalPosts();
    }

    private drawBoundary() {
        this
            .tracePitch()
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });
    }

    private drawHalfwayLine() {
        const { pitch } = this.visual;

        this
            .moveTo(pitch.centerX, pitch.top)
            .lineTo(pitch.centerX, pitch.bottom)
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });
    }

    private drawCentreCircle() {
        const { pitch, markings } = this.visual;

        // Centre Circle
        this
            .circle(
                pitch.centerX,
                pitch.centerY,
                markings.centreCircleRadius
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });

        // Centre Spot
        this
            .circle(pitch.centerX, pitch.centerY, 3)
            .fill({
                color: FieldRenderer.LINE_COLOR
            });
    }

    private drawPenaltyAreas() {
        const { pitch, markings } = this.visual;
        const top = pitch.top + (pitch.height - markings.penaltyAreaWidth) / 2;

        // Left Penalty Area
        this
            .rect(
                pitch.left,
                top,
                markings.penaltyAreaDepth,
                markings.penaltyAreaWidth
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });

        // Right Penalty Area
        this
            .rect(
                pitch.right - markings.penaltyAreaDepth,
                top,
                markings.penaltyAreaDepth,
                markings.penaltyAreaWidth
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });
    }

    private drawGoalAreas() {
        const { pitch, markings } = this.visual;
        const top = pitch.top + (pitch.height - markings.goalAreaWidth) / 2;

        // Left Goal Area
        this
            .rect(
                pitch.left,
                top,
                markings.goalAreaDepth,
                markings.goalAreaWidth
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });

        // Right Goal Area
        this
            .rect(
                pitch.right - markings.goalAreaDepth,
                top,
                markings.goalAreaDepth,
                markings.goalAreaWidth
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });

        const centreY = pitch.centerY;
        const arcRadius = markings.penaltyArcRadius;
        const halfAngle = markings.penaltyArcHalfAngleRad;

        // Left D
        const leftPenaltyCentreX = pitch.left + markings.penaltySpotDistance;
        const startAngle = -halfAngle;
        const endAngle = halfAngle;

        this
            .moveTo(
                leftPenaltyCentreX + Math.cos(startAngle) * arcRadius,
                centreY + Math.sin(startAngle) * arcRadius
            )
            .arc(
                leftPenaltyCentreX,
                centreY,
                arcRadius,
                startAngle,
                endAngle
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });

        // Right D
        const rightPenaltyCentreX = pitch.right - markings.penaltySpotDistance;
        const rightStart = Math.PI - halfAngle;
        const rightEnd = Math.PI + halfAngle;

        this
            .moveTo(
                rightPenaltyCentreX + Math.cos(rightStart) * arcRadius,
                centreY + Math.sin(rightStart) * arcRadius
            )
            .arc(
                rightPenaltyCentreX,
                centreY,
                arcRadius,
                rightStart,
                rightEnd
            )
            .stroke({
                color: FieldRenderer.LINE_COLOR,
                width: FieldRenderer.LINE_WIDTH
            });
    }

    private drawPenaltySpots() {
        const { pitch, markings } = this.visual;
        const centreY = pitch.centerY;

        // Left Spot
        this
            .circle(
                pitch.left + markings.penaltySpotDistance,
                centreY,
                3
            )
            .fill({
                color: FieldRenderer.LINE_COLOR
            });

        // Right Spot
        this
            .circle(
                pitch.right - markings.penaltySpotDistance,
                centreY,
                3
            )
            .fill({
                color: FieldRenderer.LINE_COLOR
            });
    }

    private drawGoalPosts() {
        const { goals } = this.visual;
        const left = goals.leftLineX;
        const right = goals.rightLineX;
        const topPostY = goals.topY;
        const bottomPostY = goals.bottomY;
        const postRadius = goals.postRadius;

        // Left Top
        this
            .circle(left, topPostY, postRadius)
            .fill({ color: FieldRenderer.LINE_COLOR });

        // Left Bottom
        this
            .circle(left, bottomPostY, postRadius)
            .fill({ color: FieldRenderer.LINE_COLOR });

        // Right Top
        this
            .circle(right, topPostY, postRadius)
            .fill({ color: FieldRenderer.LINE_COLOR });

        // Right Bottom
        this
            .circle(right, bottomPostY, postRadius)
            .fill({ color: FieldRenderer.LINE_COLOR });
    }
}
