import { Container, Graphics } from "pixi.js";
import type { FieldVisualDefinition } from "../field/FieldVisualDefinition";
import { TEAM_COLOURS } from "../teamColours";
import { buildEllipticalCrowdLayout } from "./ellipticalPixiGeometry";
import type { StadiumGeometryMetrics } from "./StadiumArchitectureRenderer";

interface CrowdSection {
    graphics: Graphics;
    angle: number;
    nx: number;
    ny: number;
    tier: 0 | 1 | 2;
    phaseOffset: number;
    baseX: number;
    baseY: number;
}

interface ActiveJumpCluster {
    graphics: Graphics;
    baseX: number;
    baseY: number;
    nx: number;
    ny: number;
    angle: number;
    jumpProgress: number; // -1 when idle, 0..1 while jumping
    jumpDuration: number;
    jumpHeight: number;
    nextJumpDelay: number;
}

// Tasteful stadium spectator palette (jerseys, jackets, scarves)
const JERSEY_PALETTE = [
    0xd96a22, // orange home jersey
    TEAM_COLOURS.RED, // bright orange
    0x8a5130, // deep orange
    0x2563eb, // blue away jersey
    0x3b82f6, // bright blue
    0x1d4ed8, // deep blue
    0xe2e8f0, // white kit
    0xcbd5e1, // light grey
    0x475569, // slate jacket
    0x334155, // charcoal
    0x16a34a, // pitch green scarf
    0xeab308, // gold/yellow accent
    0xf97316, // orange accent
];

const HEAD_PALETTE = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xf5d0a9, 0x1e293b];

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Lightweight procedural dynamic crowd renderer.
 *
 * Spectators are baked once into ~48 spatial stand sections (lower & upper tiers)
 * plus a small pool of independent jumping clusters. Per-frame animation updates
 * only lightweight transforms (position/scale) with zero per-frame allocations
 * or geometry rebuilds:
 *   - Spatially propagating Mexican waves around the stadium perimeter
 *   - Occasional individual and small-group jumps
 *   - Subtle out-of-phase ambient stand movement
 *   - Goal-celebration energy bursts
 */
export class CrowdRenderer extends Container {
    private readonly metrics: StadiumGeometryMetrics;
    private readonly sections: CrowdSection[] = [];
    private readonly jumpClusters: ActiveJumpCluster[] = [];
    private readonly rand = mulberry32(20260503);

    private elapsed = 0;
    private waveActive = true;
    private waveAngle = -Math.PI;
    private waveCooldown = 0;
    private celebrationTimer = 0;

    constructor(
        metrics: StadiumGeometryMetrics,
        visual?: FieldVisualDefinition
    ) {
        super();
        this.metrics = metrics;
        this.eventMode = "none";
        this.interactiveChildren = false;

        if (metrics.shape === "ellipse" && metrics.elliptical) {
            this.buildEllipticalStandSections(visual);
            return;
        }

        this.buildStandSections();
    }

    public triggerGoalCelebration(): void {
        this.celebrationTimer = 4.5;
        // Launch a celebratory Mexican wave immediately if one isn't already mid-sweep
        if (!this.waveActive) {
            this.waveActive = true;
            this.waveAngle = -Math.PI;
            this.waveCooldown = 0;
        }
        // Trigger a burst of active clusters immediately
        for (const cluster of this.jumpClusters) {
            if (cluster.jumpProgress < 0 && this.rand() < 0.7) {
                cluster.jumpProgress = 0;
                cluster.jumpDuration = 0.42 + this.rand() * 0.25;
                cluster.jumpHeight = 5.5 + this.rand() * 3.5;
            }
        }
    }

