// SAM / BAM (and the BAI index of a BAM). One record shape for the table;
// the statistics (flag counts, MAPQ spread, coverage per reference) are
// accumulated while the records stream past, so nothing is kept per read
// beyond the first `TABLE_ROWS`.

import { inflateGzipLike } from '../genomics/bgzf';

export interface RefSeq { name: string; length: number }

export interface ReadRow {
    qname: string;
    flag: number;
    rname: string;
    /** 1-based; 0 when unplaced. */
    pos: number;
    mapq: number;
    cigar: string;
    rnext: string;
    pnext: number;
    tlen: number;
    seq: string;
    qual: string;
    tags: string;
}

export interface ReadStats {
    total: number;
    mapped: number;
    paired: number;
    properPair: number;
    reverse: number;
    secondary: number;
    supplementary: number;
    duplicate: number;
    qcFail: number;
    /** Reads with MAPQ 0, 1-9, 10-19 ... 50-59, 60+ (7 bins). */
    mapqBins: number[];
}

export interface RefCoverage {
    name: string;
    length: number;
    reads: number;
    /** Reads overlapping each of `COVER_BINS` equal slices of the reference. */
    bins: number[];
}

export interface ReadFile {
    kind: 'sam' | 'bam';
    header: string;
    refs: RefSeq[];
    rows: ReadRow[];
    stats: ReadStats;
    coverage: RefCoverage[];
    /** Parsing stopped at a cap (records or bytes). */
    truncated: boolean;
}

export interface BaiRef {
    bins: number;
    chunks: number;
    intervals: number;
    mapped: number | null;
    unmapped: number | null;
}

export interface BaiFile { refs: BaiRef[]; noCoordinate: number | null }

export class ReadAlignError extends Error {
    constructor(readonly code: 'notSam' | 'notBam' | 'notBai' | 'empty') { super(code); }
}

export const COVER_BINS = 240;
const TABLE_ROWS = 3000;
const MAX_RECORDS = 400_000;
const MAX_INFLATED = 256 * 1024 * 1024;

const newStats = (): ReadStats => ({
    total: 0, mapped: 0, paired: 0, properPair: 0, reverse: 0, secondary: 0, supplementary: 0, duplicate: 0, qcFail: 0,
    mapqBins: [0, 0, 0, 0, 0, 0, 0],
});

class Collector {
    rows: ReadRow[] = [];
    stats = newStats();
    private cover = new Map<string, RefCoverage>();
    constructor(refs: RefSeq[]) {
        for (const r of refs) this.cover.set(r.name, { name: r.name, length: r.length, reads: 0, bins: new Array<number>(COVER_BINS).fill(0) });
    }

    add(row: ReadRow, refSpan: number, keepRow: boolean) {
        const s = this.stats;
        const f = row.flag;
        s.total++;
        if (!(f & 4)) s.mapped++;
        if (f & 1) s.paired++;
        if (f & 2) s.properPair++;
        if (f & 16) s.reverse++;
        if (f & 256) s.secondary++;
        if (f & 2048) s.supplementary++;
        if (f & 1024) s.duplicate++;
        if (f & 512) s.qcFail++;
        s.mapqBins[Math.min(6, Math.floor(row.mapq / 10))]++;
        if (keepRow) this.rows.push(row);
        if (f & 4 || row.pos <= 0) return;
        let c = this.cover.get(row.rname);
        if (!c) {
            // A reference missing from the header: size it by what it has been seen to span.
            c = { name: row.rname, length: 0, reads: 0, bins: new Array<number>(COVER_BINS).fill(0) };
            this.cover.set(row.rname, c);
        }
        c.reads++;
        if (c.length <= 0) return;
        const a = Math.min(COVER_BINS - 1, Math.floor(((row.pos - 1) / c.length) * COVER_BINS));
        const b = Math.min(COVER_BINS - 1, Math.floor(((row.pos - 1 + Math.max(1, refSpan) - 1) / c.length) * COVER_BINS));
        for (let i = a; i <= Math.max(a, b); i++) c.bins[i]++;
    }

    coverage(): RefCoverage[] { return [...this.cover.values()].filter(c => c.reads > 0); }
}

/** Reference bases a CIGAR string covers (M D N = X). */
const cigarSpan = (cigar: string): number => {
    if (cigar === '*') return 0;
    let span = 0;
    let n = 0;
    for (let i = 0; i < cigar.length; i++) {
        const c = cigar.charCodeAt(i);
        if (c >= 48 && c <= 57) { n = n * 10 + (c - 48); continue; }
        if (c === 77 || c === 68 || c === 78 || c === 61 || c === 88) span += n;
        n = 0;
    }
    return span;
};

