/**
 * GenBank / EMBL / DDBJ feature locations (INSDC feature table, section 3.4).
 *
 *   467                     a single base
 *   340..565                a range, 1-based and inclusive at both ends
 *   <345..500  <1..>888     partial: the feature continues past the end we know
 *   102.110                 one base somewhere in 102..110 (legacy)
 *   123^124                 a site between two bases
 *   join(a,b,...)           spans read in this order; order(...) and bond(...) alike
 *   complement(x)           x on the minus strand, spans read in reverse
 *   J00194.1:100..202       a span in another entry (kept, but not drawable here)
 *
 * The result is a flat list of spans in reading order - what a map track and a
 * sequence highlight need - plus the overall extent and strand.
 */

import { arrayMax, arrayMin } from '../../../../../utils/arrayExtent';

/** `into.push(...items)` without the argument limit. */
const pushAll = <T>(into: T[], items: T[]): void => {
    for (let k = 0; k < items.length; k++) into.push(items[k]);
};

export type Strand = 1 | -1;

export interface LocationSpan {
    /** 1-based inclusive. For a site (`a^b`) start = a and end = b. */
    start: number;
    end: number;
    strand: Strand;
    /** `<` - the feature may begin before `start`. */
    partialStart: boolean;
    /** `>` - the feature may continue past `end`. */
    partialEnd: boolean;
    /** Accession of another entry, for `ACC:1..10`. Not a span of this sequence. */
    remote?: string;
    /** `a^b`: between two bases rather than covering them. */
    site?: boolean;
}

export interface FeatureLocation {
    /** The text as written, whitespace removed. */
    text: string;
    /** Spans in biological reading order. */
    spans: LocationSpan[];
    /** 1 / -1 when every local span agrees, 0 when mixed or empty. */
    strand: 1 | -1 | 0;
    /** Extent over the local spans (1-based inclusive); 0/0 when there are none. */
    start: number;
    end: number;
    /** The outermost operator: `join`, `order`, `bond`, `complement`, or `single`. */
    operator: string;
    /** Set when the text did not parse; `spans` then holds whatever did. */
    error?: string;
}

class LocationSyntaxError extends Error {}

/**
 * Operators nested inside one another. Real INSDC locations nest a few
 * levels (`join(complement(join(...)))`); each level copies the spans below it,
 * so the work is depth x spans and only the call stack stops it (SE-73).
 */
export const MAX_LOCATION_DEPTH = 32;

/**
 * Characters of a location the parser reads (whitespace removed). A location is
 * written over continuation lines with no end of its own, so the text, and the
 * spans built from it (one per ~14 characters), followed the file. Real joins
 * of hundreds of thousands of pieces (SD-86 keeps a 300,000-piece join) fit; past it the location
 * is left unread and carries an error (47f).
 */
export const MAX_LOCATION_CHARS = 8_000_000;

const OPERATORS = new Set(['join', 'order', 'bond', 'one-of', 'complement', 'gap']);

interface Cursor {
    s: string;
    i: number;
}

const peek = (c: Cursor) => c.s[c.i];

const expect = (c: Cursor, ch: string) => {
    if (c.s[c.i] !== ch) throw new LocationSyntaxError(`expected '${ch}' at ${c.i}`);
    c.i += 1;
};

const readInt = (c: Cursor): number => {
    const from = c.i;
    while (c.i < c.s.length && c.s.charCodeAt(c.i) >= 48 && c.s.charCodeAt(c.i) <= 57) c.i += 1;
    if (from === c.i) throw new LocationSyntaxError(`expected a number at ${from}`);
    return Number(c.s.slice(from, c.i));
};

/** A position: `12`, `<12`, `>12`, or the legacy `(10.20)` (read as its first base). */
const readPoint = (c: Cursor): { n: number; lt: boolean; gt: boolean } => {
    let lt = false;
    let gt = false;
    if (peek(c) === '<') { lt = true; c.i += 1; } else if (peek(c) === '>') { gt = true; c.i += 1; }
    if (peek(c) === '(') {
        c.i += 1;
        const a = readInt(c);
        expect(c, '.');
        readInt(c);
        expect(c, ')');
        return { n: a, lt, gt };
    }
    return { n: readInt(c), lt, gt };
};

