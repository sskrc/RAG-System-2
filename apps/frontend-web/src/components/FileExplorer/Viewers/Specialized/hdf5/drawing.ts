/** Canvas drawing for the HDF5 plots: stacked traces and a heat map. */
import { STAGE } from '../../Common/viewerPalette';
import { HEAT_STOPS, TRACE_COLORS } from './palette';

const ramp = (t: number): [number, number, number] => {
    const x = Math.min(1, Math.max(0, t)) * (HEAT_STOPS.length - 1);
    const i = Math.min(HEAT_STOPS.length - 2, Math.floor(x));
    const f = x - i;
    const a = HEAT_STOPS[i];
    const b = HEAT_STOPS[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
};

const LABEL_FONT = '11px monospace';
const LABEL_WIDTH = 64;

const fmt = (x: number) => (Number.isFinite(x) ? String(Number(x.toPrecision(4))) : '–');

/** Each trace in its own band, scaled to its own range; the labels carry the range. */
export function drawTraces(canvas: HTMLCanvasElement, traces: Float64Array[], names: string[], width: number, height: number): void {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, width, height);
    const band = height / Math.max(1, traces.length);
    ctx.font = LABEL_FONT;
    ctx.textBaseline = 'top';
    traces.forEach((y, k) => {
        const top = k * band;
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath();
        ctx.moveTo(0, top + band - 0.5);
        ctx.lineTo(width, top + band - 0.5);
        ctx.stroke();
        let min = Infinity;
        let max = -Infinity;
        for (const v of y) if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
        if (min === Infinity) return;
        const span = max - min || 1;
        const x0 = LABEL_WIDTH;
        const w = Math.max(1, width - x0 - 4);
        ctx.strokeStyle = TRACE_COLORS[k % TRACE_COLORS.length];
        ctx.lineWidth = 1;
        ctx.beginPath();
        let pen = false;
        y.forEach((v, i) => {
            if (!Number.isFinite(v)) { pen = false; return; }
            const px = x0 + (y.length > 1 ? (i / (y.length - 1)) * w : 0);
            const py = top + 4 + (1 - (v - min) / span) * (band - 8);
            if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
            pen = true;
        });
        ctx.stroke();
        ctx.fillStyle = STAGE.ink;
        ctx.fillText(names[k] ?? String(k), 4, top + 2);
        ctx.fillStyle = STAGE.gridMajor;
        ctx.fillText(fmt(max), 4, top + 15);
        ctx.fillText(fmt(min), 4, top + band - 14);
    });
}

/** A plane as pixels on the canvas (the page scales it, unsmoothed). */
export function drawHeat(canvas: HTMLCanvasElement, values: Float64Array, width: number, height: number, min: number, max: number): void {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(width, height);
    const span = max - min || 1;
    for (let i = 0; i < width * height; i++) {
        const v = values[i];
        const [r, g, b] = Number.isFinite(v) ? ramp((v - min) / span) : [0, 0, 0];
        image.data[i * 4] = r;
        image.data[i * 4 + 1] = g;
        image.data[i * 4 + 2] = b;
        image.data[i * 4 + 3] = Number.isFinite(v) ? 255 : 0;
    }
    ctx.putImageData(image, 0, 0);
}
