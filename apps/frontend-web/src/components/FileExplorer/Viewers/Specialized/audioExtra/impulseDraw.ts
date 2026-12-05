/** Canvas painters for the impulse-response charts. Coordinates are CSS pixels; the ground is already filled. */

import { STAGE } from '../../Common/viewerPalette';
import type { IrAnalysis } from './impulse';
import { EDC_COLOR, SPECTRUM_COLOR } from './palette';

const PAD_L = 40, PAD_R = 12, PAD_T = 10, PAD_B = 20;
const FONT = '10px sans-serif';

function frame(ctx: CanvasRenderingContext2D, w: number, h: number, yMin: number, yMax: number, yStep: number) {
    ctx.font = FONT;
    ctx.lineWidth = 1;
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax; v += yStep) {
        const y = PAD_T + ((yMax - v) / (yMax - yMin)) * (h - PAD_T - PAD_B);
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath(); ctx.moveTo(PAD_L, y); ctx.lineTo(w - PAD_R, y); ctx.stroke();
        ctx.fillStyle = STAGE.ink;
        ctx.fillText(`${v}`, 6, y + 3);
    }
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.strokeRect(PAD_L, PAD_T, w - PAD_L - PAD_R, h - PAD_T - PAD_B);
}

/** Energy decay curve: dB against seconds, 0 dB to -80 dB. */
export function drawDecay(ctx: CanvasRenderingContext2D, w: number, h: number, a: IrAnalysis): void {
    const yMin = -80, yMax = 0;
    frame(ctx, w, h, yMin, yMax, 10);
    const plotW = w - PAD_L - PAD_R, plotH = h - PAD_T - PAD_B;
    const tMax = a.usedSeconds;
    const step = tMax > 2 ? 0.5 : tMax > 0.5 ? 0.1 : 0.02;
    ctx.fillStyle = STAGE.ink;
    for (let tt = 0; tt <= tMax; tt += step) {
        const x = PAD_L + (tt / tMax) * plotW;
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath(); ctx.moveTo(x, PAD_T); ctx.lineTo(x, PAD_T + plotH); ctx.stroke();
        ctx.fillText(`${tt.toFixed(step < 0.1 ? 2 : 1)} s`, x - 8, h - 6);
    }
    ctx.strokeStyle = EDC_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    a.edc.forEach((v, i) => {
        const x = PAD_L + (i / (a.edc.length - 1)) * plotW;
        const y = PAD_T + ((yMax - Math.max(yMin, v)) / (yMax - yMin)) * plotH;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
}

/** Magnitude response: dB (relative to the peak) against frequency on a log axis. */
export function drawSpectrum(ctx: CanvasRenderingContext2D, w: number, h: number, a: IrAnalysis): void {
    const yMin = -60, yMax = 0;
    frame(ctx, w, h, yMin, yMax, 10);
    const plotW = w - PAD_L - PAD_R, plotH = h - PAD_T - PAD_B;
    const fLo = a.freqs[0], fHi = a.freqs[a.freqs.length - 1];
    const xOf = (f: number) => PAD_L + (Math.log(f / fLo) / Math.log(fHi / fLo)) * plotW;
    ctx.fillStyle = STAGE.ink;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
        if (f < fLo || f > fHi) continue;
        const x = xOf(f);
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath(); ctx.moveTo(x, PAD_T); ctx.lineTo(x, PAD_T + plotH); ctx.stroke();
        ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x - 6, h - 6);
    }
    ctx.strokeStyle = SPECTRUM_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    a.freqs.forEach((f, i) => {
        const y = PAD_T + ((yMax - Math.max(yMin, a.magnitudeDb[i])) / (yMax - yMin)) * plotH;
        if (i === 0) ctx.moveTo(xOf(f), y); else ctx.lineTo(xOf(f), y);
    });
    ctx.stroke();
}
