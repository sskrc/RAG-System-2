/**
 * Operations on a residue string held as bytes: reverse complement,
 * translation with the standard code, motif search with IUPAC codes.
 *
 * Sequences stay `Uint8Array` end to end: a bacterial genome is five million
 * residues and a string of it per toggle would be five million UTF-16 units
 * each time.
 */

export type Alphabet = 'dna' | 'rna' | 'protein';

// ---------------------------------------------------------------------------
// IUPAC nucleotide codes as bit sets (A=1, C=2, G=4, T/U=8).
// ---------------------------------------------------------------------------

const A = 1, C = 2, G = 4, T = 8;

/** Bit set of the bases a nucleotide code stands for; 0 for anything else. */
export const NUC_MASK = (() => {
    const m = new Uint8Array(256);
    const set = (ch: string, v: number) => {
        m[ch.charCodeAt(0)] = v;
        m[ch.toLowerCase().charCodeAt(0)] = v;
    };
    set('A', A); set('C', C); set('G', G); set('T', T); set('U', T);
    set('R', A | G); set('Y', C | T); set('S', C | G); set('W', A | T);
    set('K', G | T); set('M', A | C); set('B', C | G | T); set('D', A | G | T);
    set('H', A | C | T); set('V', A | C | G); set('N', A | C | G | T);
    return m;
})();

const complementTable = (rna: boolean) => {
    const t = new Uint8Array(256);
    for (let i = 0; i < 256; i++) t[i] = i;
    const pair = (a: string, b: string) => {
        for (const [x, y] of [[a, b], [a.toLowerCase(), b.toLowerCase()]]) {
            t[x.charCodeAt(0)] = y.charCodeAt(0);
            t[y.charCodeAt(0)] = x.charCodeAt(0);
        }
    };
    pair('A', rna ? 'U' : 'T');
    pair('C', 'G');
    pair('R', 'Y');
    pair('K', 'M');
    pair('B', 'V');
    pair('D', 'H');
    // A U in DNA or a T in RNA still has a complement, just not a reciprocal one.
    t['U'.charCodeAt(0)] = 'A'.charCodeAt(0);
    t['u'.charCodeAt(0)] = 'a'.charCodeAt(0);
    t['T'.charCodeAt(0)] = 'A'.charCodeAt(0);
    t['t'.charCodeAt(0)] = 'a'.charCodeAt(0);
    return t;
};

const COMP_DNA = complementTable(false);
const COMP_RNA = complementTable(true);

/** Reverse complement, keeping case and IUPAC ambiguity (R <-> Y, N -> N, ...). */
export function reverseComplement(seq: Uint8Array, rna = false): Uint8Array {
    const table = rna ? COMP_RNA : COMP_DNA;
    const n = seq.length;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[n - 1 - i] = table[seq[i]];
    return out;
}

// ---------------------------------------------------------------------------
// Translation (NCBI table 1, the standard code).
// ---------------------------------------------------------------------------

/** Amino acids in TCAG x TCAG x TCAG order - the layout NCBI prints table 1 in. */
const STANDARD_CODE = 'FFLLSSSSYY**CC*WLLLLPPPPHHQQRRRRIIIMTTTTNNKKSSRRVVVVAAAADDEEGGGG';
/** Bit (A=1, C=2, G=4, T=8) -> TCAG index. */
const BIT_INDEX: Record<number, number> = { 8: 0, 2: 1, 1: 2, 4: 3 };
const BITS = [A, C, G, T];

const codonCache = new Map<number, number>();

/**
 * One codon from three base masks. An ambiguous codon still translates when
 * every base it could be gives the same amino acid (`GCN` is always Ala);
 * otherwise it is `X`.
 */
