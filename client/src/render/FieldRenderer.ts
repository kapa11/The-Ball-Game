import { Graphics } from "pixi.js";
import { DEFAULT_FIELD_VISUAL } from "./field/createFieldVisualDefinition";
import type { FieldVisualDefinition } from "./field/FieldVisualDefinition";
import {
    computeEllipticalCurvedMarkingGeometry,
    type CubicBezierSegment,
} from "./stadium/ellipticalPixiGeometry";
import { TEAM_COLOURS } from "./teamColours";

export class FieldRenderer extends Graphics {

    static readonly GRASS_COLOR = 0x4c8527;
    static readonly LINE_COLOR = 0xffffff;
    static readonly LINE_WIDTH = 3;

    // Galaxy11-inspired elliptical pitch palette (deep emerald futuristic turf,
    // silver-white outer elliptical boundary, electric-cyan interior markings).
    static readonly ELLIPTICAL_TURF_DARK = 0x163d31;
    static readonly ELLIPTICAL_TURF_LIGHT = 0x1c4b3c;
    static readonly ELLIPTICAL_BOUNDARY_COLOR = 0xd6eaf8;
    static readonly ELLIPTICAL_MARKING_COLOR = 0x28e5ff;

    private readonly visual: FieldVisualDefinition;

    constructor(visual: FieldVisualDefinition = DEFAULT_FIELD_VISUAL) {
        super();
        this.visual = visual;

        if (visual.shape === "ellipse" && visual.elliptical) {
            this.drawEllipticalPitch();
            return;
        }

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

    // ---------- EllipticalField (Galaxy11-inspired oval pitch) ----------

    private traceBeziers(
        target: Graphics,
        segments: readonly CubicBezierSegment[]
    ): Graphics {
        if (segments.length === 0) return target;
        target.moveTo(segments[0].x0, segments[0].y0);
        for (const seg of segments) {
            target.bezierCurveTo(
                seg.cp1x,
                seg.cp1y,
                seg.cp2x,
                seg.cp2y,
                seg.x1,
                seg.y1
            );
        }
        return target;
    }

    private drawEllipticalPitch(): void {
        const g = computeEllipticalCurvedMarkingGeometry(this.visual);
        const { markings, goals } = this.visual;
        const cx = g.centerX;
        const cy = g.centerY;

        // 1. Native elliptical deep-emerald base turf.
        this.ellipse(cx, cy, g.radiusX, g.radiusY).fill({
            color: FieldRenderer.ELLIPTICAL_TURF_DARK,
        });

        // 2. Mowing stripes + subtle concentric elliptical turf sheen clipped by a
        // native Pixi ellipse mask (zero polygonal boundary approximation).
        const stripeWidth = markings.mowingStripeWidth;
        if (Number.isFinite(stripeWidth) && stripeWidth > 0) {
            const stripeMask = new Graphics();
            stripeMask.ellipse(cx, cy, g.radiusX, g.radiusY).fill({ color: 0xffffff });
            const stripeLayer = new Graphics();
            for (
                let x = g.leftGoalLineX;
                x < g.rightGoalLineX;
                x += stripeWidth * 2
            ) {
                const w = Math.min(stripeWidth, g.rightGoalLineX - x);
                stripeLayer
                    .rect(x, cy - g.radiusY - 2, w, g.radiusY * 2 + 4)
                    .fill({ color: FieldRenderer.ELLIPTICAL_TURF_LIGHT });
            }
            // Subtle concentric futuristic oval turf contours.
            for (const f of [0.82, 0.62, 0.42]) {
                stripeLayer
                    .ellipse(cx, cy, g.radiusX * f, g.radiusY * f)
                    .stroke({ color: 0x26614f, width: 1.5, alpha: 0.22 });
            }
            stripeLayer.mask = stripeMask;
            this.addChild(stripeMask);
            this.addChild(stripeLayer);
        }

        // 3. Markings & recessed goal pockets rendered crisp on top of masked turf.
        const overlay = new Graphics();
        const lineW = FieldRenderer.LINE_WIDTH;
        const markCol = FieldRenderer.ELLIPTICAL_MARKING_COLOR;
        const edgeCol = FieldRenderer.ELLIPTICAL_BOUNDARY_COLOR;

        // Recessed goal pocket interiors & subtle net grids (covers the tiny ellipse
        // cap behind each straight chord goal line so grass clips cleanly at the chord).
        const pocketDepth = goals.depth;
        const pocketH = goals.width;
        const drawGoalPocket = (
            x0: number,
            lineX: number,
            teamColor: number
        ) => {
            overlay
                .rect(x0, g.goalTopY, pocketDepth, pocketH)
                .fill({ color: 0x0e1822, alpha: 0.96 });
            // Fine net cord mesh
            const step = 9;
            for (let gx = x0 + step; gx < x0 + pocketDepth; gx += step) {
                overlay
                    .moveTo(gx, g.goalTopY + 1)
                    .lineTo(gx, g.goalBottomY - 1)
                    .stroke({ color: teamColor, width: 1, alpha: 0.28 });
            }
            for (let gy = g.goalTopY + step; gy < g.goalBottomY; gy += step) {
                overlay
                    .moveTo(x0 + 1, gy)
                    .lineTo(x0 + pocketDepth - 1, gy)
                    .stroke({ color: teamColor, width: 1, alpha: 0.28 });
            }
            // Recessed U-shaped goal frame walls
            const backX = x0 === lineX ? lineX + pocketDepth : lineX - pocketDepth;
            overlay
                .moveTo(lineX, g.goalTopY)
                .lineTo(backX, g.goalTopY)
                .lineTo(backX, g.goalBottomY)
                .lineTo(lineX, g.goalBottomY)
                .stroke({ color: teamColor, width: 2.5 });
        };

        drawGoalPocket(g.leftGoalBackX, g.leftGoalLineX, TEAM_COLOURS.RED);
        drawGoalPocket(g.rightGoalLineX, g.rightGoalLineX, TEAM_COLOURS.BLUE);

        // Halfway line & centre circle + kickoff spot.
        overlay
            .moveTo(cx, cy - g.radiusY)
            .lineTo(cx, cy + g.radiusY)
            .stroke({ color: markCol, width: 2.2, alpha: 0.85 });
        overlay
            .circle(cx, cy, g.centreCircleRadius)
            .stroke({ color: markCol, width: lineW, alpha: 0.92 });
        overlay.circle(cx, cy, 4).fill({ color: edgeCol });

        // Curved penalty areas (native Pixi arcs clipped analytically to the ellipse).
        const penA = g.penaltyAreaHalfAngle;
        overlay
            .moveTo(
                g.leftGoalLineX + Math.cos(-penA) * g.penaltyAreaRadius,
                cy + Math.sin(-penA) * g.penaltyAreaRadius
            )
            .arc(g.leftGoalLineX, cy, g.penaltyAreaRadius, -penA, penA)
            .stroke({ color: markCol, width: 2.4, alpha: 0.9 });
        overlay
            .moveTo(
                g.rightGoalLineX + Math.cos(Math.PI - penA) * g.penaltyAreaRadius,
                cy + Math.sin(Math.PI - penA) * g.penaltyAreaRadius
            )
            .arc(
                g.rightGoalLineX,
                cy,
                g.penaltyAreaRadius,
                Math.PI - penA,
                Math.PI + penA
            )
            .stroke({ color: markCol, width: 2.4, alpha: 0.9 });

        // Curved goal areas (native Pixi arcs clipped analytically to the ellipse).
        const goalA = g.goalAreaHalfAngle;
        overlay
            .moveTo(
                g.leftGoalLineX + Math.cos(-goalA) * g.goalAreaRadius,
                cy + Math.sin(-goalA) * g.goalAreaRadius
            )
            .arc(g.leftGoalLineX, cy, g.goalAreaRadius, -goalA, goalA)
            .stroke({ color: markCol, width: 2.0, alpha: 0.82 });
        overlay
            .moveTo(
                g.rightGoalLineX + Math.cos(Math.PI - goalA) * g.goalAreaRadius,
                cy + Math.sin(Math.PI - goalA) * g.goalAreaRadius
            )
            .arc(
                g.rightGoalLineX,
                cy,
                g.goalAreaRadius,
                Math.PI - goalA,
                Math.PI + goalA
            )
            .stroke({ color: markCol, width: 2.0, alpha: 0.82 });

        // Penalty spots & curved penalty D arcs outside the curved penalty areas.
        const dA = g.penaltyArcHalfAngle;
        if (dA > 0) {
            overlay
                .moveTo(
                    g.leftPenaltySpotX + Math.cos(-dA) * g.penaltyArcRadius,
                    cy + Math.sin(-dA) * g.penaltyArcRadius
                )
                .arc(g.leftPenaltySpotX, cy, g.penaltyArcRadius, -dA, dA)
                .stroke({ color: markCol, width: 2.2, alpha: 0.9 });
            overlay
                .moveTo(
                    g.rightPenaltySpotX + Math.cos(Math.PI - dA) * g.penaltyArcRadius,
                    cy + Math.sin(Math.PI - dA) * g.penaltyArcRadius
                )
                .arc(
                    g.rightPenaltySpotX,
                    cy,
                    g.penaltyArcRadius,
                    Math.PI - dA,
                    Math.PI + dA
                )
                .stroke({ color: markCol, width: 2.2, alpha: 0.9 });
        }
        overlay.circle(g.leftPenaltySpotX, cy, 3.2).fill({ color: edgeCol });
        overlay.circle(g.rightPenaltySpotX, cy, 3.2).fill({ color: edgeCol });

        // Straight chord goal lines matching EllipticalField exactly.
        overlay
            .moveTo(g.leftGoalLineX, g.goalTopY)
            .lineTo(g.leftGoalLineX, g.goalBottomY)
            .stroke({ color: edgeCol, width: 2.2, alpha: 0.92 });
        overlay
            .moveTo(g.rightGoalLineX, g.goalTopY)
            .lineTo(g.rightGoalLineX, g.goalBottomY)
            .stroke({ color: edgeCol, width: 2.2, alpha: 0.92 });

        // Exact open elliptical boundary arcs (4 cubic Béziers each, meeting the 4 goalposts).
        this.traceBeziers(overlay, g.topTouchlineSegments).stroke({
            color: edgeCol,
            width: lineW + 0.5,
        });
        this.traceBeziers(overlay, g.bottomTouchlineSegments).stroke({
            color: edgeCol,
            width: lineW + 0.5,
        });

        // Goalposts at exact ellipse/chord junctions.
        const postR = goals.postRadius;
        for (const [px, py] of [
            [g.leftGoalLineX, g.goalTopY],
            [g.leftGoalLineX, g.goalBottomY],
            [g.rightGoalLineX, g.goalTopY],
            [g.rightGoalLineX, g.goalBottomY],
        ] as const) {
            overlay.circle(px, py, postR).fill({ color: edgeCol });
        }

        this.addChild(overlay);
    }
}
