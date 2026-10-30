/**
 * FASTA / FASTQ / GenBank readers.
 *
 * All three work on the raw bytes in one pass and never decode the file as a
 * whole: a 100MB FASTQ decoded to a JS string is 200MB of UTF-16 before a
 * single record exists. Only header lines and feature text are decoded; the
 * residues go straight from the input into per-record byte arrays.
 *
 * Every record feeds the statistics. Only the first `maxHeldRecords` are kept
 * (with their residues, up to `maxHeldResidues` in total) for the list and the
 * sequence view; the caller says so when that cut applied.
 */

import { MAX_LOCATION_CHARS, parseLocation, type FeatureLocation } from './location';
import { classifyAlphabet, type Alphabet } from './seqOps';
import { StatsAccumulator, guessPhredOffset } from './stats';

export type SeqFormat = 'fasta' | 'fastq' | 'genbank';

export interface GenbankMeta {
    locusName: string;
    declaredLength: number;
    /** `DNA`, `mRNA`, `aa`-unit entries are `protein`, ... as written on the LOCUS line. */
    molType: string;
    topology: string;
    division: string;
    date: string;
    definition: string;
    accession: string;
    version: string;
    keywords: string;
    source: string;
    organism: string;
    taxonomy: string;
}

export interface Feature {
    type: string;
    location: FeatureLocation;
    /** In file order; a qualifier without `=` (e.g. `/pseudo`) has an empty value. */
    qualifiers: [string, string][];
}

export interface SeqRecord {
    /** Position in the file, 0-based. */
    index: number;
    id: string;
    description: string;
    /** Residues in the file, even when fewer are held in `seq`. */
    length: number;
    seq: Uint8Array;
    /** `seq` stops short of `length` because the residue budget ran out. */
    seqTruncated: boolean;
    /** FASTQ: Phred scores (offset already removed), aligned with `seq`. */
    qual: Uint8Array | null;
    alphabet: Alphabet;
    /** G+C over A/C/G/T/U; null for protein or an all-N record. */
    gc: number | null;
    genbank?: GenbankMeta;
    features?: Feature[];
}

export interface ParseWarning {
    code: 'fastqMalformed' | 'fastqLengthMismatch' | 'phred64' | 'noSequence' | 'unterminated' | 'featuresCut';
    count: number;
}

export interface ParsedFile {
    format: SeqFormat;
    alphabet: Alphabet;
    records: SeqRecord[];
    stats: StatsAccumulator;
    /** Records dropped from the list (still in the statistics). */
    recordsCut: boolean;
    /** Some held record's residues were cut short. */
    residuesCut: boolean;
    /** Parsing stopped before the end of the file (statistics cover a prefix). */
    stoppedEarly: boolean;
    phredOffset: 33 | 64;
    warnings: ParseWarning[];
}

export interface ParseLimits {
    maxHeldRecords: number;
    maxHeldResidues: number;
    maxStatRecords: number;
}

export const DEFAULT_LIMITS: ParseLimits = {
    maxHeldRecords: 5000,
    maxHeldResidues: 48_000_000,
    maxStatRecords: 20_000_000,
};

/**
 * Features kept for one record. Each is an object with its location and
 * qualifiers, and a file can hold one for every few lines; real records,
 * even whole bacterial genomes, have a few tens of thousands (47f).
 */
export const MAX_FEATURES_PER_RECORD = 100_000;

export class SequenceParseError extends Error {
    constructor(public code: 'EMPTY' | 'NOT_SEQUENCE' | 'GZIP' | 'BINARY' | 'NO_RECORDS') {
        super(code);
    }
}

// ---------------------------------------------------------------------------
// Byte classes
// ---------------------------------------------------------------------------

const K_RES = 1, K_LETTER = 2, K_NUC = 4, K_GC = 8, K_AT = 16, K_T = 32, K_U = 64;

/**
 * What each byte counts as inside a sequence line. Whitespace and digits (the
 * GenBank ORIGIN block numbers its lines) are skipped; letters, `*`, `-` and
 * `.` are residues.
 */
