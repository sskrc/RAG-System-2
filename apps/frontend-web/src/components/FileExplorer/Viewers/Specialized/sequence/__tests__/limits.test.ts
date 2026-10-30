import { describe, expect, it } from 'vitest';

import { MAX_FEATURES_PER_RECORD, parseSequenceFile } from '../parse';
import { MAX_LOCATION_CHARS, parseLocation } from '../location';

// 47f: a location's continuation lines and a record's features had no ceiling,
// and readExpr cut the rest of the text for each operator.

const enc = (s: string) => new TextEncoder().encode(s);
const head = 'LOCUS       X   10 bp    DNA     linear\nFEATURES             Location/Qualifiers\n';
const tail = 'ORIGIN\n        1 acgtacgtac\n//\n';

describe('parseLocation limits (47f)', () => {
    it('leaves a location longer than the ceiling unread, with an error', () => {
        const long = `join(${Array.from({ length: Math.ceil(MAX_LOCATION_CHARS / 8) + 10 }, (_, i) => `${i + 1}..${i + 2}`).join(',')})`;
        expect(long.length).toBeGreaterThan(MAX_LOCATION_CHARS);
        const loc = parseLocation(long);
        expect(loc.spans).toHaveLength(0);
        expect(loc.error).toMatch(/longer than/);
        expect(loc.text.length).toBeLessThanOrEqual(200);
    });

    it('still reads a long join well under the ceiling', () => {
        const n = 50_000;
        const loc = parseLocation(`join(${Array.from({ length: n }, (_, i) => `${i * 3 + 1}..${i * 3 + 2}`).join(',')})`);
        expect(loc.error).toBeUndefined();
        expect(loc.spans).toHaveLength(n);
    });

    it('reads nested operators by a match at the cursor, not by slicing the rest of the text', () => {
        // 30 levels deep, each level a few operators wide: the sliced rest of the
        // text was read once per operator.
        const slices: number[] = [];
        const orig = String.prototype.slice;
        const text = 'join(' + Array.from({ length: 20_000 }, (_, i) => `complement(${i + 1}..${i + 2})`).join(',') + ')';
        String.prototype.slice = function (this: string, ...a: [number?, number?]) {
            if (this.length > 100_000 && a[1] === undefined) slices.push(this.length - (a[0] ?? 0));
            return orig.apply(this, a);
        };
        try {
            const loc = parseLocation(text);
            expect(loc.spans).toHaveLength(20_000);
        } finally {
            String.prototype.slice = orig;
        }
        expect(slices.reduce((s, n) => s + n, 0)).toBeLessThan(text.length * 4);
    });
});

describe('GenBank feature table limits (47f)', () => {
    it('stops reading the continuation lines of a location at the ceiling', () => {
        const lines = Array.from({ length: Math.ceil(MAX_LOCATION_CHARS / 40) + 200 }, (_, i) => `                     ${i + 1}..${i + 2},${i + 3}..${i + 4},${i + 5}..${i + 6},`);
        const gb = `${head}     gene            join(1..2,\n${lines.join('\n')}\n                     9..10)\n${tail}`;
        const r = parseSequenceFile(enc(gb));
        const f = r.records[0].features![0];
        expect(f.location.error).toMatch(/longer than/);
        expect(f.location.spans).toHaveLength(0);
    });

    it('keeps at most MAX_FEATURES_PER_RECORD features per record, and says so', () => {
        const feats = Array.from({ length: MAX_FEATURES_PER_RECORD + 500 }, (_, i) => `     gene            ${(i % 9) + 1}..10\n`).join('');
        const r = parseSequenceFile(enc(head + feats + tail));
        expect(r.records[0].features).toHaveLength(MAX_FEATURES_PER_RECORD);
        expect(r.warnings).toContainEqual({ code: 'featuresCut', count: 1 });
    });

    it('does not warn for an ordinary table', () => {
        const r = parseSequenceFile(enc(`${head}     gene            1..10\n${tail}`));
        expect(r.records[0].features).toHaveLength(1);
        expect(r.warnings).toEqual([]);
    });
});
