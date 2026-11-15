import { describe, expect, it } from 'vitest';
import { BGM_SONG_MAX, looksLikeMusica } from '../kssSniff';
import { KSS_BGM_CORPUS } from './kssSniffCorpus';

// kssSniff.ts is libkss's KSS_isBGMdata written again for the page. scripts/fm-audio/kss-test/sniff-cross.mjs holds the two to one another over thousands of
// files; the corpus here is a few of them with libkss's own answer written down (what the native harness said), and the files that must not be taken.

const bytesOf = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

describe('the sniff for MuSICA\'s .bgm', () => {
    for (const row of KSS_BGM_CORPUS) {
        it(`${row.name}: libkss says ${row.taken ? 'yes' : 'no'}`, () => {
            expect(looksLikeMusica(bytesOf(row.hex))).toBe(row.taken);
        });
    }

    it('does not take text, an empty file, a file of zeros, or a file of 0xfe', () => {
        expect(looksLikeMusica(new Uint8Array(0))).toBe(false);
        expect(looksLikeMusica(Uint8Array.from('A background music of the game, in a text file\n'.repeat(5), (c) => c.charCodeAt(0)))).toBe(false);
        expect(looksLikeMusica(new Uint8Array(4096))).toBe(false);
        expect(looksLikeMusica(new Uint8Array(4096).fill(0xfe))).toBe(false);
    });

    it('does not take more than a BSAVE file holds (7 bytes of header and 64 KiB), and does not read what is not there', () => {
        const big = new Uint8Array(BGM_SONG_MAX + 1);
        big[0] = 0xfe;
        expect(looksLikeMusica(big)).toBe(false);
        // the shortest file the test looks at: the header, a loop byte and the 17 pointers
        expect(looksLikeMusica(Uint8Array.from({ length: 7 + 1 + 17 * 2 - 1 }, (_, i) => (i === 0 ? 0xfe : 0)))).toBe(false);
    });
});
