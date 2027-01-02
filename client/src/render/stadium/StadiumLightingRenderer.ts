import { Container, Sprite, Texture } from "pixi.js";
import type { StadiumGeometryMetrics } from "./StadiumArchitectureRenderer";

/**
 * Renders stadium floodlight illumination and atmospheric depth overlays.
 *
 * Uses two lightweight pre-baked offscreen canvas textures (generated once):
 *  1. Subtle outer-stand night vignette so the stands feel atmospheric while
 *     the illuminated pitch pops with crisp contrast.
 *  2. Soft corner floodlight beam cones + pitch glow using additive blending
 *     at low alpha so players and the ball remain 100% legible.
 */
export class StadiumLightingRenderer extends Container {
    private readonly metrics: StadiumGeometryMetrics;
    private readonly vignetteTexture: Texture;
    private readonly floodlightTexture: Texture;
    private readonly vignetteSprite: Sprite;
    private readonly floodlightSprite: Sprite;

    private pulseTimer = 0;

    constructor(metrics: StadiumGeometryMetrics) {
        super();
        this.metrics = metrics;
        this.eventMode = "none";
        this.interactiveChildren = false;

        this.vignetteTexture =
            metrics.shape === "ellipse" && metrics.elliptical
                ? this.createEllipticalVignetteTexture()
                : this.createVignetteTexture();
        this.floodlightTexture =
            metrics.shape === "ellipse" && metrics.elliptical
                ? this.createEllipticalFloodlightTexture()
                : this.createFloodlightTexture();

        this.vignetteSprite = new Sprite(this.vignetteTexture);
        this.vignetteSprite.position.set(metrics.worldLeft, metrics.worldTop);
        this.vignetteSprite.width = metrics.worldWidth;
        this.vignetteSprite.height = metrics.worldHeight;
        this.vignetteSprite.alpha = 0.85;

        this.floodlightSprite = new Sprite(this.floodlightTexture);
        this.floodlightSprite.position.set(metrics.worldLeft, metrics.worldTop);
        this.floodlightSprite.width = metrics.worldWidth;
        this.floodlightSprite.height = metrics.worldHeight;
        this.floodlightSprite.blendMode = "add";
        this.floodlightSprite.alpha = 0.26;

        this.addChild(this.vignetteSprite);
        this.addChild(this.floodlightSprite);
    }

    public triggerGoalFlash(): void {
        this.pulseTimer = 1.6;
    }

    public update(dt: number): void {
        if (this.pulseTimer > 0) {
            this.pulseTimer = Math.max(0, this.pulseTimer - Math.min(dt, 0.1));
            const pulse = Math.sin(this.pulseTimer * Math.PI * 3.5) * 0.05;
            this.floodlightSprite.alpha = 0.28 + Math.max(0, pulse);
        } else if (this.floodlightSprite.alpha !== 0.26) {
            this.floodlightSprite.alpha = 0.26;
        }
    }

    public override destroy(): void {
        this.vignetteSprite.destroy();
        this.floodlightSprite.destroy();
        this.vignetteTexture.destroy(true);
        this.floodlightTexture.destroy(true);
        super.destroy();
    }

    private createVignetteTexture(): Texture {
        const w = 512;
        const h = 384;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");

        if (ctx) {
            // Keep the pitch area completely clear and darken only the outer stands & rim
            ctx.save();
            ctx.translate(w / 2, h / 2);
            ctx.scale(1.0, h / w);

            const grad = ctx.createRadialGradient(0, 0, w * 0.26, 0, 0, w * 0.62);
            grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
            grad.addColorStop(0.58, "rgba(2, 6, 10, 0.04)");
            grad.addColorStop(0.82, "rgba(2, 6, 10, 0.34)");
            grad.addColorStop(1.0, "rgba(2, 5, 8, 0.68)");

            ctx.fillStyle = grad;
            ctx.fillRect(-w, -w, w * 2, w * 2);
            ctx.restore();
        }

        return Texture.from(canvas);
    }

