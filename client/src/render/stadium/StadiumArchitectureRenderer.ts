import { Container, Graphics } from "pixi.js";
import { TEAM_COLOURS } from "../teamColours";
import { buildEllipticalStructuralRibs } from "./ellipticalPixiGeometry";
import {
    createStadiumMetrics,
    type StadiumGeometryMetrics,
} from "./stadiumMetrics";

export { createStadiumMetrics, type StadiumGeometryMetrics };

/**
 * Renders the static top-down football stadium architecture around the pitch:
 * outer concrete shell, tiered seating decks, dividing aisles, pitch apron,
 * goal net meshes, LED advertising boards, technical benches, and floodlight pylons.
 *
 * Built once at initialization for zero per-frame geometry overhead.
 */
export class StadiumArchitectureRenderer extends Container {
    private readonly graphics: Graphics;
    private readonly metrics: StadiumGeometryMetrics;

    constructor(metrics: StadiumGeometryMetrics) {
        super();
        this.metrics = metrics;
        this.graphics = new Graphics();
        this.addChild(this.graphics);

        if (metrics.shape === "ellipse" && metrics.elliptical) {
            this.drawEllipticalStadium();
            return;
        }

        this.drawOuterGroundAndBowl();
        this.drawSeatingTiers();
        this.drawAislesAndSections();
        this.drawPitchApronAndDugouts();
        this.drawAdvertisingBoards();
        this.drawGoalNetBackdrop();
        this.drawFloodlightTowers();
    }

    private drawOuterGroundAndBowl(): void {
        const m = this.metrics;
        const g = this.graphics;

        // Deep stadium night surround
        g.rect(m.worldLeft - 80, m.worldTop - 80, m.worldWidth + 160, m.worldHeight + 160)
            .fill({ color: 0x070b09 });

        // Exterior stadium concrete roof rim / facade shadow
        g.roundRect(
            m.standOuterLeft - 20,
            m.standOuterTop - 20,
            m.standOuterRight - m.standOuterLeft + 40,
            m.standOuterBottom - m.standOuterTop + 40,
            78
        )
            .fill({ color: 0x11171b })
            .stroke({ color: 0x26323a, width: 4 });

        // Outer structural roof overhang ring
        g.roundRect(
            m.standOuterLeft,
            m.standOuterTop,
            m.standOuterRight - m.standOuterLeft,
            m.standOuterBottom - m.standOuterTop,
            66
        )
            .fill({ color: 0x161d22 })
            .stroke({ color: 0x33414c, width: 3 });

        // Structural steel roof ribs along North/South and East/West perimeter
        const northSouthCount = 12;
        const innerW = m.standOuterRight - m.standOuterLeft - 140;
        for (let i = 0; i <= northSouthCount; i++) {
            const x = m.standOuterLeft + 70 + (innerW * i) / northSouthCount;
            g.moveTo(x, m.standOuterTop - 16)
                .lineTo(x, m.standOuterTop + 18)
                .stroke({ color: 0x2b3740, width: 3 });
            g.moveTo(x, m.standOuterBottom + 16)
                .lineTo(x, m.standOuterBottom - 18)
                .stroke({ color: 0x2b3740, width: 3 });
        }

        const eastWestCount = 7;
        const innerH = m.standOuterBottom - m.standOuterTop - 140;
        for (let i = 0; i <= eastWestCount; i++) {
            const y = m.standOuterTop + 70 + (innerH * i) / eastWestCount;
            g.moveTo(m.standOuterLeft - 16, y)
                .lineTo(m.standOuterLeft + 18, y)
                .stroke({ color: 0x2b3740, width: 3 });
            g.moveTo(m.standOuterRight + 16, y)
                .lineTo(m.standOuterRight - 18, y)
                .stroke({ color: 0x2b3740, width: 3 });
        }
    }

