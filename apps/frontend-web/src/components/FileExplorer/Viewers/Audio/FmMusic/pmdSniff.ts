/* Whether the first bytes of a `.m` file are a PMD song.

   `.m` is the extension of PMD's songs and of MATLAB, Objective-C and Mercury source. A text never starts with a byte
   of 0 or 1, which is what a PMD song starts with (the chip: 0 the YM2608, 1 the X68000's YM2151), so for the text of
   any of the three the first byte already says no. The rest of the check is for what is not text and starts that way
   (UTF-16 without a byte order mark, other binaries): the header must be laid out as PMD's songs are.

   The layout is 98fmplayer's `pmd_data_init` (fmdriver/pmd_*.c): after the chip byte, the addresses of the eleven parts
   (FM1-6, SSG1-3, ADPCM, rhythm; 16 bits, little endian, from the byte after the chip byte), the rhythm table's address, and,
   when the first part is not at 0x18, the tone table's address; then the parts, each ending with 0x80. What the driver itself
   checks (a chip byte of at most 1, a header of 0x18 bytes at least, every part inside the file) is checked; and what the
   layout of a song adds: no part inside the header, the tone table inside the file and not in the header, a part that ends
   (a 0x80) at or after the last part's start, and the first part at the start of the data after the header or one byte
   later (the two real songs, compiled by pmdc, have it right there; a song of our own keeps one shared end first, and
   the first part after it). The last is what tells a song from UTF-16 text without a byte order mark, big endian, and from the
   binaries that start with a 0 or a 1 and have small numbers after it: their first "address" is a character or a number
   that is nowhere near the start of the data (fm-music-viewer-f2d-2026-11-14.md measures it against real files).

   Only the file's first bytes are looked at (the preview reads 64 KiB), and nothing longer than the engine takes
   (65535 bytes) is looked into at all. */

/** The largest song the engine loads (wrapper.c FM98_SONG_MAX: the parts' addresses are 16 bits). */
export const PMD_SONG_MAX = 0xffff;

const PART_COUNT = 11;
/** Where the tone table's address is, in the data after the chip byte; a header with it is 0x1a bytes, one without 0x18. */
const TONE_ADDRESS_AT = 0x18;
const HEADER_WITH_TONES = 0x1a;
const HEADER_WITHOUT_TONES = 0x18;
const END_OF_PART = 0x80;

export function looksLikePmd(head: Uint8Array): boolean {
    if (head.length <= HEADER_WITHOUT_TONES + 1 || head.length > PMD_SONG_MAX) return false;
    if (head[0] > 1) return false;
    const data = head.subarray(1);
    const at = (offset: number) => data[offset] | (data[offset + 1] << 8);
    // the driver: a header of 0x18 bytes; a song whose first part is not at 0x18 has the tone table's address after it
    const tones = data[0] !== HEADER_WITHOUT_TONES;
    const headerEnd = tones ? HEADER_WITH_TONES : HEADER_WITHOUT_TONES;
    if (data.length <= headerEnd) return false;
    // the first part starts where the data does: right after the header, or after the one shared end that a song may keep first
    if (at(0) > headerEnd + 1) return false;
    let last = 0;
    for (let part = 0; part < PART_COUNT; part++) {
        const start = at(part * 2);
        // inside the file, and not inside the header
        if (start < headerEnd || start >= data.length) return false;
        if (start > last) last = start;
    }
    if (tones) {
        const table = at(TONE_ADDRESS_AT);
        if (table < headerEnd || table > data.length) return false;
    }
    // every part ends with 0x80: the last part to start has its end at or after its start
    return data.indexOf(END_OF_PART, last) >= 0;
}
