import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { SequenceParseError, parseSequenceFile, sniffFormat } from '../parse';
import { parseLocation } from '../location';
import { bytesToString } from '../seqOps';
import { gcOfComposition, qualityProfile, residueComposition, summariseLengths } from '../stats';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const bytes = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const enc = (s: string) => new TextEncoder().encode(s);
const str = (b: Uint8Array) => bytesToString(b);

describe('sniffFormat', () => {
    it('reads the first meaningful byte, not the extension', () => {
        expect(sniffFormat(enc('\n\n>x\nACGT\n'))).toBe('fasta');
        expect(sniffFormat(enc(';comment\n>x\nACGT\n'))).toBe('fasta');
        expect(sniffFormat(enc('﻿@r\nACGT\n+\nIIII\n'))).toBe('fastq');
        expect(sniffFormat(enc('LOCUS       X  4 bp DNA\n'))).toBe('genbank');
        expect(sniffFormat(enc('{"not": "a sequence"}'))).toBeNull();
    });

    it('refuses what is not a sequence file, with a reason', () => {
        const code = (b: Uint8Array) => {
            try { parseSequenceFile(b); } catch (e) { return (e as SequenceParseError).code; }
            return 'ok';
        };
        expect(code(enc(''))).toBe('EMPTY');
        expect(code(new Uint8Array([0x1f, 0x8b, 8, 0]))).toBe('GZIP');
        expect(code(enc('>x\nAC\u0000GT'))).toBe('BINARY');
        expect(code(enc('Some prose that happens to be named .fa\n'))).toBe('NOT_SEQUENCE');
    });
});

describe('FASTA', () => {
    const f = parseSequenceFile(bytes('dna.fasta'));

    it('splits records, joins wrapped lines and skips ; comments', () => {
        expect(f.format).toBe('fasta');
        expect(f.records.map(r => r.id)).toEqual(['seq1', 'seq2', 'seq3']);
        expect(f.records[0].description).toBe('first test record');
        expect(f.records[2].description).toBe('lowercase with N');
        expect(str(f.records[0].seq)).toBe('ACGTACGTACGTACGTACGT');
        expect(str(f.records[2].seq)).toBe('acgtnnnnacgt');
        expect(f.records.map(r => r.length)).toEqual([20, 12, 12]);
    });

    it('computes GC per record over A/C/G/T only', () => {
        expect(f.records[0].gc).toBeCloseTo(0.5);
        expect(f.records[1].gc).toBeCloseTo(1);
        // four Ns are not in the denominator
        expect(f.records[2].gc).toBeCloseTo(0.5);
        expect(gcOfComposition(f.stats.composition)).toBeCloseTo(26 / 40);
    });

    it('computes N50 / L50 and the length summary', () => {
        const s = summariseLengths(f.stats.getLengths());
        expect(s).toMatchObject({ count: 3, total: 44, min: 12, max: 20, n50: 12, l50: 2 });
        expect(s.mean).toBeCloseTo(44 / 3);
    });

    it('detects DNA and protein from composition', () => {
        expect(f.alphabet).toBe('dna');
        const p = parseSequenceFile(bytes('protein.fasta'));
        expect(p.alphabet).toBe('protein');
        expect(p.records[0].alphabet).toBe('protein');
        expect(p.records[0].gc).toBeNull();
        expect(p.records[0].length).toBe(142);
        expect(p.records[1].id).toBe('short');
        expect(str(p.records[1].seq).endsWith('*')).toBe(true);
    });

    it('detects RNA when U outnumbers T', () => {
        const r = parseSequenceFile(enc('>r\nACGUACGUUU\n'));
        expect(r.alphabet).toBe('rna');
    });

    it('case-folds the composition', () => {
        const comp = residueComposition(f.stats.composition);
        const byRes = Object.fromEntries(comp.map(c => [c.residue, c.count]));
        expect(byRes).toEqual({ A: 7, C: 13, G: 13, T: 7, N: 4 });
    });
});