    private drawSeatingTiers(): void {
        const m = this.metrics;
        const g = this.graphics;

        // Upper tier stepped concrete rows (6 concentric steps)
        const upperSteps = 6;
        for (let i = 0; i < upperSteps; i++) {
            const t = i / upperSteps;
            const left = m.standOuterLeft + (m.standMidLeft - m.standOuterLeft) * t;
            const right = m.standOuterRight - (m.standOuterRight - m.standMidRight) * t;
            const top = m.standOuterTop + (m.standMidTop - m.standOuterTop) * t;
            const bottom = m.standOuterBottom - (m.standOuterBottom - m.standMidBottom) * t;
            const radius = Math.max(24, 62 - t * 18);
            const shade = i % 2 === 0 ? 0x1a2229 : 0x202a33;

            g.roundRect(left, top, right - left, bottom - top, radius)
                .fill({ color: shade })
                .stroke({ color: 0x11171c, width: 1 });
        }

        // Mid-tier concourse walkway / fascia ring
        g.roundRect(
            m.standMidLeft,
            m.standMidTop,
            m.standMidRight - m.standMidLeft,
            m.standMidBottom - m.standMidTop,
            42
        )
            .fill({ color: 0x2a353e })
            .stroke({ color: 0x3f4e59, width: 2 });

        // Lower tier stepped concrete rows (6 concentric steps)
        const lowerStartLeft = m.standMidLeft + 12;
        const lowerStartRight = m.standMidRight - 12;
        const lowerStartTop = m.standMidTop + 12;
        const lowerStartBottom = m.standMidBottom - 12;

        const lowerSteps = 6;
        for (let i = 0; i < lowerSteps; i++) {
            const t = i / lowerSteps;
            const left = lowerStartLeft + (m.standInnerLeft - lowerStartLeft) * t;
            const right = lowerStartRight - (lowerStartRight - m.standInnerRight) * t;
            const top = lowerStartTop + (m.standInnerTop - lowerStartTop) * t;
            const bottom = lowerStartBottom - (lowerStartBottom - m.standInnerBottom) * t;
            const radius = Math.max(14, 34 - t * 18);
            const shade = i % 2 === 0 ? 0x1e2830 : 0x24303a;

            g.roundRect(left, top, right - left, bottom - top, radius)
                .fill({ color: shade })
                .stroke({ color: 0x12191e, width: 1 });
        }
    }

    private drawAislesAndSections(): void {
        const m = this.metrics;
        const g = this.graphics;

        // Vertical section stair aisles on North and South stands
        const nsAisleCount = 7;
        const usableW = m.standInnerRight - m.standInnerLeft - 60;
        for (let i = 0; i <= nsAisleCount; i++) {
            const x = m.standInnerLeft + 30 + (usableW * i) / nsAisleCount;
            // North stand aisle
            g.rect(x - 4, m.standOuterTop + 8, 8, m.standInnerTop - m.standOuterTop - 8)
                .fill({ color: 0x33404a, alpha: 0.9 });
            g.moveTo(x, m.standOuterTop + 10)
                .lineTo(x, m.standInnerTop - 2)
                .stroke({ color: 0xd4a72c, width: 1.5, alpha: 0.45 });

            // South stand aisle
            g.rect(x - 4, m.standInnerBottom, 8, m.standOuterBottom - m.standInnerBottom - 8)
                .fill({ color: 0x33404a, alpha: 0.9 });
            g.moveTo(x, m.standInnerBottom + 2)
                .lineTo(x, m.standOuterBottom - 10)
                .stroke({ color: 0xd4a72c, width: 1.5, alpha: 0.45 });
        }

        // Horizontal section stair aisles on West and East stands
        const ewAisleCount = 4;
        const usableH = m.standInnerBottom - m.standInnerTop - 60;
        for (let i = 0; i <= ewAisleCount; i++) {
            const y = m.standInnerTop + 30 + (usableH * i) / ewAisleCount;
            // West stand aisle
            g.rect(m.standOuterLeft + 8, y - 4, m.standInnerLeft - m.standOuterLeft - 8, 8)
                .fill({ color: 0x33404a, alpha: 0.9 });
            g.moveTo(m.standOuterLeft + 10, y)
                .lineTo(m.standInnerLeft - 2, y)
                .stroke({ color: 0xd4a72c, width: 1.5, alpha: 0.45 });

            // East stand aisle
            g.rect(m.standInnerRight, y - 4, m.standOuterRight - m.standInnerRight - 8, 8)
                .fill({ color: 0x33404a, alpha: 0.9 });
            g.moveTo(m.standInnerRight + 2, y)
                .lineTo(m.standOuterRight - 10, y)
                .stroke({ color: 0xd4a72c, width: 1.5, alpha: 0.45 });
        }

        // Inner stadium wall bordering the pitch apron
        g.roundRect(
            m.standInnerLeft,
            m.standInnerTop,
            m.standInnerRight - m.standInnerLeft,
            m.standInnerBottom - m.standInnerTop,
            16
        )
            .fill({ color: 0x1b2420 })
            .stroke({ color: 0x3a4852, width: 3 });
    }