    public update(dt: number, crowdExcitement: number): void {
        const clampedDt = Math.min(Math.max(dt, 0), 0.1);
        this.elapsed += clampedDt;

        if (this.celebrationTimer > 0) {
            this.celebrationTimer = Math.max(0, this.celebrationTimer - clampedDt);
        }

        const celebrationBoost = this.celebrationTimer > 0 ? 1 : 0;
        const energy = Math.min(1, crowdExcitement + celebrationBoost * 0.45);

        // Advance Mexican wave around the 360-degree stadium perimeter.
        const waveSpeed = 1.65 + celebrationBoost * 0.65; // radians/sec (~3.8s full lap)
        if (this.waveActive) {
            this.waveAngle += clampedDt * waveSpeed;
            if (this.waveAngle > Math.PI * 1.35) {
                this.waveActive = false;
                this.waveCooldown = 6.5 + this.rand() * 4.5;
            }
        } else {
            this.waveCooldown -= clampedDt;
            if (this.waveCooldown <= 0) {
                this.waveActive = true;
                this.waveAngle = -Math.PI;
            }
        }

        const waveWidth = 0.62; // angular half-width of the wave crest

        // Update each spatial section's transform (zero geometry rebuilds).
        for (const section of this.sections) {
            // Subtle out-of-phase ambient crowd motion
            const ambient =
                Math.sin(this.elapsed * 2.2 + section.phaseOffset) *
                (0.55 + energy * 0.65);

            // Spatial Mexican wave crest calculation (upper tiers lag slightly behind lower tier)
            let waveLift = 0;
            if (this.waveActive) {
                const tierLag =
                    section.tier === 0 ? 0 : section.tier === 1 ? 0.16 : 0.3;
                let diff = section.angle - (this.waveAngle - tierLag);
                // Wrap angular distance into [-PI, PI]
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;

                const absDiff = Math.abs(diff);
                if (absDiff < waveWidth) {
                    const normalized = Math.cos((absDiff / waveWidth) * (Math.PI / 2));
                    waveLift = normalized * normalized;
                }
            }

            // Celebration bounce ripple across sections
            const celebBounce =
                celebrationBoost > 0
                    ? Math.abs(
                          Math.sin(this.elapsed * 9.5 + section.phaseOffset * 1.7)
                      ) * 3.8
                    : 0;

            const radialShift = waveLift * 6.5 + celebBounce + ambient * 0.5;
            const scaleBoost = 1 + waveLift * 0.055 + (celebBounce > 0 ? 0.025 : 0);

            section.graphics.position.set(
                section.baseX + section.nx * radialShift,
                section.baseY + section.ny * radialShift - waveLift * 2.2
            );
            section.graphics.scale.set(scaleBoost);
        }

        // Update individual & small-group jump clusters.
        for (const cluster of this.jumpClusters) {
            if (cluster.jumpProgress >= 0) {
                cluster.jumpProgress += clampedDt / cluster.jumpDuration;
                if (cluster.jumpProgress >= 1) {
                    cluster.jumpProgress = -1;
                    cluster.nextJumpDelay =
                        celebrationBoost > 0
                            ? 0.15 + this.rand() * 0.45
                            : Math.max(0.8, 3.8 - energy * 2.5) +
                              this.rand() * 4.5;
                    cluster.graphics.position.set(cluster.baseX, cluster.baseY);
                    cluster.graphics.scale.set(1);
                } else {
                    const arc = Math.sin(cluster.jumpProgress * Math.PI);
                    const lift = arc * cluster.jumpHeight;
                    cluster.graphics.position.set(
                        cluster.baseX + cluster.nx * lift * 0.65,
                        cluster.baseY + cluster.ny * lift * 0.65 - lift * 0.6
                    );
                    cluster.graphics.scale.set(1 + arc * 0.18);
                }
            } else {
                cluster.nextJumpDelay -= clampedDt * (1 + energy * 1.1);
                if (cluster.nextJumpDelay <= 0) {
                    cluster.jumpProgress = 0;
                    cluster.jumpDuration = 0.42 + this.rand() * 0.28;
                    cluster.jumpHeight =
                        (3.8 + this.rand() * 3.2) * (1 + energy * 0.45);
                }
            }
        }
    }

