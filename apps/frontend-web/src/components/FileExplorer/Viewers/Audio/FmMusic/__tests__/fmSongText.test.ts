import { describe, expect, it } from 'vitest';
import { MAX_LINE_CHARS, decodeSjis, isUnprintable, lineOf } from '../fmSongText';

const bytes = (...values: number[]) => new Uint8Array(values);

describe('a song\'s words', () => {
    it('decodes Shift_JIS, the composer\'s bytes', () => {
        expect(decodeSjis(bytes(0x83, 0x65, 0x83, 0x58, 0x83, 0x67))).toBe('テスト');
        expect(decodeSjis(new TextEncoder().encode('A Day at the Beach'))).toBe('A Day at the Beach');
    });

    it('drops what is not printable: controls, the escape of a terminal, the characters that reorder text', () => {
        expect(decodeSjis(bytes(0x41, 0x1b, 0x5b, 0x33, 0x31, 0x6d, 0x42, 0x00, 0x43))).toBe('A[31mBC');
        for (const code of [0x00, 0x07, 0x0b, 0x1f, 0x7f, 0x85, 0x9f, 0x200b, 0x200e, 0x2028, 0x202e, 0x2066, 0x2069, 0xfeff]) expect(isUnprintable(code), code.toString(16)).toBe(true);
        for (const code of [0x09, 0x0a, 0x20, 0x41, 0xa0, 0x3042, 0x4e00]) expect(isUnprintable(code), code.toString(16)).toBe(false);
    });

    it('drops the other characters that show nothing or turn text: the soft hyphen, the Arabic letter mark, the invisible operators, the annotation marks, the tag characters', () => {
        for (const code of [0x00ad, 0x061c, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xfff9, 0xfffa, 0xfffb, 0xe0000, 0xe0001, 0xe0020, 0xe007f]) expect(isUnprintable(code), code.toString(16)).toBe(true);
        for (const code of [0x00ac, 0x00ae, 0x061b, 0x205f, 0x2065, 0x2070, 0xfff8, 0xfffc, 0xdffff, 0xe0080]) expect(isUnprintable(code), code.toString(16)).toBe(false);
    });

    it('keeps a line to a length that fits, and reads none of a long one\'s tail', () => {
        const long = new Uint8Array(5000).fill(0x61);
        expect(decodeSjis(long).length).toBeLessThanOrEqual(MAX_LINE_CHARS);
    });

    it('shows nothing for a line the song does not have', () => {
        expect(lineOf(null)).toBe('');
        expect(lineOf(undefined)).toBe('');
        expect(lineOf(bytes())).toBe('');
        expect(lineOf(bytes(0x20, 0x41, 0x20))).toBe('A');
    });
});