const readRange = (c: Cursor, remote?: string): LocationSpan[] => {
    const a = readPoint(c);
    let span: LocationSpan;
    if (c.s.startsWith('..', c.i)) {
        c.i += 2;
        const b = readPoint(c);
        // `<` on the start and `>` on the end are the meaningful markers; the
        // reversed ones appear in the wild and are read as the same thing.
        span = { start: a.n, end: b.n, strand: 1, partialStart: a.lt || a.gt, partialEnd: b.gt || b.lt };
    } else if (peek(c) === '^') {
        c.i += 1;
        const b = readPoint(c);
        span = { start: a.n, end: b.n, strand: 1, partialStart: false, partialEnd: false, site: true };
    } else if (peek(c) === '.' && c.s[c.i + 1] !== '.') {
        c.i += 1;
        const b = readInt(c);
        span = { start: a.n, end: b, strand: 1, partialStart: a.lt, partialEnd: false };
    } else {
        span = { start: a.n, end: a.n, strand: 1, partialStart: a.lt, partialEnd: a.gt };
    }
    if (span.end < span.start && !span.site) {
        const t = span.start; span.start = span.end; span.end = t;
    }
    if (remote) span.remote = remote;
    return [span];
};

// A sticky match at the cursor: slicing the rest of the string for each
// operator copied (or pinned) the whole remainder once per operator.
const WORD = /[A-Za-z_][A-Za-z0-9_.-]*/y;

const readExpr = (c: Cursor, top: { op: string | null }, depth: number): LocationSpan[] => {
    // Word: an operator name or a remote accession (`AB000123.1:`).
    WORD.lastIndex = c.i;
    const m = WORD.exec(c.s);
    if (m) {
        const word = m[0];
        const after = c.s[c.i + word.length];
        if (after === '(' && OPERATORS.has(word)) {
            if (depth >= MAX_LOCATION_DEPTH) {
                throw new LocationSyntaxError(`operators nested more than ${MAX_LOCATION_DEPTH} deep at ${c.i}`);
            }
            if (top.op === null) top.op = word === 'one-of' ? 'order' : word;
            c.i += word.length + 1;
            if (word === 'gap') {
                // gap(), gap(10), gap(unk100): a stretch of unknown sequence, no span.
                while (c.i < c.s.length && peek(c) !== ')') c.i += 1;
                expect(c, ')');
                return [];
            }
            const parts: LocationSpan[] = [];
            pushAll(parts, readExpr(c, top, depth + 1));
            while (peek(c) === ',') {
                c.i += 1;
                pushAll(parts, readExpr(c, top, depth + 1));
            }
            expect(c, ')');
            if (word === 'complement') {
                return parts.reverse().map(p => ({ ...p, strand: (p.strand === 1 ? -1 : 1) as Strand }));
            }
            return parts;
        }
        if (after === ':') {
            c.i += word.length + 1;
            if (top.op === null) top.op = 'single';
            return readRange(c, word);
        }
        throw new LocationSyntaxError(`unexpected '${word}'`);
    }
    if (top.op === null) top.op = 'single';
    return readRange(c);
};

export function parseLocation(raw: string): FeatureLocation {
    const text = raw.replace(/\s+/g, '');
    if (text.length > MAX_LOCATION_CHARS) {
        return {
            text: text.slice(0, 200), spans: [], strand: 0, start: 0, end: 0, operator: 'single',
            error: `location longer than ${MAX_LOCATION_CHARS} characters`,
        };
    }
    const cursor: Cursor = { s: text, i: 0 };
    const top = { op: null as string | null };
    let spans: LocationSpan[] = [];
    let error: string | undefined;
    try {
        spans = readExpr(cursor, top, 0);
        if (cursor.i !== text.length) throw new LocationSyntaxError(`trailing text at ${cursor.i}`);
    } catch (e) {
        error = e instanceof Error ? e.message : String(e);
    }
    const local = spans.filter(s => !s.remote);
    let start = 0;
    let end = 0;
    let strand: 1 | -1 | 0 = 0;
    if (local.length) {
        // Not `Math.min(...)`: a join of a few hundred thousand pieces passes
        // more arguments than the engine takes (SD-86, PA-210).
        start = arrayMin(local, s => s.start);
        end = arrayMax(local, s => s.end);
        strand = local.every(s => s.strand === 1) ? 1 : local.every(s => s.strand === -1) ? -1 : 0;
    }
    return { text, spans, strand, start, end, operator: top.op ?? 'single', ...(error ? { error } : {}) };
}

/** Total bases covered by the local spans (sites count as zero). */
export function locationLength(loc: FeatureLocation): number {
    let n = 0;
    for (const s of loc.spans) if (!s.remote && !s.site) n += s.end - s.start + 1;
    return n;
}
