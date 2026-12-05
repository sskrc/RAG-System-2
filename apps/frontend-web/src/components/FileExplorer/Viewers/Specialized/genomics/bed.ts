// Text track formats of the UCSC family: BED (3 to 12 columns), bedGraph and
// WIG (variableStep / fixedStep). Coordinates are kept 0-based half-open, as
// BED writes them; WIG's 1-based starts are converted.

export interface Feature {
    start: number;
    end: number;
    name: string;
    score: number | null;
    strand: string;
    thickStart: number;
    thickEnd: number;
    rgb: string | null;
    /** BED12 blocks: [start, end) in chromosome coordinates. */
    blocks: [number, number][] | null;
    /** The columns past the ones BED names (BED+N, bigBed extras), in order. */
    extra: string[];
}

export interface SignalSpan {
    start: number;
    end: number;
    value: number;
    /** Zoom summaries carry the extremes of the bases they cover. */
    min?: number;
    max?: number;
}

export interface BedFile {
    kind: 'bed';
    /** Per chromosome, sorted by start. */
    chroms: Map<string, Feature[]>;
    total: number;
    /** The widest feature per chromosome, for the overlap search. */
    maxLen: Map<string, number>;
    columns: number;
    trackLine: string | null;
    truncated: boolean;
}

export interface SignalFile {
    kind: 'signal';
    format: 'bedgraph' | 'wig';
    chroms: Map<string, SignalSpan[]>;
    total: number;
    trackLine: string | null;
    min: number;
    max: number;
    truncated: boolean;
}

const MAX_RECORDS = 2_000_000;

export class TrackParseError extends Error {
    constructor(readonly code: 'EMPTY' | 'NOT_BED' | 'NOT_WIG' | 'NOT_BIGWIG' | 'BAD_BIGWIG') { super(code); }
}

const splitFields = (line: string): string[] => (line.includes('\t') ? line.split('\t') : line.trim().split(/\s+/));

const lines = (text: string, truncated: boolean): string[] => {
    const all = text.split('\n');
    if (truncated && all.length > 1) all.pop();
    return all;
};

const intOf = (s: string | undefined): number | null => {
    if (s === undefined) return null;
    const v = Number(s);
    return Number.isInteger(v) && v >= 0 ? v : null;
};

const rgbOf = (s: string | undefined): string | null => {
    if (!s || s === '0' || s === '.') return null;
    const m = /^(\d{1,3}),(\d{1,3}),(\d{1,3})$/.exec(s.trim().replace(/^"|"$/g, ''));
    return m && +m[1] < 256 && +m[2] < 256 && +m[3] < 256 ? `rgb(${m[1]}, ${m[2]}, ${m[3]})` : null;
};

export function parseBed(text: string, truncated: boolean): BedFile {
    const chroms = new Map<string, Feature[]>();
    let total = 0;
    let columns = 3;
    let trackLine: string | null = null;
    let capped = false;
    for (const raw of lines(text, truncated)) {
        const line = raw.replace(/\r$/, '');
        if (!line || line[0] === '#') continue;
        if (line.startsWith('track') || line.startsWith('browser')) {
            if (line.startsWith('track') && trackLine === null) trackLine = line;
            continue;
        }
        const f = splitFields(line);
        const start = intOf(f[1]);
        const end = intOf(f[2]);
        if (f.length < 3 || start === null || end === null || end < start) {
            if (total === 0 && chroms.size === 0) throw new TrackParseError('NOT_BED');
            continue;
        }
        if (total >= MAX_RECORDS) { capped = true; break; }
        columns = Math.max(columns, f.length);
        const score = f[4] !== undefined && f[4] !== '.' && Number.isFinite(Number(f[4])) ? Number(f[4]) : null;
        const sizes = f[10]?.split(',').filter(Boolean).map(Number);
        const starts = f[11]?.split(',').filter(Boolean).map(Number);
        const blockCount = intOf(f[9]);
        let blocks: [number, number][] | null = null;
        if (sizes && starts && blockCount && sizes.length >= blockCount && starts.length >= blockCount) {
            blocks = [];
            for (let i = 0; i < Math.min(blockCount, 5000); i++) {
                if (Number.isFinite(sizes[i]) && Number.isFinite(starts[i])) blocks.push([start + starts[i], start + starts[i] + sizes[i]]);
            }
        }
        const feature: Feature = {
            start, end, name: f[3] ?? '', score, strand: f[5] === '+' || f[5] === '-' ? f[5] : '.',
            thickStart: intOf(f[6]) ?? start, thickEnd: intOf(f[7]) ?? end, rgb: rgbOf(f[8]), blocks, extra: f.slice(12),
        };
        let list = chroms.get(f[0]);
        if (!list) chroms.set(f[0], (list = []));
        list.push(feature);
        total++;
    }
    if (total === 0) throw new TrackParseError('EMPTY');
    const maxLen = new Map<string, number>();
    for (const [c, list] of chroms) {
        list.sort((a, b) => a.start - b.start);
        let m = 0;
        for (const x of list) m = Math.max(m, x.end - x.start);
        maxLen.set(c, m);
    }
    return { kind: 'bed', chroms, total, maxLen, columns, trackLine, truncated: truncated || capped };
}