describe('FASTQ', () => {
    const f = parseSequenceFile(bytes('reads.fastq'));

    it('reads four-line and wrapped records, even when quality starts with @', () => {
        expect(f.format).toBe('fastq');
        expect(f.records.map(r => r.id)).toEqual(['read1', 'read2', 'read3', 'read4']);
        expect(str(f.records[2].seq)).toBe('ACGTACGTAC');
        expect(Array.from(f.records[2].qual!)).toEqual([31, 31, 31, 31, 31, 40, 40, 40, 40, 40]);
        expect(Array.from(f.records[1].qual!)).toEqual([0, 0, 0, 0, 10, 10, 10, 10]);
        expect(f.warnings).toEqual([]);
    });

    it('computes mean quality and the Q20 / Q30 fractions over all bases', () => {
        const s = f.stats;
        expect(s.qualBases).toBe(36);
        expect(s.qualSum / s.qualBases).toBeCloseTo(955 / 36);
        expect(s.q20 / s.qualBases).toBeCloseTo(28 / 36);
        expect(s.q30 / s.qualBases).toBeCloseTo(20 / 36);
        expect(f.phredOffset).toBe(33);
    });

    it('profiles quality by position', () => {
        const prof = qualityProfile(f.stats.posHist, f.stats.maxPosition);
        expect(prof).toHaveLength(10);
        expect(prof[0].mean).toBeCloseTo((40 + 0 + 31 + 20) / 4);
        expect(prof[0].n).toBe(4);
        // positions 9-10 exist only in reads 1 and 3
        expect(prof[9].n).toBe(2);
        expect(prof[9].median).toBe(40);
    });

    it('recovers from a malformed record and says so', () => {
        const r = parseSequenceFile(enc('@a\nACGT\n+\nIIII\ngarbage\n@b\nAC\n+\nII\n'));
        expect(r.records.map(x => x.id)).toEqual(['a', 'b']);
        expect(r.warnings).toEqual([{ code: 'fastqMalformed', count: 1 }]);
    });

    it('keeps statistics for every record but holds only the first N', () => {
        let text = '';
        for (let i = 0; i < 300; i++) text += `@r${i}\nACGTACGTAA\n+\nIIIII#####\n`;
        const r = parseSequenceFile(enc(text), { maxHeldRecords: 50, maxHeldResidues: 1e9, maxStatRecords: 1e9 });
        expect(r.records).toHaveLength(50);
        expect(r.recordsCut).toBe(true);
        expect(r.stats.recordCount).toBe(300);
        expect(r.stats.qualBases).toBe(3000);
        expect(r.stats.q30).toBe(1500);
    });

    it('cuts a held sequence short when the residue budget runs out', () => {
        const r = parseSequenceFile(enc(`>big\n${'ACGT'.repeat(100)}\n>next\nAC\n`), { maxHeldRecords: 10, maxHeldResidues: 150, maxStatRecords: 1e9 });
        expect(r.records[0].length).toBe(400);
        expect(r.records[0].seq.length).toBe(150);
        expect(r.records[0].seqTruncated).toBe(true);
        expect(r.records[1].seq.length).toBe(0);
        expect(r.residuesCut).toBe(true);
    });
});

describe('GenBank', () => {
    const f = parseSequenceFile(bytes('complex.gb'));
    const rec = f.records[0];

    it('reads the header block', () => {
        expect(f.format).toBe('genbank');
        expect(f.records).toHaveLength(2);
        expect(rec.id).toBe('SYN0001.2');
        expect(rec.description).toBe('Synthetic test construct with a split gene on the minus strand, used by the viewer tests.');
        expect(rec.genbank).toMatchObject({
            locusName: 'SYN0001', declaredLength: 120, molType: 'DNA', topology: 'circular',
            division: 'SYN', date: '25-SEP-2026', accession: 'SYN0001', organism: 'synthetic construct',
            taxonomy: 'other sequences; artificial sequences.',
        });
    });

    it('reads the ORIGIN block without its numbers and spaces', () => {
        expect(rec.length).toBe(120);
        expect(str(rec.seq).slice(0, 12)).toBe('atgaaacgcagc');
        expect(str(rec.seq).slice(-6)).toBe('gaattc');
    });

    it('reads features with wrapped locations and qualifiers', () => {
        const feats = rec.features!;
        expect(feats.map(x => x.type)).toEqual(['source', 'gene', 'CDS', 'misc_feature', 'repeat_region', 'misc_feature', 'regulatory']);
        const gene = feats[1];
        expect(gene.location.text).toBe('complement(join(10..30,40..60))');
        expect(gene.location.strand).toBe(-1);
        const cds = Object.fromEntries(feats[2].qualifiers);
        expect(cds.translation).toBe('MKRSTVWYHHQQNNKK');
        expect(cds.product).toBe('test "quoted" protein');
        expect(cds.codon_start).toBe('1');
        const note = Object.fromEntries(feats[3].qualifiers).note;
        expect(note).toBe('partial at both ends of a long note that wraps onto a second line');
        expect(feats[3].location.spans[0]).toMatchObject({ start: 1, end: 9, partialStart: true, partialEnd: true });
        expect(feats[5].location.spans[0].remote).toBe('SYN0002.1');
        expect(feats[6].qualifiers).toEqual([['regulatory_class', 'promoter'], ['pseudo', '']]);
    });

    it('reads a protein record from the aa unit', () => {
        const p = f.records[1];
        expect(p.alphabet).toBe('protein');
        expect(str(p.seq)).toBe('mkrstvwyhhqq');
        expect(p.features![0].type).toBe('Protein');
    });

    it('warns about a record with no ORIGIN', () => {
        const r = parseSequenceFile(enc('LOCUS       X   10 bp    DNA     linear\nCONTIG      join(A:1..10)\n//\n'));
        expect(r.warnings).toEqual([{ code: 'noSequence', count: 1 }]);
        expect(r.records[0].length).toBe(0);
    });
});

