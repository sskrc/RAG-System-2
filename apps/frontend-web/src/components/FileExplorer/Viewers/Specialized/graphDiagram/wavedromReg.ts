import { INK, INK_DIM, WAVE_DATA } from './palette';
import type { Scene, SceneItem } from './scene';

// WaveDrom's bit-field diagram: `{reg: [{bits, name, attr, type, rotate}, ...],
// config: {lanes, bits, hspace, vspace, bigendian, fontsize}}`. Fields fill from
// bit 0 up; the register is cut into `lanes` rows, the top row holding the
// highest bits (the lowest, when `bigendian`). A field that crosses a row end is
// drawn in both rows.

const MAX_BITS = 4096;
const BOX_H = 40;
const HEAD_H = 18;
const ATTR_H = 16;

interface RegField { bits: number; name: string; attrs: string[]; type: number; rotate: number; lsb: number }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asText = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const clamp = (v: unknown, lo: number, hi: number, dflt: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

export function parseBitField(doc: Record<string, unknown>): Scene {
    const reg = doc.reg as unknown[];
    const config = isRecord(doc.config) ? doc.config : {};
    const fields: RegField[] = [];
    let pos = 0;
    for (const raw of reg) {
        if (!isRecord(raw)) continue;
        const bits = Math.floor(clamp(raw.bits, 1, MAX_BITS, 1));
        const attr = raw.attr;
        fields.push({
            bits, name: asText(raw.name), type: typeof raw.type === 'number' ? raw.type : 0, rotate: typeof raw.rotate === 'number' ? raw.rotate : 0, lsb: pos,
            attrs: Array.isArray(attr) ? attr.map(asText).filter(Boolean) : asText(attr) ? [asText(attr)] : [],
        });
        pos += bits;
        if (pos > MAX_BITS) break;
    }
    if (fields.length === 0) throw new Error('format');
    const total = Math.floor(clamp(config.bits, 1, MAX_BITS, pos));
    const lanes = Math.floor(clamp(config.lanes, 1, 64, 1));
    const per = Math.ceil(total / lanes);
    const width = clamp(config.hspace, 200, 2400, 800);
    const cw = width / per;
    const big = config.bigendian === true;
    const rowH = HEAD_H + BOX_H + ATTR_H * Math.max(1, ...fields.map(f => f.attrs.length)) + 6;
    const fontSize = clamp(config.fontsize, 8, 28, 14);
    const left = 8;
    const items: SceneItem[] = [];

    for (let lane = 0; lane < lanes; lane++) {
        const base = lane * per;
        const row = big ? lane : lanes - 1 - lane;
        const y0 = row * rowH;
        items.push({ k: 'rect', x: left, y: y0 + HEAD_H, w: per * cw, h: BOX_H, stroke: INK, sw: 1 });
        for (const f of fields) {
            const a = Math.max(f.lsb, base), b = Math.min(f.lsb + f.bits - 1, base + per - 1);
            if (a > b) continue;
            const xOf = (bit: number): number => left + (big ? bit - base : per - 1 - (bit - base)) * cw;
            const x0 = big ? xOf(a) : xOf(b);
            const w = (b - a + 1) * cw;
            const fill = f.type >= 2 ? WAVE_DATA[Math.min(f.type - 1, WAVE_DATA.length - 1)] : undefined;
            items.push({ k: 'rect', x: x0, y: y0 + HEAD_H, w, h: BOX_H, fill, stroke: INK, sw: 1 });
            const lo = xOf(a) + cw / 2, hi = xOf(b) + cw / 2;
            items.push({ k: 'text', x: lo, y: y0 + HEAD_H - 5, text: String(a), size: 10, anchor: 'middle', fill: INK_DIM });
            if (b !== a) items.push({ k: 'text', x: hi, y: y0 + HEAD_H - 5, text: String(b), size: 10, anchor: 'middle', fill: INK_DIM });
            if (f.name) {
                const room = f.rotate ? BOX_H - 4 : w - 4;
                const max = Math.max(1, Math.floor(room / (fontSize * 0.6)));
                const text = f.name.length > max ? `${f.name.slice(0, Math.max(1, max - 1))}…` : f.name;
                items.push({ k: 'text', x: x0 + w / 2, y: y0 + HEAD_H + BOX_H / 2 + (f.rotate ? 0 : fontSize * 0.35), text, size: fontSize, anchor: 'middle', fill: INK, rot: f.rotate || undefined });
            }
            f.attrs.forEach((t, i) => items.push({ k: 'text', x: x0 + w / 2, y: y0 + HEAD_H + BOX_H + 13 + i * ATTR_H, text: t, size: 11, anchor: 'middle', fill: INK }));
        }
    }
    return { items, skipped: 0 };
}