    private drawPitchApronAndDugouts(): void {
        const m = this.metrics;
        const g = this.graphics;

        // Outer track / concrete perimeter inside the lower wall
        g.roundRect(
            m.apronLeft - 6,
            m.apronTop - 6,
            m.apronRight - m.apronLeft + 12,
            m.apronBottom - m.apronTop + 12,
            10
        ).fill({ color: 0x263529 });

        // Darker manicured grass run-off apron surrounding the pitch
        g.rect(
            m.apronLeft,
            m.apronTop,
            m.apronRight - m.apronLeft,
            m.apronBottom - m.apronTop
        ).fill({ color: 0x315c1d });

        // Subtle apron border framing the pitch
        g.rect(
            m.pitchLeft - 10,
            m.pitchTop - 10,
            m.pitchWidth + 20,
            m.pitchHeight + 20
        ).stroke({ color: 0x274c16, width: 2 });

        // Team dugouts / technical benches on the South touchline apron
        const dugoutY = m.pitchBottom + 14;
        const dugoutW = 96;
        const dugoutH = 14;
        const leftDugoutX = m.pitchCenterX - 165;
        const rightDugoutX = m.pitchCenterX + 69;

        // Red team dugout
        g.roundRect(leftDugoutX, dugoutY, dugoutW, dugoutH, 3)
            .fill({ color: 0x1b2026 })
            .stroke({ color: TEAM_COLOURS.RED, width: 2 });

        // Blue team dugout
        g.roundRect(rightDugoutX, dugoutY, dugoutW, dugoutH, 3)
            .fill({ color: 0x1b2026 })
            .stroke({ color: TEAM_COLOURS.BLUE, width: 2 });
    }

    private drawAdvertisingBoards(): void {
        const m = this.metrics;
        const g = this.graphics;

        const boardPalette = [0x14532d, 0x0f172a, 0x166534, 0x1e293b, 0x15803d, 0x0f172a];
        const boardThickness = 7;

        // North LED advertising boards
        const nsSegs = 12;
        const nsWidth = (m.apronRight - m.apronLeft) / nsSegs;
        for (let i = 0; i < nsSegs; i++) {
            const color = boardPalette[i % boardPalette.length];
            const x = m.apronLeft + i * nsWidth;
            g.rect(x + 1, m.apronTop - boardThickness - 2, nsWidth - 2, boardThickness)
                .fill({ color })
                .stroke({ color: 0x334155, width: 1 });
        }

        // South LED advertising boards
        for (let i = 0; i < nsSegs; i++) {
            const color = boardPalette[(i + 2) % boardPalette.length];
            const x = m.apronLeft + i * nsWidth;
            g.rect(x + 1, m.apronBottom + 2, nsWidth - 2, boardThickness)
                .fill({ color })
                .stroke({ color: 0x334155, width: 1 });
        }

        // West and East LED boards (above and below the goal areas)
        const ewSegs = 6;
        const ewHeight = (m.apronBottom - m.apronTop) / ewSegs;
        for (let i = 0; i < ewSegs; i++) {
            const color = boardPalette[(i + 1) % boardPalette.length];
            const y = m.apronTop + i * ewHeight;
            g.rect(m.apronLeft - boardThickness - 2, y + 1, boardThickness, ewHeight - 2)
                .fill({ color })
                .stroke({ color: 0x334155, width: 1 });
            g.rect(m.apronRight + 2, y + 1, boardThickness, ewHeight - 2)
                .fill({ color })
                .stroke({ color: 0x334155, width: 1 });
        }
    }