/** bedGraph (`chrom start end value`) or WIG (variableStep / fixedStep). */
export function parseSignalText(text: string, truncated: boolean, hint: 'bedgraph' | 'wig'): SignalFile {
    const chroms = new Map<string, SignalSpan[]>();
    let total = 0;
    let trackLine: string | null = null;
    let min = Infinity;
    let max = -Infinity;
    let capped = false;
    let mode: 'graph' | 'var' | 'fixed' = 'graph';
    let chrom = '';
    let span = 1;
    let step = 1;
    let next = 0;
    let sawWig = false;
    const push = (c: string, start: number, end: number, value: number) => {
        if (!Number.isFinite(value)) return;
        let list = chroms.get(c);
        if (!list) chroms.set(c, (list = []));
        list.push({ start, end, value });
        total++;
        if (value < min) min = value;
        if (value > max) max = value;
    };
    for (const raw of lines(text, truncated)) {
        const line = raw.replace(/\r$/, '').trim();
        if (!line || line[0] === '#') continue;
        if (line.startsWith('track')) { if (trackLine === null) trackLine = line; continue; }
        if (line.startsWith('browser')) continue;
        if (line.startsWith('variableStep') || line.startsWith('fixedStep')) {
            sawWig = true;
            const attrs = new Map<string, string>();
            for (const m of line.matchAll(/(\w+)=(\S+)/g)) attrs.set(m[1], m[2]);
            mode = line.startsWith('fixedStep') ? 'fixed' : 'var';
            chrom = attrs.get('chrom') ?? '';
            span = Math.max(1, Number(attrs.get('span') ?? 1) || 1);
            step = Math.max(1, Number(attrs.get('step') ?? 1) || 1);
            next = (Number(attrs.get('start') ?? 1) || 1) - 1;
            continue;
        }
        if (total >= MAX_RECORDS) { capped = true; break; }
        const f = splitFields(line);
        if (mode === 'var') {
            const pos = Number(f[0]);
            if (Number.isFinite(pos) && chrom) push(chrom, pos - 1, pos - 1 + span, Number(f[1]));
        } else if (mode === 'fixed') {
            if (chrom) push(chrom, next, next + span, Number(f[0]));
            next += step;
        } else {
            const s = intOf(f[1]);
            const e = intOf(f[2]);
            if (f.length < 4 || s === null || e === null) {
                if (total === 0) throw new TrackParseError(hint === 'wig' ? 'NOT_WIG' : 'NOT_BED');
                continue;
            }
            push(f[0], s, e, Number(f[3]));
        }
    }
    if (total === 0) throw new TrackParseError('EMPTY');
    for (const list of chroms.values()) {
        let sorted = true;
        for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].start) { sorted = false; break; }
        if (!sorted) list.sort((a, b) => a.start - b.start);
    }
    return { kind: 'signal', format: sawWig ? 'wig' : 'bedgraph', chroms, total, trackLine, min, max, truncated: truncated || capped };
}

/** Index of the first feature whose start is at least `pos`. */
function lowerBoundStart(list: { start: number }[], pos: number): number {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (list[mid].start < pos) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** The items of a start-sorted list overlapping [start, end), given the widest item. */
export function overlapping<T extends { start: number; end: number }>(list: T[], start: number, end: number, maxLen: number, cap = Infinity): T[] {
    const out: T[] = [];
    for (let i = lowerBoundStart(list, start - maxLen); i < list.length && list[i].start < end; i++) {
        if (list[i].end > start) { out.push(list[i]); if (out.length >= cap) break; }
    }
    return out;
}
