import { describe, expect, it } from 'vitest';
import { parseXpm } from '../xpmParse';

const xpm = (...rows: string[]) => `static char *x[] = {\n${rows.map(r => `"${r}"`).join(',\n')}\n};`;

describe('parseXpm', () => {
    it('reads a small pixmap', () => {
        const img = parseXpm(xpm('2 2 2 1', '. c None', '# c #ff0000', '#.', '.#'));
        expect(img.width).toBe(2);
        expect(img.height).toBe(2);
        expect(img.pixels).toEqual([['#ff0000', 'transparent'], ['transparent', '#ff0000']]);
    });

    it('stops at the lines that exist when the header claims a quintillion colours', () => {
        // The finding: this header looped on `ncolors` as written, skipping the
        // missing lines, and never finished.
        const started = Date.now();
        expect(() => parseXpm(xpm('1 1 999999999999999999 1', '. c #000000', '.'))).toThrow(/No pixel data/);
        expect(Date.now() - started).toBeLessThan(100);
    });

    it('cuts the height and width to the rows and columns really there', () => {
        const started = Date.now();
        const img = parseXpm(xpm('999999999 999999999 1 1', '. c #000000', '...', '.'));
        expect(Date.now() - started).toBeLessThan(100);
        expect(img.height).toBe(2);
        expect(img.width).toBe(3);
        // The short row keeps its place, padded with transparent pixels.
        expect(img.pixels[1]).toEqual(['#000000', 'transparent', 'transparent']);
    });

    it('refuses a characters-per-pixel of zero', () => {
        expect(() => parseXpm(xpm('1 1 1 0', '. c #000000', '.'))).toThrow(/characters-per-pixel/);
    });
});