describe('head of a longer file (PA-211)', () => {
    const fastq = (n: number) => Array.from({ length: n }, (_, i) => `@r${i}\nACGTACGTAC\n+\nIIIIIIIIII\n`).join('');

    it('drops the FASTQ record the cut went through, without warnings', () => {
        const whole = enc(fastq(10));
        // Cut in the middle of the 7th record's quality line.
        const cut = whole.subarray(0, 6 * 28 + 20);
        const f = parseSequenceFile(cut, undefined, true);
        expect(f.records).toHaveLength(6);
        expect(f.warnings).toEqual([]);
        expect(f.stoppedEarly).toBe(true);
        // The same bytes as a whole file: the last record is unterminated.
        expect(parseSequenceFile(cut).warnings.map(w => w.code)).toContain('unterminated');
    });

    it('drops the cut FASTA record, but keeps a single one', () => {
        const fasta = enc('>a\nACGTACGT\n>b\nACGTACGT\n>c\nACGTAC');
        const f = parseSequenceFile(fasta, undefined, true);
        expect(f.records.map(r => r.id)).toEqual(['a', 'b']);
        const one = parseSequenceFile(enc('>chr1\nACGTACGTACGT'), undefined, true);
        expect(one.records.map(r => r.id)).toEqual(['chr1']);
        expect(one.stoppedEarly).toBe(true);
    });

    it('reads a whole file as before', () => {
        const f = parseSequenceFile(enc(fastq(3)));
        expect(f.records).toHaveLength(3);
        expect(f.stoppedEarly).toBe(false);
    });
});

describe('a join of very many pieces (SD-86)', () => {
    const join = (n: number) => `join(${Array.from({ length: n }, (_, i) => `${i * 2 + 1}..${i * 2 + 2}`).join(',')})`;

    it('reads the extent of a 300000-piece join without spreading it into Math.min', () => {
        const loc = parseLocation(join(300_000));
        expect(loc.error).toBeUndefined();
        expect(loc.spans).toHaveLength(300_000);
        expect(loc.start).toBe(1);
        expect(loc.end).toBe(600_000);
        expect(loc.strand).toBe(1);
    });

    it('keeps a nested join of many pieces whole', () => {
        const inner = join(200_000);
        const loc = parseLocation(`complement(${inner})`);
        expect(loc.error).toBeUndefined();
        expect(loc.spans).toHaveLength(200_000);
        expect(loc.strand).toBe(-1);
    });
});

describe('a location nested deeply (SE-73)', () => {
    const ranges = (n: number) => Array.from({ length: n }, (_, i) => `${i * 2 + 1}..${i * 2 + 2}`).join(',');
    const nest = (depth: number, op: string, inner: string) => `${`${op}(`.repeat(depth)}${inner}${')'.repeat(depth)}`;

    it('stops a 2000-deep complement over 5000 ranges with an error, in constant time', () => {
        const text = nest(2000, 'complement', ranges(5000));
        const t0 = performance.now();
        const loc = parseLocation(text);
        const elapsed = performance.now() - t0;
        expect(loc.error).toMatch(/nested/);
        expect(loc.spans).toHaveLength(0);
        expect(elapsed).toBeLessThan(50);
    });

    it('stops a 5536-deep join with an error before the stack does', () => {
        const loc = parseLocation(nest(5536, 'join', ranges(10_000)));
        expect(loc.error).toMatch(/nested/);
        expect(loc.error).not.toMatch(/call stack/i);
    });

    it('reads 32 levels and refuses 33', () => {
        const ok = parseLocation(nest(32, 'complement', '1..10'));
        expect(ok.error).toBeUndefined();
        expect(ok.spans).toEqual([expect.objectContaining({ start: 1, end: 10, strand: 1 })]);
        expect(parseLocation(nest(33, 'complement', '1..10')).error).toMatch(/nested/);
    });

    it('counts depth along the nesting, not across siblings', () => {
        const siblings = Array.from({ length: 200 }, (_, i) => `complement(${i * 10 + 1}..${i * 10 + 5})`).join(',');
        const loc = parseLocation(`join(${siblings})`);
        expect(loc.error).toBeUndefined();
        expect(loc.spans).toHaveLength(200);
    });

    it('reads the real two- and three-level shapes as before', () => {
        const a = parseLocation('complement(join(10..30,40..60))');
        expect(a.error).toBeUndefined();
        expect(a.spans.map(s => [s.start, s.end, s.strand])).toEqual([[40, 60, -1], [10, 30, -1]]);
        const b = parseLocation('join(complement(5..10),20..30,complement(join(40..50,60..70)))');
        expect(b.error).toBeUndefined();
        expect(b.spans.map(s => [s.start, s.end, s.strand])).toEqual([[5, 10, -1], [20, 30, 1], [60, 70, -1], [40, 50, -1]]);
        expect(b.strand).toBe(0);
    });
});