    private buildStandSections(): void {
        const m = this.metrics;

        // North & South stands: 8 horizontal sections each, lower + upper tiers
        const nsSections = 8;
        const nsStartX = m.standInnerLeft + 18;
        const nsEndX = m.standInnerRight - 18;
        const nsStep = (nsEndX - nsStartX) / nsSections;

        for (let i = 0; i < nsSections; i++) {
            const x0 = nsStartX + i * nsStep + 8;
            const x1 = nsStartX + (i + 1) * nsStep - 8;

            // North lower tier
            this.createRectSection(
                x0,
                m.standMidTop + 14,
                x1,
                m.standInnerTop - 8,
                0,
                "NORTH"
            );
            // North upper tier
            this.createRectSection(
                x0 - 4,
                m.standOuterTop + 14,
                x1 + 4,
                m.standMidTop - 8,
                1,
                "NORTH"
            );

            // South lower tier
            this.createRectSection(
                x0,
                m.standInnerBottom + 8,
                x1,
                m.standMidBottom - 14,
                0,
                "SOUTH"
            );
            // South upper tier
            this.createRectSection(
                x0 - 4,
                m.standMidBottom + 8,
                x1 + 4,
                m.standOuterBottom - 14,
                1,
                "SOUTH"
            );
        }

        // West & East stands: 4 vertical sections each, lower + upper tiers
        const ewSections = 4;
        const ewStartY = m.standInnerTop + 18;
        const ewEndY = m.standInnerBottom - 18;
        const ewStep = (ewEndY - ewStartY) / ewSections;

        for (let i = 0; i < ewSections; i++) {
            const y0 = ewStartY + i * ewStep + 8;
            const y1 = ewStartY + (i + 1) * ewStep - 8;

            // West lower tier (slightly biased toward orange home fans)
            this.createRectSection(
                m.standMidLeft + 14,
                y0,
                m.standInnerLeft - 8,
                y1,
                0,
                "WEST"
            );
            // West upper tier
            this.createRectSection(
                m.standOuterLeft + 14,
                y0 - 4,
                m.standMidLeft - 8,
                y1 + 4,
                1,
                "WEST"
            );

            // East lower tier (slightly biased toward BLUE away fans)
            this.createRectSection(
                m.standInnerRight + 8,
                y0,
                m.standMidRight - 14,
                y1,
                0,
                "EAST"
            );
            // East upper tier
            this.createRectSection(
                m.standMidRight + 8,
                y0 - 4,
                m.standOuterRight - 14,
                y1 + 4,
                1,
                "EAST"
            );
        }

        // 4 curved corner sections (lower tier) so the stadium bowl feels continuous
        const cornerDefs = [
            {
                x0: m.standMidLeft + 18,
                y0: m.standMidTop + 18,
                x1: m.standInnerLeft - 10,
                y1: m.standInnerTop - 10,
                side: "WEST" as const,
            },
            {
                x0: m.standInnerRight + 10,
                y0: m.standMidTop + 18,
                x1: m.standMidRight - 18,
                y1: m.standInnerTop - 10,
                side: "EAST" as const,
            },
            {
                x0: m.standMidLeft + 18,
                y0: m.standInnerBottom + 10,
                x1: m.standInnerLeft - 10,
                y1: m.standMidBottom - 18,
                side: "WEST" as const,
            },
            {
                x0: m.standInnerRight + 10,
                y0: m.standInnerBottom + 10,
                x1: m.standMidRight - 18,
                y1: m.standMidBottom - 18,
                side: "EAST" as const,
            },
        ];

        for (const c of cornerDefs) {
            this.createRectSection(c.x0, c.y0, c.x1, c.y1, 0, c.side);
        }
    }