    private createFloodlightTexture(): Texture {
        const m = this.metrics;
        const w = 512;
        const h = 384;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");

        if (ctx) {
            const toCanvasX = (wx: number) =>
                ((wx - m.worldLeft) / m.worldWidth) * w;
            const toCanvasY = (wy: number) =>
                ((wy - m.worldTop) / m.worldHeight) * h;

            const cx = toCanvasX(m.pitchCenterX);
            const cy = toCanvasY(m.pitchCenterY);

            // Subtle central stadium pitch illumination pool
            const pitchGlow = ctx.createRadialGradient(cx, cy, 10, cx, cy, w * 0.36);
            pitchGlow.addColorStop(0, "rgba(225, 255, 235, 0.26)");
            pitchGlow.addColorStop(0.65, "rgba(205, 240, 220, 0.12)");
            pitchGlow.addColorStop(1, "rgba(205, 240, 220, 0)");
            ctx.fillStyle = pitchGlow;
            ctx.fillRect(0, 0, w, h);

            // 4 corner floodlight cones + bright lamp halos
            for (const tower of m.floodlightPositions) {
                const tx = toCanvasX(tower.x);
                const ty = toCanvasY(tower.y);
                const angle = Math.atan2(cy - ty, cx - tx);
                const beamLength = Math.hypot(cx - tx, cy - ty) * 0.92;
                const spread = 0.38;

                // Conical light beam pointing inward toward the pitch
                const beamGrad = ctx.createLinearGradient(
                    tx,
                    ty,
                    tx + Math.cos(angle) * beamLength,
                    ty + Math.sin(angle) * beamLength
                );
                beamGrad.addColorStop(0.0, "rgba(240, 250, 255, 0.72)");
                beamGrad.addColorStop(0.28, "rgba(220, 244, 255, 0.28)");
                beamGrad.addColorStop(1.0, "rgba(220, 244, 255, 0)");

                ctx.beginPath();
                ctx.moveTo(tx, ty);
                ctx.lineTo(
                    tx + Math.cos(angle - spread) * beamLength,
                    ty + Math.sin(angle - spread) * beamLength
                );
                ctx.lineTo(
                    tx + Math.cos(angle + spread) * beamLength,
                    ty + Math.sin(angle + spread) * beamLength
                );
                ctx.closePath();
                ctx.fillStyle = beamGrad;
                ctx.fill();

                // Bright floodlight head halo
                const halo = ctx.createRadialGradient(tx, ty, 2, tx, ty, 32);
                halo.addColorStop(0, "rgba(255, 255, 255, 0.95)");
                halo.addColorStop(0.35, "rgba(210, 240, 255, 0.45)");
                halo.addColorStop(1, "rgba(210, 240, 255, 0)");
                ctx.fillStyle = halo;
                ctx.fillRect(tx - 34, ty - 34, 68, 68);
            }
        }

        return Texture.from(canvas);
    }

    // ---------- EllipticalField (Galaxy11 8-node perimeter lighting & cyan accents) ----------

    private createEllipticalVignetteTexture(): Texture {
        const w = 512;
        const h = 384;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");

        if (ctx) {
            ctx.save();
            ctx.translate(w / 2, h / 2);
            ctx.scale(1.0, h / w);

            const grad = ctx.createRadialGradient(0, 0, w * 0.28, 0, 0, w * 0.6);
            grad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
            grad.addColorStop(0.56, "rgba(3, 8, 16, 0.05)");
            grad.addColorStop(0.84, "rgba(4, 10, 20, 0.36)");
            grad.addColorStop(1.0, "rgba(3, 7, 14, 0.74)");

            ctx.fillStyle = grad;
            ctx.fillRect(-w, -w, w * 2, w * 2);
            ctx.restore();
        }

        return Texture.from(canvas);
    }