function translateMasks(m1: number, m2: number, m3: number): number {
    if (!m1 || !m2 || !m3) return 88; // 'X'
    const key = (m1 << 8) | (m2 << 4) | m3;
    const hit = codonCache.get(key);
    if (hit !== undefined) return hit;
    let aa = -1;
    for (const b1 of BITS) {
        if (!(m1 & b1)) continue;
        for (const b2 of BITS) {
            if (!(m2 & b2)) continue;
            for (const b3 of BITS) {
                if (!(m3 & b3)) continue;
                const code = STANDARD_CODE.charCodeAt(BIT_INDEX[b1] * 16 + BIT_INDEX[b2] * 4 + BIT_INDEX[b3]);
                if (aa === -1) aa = code;
                else if (aa !== code) aa = 88;
            }
        }
    }
    const out = aa === -1 ? 88 : aa;
    codonCache.set(key, out);
    return out;
}

/** Translate `seq` from `offset` (0, 1 or 2), one letter per complete codon. */
export function translate(seq: Uint8Array, offset = 0): string {
    const n = Math.floor((seq.length - offset) / 3);
    if (n <= 0) return '';
    const out = new Uint8Array(n);
    for (let i = 0, p = offset; i < n; i++, p += 3) {
        out[i] = translateMasks(NUC_MASK[seq[p]], NUC_MASK[seq[p + 1]], NUC_MASK[seq[p + 2]]);
    }
    return bytesToString(out);
}

/** Frames as the usual labels: +1..+3 on the given strand, -1..-3 on its reverse complement. */
export type Frame = 1 | 2 | 3 | -1 | -2 | -3;

/**
 * A translation laid out under the sequence it came from: a byte per residue,
 * space except under the middle base of each codon, which carries the amino
 * acid. For a negative frame the codons are read on the reverse strand and
 * placed back under their forward-strand positions, the way a six-frame
 * display prints them.
 */
export function translationTrack(seq: Uint8Array, frame: Frame, rna = false): Uint8Array {
    const n = seq.length;
    const track = new Uint8Array(n).fill(32);
    const offset = Math.abs(frame) - 1;
    if (frame > 0) {
        for (let p = offset; p + 3 <= n; p += 3) {
            track[p + 1] = translateMasks(NUC_MASK[seq[p]], NUC_MASK[seq[p + 1]], NUC_MASK[seq[p + 2]]);
        }
    } else {
        const rc = reverseComplement(seq, rna);
        for (let p = offset; p + 3 <= n; p += 3) {
            const aa = translateMasks(NUC_MASK[rc[p]], NUC_MASK[rc[p + 1]], NUC_MASK[rc[p + 2]]);
            track[n - 1 - (p + 1)] = aa;
        }
    }
    return track;
}

// ---------------------------------------------------------------------------
// Motif search.
// ---------------------------------------------------------------------------

export interface MotifOptions {
    /** Read the motif's letters as IUPAC nucleotide codes (N = any base, R = A/G, ...). */
    iupac: boolean;
    /** Stop after this many matches. */
    limit?: number;
}

export interface MotifResult {
    /** 0-based start of each match, ascending. Matches may overlap. */
    starts: Int32Array;
    length: number;
    /** More matches exist than `limit` allowed. */
    capped: boolean;
    /** The motif had characters the search cannot use. */
    invalid: boolean;
}

const EMPTY_RESULT: MotifResult = { starts: new Int32Array(0), length: 0, capped: false, invalid: false };

/**
 * Case-insensitive search. With `iupac`, a sequence base matches when every
 * base it stands for is allowed by the motif: motif `R` matches `A`, `G` and
 * `R`, motif `N` matches anything, and a sequence `N` only matches motif `N`.
 */
