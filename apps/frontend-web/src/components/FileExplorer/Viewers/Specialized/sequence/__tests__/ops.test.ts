import { describe, expect, it } from 'vitest';

import { locationLength, parseLocation } from '../location';
import { bytesToString, extractSpans, findMotif, firstMatchEndingAfter, gcFraction, reverseComplement, translate, translationTrack } from '../seqOps';
import { lengthHistogram, nx } from '../stats';
import { buildRowSegments } from '../rows';

const enc = (s: string) => new TextEncoder().encode(s);
const str = (b: Uint8Array) => bytesToString(b);

describe('reverse complement', () => {
    it('complements IUPAC codes and keeps case', () => {
        expect(str(reverseComplement(enc('ACGTN')))).toBe('NACGT');
        expect(str(reverseComplement(enc('AAGRY')))).toBe('RYCTT');
        expect(str(reverseComplement(enc('acgtKMBVDHSW')))).toBe('WSDHBVKMacgt');
    });

    it('writes U for RNA', () => {
        expect(str(reverseComplement(enc('AUGC'), true))).toBe('GCAU');
    });

    it('is its own inverse', () => {
        const s = enc('ATGCGTRYKMNNacg');
        expect(str(reverseComplement(reverseComplement(s)))).toBe(str(s));
    });
});

describe('translation', () => {
    const orf = enc('atgaaacgcagcacggtgtggtatcatcatcagcagaacaacaaaaaataa');

    it('uses the standard code, case-insensitive, with U read as T', () => {
        expect(translate(orf)).toBe('MKRSTVWYHHQQNNKK*');
        expect(translate(enc('AUGUUUUAG'))).toBe('MF*');
    });

    it('translates an ambiguous codon when every reading agrees', () => {
        expect(translate(enc('GCNTTRNNNYTN'))).toBe('ALXX');
        expect(translate(enc('MGR'))).toBe('R'); // AGA/AGG/CGA/CGG are all Arg
    });

    it('honours the frame offset and drops a partial codon', () => {
        expect(translate(enc('CATGAAAT'), 1)).toBe('MK');
        expect(translate(enc('AT'))).toBe('');
    });

    it('lays a translation out under the codon middles, both strands', () => {
        expect(str(translationTrack(enc('ATGAAA'), 1))).toBe(' M  K ');
        expect(str(translationTrack(enc('ATGAAA'), 2))).toBe('  *   ');
        // reverse strand TTTCAT: TTT = F under forward position 4, CAT = H under 1
        expect(str(translationTrack(enc('ATGAAA'), -1))).toBe(' H  F ');
    });
});

describe('motif search', () => {
    it('is case-insensitive and finds overlapping matches', () => {
        expect(Array.from(findMotif(enc('acgtACGT'), 'cg', { iupac: false }).starts)).toEqual([1, 5]);
        expect(Array.from(findMotif(enc('AAAA'), 'AA', { iupac: false }).starts)).toEqual([0, 1, 2]);
    });

    it('reads IUPAC codes in the motif', () => {
        expect(Array.from(findMotif(enc('ACGTAC'), 'RY', { iupac: true }).starts)).toEqual([0, 2, 4]);
        expect(Array.from(findMotif(enc('GAATTC'), 'GANTTC', { iupac: true }).starts)).toEqual([0]);
        // a sequence N is not proof of an A
        expect(findMotif(enc('GNATTC'), 'GAATTC', { iupac: true }).starts.length).toBe(0);
        expect(findMotif(enc('ACGT'), 'AZ', { iupac: true }).invalid).toBe(true);
    });

    it('caps the number of matches', () => {
        const r = findMotif(enc('A'.repeat(100)), 'A', { iupac: false, limit: 10 });
        expect(r.starts.length).toBe(10);
        expect(r.capped).toBe(true);
    });

    it('finds the first match reaching past a position', () => {
        const starts = Int32Array.from([0, 10, 20]);
        expect(firstMatchEndingAfter(starts, 4, 0)).toBe(0);
        expect(firstMatchEndingAfter(starts, 4, 4)).toBe(1);
        expect(firstMatchEndingAfter(starts, 4, 12)).toBe(1);
        expect(firstMatchEndingAfter(starts, 4, 30)).toBe(3);
    });
});

