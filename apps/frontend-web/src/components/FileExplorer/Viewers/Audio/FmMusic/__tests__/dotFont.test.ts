import { describe, expect, it } from 'vitest';
import { drawDotText, glyphOf, glyphRuns, GLYPHS, GLYPH_ADVANCE, GLYPH_HEIGHT, textWidth } from '../dotFont';
import { columnText } from '../fmDraw';
import { PMD_CHANNELS } from '../pmdView';

describe('the dot font\'s table', () => {
    it('has glyphs of seven rows of five dots each, and nothing else in them', () => {
        for (const [char, rows] of Object.entries(GLYPHS)) {
            expect(rows, `glyph ${char}`).toHaveLength(GLYPH_HEIGHT);
            for (const row of rows) expect(row, `glyph ${char}`).toMatch(/^[#.]{5}$/);
        }
    });

    it('draws every character the display writes: digits, capitals, the note\'s o + # and the detune\'s signs, the column titles', () => {
        const written = new Set<string>();
        for (const char of '0123456789-+ ') written.add(char);
        for (const title of ['LEVEL', 'KEY', 'KN', 'TN', 'VL', 'GT', 'DT']) for (const char of title) written.add(char);
        for (const spec of PMD_CHANNELS) if (spec.group === 'rhythm') for (const name of ['BD', 'SD', 'TOP', 'HH', 'TOM', 'RIM']) for (const char of name) written.add(char);
        for (const char of 'o#CDEFGAB R S') written.add(char);
        const missing = [...written].filter((char) => !(char in GLYPHS));
        expect(missing).toEqual([]);
    });

    it('is blank for a character it has not, and the capital for a small letter it has only as a capital', () => {
        expect(glyphOf('é')).toEqual(GLYPHS[' ']);
        expect(glyphOf('t')).toEqual(GLYPHS.T);
        expect(glyphOf('o')).toEqual(GLYPHS.o);
    });

    it('draws a digit that no two digits share (a table typo would make two read alike)', () => {
        const rows = [...'0123456789'].map((digit) => glyphOf(digit).join('/'));
        expect(new Set(rows).size).toBe(10);
        const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((char) => glyphOf(char).join('/'));
        expect(new Set(letters).size).toBe(26);
    });
});

describe('drawing text', () => {
    const record = () => {
        const rects: [number, number, number, number, string][] = [];
        const ctx = {
            fillStyle: '' as string,
            fillRect(x: number, y: number, w: number, h: number) {
                rects.push([x, y, w, h, this.fillStyle]);
            },
        };
        return { ctx, rects };
    };

    it('lights the dots of a glyph as runs, in the colour given, at the size given', () => {
        const { ctx, rects } = record();
        drawDotText(ctx, '-', 10, 20, 2, '#123456');
        // the minus is one run of five dots across the middle row
        expect(rects).toEqual([[10, 20 + 3 * 2, 10, 2, '#123456']]);
    });

    it('moves on by the advance after each glyph and says where it ended', () => {
        const { ctx, rects } = record();
        const end = drawDotText(ctx, '--', 0, 0, 1, '#fff');
        expect(end).toBe(2 * GLYPH_ADVANCE);
        expect(rects.map((rect) => rect[0])).toEqual([0, GLYPH_ADVANCE]);
        expect(textWidth('--')).toBe(2 * GLYPH_ADVANCE - 1);
        expect(textWidth('')).toBe(0);
    });

    it('draws a blank as nothing, and merges the dots of a row into one rectangle', () => {
        expect(glyphRuns(' ')).toEqual([]);
        expect(glyphRuns('T').filter((run) => run.y === 0)).toEqual([{ x: 0, y: 0, w: 5 }]);
    });

    it('writes only what the table has for a column of a frame', () => {
        const text = columnText('detune', { active: true, note: 1, noteText: 'o0C+', level: 0, tone: 3, volume: 100, gate: 7, detune: -12, drums: null });
        for (const char of text) expect(char in GLYPHS).toBe(true);
    });
});
