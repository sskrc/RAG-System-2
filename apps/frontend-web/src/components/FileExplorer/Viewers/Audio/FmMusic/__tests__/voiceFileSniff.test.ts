import { describe, expect, it } from 'vitest';
import { looksLikeDmp, looksLikeOpm, looksLikeTfi, looksLikeY12, OPM_SNIFF_BYTES } from '../voiceFileSniff';
import { dmpFile, dmpV10, dmpV9, opmFile, opmText, tfiFile, y12File } from './voiceFileFixtures';

// The sniffs of the voice files: the same examples as the server's tests (core/src/song_text.rs `voice_files_are_told_by_their_layout`), because the two must agree on which files are voices.

const edited = (bytes: Uint8Array, at: number, value: number): Uint8Array => {
    const copy = bytes.slice();
    copy[at] = value;
    return copy;
};
const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

describe('looksLikeDmp', () => {
    it('takes the presets of the three versions (9, 10, 11) of a four-operator FM instrument', () => {
        expect(looksLikeDmp(dmpFile())).toBe(true);
        expect(looksLikeDmp(dmpV10())).toBe(true);
        expect(dmpV10()).toHaveLength(50);
        expect(looksLikeDmp(dmpV9())).toBe(true);
        expect(looksLikeDmp(dmpFile(8))).toBe(true);
    });

    it('holds the YM2151\'s DT byte to DT (0 to 7) and DT2 (0 to 3)', () => {
        const arcade = dmpFile(8);
        expect(looksLikeDmp(edited(arcade, 15, 0x23))).toBe(true);
        expect(looksLikeDmp(edited(arcade, 15, 0x43))).toBe(false);
        expect(looksLikeDmp(edited(arcade, 15, 0x2f))).toBe(false);
    });

    it('refuses another system, a macro instrument, another length, a field out of range, and a Windows minidump', () => {
        expect(looksLikeDmp(edited(dmpFile(), 1, 3))).toBe(false);
        expect(looksLikeDmp(edited(dmpFile(), 2, 0))).toBe(false);
        expect(looksLikeDmp(dmpFile().subarray(0, 50))).toBe(false);
        expect(looksLikeDmp(Uint8Array.from([...dmpFile(), 0]))).toBe(false);
        expect(looksLikeDmp(edited(dmpFile(), 8, 128))).toBe(false);
        expect(looksLikeDmp(edited(dmpFile(), 5, 8))).toBe(false);
        expect(looksLikeDmp(ascii('MDMP\x93\xa7\x00\x00'))).toBe(false);
        expect(looksLikeDmp(new Uint8Array(0))).toBe(false);
        expect(looksLikeDmp(new Uint8Array(51).fill(12))).toBe(false);
    });
});

describe('looksLikeTfi', () => {
    it('takes 42 bytes with every field in range', () => {
        expect(tfiFile()).toHaveLength(42);
        expect(looksLikeTfi(tfiFile())).toBe(true);
    });

    it('refuses another length, an algorithm over 7 and a field out of range', () => {
        expect(looksLikeTfi(edited(tfiFile(), 0, 8))).toBe(false);
        expect(looksLikeTfi(edited(tfiFile(), 14, 128))).toBe(false);
        expect(looksLikeTfi(tfiFile().subarray(0, 41))).toBe(false);
        expect(looksLikeTfi(Uint8Array.from([...tfiFile(), 0]))).toBe(false);
        expect(looksLikeTfi(new Uint8Array(0))).toBe(false);
    });
});

describe('looksLikeY12', () => {
    it('takes 128 bytes with every field in range', () => {
        expect(looksLikeY12(y12File())).toBe(true);
    });

    it('refuses another length, an algorithm over 7, a TL over 127 and a bit the format does not use', () => {
        expect(looksLikeY12(edited(y12File(), 64, 8))).toBe(false);
        expect(looksLikeY12(edited(y12File(), 17, 200))).toBe(false);
        expect(looksLikeY12(edited(y12File(), 2, 0x7f))).toBe(false);
        expect(looksLikeY12(y12File().subarray(0, 127))).toBe(false);
        expect(looksLikeY12(Uint8Array.from([...y12File(), 0]))).toBe(false);
        expect(looksLikeY12(new Uint8Array(128).fill(0xff))).toBe(false);
    });
});

describe('looksLikeOpm', () => {
    it('takes a text with the @: line, the CH: line and the four operator lines', () => {
        expect(looksLikeOpm(opmFile())).toBe(true);
        expect(looksLikeOpm(ascii('  @:1\n\tCH:64 5 4 0 0 120 0\nM1:1\nC1:1\nM2:1\nC2:1'))).toBe(true);
    });

    it('refuses a tag missing, a NUL byte, another text and a head longer than what is read', () => {
        expect(looksLikeOpm(ascii('@:0 A\nCH: 64 5 4 0 0 120 0\nM1: 1\nC1: 1\nM2: 1\n'))).toBe(false);
        expect(looksLikeOpm(ascii('@:0 A\nCH: 1\nM1: 1\nC1: 1\nM2: 1\nC2: 1\n\0'))).toBe(false);
        expect(looksLikeOpm(ascii('OPM is a package manager\n'))).toBe(false);
        expect(looksLikeOpm(new Uint8Array(0))).toBe(false);
        expect(looksLikeOpm(new Uint8Array(OPM_SNIFF_BYTES + 1).fill(97))).toBe(false);
        expect(looksLikeOpm(opmText(['// only a comment']))).toBe(false);
    });
});
