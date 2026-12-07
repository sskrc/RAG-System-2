// XTrackCAD layouts (`.xtc`, the text format): straight and curved track from their end points and
// the curve's centre; a turnout as lines from its first end to the others (its own drawing
// is in a local frame that is not read).

import { fail, readAll, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GameReport, GameSection } from './types';

const MAX_TEXT = 32 * 1024 * 1024;
const MAX_SEGMENTS = 400000;
const ELEMENTS = new Set(['STRAIGHT', 'CURVE', 'TURNOUT', 'BEZIER', 'BZRLIN', 'JOINT', 'TURNTABLE', 'STRUCTURE', 'NOTE', 'CAR', 'DRAW', 'TEXT', 'CORNU', 'CORNU1']);

interface Pt { x: number; y: number; angle: number }
interface Element { kind: string; tokens: string[]; ends: Pt[] }

/** Whether a head is an XTrackCAD file: its comment line, or the header keywords. */
export const looksLikeXtrackcad = (head: Uint8Array): boolean => {
    const text = new TextDecoder('latin1').decode(head.subarray(0, 4096));
    return /^#XTrkCad/i.test(text) || (/^VERSION \d+ [\d.]+\r?$/m.test(text) && /^ROOMSIZE /m.test(text));
};

const arc = (out: number[], kinds: number[], cx: number, cy: number, r: number, from: number, sweep: number, kind: number): void => {
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
    let px = cx + r * Math.cos(from), py = cy + r * Math.sin(from);
    for (let i = 1; i <= steps; i++) {
        const a = from + (sweep * i) / steps;
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        out.push(px, py, x, y); kinds.push(kind);
        px = x; py = y;
    }
};

const TAU = Math.PI * 2;
const norm = (a: number): number => ((a % TAU) + TAU) % TAU;

export async function describeXtrackcad(io: Io): Promise<GameReport> {
    const text = new TextDecoder('latin1').decode(await readAll(io, MAX_TEXT));
    if (!/^#XTrkCad/i.test(text) && !/^VERSION \d+ /m.test(text)) fail('not an XTrackCAD file');
    const lines = text.split(/\r?\n/);
    const header = new Map<string, string>();
    const layers: string[][] = [];
    const elements: Element[] = [];
    let cur: Element | null = null;
    for (const raw of lines) {
        if (!raw) continue;
        if (raw[0] === '\t' || raw[0] === ' ') {
            if (!cur) continue;
            const t = raw.trim().split(/\s+/);
            if (t[0] === 'T' && t.length >= 5) cur.ends.push({ x: Number(t[2]), y: Number(t[3]), angle: Number(t[4]) });
            else if (t[0] === 'E' && t.length >= 4) cur.ends.push({ x: Number(t[1]), y: Number(t[2]), angle: Number(t[3]) });
            continue;
        }
        const tokens = raw.trim().split(/\s+/);
        const key = tokens[0];
        if (key === 'END') { cur = null; continue; }
        if (ELEMENTS.has(key)) { cur = { kind: key, tokens, ends: [] }; elements.push(cur); continue; }
        cur = null;
        if (key === 'LAYERS' && tokens[1] !== 'CURRENT') { const m = /"(.*)"/.exec(raw); layers.push([tokens[1], m ? m[1] : '']); }
        else if (!header.has(key)) header.set(key, raw.slice(key.length).trim());
    }
    const segments: number[] = [], kinds: number[] = [];
    const counts = new Map<string, number>();
    for (const e of elements) {
        counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
        if (segments.length / 4 > MAX_SEGMENTS) break;
        const [a, b] = e.ends;
        if (e.kind === 'STRAIGHT' && a && b) { segments.push(a.x, a.y, b.x, b.y); kinds.push(0); }
        else if (e.kind === 'CURVE' && a && b) {
            const cx = Number(e.tokens[8]), cy = Number(e.tokens[9]), r = Number(e.tokens[11]);
            const da = Math.hypot(a.x - cx, a.y - cy), db = Math.hypot(b.x - cx, b.y - cy);
            if (Number.isFinite(cx + cy + r) && r > 0 && Math.abs(da - r) < 0.05 * r + 0.01 && Math.abs(db - r) < 0.05 * r + 0.01) {
                const fa = Math.atan2(a.y - cy, a.x - cx), fb = Math.atan2(b.y - cy, b.x - cx);
                // The end's angle is its outward heading, measured clockwise from north; leaving it along the track is the opposite way.
                const leave = Math.PI / 2 - ((a.angle + 180) * Math.PI) / 180;
                const ccw = Math.cos(leave - (fa + Math.PI / 2)) > 0;
                const sweep = ccw ? norm(fb - fa) : -norm(fa - fb);
                arc(segments, kinds, cx, cy, r, fa, sweep, 0);
            } else { segments.push(a.x, a.y, b.x, b.y); kinds.push(0); }
        } else if (a && e.ends.length >= 2) {
            const kind = e.kind === 'TURNOUT' ? 1 : 2;
            for (let i = 1; i < e.ends.length; i++) { segments.push(a.x, a.y, e.ends[i].x, e.ends[i].y); kinds.push(kind); }
        }
    }
    if (!segments.length && !elements.length) fail('no track found');
    const sections: GameSection[] = [
        kv(undefined, [['title', [header.get('TITLE1'), header.get('TITLE2')].filter(Boolean).join(' / ')], ['scale', header.get('SCALE')], ['room size', header.get('ROOMSIZE')], ['version', header.get('VERSION')], ['written by', lines[0]?.startsWith('#') ? lines[0].slice(1).trim() : ''], ['elements', elements.length]]),
    ];
    if (segments.length) sections.push({ kind: 'drawing', title: 'plan', drawing: { type: 'lines', segments, kinds } });
    sections.push(table('elements', ['kind', 'count'], [...counts].map(([k, v]) => [k.toLowerCase(), String(v)])));
    if (layers.length) sections.push(table('layers', ['#', 'name'], layers));
    return { summary: `${elements.length} elements`, sections, note: 'xtcApprox', source: text };
}