    private createEllipticalFloodlightTexture(): Texture {
        const m = this.metrics;
        const ell = m.elliptical!;
        const w = 512;
        const h = 384;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");

        if (ctx) {
            const toCanvasX = (wx: number) =>
                ((wx - m.worldLeft) / m.worldWidth) * w;
            const toCanvasY = (wy: number) =>
                ((wy - m.worldTop) / m.worldHeight) * h;

            const cx = toCanvasX(m.pitchCenterX);
            const cy = toCanvasY(m.pitchCenterY);
            const scaleX = w / m.worldWidth;
            const scaleY = h / m.worldHeight;

            // 1. Cool-white central elliptical stadium illumination pool.
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1.0, (ell.pitchRadiusY * scaleY) / Math.max(1, ell.pitchRadiusX * scaleX));
            const pitchR = ell.pitchRadiusX * scaleX * 1.15;
            const pitchGlow = ctx.createRadialGradient(0, 0, 8, 0, 0, pitchR);
            pitchGlow.addColorStop(0.0, "rgba(225, 246, 255, 0.28)");
            pitchGlow.addColorStop(0.62, "rgba(185, 232, 255, 0.13)");
            pitchGlow.addColorStop(1.0, "rgba(185, 232, 255, 0)");
            ctx.fillStyle = pitchGlow;
            ctx.fillRect(-pitchR, -pitchR, pitchR * 2, pitchR * 2);
            ctx.restore();

            // 2. Electric-cyan architectural inner bowl & canopy rim accent halos.
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(
                cx,
                cy,
                ell.standInnerRadiusX * scaleX,
                ell.standInnerRadiusY * scaleY,
                0,
                0,
                Math.PI * 2
            );
            ctx.strokeStyle = "rgba(40, 229, 255, 0.28)";
            ctx.lineWidth = 7;
            ctx.stroke();

            ctx.beginPath();
            ctx.ellipse(
                cx,
                cy,
                ell.standOuterRadiusX * scaleX,
                ell.standOuterRadiusY * scaleY,
                0,
                0,
                Math.PI * 2
            );
            ctx.strokeStyle = "rgba(56, 189, 248, 0.18)";
            ctx.lineWidth = 5;
            ctx.stroke();
            ctx.restore();

            // 3. Goal-end architectural accent illumination around both chord goal mouths.
            const leftGx = toCanvasX(m.goalLeftLineX);
            const rightGx = toCanvasX(m.goalRightLineX);
            for (const [gx, rgb] of [
                [leftGx, "255, 130, 56"],
                [rightGx, "56, 155, 255"],
            ] as const) {
                const gHalo = ctx.createRadialGradient(gx, cy, 2, gx, cy, 38);
                gHalo.addColorStop(0.0, `rgba(${rgb}, 0.28)`);
                gHalo.addColorStop(0.55, `rgba(${rgb}, 0.10)`);
                gHalo.addColorStop(1.0, `rgba(${rgb}, 0)`);
                ctx.fillStyle = gHalo;
                ctx.fillRect(gx - 40, cy - 40, 80, 80);
            }

            // 4. Eight cool-white perimeter lighting nodes aimed inward toward pitch center.
            for (const light of ell.perimeterLighting) {
                const tx = toCanvasX(light.x);
                const ty = toCanvasY(light.y);
                const angle = Math.atan2(light.aimY * scaleY, light.aimX * scaleX);
                const beamLength = Math.hypot(cx - tx, cy - ty) * 0.78;
                const spread = 0.26;

                const beamGrad = ctx.createLinearGradient(
                    tx,
                    ty,
                    tx + Math.cos(angle) * beamLength,
                    ty + Math.sin(angle) * beamLength
                );
                beamGrad.addColorStop(0.0, "rgba(235, 248, 255, 0.62)");
                beamGrad.addColorStop(0.32, "rgba(205, 238, 255, 0.20)");
                beamGrad.addColorStop(1.0, "rgba(205, 238, 255, 0)");

                ctx.beginPath();
                ctx.moveTo(tx, ty);
                ctx.lineTo(
                    tx + Math.cos(angle - spread) * beamLength,
                    ty + Math.sin(angle - spread) * beamLength
                );
                ctx.lineTo(
                    tx + Math.cos(angle + spread) * beamLength,
                    ty + Math.sin(angle + spread) * beamLength
                );
                ctx.closePath();
                ctx.fillStyle = beamGrad;
                ctx.fill();

                // Crisp cool-white perimeter emitter halo
                const halo = ctx.createRadialGradient(tx, ty, 1.5, tx, ty, 24);
                halo.addColorStop(0.0, "rgba(248, 253, 255, 0.95)");
                halo.addColorStop(0.35, "rgba(180, 236, 255, 0.42)");
                halo.addColorStop(1.0, "rgba(180, 236, 255, 0)");
                ctx.fillStyle = halo;
                ctx.fillRect(tx - 26, ty - 26, 52, 52);
            }
        }

        return Texture.from(canvas);
    }
}