export function findMotif(seq: Uint8Array, motif: string, opts: MotifOptions): MotifResult {
    const pattern = motif.replace(/\s+/g, '');
    const m = pattern.length;
    if (!m) return EMPTY_RESULT;
    const limit = opts.limit ?? 100_000;
    const out: number[] = [];
    let capped = false;
    if (opts.iupac) {
        const masks = new Uint8Array(m);
        for (let j = 0; j < m; j++) {
            masks[j] = NUC_MASK[pattern.charCodeAt(j) & 0xff];
            if (!masks[j] || pattern.charCodeAt(j) > 255) return { ...EMPTY_RESULT, length: m, invalid: true };
        }
        for (let i = 0; i + m <= seq.length; i++) {
            let ok = true;
            for (let j = 0; j < m; j++) {
                const s = NUC_MASK[seq[i + j]];
                if (!s || (s & ~masks[j]) !== 0) { ok = false; break; }
            }
            if (ok) {
                if (out.length >= limit) { capped = true; break; }
                out.push(i);
            }
        }
    } else {
        const up = pattern.toUpperCase();
        const bytes = new Uint8Array(m);
        for (let j = 0; j < m; j++) {
            const code = up.charCodeAt(j);
            if (code > 255) return { ...EMPTY_RESULT, length: m, invalid: true };
            bytes[j] = code;
        }
        const first = bytes[0];
        for (let i = 0; i + m <= seq.length; i++) {
            if ((seq[i] & 0xdf) !== first && seq[i] !== first) continue;
            let ok = true;
            for (let j = 0; j < m; j++) {
                const b = seq[i + j];
                const u = b >= 97 && b <= 122 ? b - 32 : b;
                if (u !== bytes[j]) { ok = false; break; }
            }
            if (ok) {
                if (out.length >= limit) { capped = true; break; }
                out.push(i);
            }
        }
    }
    return { starts: Int32Array.from(out), length: m, capped, invalid: false };
}

/** Index of the first match that ends after `pos` (binary search). */
export function firstMatchEndingAfter(starts: Int32Array, length: number, pos: number): number {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] + length <= pos) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

// ---------------------------------------------------------------------------
// Alphabet.
// ---------------------------------------------------------------------------

/**
 * Residue composition decides the alphabet: sequence files rarely say, and
 * the letters overlap (A, C, G, T are amino acids too). Nucleotides when at
 * least 90% of the letters are A/C/G/T/U/N; RNA when U outnumbers T.
 */
export function classifyAlphabet(counts: { letters: number; nuc: number; t: number; u: number }): Alphabet {
    if (counts.letters === 0) return 'dna';
    if (counts.nuc / counts.letters >= 0.9) return counts.u > counts.t ? 'rna' : 'dna';
    return 'protein';
}

/** Chunked, so a multi-megabase slice does not overflow the argument limit. */
export function bytesToString(bytes: Uint8Array, from = 0, to = bytes.length): string {
    let s = '';
    const CHUNK = 0x4000;
    for (let i = from; i < to; i += CHUNK) {
        s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(to, i + CHUNK)) as unknown as number[]);
    }
    return s;
}

/** GC fraction of a nucleotide slice, over A/C/G/T/U only (N and gaps excluded). */
export function gcFraction(seq: Uint8Array): number | null {
    let gc = 0;
    let acgt = 0;
    for (let i = 0; i < seq.length; i++) {
        const b = seq[i] | 0x20;
        if (b === 103 || b === 99) { gc++; acgt++; } else if (b === 97 || b === 116 || b === 117) acgt++;
    }
    return acgt ? gc / acgt : null;
}

/**
 * The residues a feature covers, in reading order: each span sliced (1-based,
 * inclusive), minus-strand spans reverse-complemented, then joined - which is
 * what `complement(join(a,b))` means. Remote spans and sites contribute nothing.
 */
export function extractSpans(
    seq: Uint8Array,
    spans: readonly { start: number; end: number; strand: 1 | -1; remote?: string; site?: boolean }[],
    rna = false,
): Uint8Array {
    const parts: Uint8Array[] = [];
    let n = 0;
    for (const s of spans) {
        if (s.remote || s.site) continue;
        const from = Math.max(0, s.start - 1);
        const to = Math.min(seq.length, s.end);
        if (to <= from) continue;
        const slice = seq.subarray(from, to);
        const part = s.strand === -1 ? reverseComplement(slice, rna) : slice;
        parts.push(part);
        n += part.length;
    }
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}
