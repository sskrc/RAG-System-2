// Paints a `SceneView` on a canvas with the shared 2D viewport: one path per
// layer for the outlines, one for the fills, and text where it is big enough
// to read.

import type { Viewport2D } from '../../Common/useCanvasViewport';
import { STAGE } from '../../Common/viewerPalette';
import type { SceneView } from './model';

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const MIN_TEXT_PX = 5;

export function drawScene(ctx: CanvasRenderingContext2D, v: Viewport2D, view: SceneView | null, hidden: ReadonlySet<string>): void {
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, v.w, v.h);
    if (!view) return;
    const { k, ox, oy } = v;
    const up = view.yUp;
    const px = (x: number) => x * k + ox;
    const py = (y: number) => (up ? oy - y * k : y * k + oy);
    const visibleX = (x: number) => x > -64 && x < v.w + 64;
    const visibleY = (y: number) => y > -64 && y < v.h + 64;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.25;
    const ordered = [...view.layers].sort((a, b) => Number(Boolean(b.dim)) - Number(Boolean(a.dim)));
    for (const layer of ordered) {
        if (hidden.has(layer.id)) continue;
        ctx.strokeStyle = layer.color;
        ctx.fillStyle = layer.color;
        ctx.setLineDash(layer.dashed ? [5, 4] : []);
        ctx.globalAlpha = layer.dim ? 0.4 : 1;
        const outline = new Path2D();
        const fills = new Path2D();
        const texts: { x: number; y: number; text: string; px: number }[] = [];
        for (const it of layer.items) {
            if (it.t === 'l') {
                const p = it.p;
                if (p.length < 4) continue;
                outline.moveTo(px(p[0]), py(p[1]));
                for (let i = 2; i + 1 < p.length; i += 2) outline.lineTo(px(p[i]), py(p[i + 1]));
                if (it.closed) outline.closePath();
            } else if (it.t === 'r') {
                const x0 = px(it.x), x1 = px(it.x + it.w);
                const y0 = py(it.y), y1 = py(it.y + it.h);
                if (Math.max(x0, x1) < -64 || Math.min(x0, x1) > v.w + 64 || Math.max(y0, y1) < -64 || Math.min(y0, y1) > v.h + 64) continue;
                const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
                if (w < 0.8 && h < 0.8) { fills.rect(Math.min(x0, x1), Math.min(y0, y1), 1, 1); continue; }
                (it.fill ? fills : outline).rect(Math.min(x0, x1), Math.min(y0, y1), w, h);
            } else if (it.t === 'o') {
                const cx = px(it.x), cy = py(it.y);
                if (!visibleX(cx) || !visibleY(cy)) continue;
                outline.moveTo(cx + it.r * k, cy);
                outline.arc(cx, cy, Math.max(it.r * k, 0.5), 0, Math.PI * 2);
            } else {
                const size = it.size * k;
                const x = px(it.x), y = py(it.y);
                if (size >= MIN_TEXT_PX && visibleX(x) && visibleY(y)) texts.push({ x, y, text: it.text, px: size });
            }
        }
        ctx.stroke(outline);
        ctx.globalAlpha = layer.dim ? 0.3 : 0.55;
        ctx.fill(fills);
        ctx.globalAlpha = layer.dim ? 0.4 : 1;
        ctx.stroke(fills);
        ctx.textBaseline = 'middle';
        for (const t of texts) {
            ctx.font = `${Math.min(t.px, 64)}px ${FONT}`;
            ctx.fillText(t.text, t.x, t.y);
        }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
}
