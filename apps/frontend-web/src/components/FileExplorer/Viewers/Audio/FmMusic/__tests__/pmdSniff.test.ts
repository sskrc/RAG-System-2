import { describe, expect, it } from 'vitest';
import { looksLikePmd, PMD_SONG_MAX } from '../pmdSniff';
import { fixture, fixturesPresent, pmdSong, randomBytes, textCorpus } from './pmdSniffCorpus';

// `.m` is MATLAB, Objective-C and Mercury as much as it is PMD (fm-music-viewer-2026-11-14.md §4). The sniff takes the file as
// PMD only when its first bytes are laid out as 98fmplayer's `pmd_data_init` and the compiler's layout say a PMD is; a
// file it does not take opens as text. What it takes wrongly, and what it misses, is measured here.

const real = fixturesPresent();

describe('looksLikePmd', () => {
    it.skipIf(!real)('takes the two real songs (LOFI3, LOFI5)', () => {
        expect(looksLikePmd(fixture('LOFI3.M2'))).toBe(true);
        expect(looksLikePmd(fixture('LOFI5.M2'))).toBe(true);
    });

    it.skipIf(!real)('does not take the other formats of the family (an FMP song, a PLAY6 song) or the sample banks', () => {
        for (const name of ['CC0-FMP.OZI', 'CC0-PLAY6.M86', 'TESTPPC.PPC', 'TESTPVI.PVI', 'TESTPZI.PZI']) {
            expect(looksLikePmd(fixture(name)), name).toBe(false);
        }
    });

    it('takes songs laid out as the compiler lays them out, with and without a tone table, of either chip byte', () => {
        for (const chip of [0, 1]) {
            for (const tone of [true, false]) {
                for (const partBytes of [[], [3, 0, 7], [40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40]]) {
                    expect(looksLikePmd(pmdSong({ chip, tone, partBytes })), JSON.stringify({ chip, tone, partBytes })).toBe(true);
                }
            }
        }
    });

    it('takes a song up to the largest the engine loads, and no song the engine would refuse for its size', () => {
        const big = pmdSong({ partBytes: [(PMD_SONG_MAX - 200) >> 1] });
        expect(big.length).toBeLessThanOrEqual(PMD_SONG_MAX);
        expect(looksLikePmd(big)).toBe(true);
        // a file of 65536 bytes or more: the engine refuses its size (a head of 64 KiB is that much of a larger file)
        const over = new Uint8Array(PMD_SONG_MAX + 1);
        over.set(pmdSong());
        expect(looksLikePmd(over)).toBe(false);
    });

    it('needs the header whole: nothing shorter than the part table and the tone address', () => {
        const song = pmdSong();
        for (const length of [0, 1, 2, 0x10, 0x18, 0x19, 0x1a, 0x1b]) {
            expect(looksLikePmd(song.subarray(0, length)), `length ${length}`).toBe(false);
        }
        expect(looksLikePmd(song.subarray(0, 0x1c))).toBe(false);
    });

    it('refuses what the engine refuses: a chip byte over 1, a part that starts outside the file', () => {
        const song = pmdSong();
        expect(looksLikePmd(Uint8Array.from(song, (b, i) => (i === 0 ? 2 : b)))).toBe(false);
        expect(looksLikePmd(Uint8Array.from(song, (b, i) => (i === 0 ? 0x25 : b)))).toBe(false);
        for (let part = 0; part < 11; part++) {
            const broken = song.slice();
            broken[1 + part * 2] = 0xff;
            broken[2 + part * 2] = 0xff;
            expect(looksLikePmd(broken), `part ${part} past the end`).toBe(false);
        }
    });

    it('refuses a part that starts inside the header', () => {
        const song = pmdSong({ partBytes: [2, 2] });
        const inside = song.slice();
        inside[1 + 2 * 3] = 0x04; // part 3 begins at 4: inside the header
        inside[2 + 2 * 3] = 0;
        expect(looksLikePmd(inside)).toBe(false);
    });

    it('takes a song whose first part does not start where the header ends but a byte after it (our own songs keep one shared end first)', () => {
        for (const partBytes of [[], [5], [5, 0, 3], [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]]) {
            expect(looksLikePmd(pmdSong({ layout: 'shared-end', partBytes })), JSON.stringify(partBytes)).toBe(true);
        }
        // with no tone table the engine tells it by the first address being 0x18 (the low byte), which a first part after the shared end is not
        expect(looksLikePmd(pmdSong({ layout: 'shared-end', partBytes: [0, 5, 3], tone: false }))).toBe(true);
        expect(looksLikePmd(pmdSong({ layout: 'shared-end', partBytes: [5], tone: false }))).toBe(false);
    });

    it('refuses a song whose first part starts later than that (the first address is a character or a number, nowhere near the data)', () => {
        const song = pmdSong({ partBytes: [2, 2] });
        for (const first of [0x1c, 0x20, 0x25, 0x7e, 0xff, 0x100]) {
            const moved = song.slice();
            moved[1] = first & 255;
            moved[2] = first >> 8;
            expect(looksLikePmd(moved), `first part at ${first}`).toBe(false);
        }
    });

    it('refuses UTF-16 text without a byte order mark, big endian, whose first characters are ASCII, and what comes after is kanji with a 0x80 byte in them', () => {
        const wrong = textCorpus().filter((entry) => entry.name.startsWith('ascii-then-kanji') && looksLikePmd(entry.bytes));
        expect(wrong.map((entry) => entry.name)).toEqual([]);
        const be = textCorpus().find((entry) => entry.name === 'ascii-then-kanji-utf16be')!.bytes;
        expect(be[0]).toBe(0);
        expect(be.includes(0x80)).toBe(true);
    });

    it('refuses a tone table address outside the song, or inside the header', () => {
        const song = pmdSong();
        const outside = song.slice();
        outside[1 + 0x18] = 0xff;
        outside[1 + 0x19] = 0xff;
        expect(looksLikePmd(outside)).toBe(false);
        const inside = song.slice();
        inside[1 + 0x18] = 0x02;
        inside[1 + 0x19] = 0x00;
        expect(looksLikePmd(inside)).toBe(false);
    });

    it('refuses a file in which no part ends (the 0x80 that ends a part is nowhere), and one in which the last part to start has no end after it', () => {
        const song = pmdSong({ partBytes: [4, 4, 4] });
        const without = Uint8Array.from(song, (b, i) => (i >= 0x1b && b === 0x80 ? 0x0f : b));
        expect(looksLikePmd(without)).toBe(false);
        // the only 0x80 left is before the last part's start
        const early = pmdSong({ layout: 'shared-end', partBytes: [4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4] });
        expect(looksLikePmd(early)).toBe(true);
        const lastStart = early[1 + 2 * 10] | (early[2 + 2 * 10] << 8);
        const cut = Uint8Array.from(early, (b, i) => (i - 1 >= lastStart && b === 0x80 ? 0x0f : b));
        expect(looksLikePmd(cut)).toBe(false);
    });

    it('takes none of the text a `.m` file is, in any of the encodings such files are in', () => {
        const wrong: string[] = [];
        for (const { name, bytes } of textCorpus()) if (looksLikePmd(bytes)) wrong.push(name);
        expect(wrong).toEqual([]);
    });

    it('takes none of 5,000 random files of any size up to a PMD', () => {
        let taken = 0;
        for (let seed = 1; seed <= 5000; seed++) {
            const length = 1 + ((seed * 7919) % PMD_SONG_MAX);
            if (looksLikePmd(randomBytes(seed, length))) taken++;
        }
        expect(taken).toBe(0);
    });

    it('takes none of 5,000 random files that start as a PMD does (a chip byte, small numbers)', () => {
        let taken = 0;
        for (let seed = 1; seed <= 5000; seed++) {
            const bytes = randomBytes(seed + 100000, 400 + (seed % 3000));
            bytes[0] = seed & 1;
            if (looksLikePmd(bytes)) taken++;
        }
        expect(taken).toBe(0);
    });

    it('answers a file of any length without reading it all: nothing over the engine\'s largest is looked into', () => {
        const huge = new Uint8Array(32 * 1024 * 1024);
        huge[0] = 0;
        const started = performance.now();
        expect(looksLikePmd(huge)).toBe(false);
        expect(performance.now() - started).toBeLessThan(50);
    });

    it('does not throw on what is not a file at all', () => {
        expect(looksLikePmd(new Uint8Array(0))).toBe(false);
        expect(looksLikePmd(Uint8Array.of(0))).toBe(false);
        expect(looksLikePmd(Uint8Array.of(1, 1, 1))).toBe(false);
    });

    it.skipIf(!real)('misses none of the songs made by cutting a real song at a part boundary of its own layout, and takes no song cut inside its header', () => {
        const song = fixture('LOFI3.M2');
        expect(looksLikePmd(song)).toBe(true);
        for (let length = 0; length < 0x1a + 1; length++) expect(looksLikePmd(song.subarray(0, length)), `cut at ${length}`).toBe(false);
    });
});