    private createRectSection(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        tier: 0 | 1,
        side: "NORTH" | "SOUTH" | "EAST" | "WEST"
    ): void {
        const width = x1 - x0;
        const height = y1 - y0;
        if (width <= 12 || height <= 12) return;

        const centerX = (x0 + x1) / 2;
        const centerY = (y0 + y1) / 2;
        const dx = centerX - this.metrics.pitchCenterX;
        const dy = centerY - this.metrics.pitchCenterY;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = dx / dist;
        const ny = dy / dist;
        const angle = Math.atan2(dy, dx);

        const g = new Graphics();
        g.position.set(centerX, centerY);

        // Seat spacing: dense rows & columns of spectators
        const colSpacing = 12;
        const rowSpacing = 11;
        const cols = Math.max(2, Math.floor(width / colSpacing));
        const rows = Math.max(2, Math.floor(height / rowSpacing));

        const startLocalX = -((cols - 1) * colSpacing) / 2;
        const startLocalY = -((rows - 1) * rowSpacing) / 2;

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                // Leave ~10% natural empty seats for realistic texture
                if (this.rand() < 0.1) continue;

                const jitterX = (this.rand() - 0.5) * 3.5;
                const jitterY = (this.rand() - 0.5) * 3.0;
                const lx = startLocalX + c * colSpacing + jitterX;
                const ly = startLocalY + r * rowSpacing + jitterY;

                const jerseyColor = this.pickJerseyColor(side);
                const headColor =
                    HEAD_PALETTE[Math.floor(this.rand() * HEAD_PALETTE.length)];

                // Shoulders
                g.ellipse(lx, ly, 4.4, 3.2).fill({
                    color: jerseyColor,
                    alpha: tier === 0 ? 0.94 : 0.84,
                });
                // Head
                g.circle(lx, ly - 1.1, 2.0).fill({
                    color: headColor,
                    alpha: tier === 0 ? 0.96 : 0.86,
                });
            }
        }

        this.addChild(g);
        this.sections.push({
            graphics: g,
            angle,
            nx,
            ny,
            tier,
            phaseOffset: this.rand() * Math.PI * 2,
            baseX: centerX,
            baseY: centerY,
        });

        // Add 1 active small-group jump cluster inside this section for independent pops
        if (this.rand() < 0.85) {
            const clusterG = new Graphics();
            const clusterSize = this.rand() < 0.45 ? 1 : 2 + Math.floor(this.rand() * 2);
            const clusterX = x0 + 10 + this.rand() * Math.max(4, width - 20);
            const clusterY = y0 + 10 + this.rand() * Math.max(4, height - 20);

            for (let k = 0; k < clusterSize; k++) {
                const ox = (k - (clusterSize - 1) / 2) * 9.5;
                const oy = (this.rand() - 0.5) * 3;
                const jerseyColor = this.pickJerseyColor(side);
                const headColor =
                    HEAD_PALETTE[Math.floor(this.rand() * HEAD_PALETTE.length)];

                clusterG.ellipse(ox, oy, 4.6, 3.4).fill({ color: jerseyColor });
                clusterG.circle(ox, oy - 1.2, 2.2).fill({ color: headColor });
            }

            clusterG.position.set(clusterX, clusterY);
            this.addChild(clusterG);

            this.jumpClusters.push({
                graphics: clusterG,
                baseX: clusterX,
                baseY: clusterY,
                nx,
                ny,
                angle,
                jumpProgress: -1,
                jumpDuration: 0.48,
                jumpHeight: 5.0,
                nextJumpDelay: 0.6 + this.rand() * 5.0,
            });
        }
    }

    private pickJerseyColor(side: "NORTH" | "SOUTH" | "EAST" | "WEST"): number {
        const roll = this.rand();
        // Subtle home (orange) end behind left goal and away (blue) end behind right goal
        if (side === "WEST" && roll < 0.42) {
            return roll < 0.24 ? 0xd96a22 : TEAM_COLOURS.RED;
        }
        if (side === "EAST" && roll < 0.42) {
            return roll < 0.24 ? 0x2563eb : 0x3b82f6;
        }
        return JERSEY_PALETTE[Math.floor(this.rand() * JERSEY_PALETTE.length)];
    }

    // ---------- EllipticalField (Crowd.ts-aligned 304x24 elliptical amphitheatre) ----------

    private pickEllipticalJerseyColor(isBlueSide: boolean): number {
        const roll = this.rand();
        if (roll < 0.17) {
            // Accent fans (silver-white, amber, electric cyan, deep blue/orange) matching crowd.glsl
            const pick = this.rand();
            if (pick < 0.36) return 0xc8dce8;
            if (pick < 0.64) return 0xe0a629;
            if (pick < 0.86) return 0x28b8e5;
            return 0xd95326;
        }
        if (isBlueSide) {
            return roll < 0.55 ? 0x1aa8d8 : 0x2563eb;
        }
        return roll < 0.55 ? 0xe86c1c : TEAM_COLOURS.RED;
    }

    private buildEllipticalStandSections(visual?: FieldVisualDefinition): void {
        const layout = buildEllipticalCrowdLayout(this.metrics, visual);
        const sectorCount = layout.sectorCount;
        const bucketCount = sectorCount * 3;

        // Pre-group visible non-aisle seats into 16 sectors x 3 tiers (48 lightweight sections).
        const buckets: Array<typeof layout.samples[number][]> = Array.from(
            { length: bucketCount },
            () => []
        );

        for (const sample of layout.samples) {
            if (sample.isAisle || !sample.insideOuterRim) {
                continue;
            }
            buckets[sample.sector * 3 + sample.tierIndex].push(sample);
        }

        const tierAlpha = [0.95, 0.88, 0.78] as const;

        for (let sector = 0; sector < sectorCount; sector++) {
            for (let tierIdx = 0; tierIdx < 3; tierIdx++) {
                const seats = buckets[sector * 3 + tierIdx];
                if (seats.length === 0) continue;

                let sumX = 0;
                let sumY = 0;
                let sumNx = 0;
                let sumNy = 0;
                for (const s of seats) {
                    sumX += s.x;
                    sumY += s.y;
                    sumNx += s.nx;
                    sumNy += s.ny;
                }
                const inv = 1 / seats.length;
                const baseX = sumX * inv;
                const baseY = sumY * inv;
                const nLen = Math.hypot(sumNx, sumNy) || 1;
                const nx = sumNx / nLen;
                const ny = sumNy / nLen;
                const angle = Math.atan2(
                    baseY - this.metrics.pitchCenterY,
                    baseX - this.metrics.pitchCenterX
                );

                const g = new Graphics();
                g.position.set(baseX, baseY);
                const alpha = tierAlpha[tierIdx];

                for (const s of seats) {
                    // Subtle deterministic empty-seat texture (~8% naturally sparse)
                    if (this.rand() < 0.08) continue;

                    const lx = s.x - baseX + (this.rand() - 0.5) * 2.2;
                    const ly = s.y - baseY + (this.rand() - 0.5) * 2.2;
                    const jerseyColor = this.pickEllipticalJerseyColor(s.isBlueSide);
                    const headColor =
                        HEAD_PALETTE[Math.floor(this.rand() * HEAD_PALETTE.length)];

                    g.ellipse(lx, ly, 4.1, 3.0).fill({ color: jerseyColor, alpha });
                    g.circle(lx, ly - 1.0, 1.9).fill({
                        color: headColor,
                        alpha: Math.min(1, alpha + 0.04),
                    });
                }

                this.addChild(g);
                this.sections.push({
                    graphics: g,
                    angle,
                    nx,
                    ny,
                    tier: tierIdx as 0 | 1 | 2,
                    phaseOffset: this.rand() * Math.PI * 2,
                    baseX,
                    baseY,
                });

                // Add one lightweight jump cluster on lower/middle tier sectors for liveliness
                if (tierIdx < 2 && this.rand() < 0.85) {
                    const anchor = seats[Math.floor(this.rand() * seats.length)];
                    const clusterG = new Graphics();
                    const clusterSize = this.rand() < 0.5 ? 1 : 2;
                    const perpX = -anchor.ny;
                    const perpY = anchor.nx;

                    for (let k = 0; k < clusterSize; k++) {
                        const shift = (k - (clusterSize - 1) / 2) * 8.5;
                        const ox = perpX * shift;
                        const oy = perpY * shift;
                        const jerseyColor = this.pickEllipticalJerseyColor(
                            anchor.isBlueSide
                        );
                        const headColor =
                            HEAD_PALETTE[
                                Math.floor(this.rand() * HEAD_PALETTE.length)
                            ];
                        clusterG
                            .ellipse(ox, oy, 4.3, 3.2)
                            .fill({ color: jerseyColor });
                        clusterG
                            .circle(ox, oy - 1.1, 2.0)
                            .fill({ color: headColor });
                    }

                    clusterG.position.set(anchor.x, anchor.y);
                    this.addChild(clusterG);
                    this.jumpClusters.push({
                        graphics: clusterG,
                        baseX: anchor.x,
                        baseY: anchor.y,
                        nx: anchor.nx,
                        ny: anchor.ny,
                        angle: anchor.angle,
                        jumpProgress: -1,
                        jumpDuration: 0.46,
                        jumpHeight: 4.8,
                        nextJumpDelay: 0.6 + this.rand() * 4.8,
                    });
                }
            }
        }
    }
}
