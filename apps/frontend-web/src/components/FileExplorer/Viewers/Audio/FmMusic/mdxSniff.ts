/* Whether the first bytes of a `.mdx` file are an MDX song (the song of MXDRV, the X68000's FM music driver).

   `.mdx` is also the extension of MDX (Markdown with JSX components). A text never holds a 0x00 or a 0x1a byte, and an MDX song
   has a 0x1a byte right after its title: the title, CR LF, 0x1a, then the name of the PDX file ended by 0, then the offsets
   (apps/fm-audio/mdx: what mdxmini's loader reads, src/mdxfile.c). The rest of the check is what the loader needs of the header,
   and what a song adds: the offset of the voices and of each track (9 tracks, or 16 when the first track begins with the PCM8
   mode's 0xe8) are 16 bits from the end of the name (big endian), lie in the file and not in the offsets' own table.

   Only the file's first bytes are looked at (the preview reads 64 KiB): when they are a whole file, the offsets must lie in it; when
   they are not (the file may be longer), they need not. */

/** The largest song the engine loads (wrapper.c FM98_SONG_MAX). */
export const MDX_SONG_MAX = 1024 * 1024;

/** The title is looked for this far; one longer is not a title (the library keeps 1023 bytes of it). */
const TITLE_SEARCH = 1024 + 3;
/** The name of the PDX file is at most this long (the library's MDX_PDX_NAME_MAX). */
const NAME_MAX = 255;
/** What the preview reads: a head this long may be the start of a longer file. */
const HEAD_MAX = 64 * 1024;
const SET_PCM8_MODE = 0xe8;

export function looksLikeMdx(head: Uint8Array): boolean {
    if (head.length < 16 || head.length > MDX_SONG_MAX) return false;
    // the title ends at the first CR LF 0x1a; there is no NUL and no 0x1a before it
    let end = -1;
    const limit = Math.min(head.length - 3, TITLE_SEARCH);
    for (let i = 0; i < limit; i++) {
        const byte = head[i];
        if (byte === 0x00) return false;
        if (byte === 0x0d && head[i + 1] === 0x0a && head[i + 2] === 0x1a) {
            end = i;
            break;
        }
        if (byte === 0x1a) return false;
    }
    if (end < 0) return false;
    // the name of the PDX file: printable bytes up to a 0, at most NAME_MAX of them (none: the song names no file)
    let at = end + 3;
    const nameStart = at;
    while (at < head.length && head[at] !== 0x00) {
        if (head[at] < 0x20 || at - nameStart >= NAME_MAX) return false;
        at++;
    }
    if (at >= head.length) return false;
    const base = at + 1;
    if (base + 4 > head.length) return false;
    const u16 = (offset: number): number => (head[base + offset] << 8) | head[base + offset + 1];
    const maybeLonger = head.length >= HEAD_MAX;
    const room = head.length - base;
    const first = u16(2);
    const tracks = first < room && head[base + first] === SET_PCM8_MODE ? 16 : 9;
    const tableEnd = 2 + 2 * tracks;
    if (base + tableEnd > head.length) return false;
    // each offset: not in the table of offsets, and in the file (where the head is all of it)
    const ok = (offset: number): boolean => offset >= tableEnd && (maybeLonger || offset <= room);
    if (!ok(u16(0))) return false;
    for (let t = 0; t < tracks; t++) {
        if (!ok(u16(2 + 2 * t))) return false;
    }
    return true;
}
