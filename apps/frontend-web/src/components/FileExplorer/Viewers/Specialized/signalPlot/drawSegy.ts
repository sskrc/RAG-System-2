// SEG-Y section: variable-density image (nearest-neighbour from an offscreen
// bitmap) and wiggle traces when few enough are on screen.

import { STAGE } from '../../Common/viewerPalette';
import { SEISMIC_MID, SEISMIC_NEG, SEISMIC_POS, WIGGLE_FILL, WIGGLE_LINE } from './palette';
import { drawAxes, plotBox, withClip, type Mapper, type View } from './plotCore';
import type { SegyDoc } from './types';

const MAX_IMG = 2048;

export type SegyMode = 'density' | 'wiggle';

/** Whole section: traces on x, time (s) on y, growing downward. */
export function segyFullView(doc: SegyDoc): View {
    return { x0: -0.5, x1: doc.traces - 0.5, y0: doc.delay, y1: doc.delay + doc.samples * doc.dt };
}

const mix = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];

/** The section as an offscreen canvas (null where there is no DOM). */
export function buildSectionImage(doc: SegyDoc, gain: number): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const iw = Math.min(doc.traces, MAX_IMG), ih = Math.min(doc.samples, MAX_IMG);
    const cv = document.createElement('canvas');
    cv.width = iw; cv.height = ih;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(iw, ih);
    const k = gain / doc.clip;
    for (let y = 0; y < ih; y++) {
        const s = Math.floor((y * doc.samples) / ih);
        for (let x = 0; x < iw; x++) {
            const t = Math.floor((x * doc.traces) / iw);
            const a = Math.max(-1, Math.min(1, doc.data[t * doc.samples + s] * k));
            const c = a < 0 ? mix(SEISMIC_MID, SEISMIC_NEG, -a) : mix(SEISMIC_MID, SEISMIC_POS, a);
            const o = (y * iw + x) * 4;
            img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    return cv;
}

export interface SegyDrawInput {
    doc: SegyDoc;
    image: HTMLCanvasElement | null;
    view: View;
    mode: SegyMode;
    gain: number;
}

/** The most traces a wiggle display draws; wider than this falls back to density. */
export const WIGGLE_MAX_TRACES = 300;

export function drawSegyPlot(ctx: CanvasRenderingContext2D, w: number, h: number, inp: SegyDrawInput): { m: Mapper; wiggle: boolean } {
    const { doc, view } = inp;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const box = plotBox(w, h);
    const m = drawAxes(ctx, box, view, { xLabel: 'trace', yLabel: 'time (s)', yDown: true });
    const visTraces = view.x1 - view.x0;
    const wiggle = inp.mode === 'wiggle' && visTraces <= WIGGLE_MAX_TRACES;
    withClip(ctx, box, () => {
        if (!wiggle) {
            if (!inp.image) return;
            const x0 = m.px(-0.5), x1 = m.px(doc.traces - 0.5);
            const t0 = doc.delay, t1 = doc.delay + doc.samples * doc.dt;
            const y0 = m.py(t0), y1 = m.py(t1);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(inp.image, x0, y0, x1 - x0, y1 - y0);
            return;
        }
        const spacing = box.w / visTraces;
        const scale = (spacing * 1.5 * inp.gain) / doc.clip;
        const s0 = Math.max(0, Math.floor((view.y0 - doc.delay) / doc.dt) - 1);
        const s1 = Math.min(doc.samples - 1, Math.ceil((view.y1 - doc.delay) / doc.dt) + 1);
        const pxPerSample = (doc.dt / (view.y1 - view.y0)) * box.h;
        const step = Math.max(1, Math.floor(0.7 / Math.max(pxPerSample, 1e-6)));
        const ta = Math.max(0, Math.ceil(view.x0)), tb = Math.min(doc.traces - 1, Math.floor(view.x1));
        ctx.lineWidth = 1;
        for (let t = ta; t <= tb; t++) {
            const cx = m.px(t);
            const row = t * doc.samples;
            ctx.beginPath();
            for (let s = s0; s <= s1; s += step) {
                const x = cx + Math.max(-spacing * 1.5, Math.min(spacing * 1.5, doc.data[row + s] * scale));
                const y = m.py(doc.delay + s * doc.dt);
                if (s === s0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = WIGGLE_LINE;
            ctx.stroke();
            ctx.lineTo(cx, m.py(doc.delay + s1 * doc.dt));
            ctx.lineTo(cx, m.py(doc.delay + s0 * doc.dt));
            ctx.closePath();
            ctx.save();
            ctx.clip();
            ctx.fillStyle = WIGGLE_FILL;
            ctx.fillRect(cx, box.y, spacing * 1.6, box.h);
            ctx.restore();
        }
    });
    return { m, wiggle };
}
