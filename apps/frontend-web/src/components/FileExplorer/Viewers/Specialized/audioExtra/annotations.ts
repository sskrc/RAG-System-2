/**
 * Time-aligned annotations of speech: Praat TextGrid (long and short text forms), ELAN `.eaf`
 * (XML tiers over time slots) and the `.lab` label lines of HTK / Julius / HTS.
 */

import { FormatError } from './bytes';

export interface Annotation { start: number; end: number; text: string }

export interface Tier {
    name: string;
    /** `point` tiers carry instants (`start === end`). */
    kind: 'interval' | 'point';
    items: Annotation[];
    /** ELAN: the parent tier a dependent tier hangs from. */
    parent?: string;
}

export interface AnnotationDoc {
    format: string;
    tiers: Tier[];
    start: number;
    end: number;
    info: [string, string][];
    /** Audio / video file names the document says it annotates. */
    media: string[];
}

const MAX_ANNOTATIONS = 200_000;

/** Praat writes non-ASCII text as UTF-16 with a BOM. */
export function decodeAnnotationText(bytes: Uint8Array): string {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    return new TextDecoder('utf-8').decode(bytes.subarray(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0));
}

const unquote = (s: string) => (s.startsWith('"') && s.endsWith('"') && s.length >= 2 ? s.slice(1, -1).replace(/""/g, '"') : s);

function pushItem(tier: Tier, item: Annotation) {
    if (tier.items.length >= MAX_ANNOTATIONS) throw new FormatError('too many annotations');
    tier.items.push(item);
}

function finishDoc(format: string, tiers: Tier[], info: [string, string][], media: string[], xmin?: number, xmax?: number): AnnotationDoc {
    let start = xmin ?? Infinity, end = xmax ?? -Infinity;
    for (const t of tiers) for (const a of t.items) { if (xmin === undefined && a.start < start) start = a.start; if (xmax === undefined && a.end > end) end = a.end; }
    if (!Number.isFinite(start)) start = 0;
    if (!Number.isFinite(end) || end <= start) end = start + 1;
    return { format, tiers, start, end, info, media };
}

// ───────────────────────── TextGrid ─────────────────────────

export function parseTextGrid(text: string): AnnotationDoc {
    if (!/File type\s*=\s*"ooTextFile"|^\s*"?ooTextFile/.test(text.slice(0, 200)) || !/TextGrid/.test(text.slice(0, 300))) throw new FormatError('not a TextGrid');
    const tiers: Tier[] = [];
    let xmin: number | undefined, xmax: number | undefined;
    const long = /\bxmin\s*=/.test(text.slice(0, 2000));
    if (long) {
        // `key = value` pairs, in file order; a quoted value may span lines.
        const re = /(\w+)\s*=\s*("(?:[^"]|"")*"|\S+)/g;
        let m: RegExpExecArray | null;
        let tier: Tier | null = null;
        let inItems = false;
        let cur: { start?: number; end?: number; number?: number } = {};
        while ((m = re.exec(text))) {
            const key = m[1], val = m[2];
            if (key === 'class') {
                const v = unquote(val);
                if (v === 'IntervalTier' || v === 'TextTier') { tier = { name: '', kind: v === 'IntervalTier' ? 'interval' : 'point', items: [] }; tiers.push(tier); inItems = false; cur = {}; }
            } else if (!tier) {
                if (key === 'xmin') xmin = Number(val); else if (key === 'xmax') xmax = Number(val);
            } else if (key === 'name' && !inItems) tier.name = unquote(val);
            else if (key === 'size') inItems = true;
            else if (!inItems) continue;
            else if (key === 'xmin') cur.start = Number(val);
            else if (key === 'xmax') cur.end = Number(val);
            else if (key === 'number') cur.number = Number(val);
            else if (key === 'text' && tier.kind === 'interval') { pushItem(tier, { start: cur.start ?? 0, end: cur.end ?? 0, text: unquote(val) }); cur = {}; }
            else if (key === 'mark' && tier.kind === 'point') { const t = cur.number ?? 0; pushItem(tier, { start: t, end: t, text: unquote(val) }); cur = {}; }
        }
    } else {
        const tokens: string[] = text.match(/"(?:[^"]|"")*"|\S+/g) ?? [];
        let p = tokens.indexOf('"TextGrid"') + 1;
        if (p === 0) throw new FormatError('no TextGrid class');
        const next = () => { if (p >= tokens.length) throw new FormatError('truncated TextGrid'); return tokens[p++]; };
        xmin = Number(next()); xmax = Number(next());
        next(); // <exists>
        const n = Number(next());
        for (let i = 0; i < Math.min(n, 1000); i++) {
            const cls = unquote(next());
            const tier: Tier = { name: unquote(next()), kind: cls === 'IntervalTier' ? 'interval' : 'point', items: [] };
            if (cls !== 'IntervalTier' && cls !== 'TextTier') throw new FormatError(`tier class ${cls}`);
            next(); next();
            const count = Number(next());
            for (let k = 0; k < count; k++) {
                if (tier.kind === 'interval') { const a = Number(next()), b = Number(next()); pushItem(tier, { start: a, end: b, text: unquote(next()) }); }
                else { const t = Number(next()); pushItem(tier, { start: t, end: t, text: unquote(next()) }); }
            }
            tiers.push(tier);
        }
    }
    if (!tiers.length) throw new FormatError('no tiers');
    return finishDoc('Praat TextGrid', tiers, [['form', long ? 'long' : 'short']], [], xmin, xmax);
}