    private drawGoalNetBackdrop(): void {
        const m = this.metrics;
        const g = this.graphics;

        const goalTop = m.goalTop;
        const depth = m.goalDepth;
        const width = m.goalWidth;

        // Subtle exterior shadow around both goal frames so the pockets read clearly
        g.rect(m.pitchLeft - depth - 3, goalTop - 3, depth + 3, width + 6)
            .fill({ color: 0x162b10, alpha: 0.65 });
        g.rect(m.pitchRight, goalTop - 3, depth + 3, width + 6)
            .fill({ color: 0x162b10, alpha: 0.65 });
    }

    private drawFloodlightTowers(): void {
        const m = this.metrics;
        const g = this.graphics;

        for (const pos of m.floodlightPositions) {
            const angle = Math.atan2(
                m.pitchCenterY - pos.y,
                m.pitchCenterX - pos.x
            );
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);

            // Concrete pylon base
            g.circle(pos.x, pos.y, 24)
                .fill({ color: 0x1e293b })
                .stroke({ color: 0x475569, width: 3 });

            // Steel truss ring
            g.circle(pos.x, pos.y, 15)
                .fill({ color: 0x0f172a })
                .stroke({ color: 0x64748b, width: 2 });

            // Angled floodlight bank bar facing inward toward the pitch
            const perpX = -sin;
            const perpY = cos;
            const bankX = pos.x + cos * 14;
            const bankY = pos.y + sin * 14;
            const halfLen = 22;

            g.moveTo(bankX - perpX * halfLen, bankY - perpY * halfLen)
                .lineTo(bankX + perpX * halfLen, bankY + perpY * halfLen)
                .stroke({ color: 0x94a3b8, width: 8 });

            // Individual lamp housings along the bar
            for (let i = -2; i <= 2; i++) {
                const lx = bankX + perpX * (i * 9);
                const ly = bankY + perpY * (i * 9);
                g.circle(lx, ly, 3.2).fill({ color: 0xf8fafc });
            }
        }
    }

    // ---------- EllipticalField (Galaxy11-inspired enclosed oval amphitheatre) ----------

    private drawEllipticalStadium(): void {
        const m = this.metrics;
        const ell = m.elliptical!;
        const g = this.graphics;
        const cx = m.pitchCenterX;
        const cy = m.pitchCenterY;

        const apronRx = ell.apronRadiusX;
        const apronRy = ell.apronRadiusY;
        const bowlRx = ell.standInnerRadiusX;
        const bowlRy = ell.standInnerRadiusY;
        const outerRx = ell.standOuterRadiusX;
        const outerRy = ell.standOuterRadiusY;

        // 1. Deep night exterior surround.
        g.rect(
            m.worldLeft - 80,
            m.worldTop - 80,
            m.worldWidth + 160,
            m.worldHeight + 160
        ).fill({ color: 0x05080d });

        // 2. Outer futuristic titanium stadium canopy shell.
        g.ellipse(cx, cy, outerRx + 22, outerRy + 22)
            .fill({ color: 0x0e1520 })
            .stroke({ color: 0x3b4d63, width: 3.5 });

        g.ellipse(cx, cy, outerRx, outerRy)
            .fill({ color: 0x16202e })
            .stroke({ color: 0x9cb4c9, width: 3 });

        // Inner canopy cyan trim ring.
        g.ellipse(cx, cy, outerRx - 14, outerRy - 14)
            .fill({ color: 0x121a26 })
            .stroke({ color: 0x22d3ee, width: 2.2, alpha: 0.72 });

        // 3. Continuous three-tier elliptical seating bowl + two concourse decks
        // (drawn outside-in using native Pixi ellipses driven from Stage 5D tiers).
        const maxRadialX = outerRx - bowlRx - 14;
        const maxRadialY = outerRy - bowlRy - 14;
        const maxVisibleOffset = Math.min(maxRadialX, maxRadialY);

        const [lowerTier, middleTier, upperTier] = ell.tiers;

        // Upper tier stepped titanium rows inside canopy lip.
        const upperOuter = Math.min(upperTier.outerOffset, maxVisibleOffset);
        const upperSpan = Math.max(0, upperOuter - upperTier.innerOffset);
        const upperSteps = 5;
        for (let i = upperSteps - 1; i >= 0; i--) {
            const offset = upperTier.innerOffset + ((i + 1) / upperSteps) * upperSpan;
            g.ellipse(cx, cy, bowlRx + offset, bowlRy + offset)
                .fill({ color: i % 2 === 0 ? 0x141d29 : 0x192433 })
                .stroke({ color: 0x0c121b, width: 1 });
        }

        // Concourse 2 walkway + curved electric-cyan LED fascia ribbon.
        g.ellipse(
            cx,
            cy,
            bowlRx + upperTier.innerOffset,
            bowlRy + upperTier.innerOffset
        )
            .fill({ color: 0x233042 })
            .stroke({ color: 0x38bdf8, width: 2, alpha: 0.62 });

        // Middle tier stepped rows.
        const midSteps = middleTier.rowCount;
        const midSpan = middleTier.outerOffset - middleTier.innerOffset;
        for (let i = midSteps - 1; i >= 0; i--) {
            const offset = middleTier.innerOffset + ((i + 1) / midSteps) * midSpan;
            g.ellipse(cx, cy, bowlRx + offset, bowlRy + offset)
                .fill({ color: i % 2 === 0 ? 0x182332 : 0x1d2a3c })
                .stroke({ color: 0x0e1520, width: 1 });
        }

        // Concourse 1 walkway + curved electric-cyan LED fascia ribbon.
        g.ellipse(
            cx,
            cy,
            bowlRx + middleTier.innerOffset,
            bowlRy + middleTier.innerOffset
        )
            .fill({ color: 0x263549 })
            .stroke({ color: 0x28e5ff, width: 2.2, alpha: 0.72 });

        // Lower tier stepped rows.
        const lowSteps = lowerTier.rowCount;
        const lowSpan = lowerTier.outerOffset - lowerTier.innerOffset;
        for (let i = lowSteps - 1; i >= 0; i--) {
            const offset = lowerTier.innerOffset + ((i + 1) / lowSteps) * lowSpan;
            g.ellipse(cx, cy, bowlRx + offset, bowlRy + offset)
                .fill({ color: i % 2 === 0 ? 0x1b2738 : 0x213044 })
                .stroke({ color: 0x101824, width: 1 });
        }

        // 4. Sixteen radial access aisles projecting outward along exact elliptical normals.
        for (const aisle of ell.radialAisles) {
            // Note: stadiumMetrics uses y-down world coords matching PixiJS.
            const dirX = aisle.outerX - aisle.innerX;
            const dirY = aisle.outerY - aisle.innerY;
            const len = Math.hypot(dirX, dirY) || 1;
            const ux = dirX / len;
            const uy = dirY / len;
            const px = -uy;
            const py = ux;
            const usableLen = Math.min(len, maxVisibleOffset);
            const halfW = Math.max(4, aisle.width * 0.44);

            const x0 = aisle.innerX + ux * lowerTier.innerOffset;
            const y0 = aisle.innerY + uy * lowerTier.innerOffset;
            const x1 = aisle.innerX + ux * usableLen;
            const y1 = aisle.innerY + uy * usableLen;

            // Titanium stair corridor polygon
            g.poly([
                x0 - px * halfW,
                y0 - py * halfW,
                x0 + px * halfW,
                y0 + py * halfW,
                x1 + px * (halfW * 1.15),
                y1 + py * (halfW * 1.15),
                x1 - px * (halfW * 1.15),
                y1 - py * (halfW * 1.15),
            ]).fill({ color: 0x253345, alpha: 0.94 });

            // Subtle electric-cyan aisle edge handrails
            g.moveTo(x0 - px * halfW, y0 - py * halfW)
                .lineTo(x1 - px * (halfW * 1.15), y1 - py * (halfW * 1.15))
                .stroke({ color: 0x38bdf8, width: 1.1, alpha: 0.45 });
            g.moveTo(x0 + px * halfW, y0 + py * halfW)
                .lineTo(x1 + px * (halfW * 1.15), y1 + py * (halfW * 1.15))
                .stroke({ color: 0x38bdf8, width: 1.1, alpha: 0.45 });

            // Illuminated stair tread marks
            const stepInterval = 11;
            for (let s = stepInterval; s < usableLen - lowerTier.innerOffset; s += stepInterval) {
                const sx = x0 + ux * s;
                const sy = y0 + uy * s;
                const tw = halfW * 0.72;
                g.moveTo(sx - px * tw, sy - py * tw)
                    .lineTo(sx + px * tw, sy + py * tw)
                    .stroke({ color: 0x64748b, width: 1, alpha: 0.45 });
            }
        }

        // 5. Sixteen futuristic silver-titanium structural canopy ribs.
        const ribs = buildEllipticalStructuralRibs(m);
        for (const rib of ribs) {
            g.moveTo(rib.innerX, rib.innerY)
                .lineTo(rib.outerX, rib.outerY)
                .stroke({ color: 0x9fb8cf, width: 3.2, alpha: 0.55 });
            g.moveTo(rib.innerX, rib.innerY)
                .lineTo(rib.outerX, rib.outerY)
                .stroke({ color: 0xd9ecfa, width: 1.2, alpha: 0.75 });
        }

        // 6. Inner bowl titanium fascia parapet + primary continuous curved electric-cyan LED ribbon.
        g.ellipse(cx, cy, bowlRx + lowerTier.innerOffset, bowlRy + lowerTier.innerOffset)
            .stroke({ color: 0x475d75, width: 2.5 });
        g.ellipse(cx, cy, bowlRx, bowlRy)
            .fill({ color: 0x131d29 })
            .stroke({ color: 0x28e5ff, width: 3.4, alpha: 0.92 });
        g.ellipse(cx, cy, bowlRx - 4, bowlRy - 4)
            .stroke({ color: 0xbae6fd, width: 1.2, alpha: 0.65 });

        // 7. Independent continuous elliptical pitch apron (clears both recessed goal pockets).
        g.ellipse(cx, cy, apronRx, apronRy)
            .fill({ color: 0x0f1a24 })
            .stroke({ color: 0x1e3547, width: 2 });

        // Subtle architectural radial expansion lines across the titanium apron.
        for (const aisle of ell.radialAisles) {
            const cos = Math.cos(aisle.angle);
            const sin = Math.sin(aisle.angle);
            const x0 = cx + ell.pitchRadiusX * cos;
            const y0 = cy + ell.pitchRadiusY * sin;
            const x1 = cx + apronRx * cos;
            const y1 = cy + apronRy * sin;
            g.moveTo(x0, y0)
                .lineTo(x1, y1)
                .stroke({ color: 0x223648, width: 1.2, alpha: 0.6 });
        }

        // Subtle exterior shadow frame behind each chord goal pocket.
        g.rect(m.goalLeftBackX - 4, m.goalTop - 4, m.goalDepth + 4, m.goalWidth + 8)
            .fill({ color: 0x070d14, alpha: 0.72 });
        g.rect(m.goalRightLineX, m.goalTop - 4, m.goalDepth + 4, m.goalWidth + 8)
            .fill({ color: 0x070d14, alpha: 0.72 });

        // 8. Eight futuristic perimeter stadium lighting nodes mounted on the outer rim.
        for (const light of ell.perimeterLighting) {
            const cos = light.aimX;
            const sin = light.aimY;
            const perpX = -sin;
            const perpY = cos;

            // Titanium housing pod
            g.circle(light.x, light.y, 17)
                .fill({ color: 0x1a2636 })
                .stroke({ color: 0x8ca6be, width: 2.5 });
            g.circle(light.x, light.y, 11)
                .fill({ color: 0x0c1420 })
                .stroke({ color: 0x28e5ff, width: 1.6, alpha: 0.85 });

            // Cool-white emitter bar aimed directly toward pitch center
            const barX = light.x + cos * 9;
            const barY = light.y + sin * 9;
            const halfLen = 18;
            g.moveTo(barX - perpX * halfLen, barY - perpY * halfLen)
                .lineTo(barX + perpX * halfLen, barY + perpY * halfLen)
                .stroke({ color: 0xb8d4e8, width: 6 });

            for (let i = -2; i <= 2; i++) {
                const lx = barX + perpX * (i * 7.5);
                const ly = barY + perpY * (i * 7.5);
                g.circle(lx, ly, 2.8).fill({ color: 0xf0f9ff });
            }
        }
    }
}