export function parseSam(text: string, truncatedInput: boolean): ReadFile {
    const refs: RefSeq[] = [];
    const header: string[] = [];
    // The header comes first, so the collector can wait for the first record.
    let col: Collector | null = null;
    let truncated = truncatedInput;
    let i = 0;
    const len = text.length;
    while (i < len) {
        let nl = text.indexOf('\n', i);
        if (nl < 0) { nl = len; if (truncatedInput) break; }
        const line = text.substring(i, nl).replace(/\r$/, '');
        i = nl + 1;
        if (!line) continue;
        if (line.charCodeAt(0) === 64) {
            header.push(line);
            if (line.startsWith('@SQ')) {
                const sn = /\tSN:([^\t]+)/.exec(line);
                const ln = /\tLN:(\d+)/.exec(line);
                if (sn) refs.push({ name: sn[1], length: ln ? Number(ln[1]) : 0 });
            }
            continue;
        }
        const f = line.split('\t');
        if (f.length < 11 || !/^\d+$/.test(f[1])) {
            if (!col) throw new ReadAlignError('notSam');
            continue;
        }
        col ??= new Collector(refs);
        if (col.stats.total >= MAX_RECORDS) { truncated = true; break; }
        const row: ReadRow = {
            qname: f[0], flag: Number(f[1]), rname: f[2], pos: Number(f[3]) || 0, mapq: Number(f[4]) || 0, cigar: f[5],
            rnext: f[6], pnext: Number(f[7]) || 0, tlen: Number(f[8]) || 0, seq: f[9], qual: f[10], tags: f.slice(11).join('  '),
        };
        col.add(row, cigarSpan(row.cigar), col.rows.length < TABLE_ROWS);
    }
    if (!col && header.length === 0) throw new ReadAlignError('notSam');
    col ??= new Collector(refs);
    return { kind: 'sam', header: header.join('\n'), refs, rows: col.rows, stats: col.stats, coverage: col.coverage(), truncated };
}

const SEQ_CODES = '=ACMGRSVTWYHKDBN';
const CIGAR_OPS = 'MIDNSHP=X';

const readCString = (b: Uint8Array, at: number, len: number): string => {
    let s = '';
    const end = at + Math.max(0, len - 1);
    for (let i = at; i < end; i++) s += String.fromCharCode(b[i]);
    return s;
};

/** One tag's value as text, and the offset after it. */
function tagValue(b: Uint8Array, dv: DataView, type: number, at: number): { text: string; next: number } {
    switch (String.fromCharCode(type)) {
        case 'A': return { text: String.fromCharCode(b[at]), next: at + 1 };
        case 'c': return { text: String(dv.getInt8(at)), next: at + 1 };
        case 'C': return { text: String(b[at]), next: at + 1 };
        case 's': return { text: String(dv.getInt16(at, true)), next: at + 2 };
        case 'S': return { text: String(dv.getUint16(at, true)), next: at + 2 };
        case 'i': return { text: String(dv.getInt32(at, true)), next: at + 4 };
        case 'I': return { text: String(dv.getUint32(at, true)), next: at + 4 };
        case 'f': return { text: String(Number(dv.getFloat32(at, true).toPrecision(6))), next: at + 4 };
        case 'Z': case 'H': {
            let e = at;
            while (e < b.length && b[e] !== 0) e++;
            return { text: readCString(b, at, e - at + 1), next: e + 1 };
        }
        case 'B': {
            const sub = String.fromCharCode(b[at]);
            const n = dv.getInt32(at + 1, true);
            const size = sub === 'c' || sub === 'C' ? 1 : sub === 's' || sub === 'S' ? 2 : 4;
            const parts: string[] = [];
            for (let k = 0; k < Math.min(n, 16); k++) {
                const o = at + 5 + k * size;
                parts.push(String(sub === 'c' ? dv.getInt8(o) : sub === 'C' ? b[o] : sub === 's' ? dv.getInt16(o, true) : sub === 'S' ? dv.getUint16(o, true)
                    : sub === 'i' ? dv.getInt32(o, true) : sub === 'I' ? dv.getUint32(o, true) : Number(dv.getFloat32(o, true).toPrecision(6))));
            }
            return { text: `${sub},${parts.join(',')}${n > 16 ? ',…' : ''}`, next: at + 5 + n * size };
        }
        default: throw new Error('tag');
    }
}

