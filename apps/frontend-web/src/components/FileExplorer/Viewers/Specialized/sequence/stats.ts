/**
 * Whole-file statistics for a sequence file, gathered in the parser's single
 * pass and summarised afterwards.
 *
 * The accumulator sees every record the parser reads (not just the ones it
 * keeps for the list), so the numbers describe the file, not the first page
 * of it. Only the per-position quality profile is sampled, because it needs a
 * histogram per position.
 */

/** Positions profiled in the per-position quality plot. */
export const QUAL_MAX_POSITIONS = 1000;
/** Phred scores are binned 0..QUAL_BINS-1 (anything higher lands in the top bin). */
export const QUAL_BINS = 64;
/** Reads sampled for the per-position plot. */
export const QUAL_SAMPLE_READS = 20_000;

export class StatsAccumulator {
    /** Raw byte counts over all residues, case preserved. */
    readonly composition = new Float64Array(256);
    private lengths = new Float64Array(1024);
    private nLengths = 0;
    totalResidues = 0;

    // FASTQ
    qualBases = 0;
    qualSum = 0;
    q20 = 0;
    q30 = 0;
    minQualChar = 255;
    maxQualChar = 0;
    sampledReads = 0;
    /** QUAL_MAX_POSITIONS x QUAL_BINS histogram, allocated on the first quality string. */
    posHist: Uint32Array | null = null;
    maxPosition = 0;

    addLength(n: number) {
        if (this.nLengths === this.lengths.length) {
            const next = new Float64Array(this.lengths.length * 2);
            next.set(this.lengths);
            this.lengths = next;
        }
        this.lengths[this.nLengths++] = n;
        this.totalResidues += n;
    }

    get recordCount() {
        return this.nLengths;
    }

    getLengths(): Float64Array {
        return this.lengths.subarray(0, this.nLengths);
    }