describe('statistics helpers', () => {
    it('computes Nx over any fraction', () => {
        expect(nx([2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual({ n: 8, l: 3 });
        expect(nx([100])).toEqual({ n: 100, l: 1 });
        expect(nx([])).toEqual({ n: 0, l: 0 });
        expect(nx([10, 10, 10, 10], 0.9)).toEqual({ n: 10, l: 4 });
    });

    it('bins lengths evenly', () => {
        const h = lengthHistogram([1, 2, 3, 4, 10], 3);
        expect(h.counts).toEqual([3, 1, 1]);
        expect(h.edges[0]).toBe(1);
        expect(h.edges[3]).toBe(10);
        expect(lengthHistogram([5, 5, 5]).counts).toEqual([3]);
    });

    it('computes GC of a slice', () => {
        expect(gcFraction(enc('GGCCAT'))).toBeCloseTo(4 / 6);
        expect(gcFraction(enc('NNNN'))).toBeNull();
    });
});

describe('location parsing', () => {
    it('reads complement(join(...)) as minus-strand spans in reading order', () => {
        const loc = parseLocation('complement(join(10..30,40..60))');
        expect(loc.strand).toBe(-1);
        expect(loc.operator).toBe('complement');
        expect(loc.spans.map(s => [s.start, s.end, s.strand])).toEqual([[40, 60, -1], [10, 30, -1]]);
        expect([loc.start, loc.end]).toEqual([10, 60]);
        expect(locationLength(loc)).toBe(42);
    });

    it('reads join(complement(...), ...) as mixed', () => {
        const loc = parseLocation('join(complement(5..10),20..30)');
        expect(loc.operator).toBe('join');
        expect(loc.strand).toBe(0);
        expect(loc.spans.map(s => s.strand)).toEqual([-1, 1]);
    });

    it('marks partial ends', () => {
        const loc = parseLocation('<1..>200');
        expect(loc.spans[0]).toMatchObject({ start: 1, end: 200, partialStart: true, partialEnd: true });
        expect(parseLocation('complement(<5..100)').spans[0]).toMatchObject({ partialStart: true, partialEnd: false, strand: -1 });
    });

    it('reads single bases, sites, legacy ranges, order() and remote spans', () => {
        expect(parseLocation('467').spans[0]).toMatchObject({ start: 467, end: 467 });
        expect(parseLocation('100^101').spans[0]).toMatchObject({ start: 100, end: 101, site: true });
        expect(parseLocation('102.110').spans[0]).toMatchObject({ start: 102, end: 110 });
        expect(parseLocation('order(1..5, 8)').spans.map(s => [s.start, s.end])).toEqual([[1, 5], [8, 8]]);
        const remote = parseLocation('join(J00194.1:100..202,1..50)');
        expect(remote.spans[0].remote).toBe('J00194.1');
        expect([remote.start, remote.end]).toEqual([1, 50]);
        expect(parseLocation('join(1..10,gap(20),31..40)').spans).toHaveLength(2);
    });

    it('reports text it cannot read instead of throwing', () => {
        const loc = parseLocation('join(1..10');
        expect(loc.error).toBeTruthy();
        expect(loc.spans).toHaveLength(0);
        expect(parseLocation('frobnicate(1..2)').error).toBeTruthy();
    });
});

describe('feature extraction', () => {
    it('joins spans in reading order and complements the minus strand', () => {
        const seq = enc('AAAACCCCGGGGTTTT');
        expect(str(extractSpans(seq, parseLocation('join(1..2,9..10)').spans))).toBe('AAGG');
        // complement(join(1..4,13..16)) = revcomp(AAAA + TTTT)
        expect(str(extractSpans(seq, parseLocation('complement(join(1..4,13..16))').spans))).toBe('AAAATTTT');
        expect(str(extractSpans(seq, parseLocation('complement(5..8)').spans))).toBe('GGGG');
        expect(str(extractSpans(seq, parseLocation('join(X1.1:1..4,1..2)').spans))).toBe('AA');
    });
});

describe('row segments', () => {
    const seq = enc('ACGTACGTACGGGGG');

    it('splits into 10-residue blocks and merges equal runs', () => {
        const segs = buildRowSegments({ seq, from: 0, to: 15, key: () => 0 });
        expect(segs.map(s => s.text).join('')).toBe('ACGTACGTAC GGGGG');
        expect(segs).toHaveLength(3);
        expect(segs[1]).toMatchObject({ text: ' ', gap: true });
    });

    it('marks feature spans and motif matches with the stronger mark winning', () => {
        const segs = buildRowSegments({
            seq, from: 0, to: 15, key: () => 0,
            feature: [[2, 6]],
            matches: { starts: Int32Array.from([4, 12]), length: 2, current: 1 },
        });
        const marks = segs.filter(s => !s.gap).flatMap(s => Array.from(s.text).map(() => s.mark));
        expect(marks).toEqual([0, 0, 1, 1, 2, 2, 0, 0, 0, 0, 0, 0, 3, 3, 0]);
    });
});