export function parseBam(compressed: Uint8Array, truncatedInput: boolean): ReadFile {
    const inf = inflateGzipLike(compressed, MAX_INFLATED);
    const b = inf.data;
    if (b.length < 12 || b[0] !== 0x42 || b[1] !== 0x41 || b[2] !== 0x4d || b[3] !== 1) throw new ReadAlignError('notBam');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const lText = dv.getInt32(4, true);
    if (lText < 0 || 8 + lText + 4 > b.length) throw new ReadAlignError('notBam');
    const header = readCString(b, 8, lText + 1).replace(/\0+$/, '').replace(/\n+$/, '');
    let p = 8 + lText;
    const nRef = dv.getInt32(p, true);
    p += 4;
    if (nRef < 0 || nRef > 5_000_000) throw new ReadAlignError('notBam');
    const refs: RefSeq[] = [];
    for (let k = 0; k < nRef; k++) {
        if (p + 4 > b.length) throw new ReadAlignError('notBam');
        const ln = dv.getInt32(p, true);
        if (ln < 1 || p + 4 + ln + 4 > b.length) throw new ReadAlignError('notBam');
        refs.push({ name: readCString(b, p + 4, ln), length: dv.getInt32(p + 4 + ln, true) });
        p += 8 + ln;
    }
    const col = new Collector(refs);
    let truncated = truncatedInput || inf.truncated;
    while (p + 4 <= b.length) {
        const size = dv.getInt32(p, true);
        if (size < 32 || p + 4 + size > b.length) { truncated = true; break; }
        if (col.stats.total >= MAX_RECORDS) { truncated = true; break; }
        const q = p + 4;
        const refId = dv.getInt32(q, true);
        const pos = dv.getInt32(q + 4, true) + 1;
        const lName = b[q + 8];
        const mapq = b[q + 9];
        const nCigar = dv.getUint16(q + 12, true);
        const flag = dv.getUint16(q + 14, true);
        const lSeq = dv.getInt32(q + 16, true);
        const nextRef = dv.getInt32(q + 20, true);
        const nextPos = dv.getInt32(q + 24, true) + 1;
        const tlen = dv.getInt32(q + 28, true);
        let o = q + 32;
        if (lSeq < 0 || o + lName + nCigar * 4 + ((lSeq + 1) >> 1) + lSeq > p + 4 + size) { truncated = true; break; }
        const qname = readCString(b, o, lName);
        o += lName;
        let cigar = '';
        let span = 0;
        for (let k = 0; k < nCigar; k++) {
            const v = dv.getUint32(o + k * 4, true);
            const n = v >>> 4;
            const op = v & 15;
            cigar += n + (CIGAR_OPS[op] ?? '?');
            if (op === 0 || op === 2 || op === 3 || op === 7 || op === 8) span += n;
        }
        o += nCigar * 4;
        const keep = col.rows.length < TABLE_ROWS;
        let seq = '';
        let qual = '';
        let tags = '';
        if (keep) {
            for (let k = 0; k < lSeq; k++) seq += SEQ_CODES[(k & 1 ? b[o + (k >> 1)] & 15 : b[o + (k >> 1)] >> 4)];
            if (b[o + ((lSeq + 1) >> 1)] === 0xff) qual = '*';
            else for (let k = 0; k < lSeq; k++) qual += String.fromCharCode(Math.min(126, b[o + ((lSeq + 1) >> 1) + k] + 33));
            let t = o + ((lSeq + 1) >> 1) + lSeq;
            const end = p + 4 + size;
            const parts: string[] = [];
            try {
                while (t + 3 <= end) {
                    const tag = String.fromCharCode(b[t], b[t + 1]);
                    const ty = b[t + 2];
                    const v = tagValue(b, dv, ty, t + 3);
                    parts.push(`${tag}:${String.fromCharCode(ty)}:${v.text}`);
                    t = v.next;
                }
            } catch { /* an odd tag ends the list */ }
            tags = parts.join('  ');
        }
        col.add({
            qname, flag, rname: refId >= 0 && refId < refs.length ? refs[refId].name : '*', pos: Math.max(0, pos), mapq, cigar: cigar || '*',
            rnext: nextRef < 0 ? '*' : nextRef === refId ? '=' : (refs[nextRef]?.name ?? '*'), pnext: Math.max(0, nextPos), tlen,
            seq: seq || '*', qual: qual || '*', tags,
        }, span, keep);
        p += 4 + size;
    }
    if (col.stats.total === 0 && refs.length === 0) throw new ReadAlignError('empty');
    return { kind: 'bam', header, refs, rows: col.rows, stats: col.stats, coverage: col.coverage(), truncated };
}

const u64 = (dv: DataView, at: number) => dv.getUint32(at + 4, true) * 4294967296 + dv.getUint32(at, true);

export function parseBai(bytes: Uint8Array): BaiFile {
    if (bytes.length < 8 || bytes[0] !== 0x42 || bytes[1] !== 0x41 || bytes[2] !== 0x49 || bytes[3] !== 1) throw new ReadAlignError('notBai');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nRef = dv.getInt32(4, true);
    if (nRef < 0 || nRef > 5_000_000) throw new ReadAlignError('notBai');
    let p = 8;
    const refs: BaiRef[] = [];
    try {
        for (let r = 0; r < nRef && refs.length < 20000; r++) {
            const nBin = dv.getInt32(p, true);
            p += 4;
            let chunks = 0;
            let mapped: number | null = null;
            let unmapped: number | null = null;
            for (let k = 0; k < nBin; k++) {
                const bin = dv.getUint32(p, true);
                const nChunk = dv.getInt32(p + 4, true);
                p += 8;
                if (bin === 37450 && nChunk === 2) {
                    mapped = u64(dv, p + 16);
                    unmapped = u64(dv, p + 24);
                } else chunks += nChunk;
                p += nChunk * 16;
            }
            const nIntv = dv.getInt32(p, true);
            p += 4 + nIntv * 8;
            refs.push({ bins: mapped === null ? nBin : nBin - 1, chunks, intervals: nIntv, mapped, unmapped });
        }
    } catch { /* a cut-off index lists what it had */ }
    let noCoordinate: number | null = null;
    if (refs.length === nRef && p + 8 <= bytes.length) noCoordinate = u64(dv, p);
    if (refs.length === 0) throw new ReadAlignError('empty');
    return { refs, noCoordinate };
}
