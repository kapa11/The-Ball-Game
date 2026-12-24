import { Container, Graphics } from "pixi.js";
import { Field } from "../../../../shared/game/objects/Field.ts";
import { TEAM_COLOURS } from "../teamColours";

export interface StadiumGeometryMetrics {
    pitchLeft: number;
    pitchRight: number;
    pitchTop: number;
    pitchBottom: number;
    pitchCenterX: number;
    pitchCenterY: number;

    apronLeft: number;
    apronRight: number;
    apronTop: number;
    apronBottom: number;

    standInnerLeft: number;
    standInnerRight: number;
    standInnerTop: number;
    standInnerBottom: number;

    standMidLeft: number;
    standMidRight: number;
    standMidTop: number;
    standMidBottom: number;

    standOuterLeft: number;
    standOuterRight: number;
    standOuterTop: number;
    standOuterBottom: number;

    worldLeft: number;
    worldRight: number;
    worldTop: number;
    worldBottom: number;
    worldWidth: number;
    worldHeight: number;

    floodlightPositions: { x: number; y: number }[];
}

export function createStadiumMetrics(): StadiumGeometryMetrics {
    const pitchLeft = Field.WORLD_MARGIN_X;
    const pitchRight = pitchLeft + Field.PITCH_WIDTH;
    const pitchTop = Field.WORLD_MARGIN_Y;
    const pitchBottom = pitchTop + Field.PITCH_HEIGHT;
    const pitchCenterX = pitchLeft + Field.PITCH_WIDTH / 2;
    const pitchCenterY = pitchTop + Field.PITCH_HEIGHT / 2;

    // Turf apron surrounds the pitch and goal pockets cleanly.
    const apronPadX = Field.GOAL_DEPTH + 28;
    const apronPadY = 40;
    const apronLeft = pitchLeft - apronPadX;
    const apronRight = pitchRight + apronPadX;
    const apronTop = pitchTop - apronPadY;
    const apronBottom = pitchBottom + apronPadY;

    // Inner seating bowl starts just outside the advertising boards.
    const standInnerLeft = apronLeft - 14;
    const standInnerRight = apronRight + 14;
    const standInnerTop = apronTop - 14;
    const standInnerBottom = apronBottom + 14;

    // Mid-tier walkway separates lower and upper seating decks.
    const lowerTierDepthX = 86;
    const lowerTierDepthY = 74;
    const standMidLeft = standInnerLeft - lowerTierDepthX;
    const standMidRight = standInnerRight + lowerTierDepthX;
    const standMidTop = standInnerTop - lowerTierDepthY;
    const standMidBottom = standInnerBottom + lowerTierDepthY;

    // Outer stadium rim.
    const upperTierDepthX = 96;
    const upperTierDepthY = 80;
    const standOuterLeft = standMidLeft - upperTierDepthX;
    const standOuterRight = standMidRight + upperTierDepthX;
    const standOuterTop = standMidTop - upperTierDepthY;
    const standOuterBottom = standMidBottom + upperTierDepthY;

    const outerRimPad = 36;
    const worldLeft = standOuterLeft - outerRimPad;
    const worldRight = standOuterRight + outerRimPad;
    const worldTop = standOuterTop - outerRimPad;
    const worldBottom = standOuterBottom + outerRimPad;

    const towerInsetX = 24;
    const towerInsetY = 24;
    const floodlightPositions = [
        { x: standOuterLeft + towerInsetX, y: standOuterTop + towerInsetY },
        { x: standOuterRight - towerInsetX, y: standOuterTop + towerInsetY },
        { x: standOuterLeft + towerInsetX, y: standOuterBottom - towerInsetY },
        { x: standOuterRight - towerInsetX, y: standOuterBottom - towerInsetY },
    ];

    return {
        pitchLeft,
        pitchRight,
        pitchTop,
        pitchBottom,
        pitchCenterX,
        pitchCenterY,
        apronLeft,
        apronRight,
        apronTop,
        apronBottom,
        standInnerLeft,
        standInnerRight,
        standInnerTop,
        standInnerBottom,
        standMidLeft,
        standMidRight,
        standMidTop,
        standMidBottom,
        standOuterLeft,
        standOuterRight,
        standOuterTop,
        standOuterBottom,
        worldLeft,
        worldRight,
        worldTop,
        worldBottom,
        worldWidth: worldRight - worldLeft,
        worldHeight: worldBottom - worldTop,
        floodlightPositions,
    };
}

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
            Field.PITCH_WIDTH + 20,
            Field.PITCH_HEIGHT + 20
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

        const goalTop = m.pitchTop + (Field.PITCH_HEIGHT - Field.GOAL_WIDTH) / 2;
        const depth = Field.GOAL_DEPTH;
        const width = Field.GOAL_WIDTH;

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
}
