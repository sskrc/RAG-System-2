/**
 * Caption and subtitle formats reduced to timed cues: SCC and MCC (EIA-608), TTML / DFXP, SAMI,
 * YouTube SBV, MicroDVD `.sub`, and the karaoke lyrics of `.kar`. The cues are then written as SRT
 * for the app's subtitle viewer. VobSub `.idx` (a time and position table) and Blu-ray `.sup`
 * (pictures) have their own readers.
 */

import { Cc608 } from './cc608';
import { splitLines } from './text';

export interface Cue { start: number; end: number; text: string }

export class CaptionError extends Error {}

const FRAME_RATE = 30000 / 1001;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function srtTime(sec: number): string {
    const ms = Math.max(0, Math.round(sec * 1000));
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** The cues as SRT, which the subtitle viewer reads. */
export function cuesToSrt(cues: Cue[]): string {
    return cues
        .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(Math.max(c.end, c.start))}\n${c.text.replace(/\n{2,}/g, '\n')}\n`)
        .join('\n');
}

// ───────────────────────── SCC ─────────────────────────

export function parseScc(text: string): Cue[] {
    const dec = new Cc608();
    let any = false;
    for (const line of splitLines(text)) {
        const m = /^(\d\d):(\d\d):(\d\d)([:;])(\d\d)\s+(.+)$/.exec(line.trim());
        if (!m) continue;
        any = true;
        const hms = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        // Non-drop-frame codes count frames of 29.97 fps; drop-frame ones follow the clock.
        const base = m[4] === ';' ? hms + Number(m[5]) / FRAME_RATE : (hms * 30 + Number(m[5])) / FRAME_RATE;
        m[6].split(/\s+/).forEach((word, i) => {
            if (!/^[0-9a-fA-F]{4}$/.test(word)) return;
            dec.pair(base + i / FRAME_RATE, parseInt(word.slice(0, 2), 16), parseInt(word.slice(2), 16));
        });
    }
    if (!any) throw new CaptionError('no caption lines');
    return dec.finish();
}

// ───────────────────────── MCC ─────────────────────────

const MCC_CODES: Record<string, string> = {
    G: 'FA0000', H: 'FA0000'.repeat(2), I: 'FA0000'.repeat(3), J: 'FA0000'.repeat(4), K: 'FA0000'.repeat(5),
    L: 'FA0000'.repeat(6), M: 'FA0000'.repeat(7), N: 'FA0000'.repeat(8), O: 'FA0000'.repeat(9),
    P: 'FB8080', Q: 'FC8080', R: 'FD8080', S: '9669', T: '6101', U: 'E1000000', Z: '00',
};

function mccBytes(data: string): number[] {
    const hex = data.replace(/[G-UZ]/g, c => MCC_CODES[c] ?? '').replace(/[^0-9A-Fa-f]/g, '');
    const out: number[] = [];
    for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
}

export function parseMcc(text: string): Cue[] {
    let fps = FRAME_RATE;
    let dropFrame = true;
    const dec = new Cc608();
    let any = false;
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        const rate = /^Time Code Rate\s*=\s*(\d+)(DF)?/i.exec(line);
        if (rate) {
            const n = Number(rate[1]);
            dropFrame = Boolean(rate[2]);
            fps = dropFrame ? (n * 1000) / 1001 : n;
            continue;
        }
        const m = /^(\d\d):(\d\d):(\d\d)[:;](\d\d)\s+(\S+)/.exec(line);
        if (!m) continue;
        any = true;
        const nominal = Math.round(fps);
        const hms = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        const t = dropFrame ? hms + Number(m[4]) / fps : (hms * nominal + Number(m[4])) / fps;
        const b = mccBytes(m[5]);
        // The CDP's cc_data section: 0x72, count (low five bits), then three bytes per item.
        for (let i = 0; i < b.length - 1; i++) {
            if (b[i] !== 0x72 || (b[i + 1] & 0xe0) !== 0xe0) continue;
            const count = b[i + 1] & 0x1f;
            if (i + 2 + count * 3 > b.length) continue;
            for (let k = 0; k < count; k++) {
                const o = i + 2 + k * 3;
                // Valid line-21 field 1 data only; field 2 and the 708 packets are not read.
                if ((b[o] & 0x07) === 0x04) dec.pair(t, b[o + 1], b[o + 2]);
            }
            break;
        }
    }
    if (!any) throw new CaptionError('no caption lines');
    return dec.finish();
}

// ───────────────────────── TTML / DFXP ─────────────────────────

function ttmlTime(value: string | null, frameRate: number, tickRate: number): number | null {
    if (!value) return null;
    const v = value.trim();
    const clock = /^(\d+):(\d\d):(\d\d)(?:\.(\d+)|:(\d+)(?:\.\d+)?)?$/.exec(v);
    if (clock) {
        const frac = clock[4] ? Number(`0.${clock[4]}`) : clock[5] ? Number(clock[5]) / frameRate : 0;
        return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) + frac;
    }
    const offset = /^(\d+(?:\.\d+)?)(h|ms|m|s|f|t)$/.exec(v);
    if (offset) {
        const n = Number(offset[1]);
        const unit = { h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / frameRate, t: 1 / tickRate }[offset[2]] as number;
        return n * unit;
    }
    const plain = Number(v);
    return Number.isFinite(plain) ? plain : null;
}

function nodeText(node: Node, out: string[]): void {
    for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) out.push((child.textContent ?? '').replace(/\s+/g, ' '));
        else if (child.nodeType === 1) {
            if ((child as Element).localName === 'br') out.push('\n');
            else nodeText(child, out);
        }
    }
}

export function parseTtml(text: string): Cue[] {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new CaptionError('not XML');
    const root = doc.documentElement;
    const param = (name: string) => root.getAttribute(`ttp:${name}`) ?? root.getAttributeNS('http://www.w3.org/ns/ttml#parameter', name);
    const frameRate = Number(param('frameRate')) || 30;
    const tickRate = Number(param('tickRate')) || 10_000_000;
    const cues: Cue[] = [];
    for (const p of Array.from(doc.getElementsByTagNameNS('*', 'p'))) {
        const begin = ttmlTime(p.getAttribute('begin'), frameRate, tickRate);
        if (begin === null) continue;
        const dur = ttmlTime(p.getAttribute('dur'), frameRate, tickRate);
        const end = ttmlTime(p.getAttribute('end'), frameRate, tickRate) ?? (dur !== null ? begin + dur : begin + 3);
        const parts: string[] = [];
        nodeText(p, parts);
        const lines = parts.join('').split('\n').map(l => l.trim()).filter(Boolean);
        if (lines.length) cues.push({ start: begin, end, text: lines.join('\n') });
    }
    if (cues.length === 0) throw new CaptionError('no paragraphs');
    return cues.sort((a, b) => a.start - b.start);
}

// ───────────────────────── SAMI ─────────────────────────

const decodeEntities = (s: string) => s
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));

export function parseSami(text: string): { cues: Cue[]; classes: string[] } {
    const syncs: { at: number; cls: string; text: string }[] = [];
    const re = /<SYNC\s+Start\s*=\s*["']?(\d+)["']?[^>]*>([\s\S]*?)(?=<SYNC\b|<\/BODY|$)/gi;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const p = /<P\b([^>]*)>/i.exec(m[2]);
        const cls = /Class\s*=\s*["']?([\w-]+)/i.exec(p?.[1] ?? '')?.[1] ?? '';
        const body = p ? m[2].slice(p.index + p[0].length) : m[2];
        const plain = decodeEntities(body.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
            .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
        syncs.push({ at: Number(m[1]) / 1000, cls, text: plain });
    }
    if (syncs.length === 0) throw new CaptionError('no SYNC points');
    const classes = [...new Set(syncs.map(s => s.cls))];
    // One language at a time: the first class written.
    const mine = syncs.filter(s => s.cls === classes[0]);
    const cues: Cue[] = [];
    mine.forEach((s, i) => {
        if (!s.text) return;
        const next = mine[i + 1];
        cues.push({ start: s.at, end: next ? next.at : s.at + 3, text: s.text });
    });
    return { cues, classes: classes.filter(Boolean) };
}

// ───────────────────────── SBV ─────────────────────────

export function parseSbv(text: string): Cue[] {
    const time = (s: string) => {
        const m = /^(\d+):(\d\d):(\d\d)\.(\d+)$/.exec(s.trim());
        return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : null;
    };
    const cues: Cue[] = [];
    for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
        const lines = block.split('\n');
        const head = lines[0].split(',');
        const start = time(head[0] ?? '');
        const end = time(head[1] ?? '');
        if (start === null || end === null) continue;
        const body = lines.slice(1).join('\n').trim();
        if (body) cues.push({ start, end, text: body });
    }
    if (cues.length === 0) throw new CaptionError('no cues');
    return cues;
}

// ───────────────────────── MicroDVD ─────────────────────────

export function parseMicroDvd(text: string): Cue[] {
    let fps = 23.976;
    const rows: { a: number; b: number; text: string }[] = [];
    for (const line of splitLines(text)) {
        const m = /^\{(\d+)\}\{(\d+)\}(.*)$/.exec(line.trim());
        if (!m) continue;
        const a = Number(m[1]);
        const b = Number(m[2]);
        // `{1}{1}25` sets the frame rate.
        if (rows.length === 0 && a === 1 && b === 1 && Number(m[3]) >= 10 && Number(m[3]) <= 120) { fps = Number(m[3]); continue; }
        rows.push({ a, b, text: m[3].replace(/\{[^}]*\}/g, '').split('|').join('\n').trim() });
    }
    if (rows.length === 0) throw new CaptionError('no cues');
    return rows.filter(r => r.text).map(r => ({ start: r.a / fps, end: Math.max(r.b, r.a) / fps, text: r.text }));
}

// ───────────────────────── VobSub index ─────────────────────────

export interface VobSubIndex {
    meta: [string, string][];
    palette: string[];
    tracks: { id: string; entries: { time: string; filepos: string }[] }[];
}

export function parseVobSubIndex(text: string): VobSubIndex {
    const meta: [string, string][] = [];
    let palette: string[] = [];
    const tracks: VobSubIndex['tracks'] = [];
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const kv = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = kv[1].toLowerCase();
        if (key === 'palette') palette = kv[2].split(',').map(c => c.trim()).filter(c => /^[0-9a-fA-F]{6}$/.test(c));
        else if (key === 'id') {
            const idx = /index\s*:\s*(\d+)/i.exec(kv[2]);
            tracks.push({ id: `${kv[2].split(',')[0].trim()}${idx ? ` #${idx[1]}` : ''}`, entries: [] });
        } else if (key === 'timestamp') {
            const m = /^(\S+),\s*filepos\s*:\s*(\S+)/i.exec(kv[2]);
            if (m && tracks.length) tracks[tracks.length - 1].entries.push({ time: m[1], filepos: m[2] });
        } else if (['size', 'org', 'scale', 'alpha', 'smooth', 'fadein', 'fadeout', 'align', 'time offset', 'forced subs', 'langidx', 'delay'].includes(key)) {
            meta.push([kv[1], kv[2]]);
        }
    }
    if (tracks.length === 0 && meta.length === 0) throw new CaptionError('not a VobSub index');
    return { meta, palette, tracks };
}