// ───────────────────────── ELAN ─────────────────────────

export function parseEaf(text: string): AnnotationDoc {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'ANNOTATION_DOCUMENT') throw new FormatError('not an ELAN document');
    const slots = new Map<string, number | null>();
    for (const ts of Array.from(doc.getElementsByTagName('TIME_SLOT'))) {
        const v = ts.getAttribute('TIME_VALUE');
        slots.set(ts.getAttribute('TIME_SLOT_ID') ?? '', v === null ? null : Number(v) / 1000);
    }
    // Slots without a time (symbolic subdivisions) take the time of the nearest aligned slot before them.
    let last = 0;
    for (const [k, v] of slots) { if (v === null) slots.set(k, last); else last = v; }
    const spans = new Map<string, { start: number; end: number }>();
    const tierEls = Array.from(doc.getElementsByTagName('TIER'));
    interface Pending { tier: Tier; id: string; ref: string; text: string }
    const pending: Pending[] = [];
    const tiers: Tier[] = [];
    let total = 0;
    for (const el of tierEls) {
        const tier: Tier = { name: el.getAttribute('TIER_ID') ?? '', kind: 'interval', items: [], parent: el.getAttribute('PARENT_REF') ?? undefined };
        tiers.push(tier);
        for (const ann of Array.from(el.getElementsByTagName('ANNOTATION'))) {
            if (++total > MAX_ANNOTATIONS) throw new FormatError('too many annotations');
            const al = ann.getElementsByTagName('ALIGNABLE_ANNOTATION')[0];
            const value = (ann.getElementsByTagName('ANNOTATION_VALUE')[0]?.textContent) ?? '';
            if (al) {
                const s = slots.get(al.getAttribute('TIME_SLOT_REF1') ?? '') ?? 0, e = slots.get(al.getAttribute('TIME_SLOT_REF2') ?? '') ?? s;
                spans.set(al.getAttribute('ANNOTATION_ID') ?? '', { start: s, end: e });
                tier.items.push({ start: s, end: e, text: value });
            } else {
                const rf = ann.getElementsByTagName('REF_ANNOTATION')[0];
                if (rf) pending.push({ tier, id: rf.getAttribute('ANNOTATION_ID') ?? '', ref: rf.getAttribute('ANNOTATION_REF') ?? '', text: value });
            }
        }
    }
    // Reference annotations take the span of what they refer to (which may itself be a reference).
    for (let pass = 0; pass < 8 && pending.length; pass++) {
        for (let i = pending.length - 1; i >= 0; i--) {
            const r = pending[i], span = spans.get(r.ref);
            if (!span) continue;
            spans.set(r.id, span);
            r.tier.items.push({ ...span, text: r.text });
            pending.splice(i, 1);
        }
    }
    for (const t of tiers) t.items.sort((a, b) => a.start - b.start || a.end - b.end);
    const media: string[] = [];
    for (const md of Array.from(doc.getElementsByTagName('MEDIA_DESCRIPTOR'))) {
        const u = md.getAttribute('RELATIVE_MEDIA_URL') || md.getAttribute('MEDIA_URL');
        if (u) media.push(decodeURIComponent(u.replace(/^file:\/\/\/?/, '').replace(/^\.\//, '')));
    }
    const info: [string, string][] = [];
    const author = root.getAttribute('AUTHOR'), version = root.getAttribute('VERSION');
    if (author) info.push(['author', author]);
    if (version) info.push(['version', version]);
    return finishDoc('ELAN', tiers, info, media);
}

// ───────────────────────── .lab ─────────────────────────

const LAB_LINE = /^(\d+(?:\.\d+)?)[ \t]+(\d+(?:\.\d+)?)[ \t]+(\S.*)$/;

/** `.lab` is also other things; this takes it when the head is `start end label` lines in order. */
export function sniffLab(head: Uint8Array): boolean {
    const text = new TextDecoder('utf-8').decode(head.subarray(0, 4096));
    const lines = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 12);
    if (lines.length === 0) return false;
    // The last line may be cut by the read.
    const usable = lines.length > 1 && head.length >= 4096 ? lines.slice(0, -1) : lines;
    let prev = -1;
    for (const l of usable) {
        const m = LAB_LINE.exec(l.trim());
        if (!m) return false;
        const a = Number(m[1]), b = Number(m[2]);
        if (b < a || a < prev) return false;
        prev = a;
    }
    return true;
}

export function parseLab(text: string): AnnotationDoc {
    const rows: { a: number; b: number; label: string }[] = [];
    for (const line of text.split(/\r?\n/)) {
        const m = LAB_LINE.exec(line.trim());
        if (!m) continue;
        if (rows.length >= MAX_ANNOTATIONS) throw new FormatError('too many annotations');
        rows.push({ a: Number(m[1]), b: Number(m[2]), label: m[3] });
    }
    if (!rows.length) throw new FormatError('no label lines');
    // HTK writes 100 ns units (integers in the millions); Julius and others write seconds.
    const maxEnd = Math.max(...rows.map(r => r.b));
    const htk = rows.every(r => Number.isInteger(r.a) && Number.isInteger(r.b)) && maxEnd >= 100000;
    const k = htk ? 1e-7 : 1;
    const tier: Tier = { name: 'label', kind: 'interval', items: rows.map(r => ({ start: r.a * k, end: r.b * k, text: r.label })) };
    return finishDoc('HTK / Julius lab', [tier], [['unit', htk ? '100 ns' : 's']], []);
}