const KIND = (() => {
    const k = new Uint8Array(256);
    for (let c = 65; c <= 90; c++) { k[c] = K_RES | K_LETTER; k[c + 32] = K_RES | K_LETTER; }
    for (const ch of '*-.') k[ch.charCodeAt(0)] = K_RES;
    const add = (ch: string, bits: number) => {
        k[ch.charCodeAt(0)] |= bits;
        k[ch.toLowerCase().charCodeAt(0)] |= bits;
    };
    for (const ch of 'ACGTUN') add(ch, K_NUC);
    add('G', K_GC); add('C', K_GC);
    add('A', K_AT); add('T', K_AT | K_T); add('U', K_AT | K_U);
    return k;
})();

/** Grows one record's residues and counts them as they go by. */
class RecordBuilder {
    buf: Uint8Array;
    n = 0;
    len = 0;
    letters = 0;
    nuc = 0;
    gc = 0;
    at = 0;
    t = 0;
    u = 0;

    constructor(private cap: number, private comp: Float64Array) {
        this.buf = new Uint8Array(cap > 0 ? Math.min(cap, 1024) : 0);
    }

    add(src: Uint8Array, from: number, to: number) {
        const comp = this.comp;
        const cap = this.cap;
        let { n, len, letters, nuc, gc, at, t, u } = this;
        let buf = this.buf;
        for (let i = from; i < to; i++) {
            const b = src[i];
            const k = KIND[b];
            if (!k) continue;
            comp[b]++;
            len++;
            if (n < cap) {
                if (n === buf.length) {
                    const next = new Uint8Array(Math.min(cap, Math.max(1024, buf.length * 2)));
                    next.set(buf);
                    buf = next;
                }
                buf[n++] = b;
            }
            if (k & K_LETTER) {
                letters++;
                if (k & K_NUC) {
                    nuc++;
                    if (k & K_GC) gc++;
                    else if (k & K_AT) { at++; if (k & K_T) t++; else if (k & K_U) u++; }
                }
            }
        }
        this.buf = buf;
        this.n = n; this.len = len; this.letters = letters; this.nuc = nuc;
        this.gc = gc; this.at = at; this.t = t; this.u = u;
    }

    residues(): Uint8Array {
        return this.buf.length === this.n ? this.buf : this.buf.slice(0, this.n);
    }

    alphabet(): Alphabet {
        return classifyAlphabet({ letters: this.letters, nuc: this.nuc, t: this.t, u: this.u });
    }

    gcFraction(alphabet: Alphabet): number | null {
        if (alphabet === 'protein') return null;
        const d = this.gc + this.at;
        return d ? this.gc / d : null;
    }
}

// ---------------------------------------------------------------------------
// Sniffing
// ---------------------------------------------------------------------------

const decoder = new TextDecoder('utf-8');
const text = (b: Uint8Array, from: number, to: number) => decoder.decode(b.subarray(from, to));

