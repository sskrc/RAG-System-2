import { describe, expect, it } from 'vitest';
import { looksLikeMdx, MDX_SONG_MAX } from '../mdxSniff';
import { mdxSong, mdxTextCorpus } from './mdxSniffCorpus';

// The `.mdx` sniff (mdxSniff.ts): an MXDRV song has a 0x1a byte after its title, the name of its PDX file, and offsets that lie in the file.

describe('the MDX sniff', () => {
    it('takes a song laid out as the format lays it out: 9 tracks, or 16 in the PCM8 mode, with a PDX named or not', () => {
        for (const shape of [{}, { pdx: 'PCMTEST' }, { pdx: 'drums.pdx', pcm8: true }, { title: '' }, { title: 'x'.repeat(200), voices: 20 }, { trackBytes: 1 }, { pcm8: true, voices: 0 }]) {
            expect(looksLikeMdx(mdxSong(shape)), JSON.stringify(shape)).toBe(true);
        }
    });

    it('takes the smallest real shape: one short track, the other tracks sharing the stub that ends them, no voices (the voices begin where the file ends)', () => {
        const hex = '6e616d657320612067686f73740d0a1a47484f535400001a001600140014001400140014001400140014f100b017f100';
        const bytes = Uint8Array.from(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
        expect(bytes).toHaveLength(48);
        expect(looksLikeMdx(bytes)).toBe(true);
    });

    it('takes a title in Shift_JIS (bytes of 0x80 and over), and a name of the PDX file that is long or has Shift_JIS in it', () => {
        expect(looksLikeMdx(mdxSong({ title: '\x83\x65\x83\x58\x83\x67', pdx: '\x82\xa0\x82\xa2\x82\xa4' }))).toBe(true);
        expect(looksLikeMdx(mdxSong({ pdx: 'A'.repeat(255) }))).toBe(true);
    });

    it('leaves every Markdown and JSX text, in every encoding the corpus has, and what is not text at all', () => {
        for (const { name, bytes } of mdxTextCorpus()) expect(looksLikeMdx(bytes), name).toBe(false);
        expect(looksLikeMdx(new Uint8Array(70000))).toBe(false);
        const noise = Uint8Array.from({ length: 5000 }, (_, i) => (i * 2654435761) >>> 24);
        expect(looksLikeMdx(noise)).toBe(false);
    });

    it('needs the 0x1a: a title with no CR LF 0x1a after it, or a 0x1a or a 0 inside the title, is not a song', () => {
        const song = mdxSong({ title: 'title here' });
        const mark = song.indexOf(0x1a);
        const without = Uint8Array.from(song);
        without[mark] = 0x1b;
        expect(looksLikeMdx(without)).toBe(false);
        const inside = Uint8Array.from(song);
        inside[2] = 0x1a;
        expect(looksLikeMdx(inside)).toBe(false);
        const zero = Uint8Array.from(song);
        zero[3] = 0;
        expect(looksLikeMdx(zero)).toBe(false);
        // a title longer than the search
        expect(looksLikeMdx(mdxSong({ title: 'y'.repeat(1100) }))).toBe(false);
    });

    it('checks the name of the PDX file: a control character, one too long, or one that is not ended', () => {
        expect(looksLikeMdx(mdxSong({ pdx: 'AB\x07C' }))).toBe(false);
        expect(looksLikeMdx(mdxSong({ pdx: 'A'.repeat(256) }))).toBe(false);
        const song = mdxSong({ pdx: 'NAME' });
        expect(looksLikeMdx(song.slice(0, song.indexOf(0x1a) + 4))).toBe(false);
    });

    it('checks every offset the loader reads: past the end of a whole file, inside the table of offsets, and for each of the nine or sixteen tracks', () => {
        const total = mdxSong().length;
        const room = (shape = {}) => mdxSong(shape).length - (mdxSong(shape).indexOf(0x1a) + 2);
        expect(looksLikeMdx(mdxSong({ offsets: { voices: room() + 1 } }))).toBe(false);
        expect(looksLikeMdx(mdxSong({ offsets: { voices: room() } }))).toBe(true);
        expect(looksLikeMdx(mdxSong({ offsets: { voices: 4 } }))).toBe(false);
        expect(total).toBeGreaterThan(40);
        for (let track = 0; track < 9; track++) {
            expect(looksLikeMdx(mdxSong({ offsets: { [track]: 0xffff } })), `track ${track} past the end`).toBe(false);
            expect(looksLikeMdx(mdxSong({ offsets: { [track]: 3 } })), `track ${track} in the table`).toBe(false);
        }
        for (let track = 0; track < 16; track++) expect(looksLikeMdx(mdxSong({ pcm8: true, offsets: { [track]: 0xffff } })), `PCM8 track ${track}`).toBe(false);
        // in the 16-track layout the offsets of the ninth to sixteenth are read; in the 9-track layout they are not offsets at all
        expect(looksLikeMdx(mdxSong({ pcm8: true, offsets: { 12: room({ pcm8: true }) } }))).toBe(true);
    });

    it('does not mind the offsets of a file that is longer than the head it is given (the preview reads 64 KiB)', () => {
        const head = new Uint8Array(65536);
        const song = mdxSong({ offsets: { voices: 0xfff0, 8: 0xff00 } });
        head.set(song);
        expect(looksLikeMdx(head)).toBe(true);
        expect(looksLikeMdx(song)).toBe(false);
    });

    it('refuses a file larger than the engine takes, and one too short to hold a header', () => {
        expect(MDX_SONG_MAX).toBe(1024 * 1024);
        expect(looksLikeMdx(new Uint8Array(MDX_SONG_MAX + 1))).toBe(false);
        expect(looksLikeMdx(new Uint8Array(15))).toBe(false);
    });
});