    /**
     * Quality characters of one read (raw ASCII, Phred+33 assumed). Returns
     * nothing; the per-read values the viewer shows come from the stored
     * record, not from here.
     */
    addQuality(q: Uint8Array, from: number, to: number) {
        const sample = this.sampledReads < QUAL_SAMPLE_READS;
        if (sample && !this.posHist) this.posHist = new Uint32Array(QUAL_MAX_POSITIONS * QUAL_BINS);
        const hist = this.posHist;
        let sum = 0, q20 = 0, q30 = 0, mn = this.minQualChar, mx = this.maxQualChar;
        for (let i = from; i < to; i++) {
            const c = q[i];
            if (c < mn) mn = c;
            if (c > mx) mx = c;
            const v = c > 33 ? c - 33 : 0;
            sum += v;
            if (v >= 20) { q20++; if (v >= 30) q30++; }
            if (sample && hist) {
                const pos = i - from;
                if (pos < QUAL_MAX_POSITIONS) hist[pos * QUAL_BINS + (v < QUAL_BINS ? v : QUAL_BINS - 1)]++;
            }
        }
        this.minQualChar = mn;
        this.maxQualChar = mx;
        this.qualSum += sum;
        this.qualBases += to - from;
        this.q20 += q20;
        this.q30 += q30;
        if (sample) {
            this.sampledReads++;
            const len = Math.min(to - from, QUAL_MAX_POSITIONS);
            if (len > this.maxPosition) this.maxPosition = len;
        }
    }
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

export interface LengthSummary {
    count: number;
    total: number;
    min: number;
    max: number;
    mean: number;
    n50: number;
    l50: number;
}

/**
 * N50: the length L such that records of length >= L hold at least half of
 * all residues; L50 is how many records that takes.
 */
export function nx(lengths: ArrayLike<number>, fraction = 0.5): { n: number; l: number } {
    const sorted = Float64Array.from(lengths).sort().reverse();
    let total = 0;
    for (let i = 0; i < sorted.length; i++) total += sorted[i];
    if (!total) return { n: 0, l: 0 };
    const target = total * fraction;
    let acc = 0;
    for (let i = 0; i < sorted.length; i++) {
        acc += sorted[i];
        if (acc >= target) return { n: sorted[i], l: i + 1 };
    }
    return { n: sorted[sorted.length - 1], l: sorted.length };
}

export function summariseLengths(lengths: ArrayLike<number>): LengthSummary {
    const count = lengths.length;
    if (!count) return { count: 0, total: 0, min: 0, max: 0, mean: 0, n50: 0, l50: 0 };
    let total = 0, min = Infinity, max = 0;
    for (let i = 0; i < count; i++) {
        const v = lengths[i];
        total += v;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    const { n, l } = nx(lengths);
    return { count, total, min, max, mean: total / count, n50: n, l50: l };
}

export interface Histogram {
    /** Lower edge of each bin, then the upper edge of the last: bins + 1 values. */
    edges: number[];
    counts: number[];
}

/** Equal-width bins between the shortest and the longest record. */
export function lengthHistogram(lengths: ArrayLike<number>, bins = 24): Histogram {
    if (!lengths.length) return { edges: [], counts: [] };
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < lengths.length; i++) {
        if (lengths[i] < min) min = lengths[i];
        if (lengths[i] > max) max = lengths[i];
    }
    if (min === max) return { edges: [min, max], counts: [lengths.length] };
    const k = Math.max(1, Math.min(bins, Math.ceil(max - min + 1)));
    const width = (max - min) / k;
    const counts = new Array<number>(k).fill(0);
    for (let i = 0; i < lengths.length; i++) {
        const b = Math.min(k - 1, Math.floor((lengths[i] - min) / width));
        counts[b]++;
    }
    const edges = Array.from({ length: k + 1 }, (_, i) => min + i * width);
    return { edges, counts };
}

export interface ResidueCount {
    residue: string;
    count: number;
    fraction: number;
}

/** Case-folded composition, most common first. Whitespace and digits never reach here. */
export function residueComposition(composition: ArrayLike<number>): ResidueCount[] {
    const folded = new Map<number, number>();
    let total = 0;
    for (let b = 0; b < 256; b++) {
        const n = composition[b];
        if (!n) continue;
        const key = b >= 97 && b <= 122 ? b - 32 : b;
        folded.set(key, (folded.get(key) ?? 0) + n);
        total += n;
    }
    return [...folded.entries()]
        .map(([b, count]) => ({ residue: String.fromCharCode(b), count, fraction: total ? count / total : 0 }))
        .sort((a, b) => b.count - a.count || a.residue.localeCompare(b.residue));
}

/** GC over A/C/G/T/U; N, ambiguity codes and gaps are not in the denominator. */
export function gcOfComposition(composition: ArrayLike<number>): number | null {
    const at = (ch: string) => composition[ch.charCodeAt(0)] + composition[ch.toLowerCase().charCodeAt(0)];
    const gc = at('G') + at('C');
    const all = gc + at('A') + at('T') + at('U');
    return all ? gc / all : null;
}

export interface QualityPosition {
    position: number;
    mean: number;
    p10: number;
    q1: number;
    median: number;
    q3: number;
    p90: number;
    n: number;
}

/** Per-position quality distribution from the sampled histogram. */
export function qualityProfile(hist: Uint32Array | null, positions: number): QualityPosition[] {
    if (!hist) return [];
    const out: QualityPosition[] = [];
    for (let p = 0; p < positions; p++) {
        const base = p * QUAL_BINS;
        let n = 0, sum = 0;
        for (let q = 0; q < QUAL_BINS; q++) { n += hist[base + q]; sum += q * hist[base + q]; }
        if (!n) continue;
        const pct = (f: number) => {
            const target = f * n;
            let acc = 0;
            for (let q = 0; q < QUAL_BINS; q++) {
                acc += hist[base + q];
                if (acc >= target) return q;
            }
            return QUAL_BINS - 1;
        };
        out.push({ position: p + 1, mean: sum / n, p10: pct(0.1), q1: pct(0.25), median: pct(0.5), q3: pct(0.75), p90: pct(0.9), n });
    }
    return out;
}

/**
 * Which Phred offset the quality characters look like. `!`..`J` is Phred+33;
 * a file whose lowest character is `@` or above and which reaches past `J`
 * was probably written with the old Illumina +64 offset.
 */
export function guessPhredOffset(minChar: number, maxChar: number): 33 | 64 {
    return minChar >= 64 && maxChar > 74 ? 64 : 33;
}