/** First meaningful byte, past a UTF-8 BOM and blank lines. */
function contentStart(b: Uint8Array): number {
    let i = 0;
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
    while (i < b.length && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
    return i;
}

/**
 * The format the bytes are in, or null. Content decides, not the extension:
 * `.fa` and `.gb` are shared with other tools, and a mislabelled FASTQ is
 * common.
 */
export function sniffFormat(b: Uint8Array): SeqFormat | null {
    const i = contentStart(b);
    if (i >= b.length) return null;
    const c = b[i];
    if (c === 62 /* > */ || c === 59 /* ; */) return 'fasta';
    if (c === 64 /* @ */) return 'fastq';
    if (text(b, i, Math.min(b.length, i + 5)) === 'LOCUS') return 'genbank';
    return null;
}

function checkBytes(b: Uint8Array) {
    if (!b.length || contentStart(b) >= b.length) throw new SequenceParseError('EMPTY');
    if (b[0] === 0x1f && b[1] === 0x8b) throw new SequenceParseError('GZIP');
    const probe = Math.min(b.length, 4096);
    for (let i = 0; i < probe; i++) if (b[i] === 0) throw new SequenceParseError('BINARY');
}

// ---------------------------------------------------------------------------
// Line iteration
// ---------------------------------------------------------------------------

/**
 * Calls `fn(from, to)` for every line (without its `\r\n`). Returning false
 * stops early. `indexOf` on a typed array is native and much faster than a
 * byte loop in JS.
 */
function eachLine(b: Uint8Array, start: number, fn: (from: number, to: number) => boolean | void): void {
    let pos = start;
    const n = b.length;
    while (pos < n) {
        let e = b.indexOf(10, pos);
        if (e < 0) e = n;
        let end = e;
        if (end > pos && b[end - 1] === 13) end--;
        if (fn(pos, end) === false) return;
        pos = e + 1;
    }
}

const splitHeader = (h: string): [string, string] => {
    const s = h.trim();
    const m = /\s/.exec(s);
    return m ? [s.slice(0, m.index), s.slice(m.index + 1).trim()] : [s, ''];
};

interface Ctx {
    b: Uint8Array;
    limits: ParseLimits;
    stats: StatsAccumulator;
    records: SeqRecord[];
    heldResidues: number;
    recordsCut: boolean;
    residuesCut: boolean;
    stoppedEarly: boolean;
    warnings: Map<ParseWarning['code'], number>;
    /** `b` is the head of a longer file: the last record may be cut anywhere. */
    headOnly: boolean;
}

/**
 * The record the input ended in the middle of, when the input is only the
 * head of the file: dropped rather than shown at a wrong length or warned
 * about as malformed. Kept when it is the only one there is.
 */
const dropCutRecord = (ctx: Ctx) => ctx.headOnly && ctx.stats.recordCount > 0;

const warn = (ctx: Ctx, code: ParseWarning['code']) => ctx.warnings.set(code, (ctx.warnings.get(code) ?? 0) + 1);

/** Room left for the next record's residues; 0 once the list is full. */
function budget(ctx: Ctx): number {
    if (ctx.records.length >= ctx.limits.maxHeldRecords) return 0;
    return Math.max(0, ctx.limits.maxHeldResidues - ctx.heldResidues);
}

/** Close a record: statistics always, the list only while there is room. */
function finish(ctx: Ctx, rb: RecordBuilder, id: string, description: string, extra?: Partial<SeqRecord>, alphabetHint?: Alphabet) {
    ctx.stats.addLength(rb.len);
    const index = ctx.stats.recordCount - 1;
    if (ctx.records.length >= ctx.limits.maxHeldRecords) {
        ctx.recordsCut = true;
        return;
    }
    const seq = rb.residues();
    ctx.heldResidues += seq.length;
    const truncated = seq.length < rb.len;
    if (truncated) ctx.residuesCut = true;
    const alphabet = alphabetHint ?? rb.alphabet();
    ctx.records.push({
        index, id, description, length: rb.len, seq, seqTruncated: truncated, qual: null,
        alphabet, gc: rb.gcFraction(alphabet), ...extra,
    });
}

const statsFull = (ctx: Ctx) => {
    if (ctx.stats.recordCount >= ctx.limits.maxStatRecords) {
        ctx.stoppedEarly = true;
        return true;
    }
    return false;
};

// ---------------------------------------------------------------------------
// FASTA
// ---------------------------------------------------------------------------

function parseFasta(ctx: Ctx) {
    const { b, stats } = ctx;
    let rb: RecordBuilder | null = null;
    let id = '';
    let desc = '';
    let sawHeader = false;
    eachLine(b, contentStart(b), (from, to) => {
        if (from === to) return;
        const c = b[from];
        if (c === 62) {
            if (rb) finish(ctx, rb, id, desc);
            if (statsFull(ctx)) { rb = null; return false; }
            [id, desc] = splitHeader(text(b, from + 1, to));
            rb = new RecordBuilder(budget(ctx), stats.composition);
            sawHeader = true;
            return;
        }
        if (c === 59) return; // `;` comment (the original Pearson format)
        if (!rb) {
            // Residues before any header: an unnamed record, as some tools write.
            rb = new RecordBuilder(budget(ctx), stats.composition);
            id = '';
        }
        rb.add(b, from, to);
    });
    if (rb && !dropCutRecord(ctx)) finish(ctx, rb, id, desc);
    if (!sawHeader && !ctx.records.length) throw new SequenceParseError('NO_RECORDS');
}

// ---------------------------------------------------------------------------
// FASTQ
// ---------------------------------------------------------------------------

/**
 * Four lines per record in practice, but the format allows the sequence and
 * the quality to wrap. The quality block is read by COUNT, not by looking for
 * the next `@`: `@` is a legal quality character (Q31), so a line starting
 * with it may still be quality.
 */
function parseFastq(ctx: Ctx) {
    const { b, stats } = ctx;
    type State = 'header' | 'seq' | 'qual';
    let state: State = 'header';
    let rb: RecordBuilder | null = null;
    let id = '';
    let desc = '';
    let qualStart = -1;
    let qualLen = 0;
    let qualParts: [number, number][] = [];

    const closeRecord = () => {
        if (!rb) return;
        if (qualLen !== rb.len) warn(ctx, 'fastqLengthMismatch');
        // Quality to one contiguous run for the statistics; almost always a single line already.
        let q: Uint8Array;
        let qFrom = 0;
        let qTo = 0;
        if (qualParts.length === 1) {
            q = b; qFrom = qualParts[0][0]; qTo = qualParts[0][1];
        } else {
            q = new Uint8Array(qualLen);
            let o = 0;
            for (const [f, t] of qualParts) { q.set(b.subarray(f, t), o); o += t - f; }
            qTo = qualLen;
        }
        stats.addQuality(q, qFrom, qTo);
        const holdQual = ctx.records.length < ctx.limits.maxHeldRecords;
        let qual: Uint8Array | null = null;
        if (holdQual) {
            const held = Math.min(rb.n, qTo - qFrom);
            qual = new Uint8Array(held);
            for (let i = 0; i < held; i++) {
                const v = q[qFrom + i] - 33;
                qual[i] = v > 0 ? v : 0;
            }
        }
        finish(ctx, rb, id, desc, { qual });
        rb = null;
        qualParts = [];
        qualLen = 0;
        qualStart = -1;
    };

    let malformedFirst = false;
    eachLine(b, contentStart(b), (from, to) => {
        if (state === 'header') {
            if (from === to) return;
            if (b[from] !== 64) {
                if (!stats.recordCount && !rb) malformedFirst = true;
                warn(ctx, 'fastqMalformed');
                return; // resynchronise on the next header
            }
            if (statsFull(ctx)) return false;
            [id, desc] = splitHeader(text(b, from + 1, to));
            rb = new RecordBuilder(budget(ctx), stats.composition);
            state = 'seq';
            return;
        }
        if (state === 'seq') {
            if (from < to && b[from] === 43 /* + */) {
                state = 'qual';
                if (rb && rb.len === 0) { closeRecord(); state = 'header'; }
                return;
            }
            rb!.add(b, from, to);
            return;
        }
        // qual
        if (qualStart < 0) qualStart = from;
        qualParts.push([from, to]);
        qualLen += to - from;
        if (qualLen >= rb!.len) {
            closeRecord();
            state = 'header';
        }
    });
    if (rb && !dropCutRecord(ctx)) {
        if (!ctx.headOnly) warn(ctx, 'unterminated');
        closeRecord();
    }
    if (malformedFirst && !stats.recordCount) throw new SequenceParseError('NOT_SEQUENCE');
    if (!stats.recordCount) throw new SequenceParseError('NO_RECORDS');
}

// ---------------------------------------------------------------------------
// GenBank
// ---------------------------------------------------------------------------

const emptyMeta = (): GenbankMeta => ({
    locusName: '', declaredLength: 0, molType: '', topology: '', division: '', date: '',
    definition: '', accession: '', version: '', keywords: '', source: '', organism: '', taxonomy: '',
});

/** `LOCUS  NC_000913  4641652 bp  DNA  circular BCT 09-MAR-2022` - tokens, not columns: old files differ. */
function parseLocus(line: string, meta: GenbankMeta) {
    const tok = line.slice(5).trim().split(/\s+/);
    meta.locusName = tok[0] ?? '';
    const lenIdx = tok.findIndex(t => t === 'bp' || t === 'aa');
    if (lenIdx > 0) {
        meta.declaredLength = Number(tok[lenIdx - 1]) || 0;
        const unit = tok[lenIdx];
        const rest = tok.slice(lenIdx + 1);
        meta.molType = unit === 'aa' ? 'protein' : (rest.find(t => /(DNA|RNA)$/i.test(t)) ?? '');
        meta.topology = rest.find(t => t === 'linear' || t === 'circular') ?? '';
        meta.date = rest.find(t => /^\d{1,2}-[A-Z]{3}-\d{4}$/.test(t)) ?? '';
        meta.division = rest.find(t => /^[A-Z]{3}$/.test(t) && !/(DNA|RNA)$/.test(t)) ?? '';
    }
}

interface PendingFeature {
    type: string;
    loc: string;
    quals: { key: string; value: string; joiner: string }[];
    /** Still reading continuation lines of the location. */
    inLocation: boolean;
}

const unquote = (v: string) => {
    let s = v;
    if (s.startsWith('"')) s = s.slice(1);
    if (s.endsWith('"')) s = s.slice(0, -1);
    return s.replace(/""/g, '"');
};

const finishFeature = (f: PendingFeature): Feature => ({
    type: f.type,
    location: parseLocation(f.loc),
    qualifiers: f.quals.map(q => [q.key, unquote(q.value.trim())] as [string, string]),
});

function parseGenbank(ctx: Ctx) {
    const { b, stats } = ctx;
    type Section = 'none' | 'header' | 'features' | 'origin' | 'other';
    let section: Section = 'none';
    let meta = emptyMeta();
    let rb: RecordBuilder | null = null;
    let features: Feature[] = [];
    let feat: PendingFeature | null = null;
    let lastKey = '';
    let holding = false;
    let sawOrigin = false;
    let featuresCut = false;

    const flushFeature = () => {
        if (feat && holding) {
            if (features.length < MAX_FEATURES_PER_RECORD) features.push(finishFeature(feat));
            else if (!featuresCut) { featuresCut = true; warn(ctx, 'featuresCut'); }
        }
        feat = null;
    };
    const closeRecord = () => {
        if (!rb) return;
        flushFeature();
        if (!sawOrigin) warn(ctx, 'noSequence');
        const id = meta.version || meta.accession.split(/\s+/)[0] || meta.locusName;
        const hint: Alphabet | undefined = meta.molType === 'protein' ? 'protein'
            : /RNA$/i.test(meta.molType) ? 'rna' : undefined;
        finish(ctx, rb, id, meta.definition, { genbank: meta, features }, hint);
        rb = null;
    };
    const append = (key: string, value: string) => {
        const v = value.trim();
        const join = (a: string) => (a ? `${a} ${v}` : v);
        switch (key) {
            case 'DEFINITION': meta.definition = join(meta.definition); break;
            case 'ACCESSION': meta.accession = join(meta.accession); break;
            case 'VERSION': meta.version = meta.version || v.split(/\s+/)[0]; break;
            case 'KEYWORDS': meta.keywords = join(meta.keywords); break;
            case 'SOURCE': meta.source = join(meta.source); break;
            case 'ORGANISM': meta.organism = meta.organism || v; break;
            case 'TAXONOMY': meta.taxonomy = meta.taxonomy ? `${meta.taxonomy} ${v}` : v; break;
        }
    };

    eachLine(b, contentStart(b), (from, to) => {
        if (to - from >= 2 && b[from] === 47 && b[from + 1] === 47) { // `//`
            closeRecord();
            section = 'none';
            return;
        }
        if (section === 'origin') {
            if (b[from] === 32 || (b[from] >= 48 && b[from] <= 57)) { rb?.add(b, from, to); return; }
        }
        if (from === to) return;
        const topLevel = b[from] !== 32;
        if (topLevel) {
            const line = text(b, from, to);
            const kw = line.slice(0, 12).trim().split(/\s+/)[0];
            if (kw === 'LOCUS') {
                closeRecord();
                if (statsFull(ctx)) return false;
                meta = emptyMeta();
                parseLocus(line, meta);
                features = [];
                featuresCut = false;
                feat = null;
                sawOrigin = false;
                holding = ctx.records.length < ctx.limits.maxHeldRecords;
                rb = new RecordBuilder(budget(ctx), stats.composition);
                section = 'header';
                lastKey = '';
                return;
            }
            if (!rb) return; // junk before the first LOCUS
            flushFeature();
            if (kw === 'FEATURES') { section = 'features'; return; }
            if (kw === 'ORIGIN') { section = 'origin'; sawOrigin = true; return; }
            if (['DEFINITION', 'ACCESSION', 'VERSION', 'KEYWORDS', 'SOURCE'].includes(kw)) {
                section = 'header';
                lastKey = kw;
                append(kw, line.slice(12));
                return;
            }
            section = 'other';
            lastKey = '';
            return;
        }
        if (!rb) return;
        if (section === 'header') {
            // `  ORGANISM` is a sub-keyword; its continuation lines are the lineage.
            if (b[from + 2] !== 32) {
                const line = text(b, from, to);
                const sub = line.slice(0, 12).trim();
                if (sub === 'ORGANISM') { lastKey = 'ORGANISM'; append('ORGANISM', line.slice(12)); return; }
                lastKey = '';
                return;
            }
            if (lastKey) {
                const v = text(b, from, to).slice(12);
                append(lastKey === 'ORGANISM' ? 'TAXONOMY' : lastKey, v);
                if (lastKey === 'ORGANISM') lastKey = 'TAXONOMY';
            }
            return;
        }
        if (section === 'features') {
            if (!holding) return; // statistics only; the table is not kept
            const line = text(b, from, to);
            const keyPart = line.slice(0, 21);
            if (keyPart.trim() && line[5] !== ' ') {
                flushFeature();
                feat = { type: keyPart.trim(), loc: line.slice(21).trim(), quals: [], inLocation: true };
                return;
            }
            if (!feat) return;
            const body = line.slice(21);
            if (body.startsWith('/')) {
                feat.inLocation = false;
                const eq = body.indexOf('=');
                const key = eq < 0 ? body.slice(1).trim() : body.slice(1, eq);
                const value = eq < 0 ? '' : body.slice(eq + 1);
                // A wrapped protein must not gain spaces; prose wraps at word boundaries.
                feat.quals.push({ key, value, joiner: key === 'translation' ? '' : ' ' });
                return;
            }
            if (feat.inLocation) {
                // Stops one line past the ceiling, which is enough for parseLocation to refuse it.
                if (feat.loc.length <= MAX_LOCATION_CHARS) feat.loc += body.trim();
                return;
            }
            const q = feat.quals[feat.quals.length - 1];
            if (q) q.value += q.joiner + body.trim();
        }
    });
    if (rb && !dropCutRecord(ctx)) {
        if (!ctx.headOnly) warn(ctx, 'unterminated');
        closeRecord();
    }
    if (!stats.recordCount) throw new SequenceParseError('NO_RECORDS');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** `headOnly`: `bytes` is the head of a longer file (the statistics then cover a prefix). */
export function parseSequenceFile(bytes: Uint8Array, limits: ParseLimits = DEFAULT_LIMITS, headOnly = false): ParsedFile {
    checkBytes(bytes);
    const format = sniffFormat(bytes);
    if (!format) throw new SequenceParseError('NOT_SEQUENCE');
    const ctx: Ctx = {
        b: bytes, limits, stats: new StatsAccumulator(), records: [], heldResidues: 0,
        recordsCut: false, residuesCut: false, stoppedEarly: headOnly, warnings: new Map(), headOnly,
    };
    if (format === 'fasta') parseFasta(ctx);
    else if (format === 'fastq') parseFastq(ctx);
    else parseGenbank(ctx);

    const comp = ctx.stats.composition;
    let letters = 0;
    let nuc = 0;
    for (let c = 65; c <= 90; c++) letters += comp[c] + comp[c + 32];
    for (const ch of 'ACGTUN') nuc += comp[ch.charCodeAt(0)] + comp[ch.charCodeAt(0) + 32];
    const t = comp[84] + comp[116];
    const u = comp[85] + comp[117];
    let alphabet = classifyAlphabet({ letters, nuc, t, u });
    // GenBank says what it is; trust the LOCUS line over the letters.
    if (format === 'genbank' && ctx.records.length && ctx.records.every(r => r.alphabet === 'protein')) alphabet = 'protein';

    const phredOffset = format === 'fastq' ? guessPhredOffset(ctx.stats.minQualChar, ctx.stats.maxQualChar) : 33;
    if (phredOffset === 64) warn(ctx, 'phred64');
    return {
        format,
        alphabet,
        records: ctx.records,
        stats: ctx.stats,
        recordsCut: ctx.recordsCut,
        residuesCut: ctx.residuesCut,
        stoppedEarly: ctx.stoppedEarly,
        phredOffset,
        warnings: [...ctx.warnings.entries()].map(([code, count]) => ({ code, count })),
    };
}
