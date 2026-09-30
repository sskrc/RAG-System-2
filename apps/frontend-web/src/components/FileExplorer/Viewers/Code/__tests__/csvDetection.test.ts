import { describe, expect, it } from 'vitest';
import { looksLikeCsv } from '../csvDetection';

describe('looksLikeCsv (PA-269)', () => {
    it('accepts records with the same number of fields', () => {
        expect(looksLikeCsv('name,age,city\nAlice,30,Tokyo\nBob,25,Osaka\n')).toBe(true);
        expect(looksLikeCsv('a,b\r\n1,2\r\n')).toBe(true);
        // Quoted commas and a quoted line break stay inside their field.
        expect(looksLikeCsv('id,note\n1,"a, b"\n2,"line one\nline two"\n3,"say ""hi"""\n')).toBe(true);
    });

    it('rejects what only has a comma on the first line', () => {
        expect(looksLikeCsv('[1, 2, 3]')).toBe(false);
        expect(looksLikeCsv('[\n  {"a": 1, "b": 2},\n  {"a": 3}\n]\n')).toBe(false);
        expect(looksLikeCsv('items: [a, b]\nname: test\nother: value\n')).toBe(false);
        expect(looksLikeCsv('import { a, b } from "x";\nconst c = 1;\nfoo(a, b, c);\n')).toBe(false);
        expect(looksLikeCsv('Hello, world. This is prose, with commas.\n')).toBe(false);
        expect(looksLikeCsv('one line, only')).toBe(false);
        expect(looksLikeCsv('no commas\nat all\n')).toBe(false);
    });

    it('looks at a bounded prefix and ignores the record it cuts through', () => {
        const row = 'x,y,z\n';
        const big = row.repeat(200_000) + 'tail,without';
        expect(looksLikeCsv(big)).toBe(true);
    });
});
