// Text metrics and stroke-font stand-in for the KiCad previews.
//
// KiCad renders with its own stroke font; we approximate it with the UI sans
// face. `size` in a KiCad file is roughly the cap height, so a 100px font is
// scaled by `h * 1.32 / 100` to land on the same visual height.

import type { BB } from './kicadSexpr';

const FONT = '"Segoe UI",system-ui,-apple-system,sans-serif';

/**
 * The longest text drawn or measured. A file can put a text of any length on a
 * symbol or package that is placed once per part, so what each placement
 * costs has a ceiling; a longer text is cut and ends in an ellipsis (SE-70).
 */
export const MAX_TEXT_CHARS = 4096;

/** Characters of a text that cost one graphic in the work budgets (SE-70). */
const TEXT_CHARS_PER_POINT = 16;

/** The text as it is drawn: cut to MAX_TEXT_CHARS. */
export const clipText = (text: string): string => {
    const s = String(text);
    return s.length > MAX_TEXT_CHARS ? s.slice(0, MAX_TEXT_CHARS) + '\u2026' : s;
};

/**
 * What a text adds to a budget beyond the one graphic it already counts as:
 * its length, cut as it is drawn, in units of TEXT_CHARS_PER_POINT (0 for a
 * short label).
 */
export const textPoints = (text: string | undefined | null): number =>
    text ? Math.min(text.length, MAX_TEXT_CHARS) / TEXT_CHARS_PER_POINT | 0 : 0;

export interface TextOpts {
    rot?: number;
    mirror?: boolean;
    hj?: 'L' | 'C' | 'R';
    vj?: 'T' | 'C' | 'B';
    bold?: boolean;
    italic?: boolean;
}

/** Draw inside an already world-transformed context (x/y and h are world units). */
export function drawText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    h: number,
    w: number | undefined,
    o: TextOpts = {}
): void {
    if (text === '' || text == null) return;
    text = clipText(text);
    ctx.save();
    ctx.translate(x, y);
    if (o.rot) ctx.rotate(-o.rot * Math.PI / 180);
    if (o.mirror) ctx.scale(-1, 1);
    const em = h * 1.32;
    const sx = (w || h) / h;
    ctx.scale(em / 100 * sx, em / 100);
    ctx.font = (o.bold ? '600 ' : '400 ') + (o.italic ? 'italic ' : '') + '100px ' + FONT;
    ctx.textAlign = o.hj === 'L' ? 'left' : o.hj === 'R' ? 'right' : 'center';
    ctx.textBaseline = 'alphabetic';
    const lines = String(text).split('\n');
    const lh = 126;
    const total = (lines.length - 1) * lh;
    const y0 = o.vj === 'T' ? 70 : o.vj === 'B' ? -total - 6 : -total / 2 + 34;
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], 0, y0 + i * lh);
    ctx.restore();
}

let measureCtx: CanvasRenderingContext2D | null = null;
function measure(): CanvasRenderingContext2D | null {
    if (measureCtx) return measureCtx;
    if (typeof document === 'undefined') return null;
    measureCtx = document.createElement('canvas').getContext('2d');
    return measureCtx;
}

export function textWidth(text: string, h: number, w?: number, bold?: boolean): number {
    text = clipText(text);
    const ctx = measure();
    // Without a canvas (SSR / tests) fall back to a rough per-character estimate.
    if (!ctx) return String(text).length * h * 0.62;
    ctx.font = (bold ? '600 ' : '400 ') + '100px ' + FONT;
    let m = 0;
    for (const l of String(text).split('\n')) m = Math.max(m, ctx.measureText(l).width);
    return m / 100 * h * 1.32 * ((w || h) / h);
}

export function textBB(text: string, x: number, y: number, h: number, w: number | undefined, o: TextOpts = {}): BB {
    text = clipText(text);
    const tw = textWidth(text, h, w, o.bold);
    const lines = text.split('\n').length;
    const th = h * 1.32 * (1 + (lines - 1) * 1.26);
    if (o.rot === 90 || o.rot === 270 || o.rot === -90) return [x - th / 2, y - tw / 2, x + th / 2, y + tw / 2];
    const x0 = o.hj === 'L' ? x : o.hj === 'R' ? x - tw : x - tw / 2;
    const y0 = o.vj === 'T' ? y : o.vj === 'B' ? y - th : y - th / 2;
    return [x0, y0, x0 + tw, y0 + th];
}
