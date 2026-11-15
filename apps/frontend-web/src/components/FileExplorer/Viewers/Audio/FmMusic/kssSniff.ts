/* Whether the first bytes of a `.bgm` file are a MuSICA song.

   `.bgm` is the extension of MuSICA's songs (MSX, a BSAVE file: the byte 0xfe, the addresses, and the music's lists) and a name many games
   gave to their background music, of every format there is. A song of MuSICA is told by what libkss's `KSS_isBGMdata` looks at (Kaens's
   detection, which libkss took): the BSAVE header, the entry's loop byte, 17 pointers to the channels' lists of blocks that must lie inside
   the file, the end marks of the blocks, and the "BTO" mark at 0x50 that the newer MuSICA writes. It gives each sign a weight and takes the file
   when the sum is above 0. This is the same, in the same order and with the same numbers, on the first 64 KiB (all of a song the format
   allows: a BSAVE file is 64 KiB at most): the page's answer and the engine's are one. */

/** The largest song the engine loads through the sniff: a BSAVE file's data is 64 KiB at most, and the 7-byte header. */
export const BGM_SONG_MAX = 7 + 65535;

export function looksLikeMusica(head: Uint8Array): boolean {
    const size = head.length;
    // BIN header + loop byte + 17 pointers to the channels' flows
    if (size < 7 + 1 + 17 * 2 || head[0] !== 0xfe) return false;
    if (size > BGM_SONG_MAX) return false;
    const u16 = (at: number): number => (at + 1 < size ? head[at] | (head[at + 1] << 8) : at < size ? head[at] : 0);
    const within = (x: number, low: number, high: number): boolean => low <= x && x <= high;
    const base = u16(1);
    // uint16_t in libkss: the expected size wraps at 16 bits too (an end below the base is a size of the file modulo 64 KiB)
    const sz = (8 + u16(3) - base) & 0xffff;
    const maxOffset = sz > size ? size : sz;
    if (base !== 0 && !within(base, 0x4000, 0xff80)) return false;
    let p = 7 + u16(5) - base;
    let y = 20;
    if (!within(p, 0, size)) return false;
    // uint16_t in libkss: the sum wraps at 16 bits
    let minOffset = (p + 1 + 17 * 2) & 0xffff;
    if (sz <= minOffset || size <= minOffset) return false;
    if (sz > size) y -= 15;
    else y += 5;
    if (!within(sz, 80, 16384)) y -= 10;
    if (head[p] > 1) y -= 20;
    else y += 5;
    if (size >= 0x60 && head[0x50] === 0x42 && head[0x51] === 0x54 && head[0x52] === 0x4f) y += 30;
    if (y <= 0) return false;
    const chp: number[] = [];
    p += 1;
    for (let i = 0; i < 17 && y > 0 && p < maxOffset; i++, p += 2) {
        let t = u16(p);
        if (t === 0) continue;
        t += 7 - base;
        if (within(t, minOffset, sz - 1)) y += 3;
        else {
            y -= 15;
            continue;
        }
        chp.push(t);
        if (p + chp.length * 4 > minOffset) minOffset = (p + chp.length * 4) & 0xffff;
    }
    if (chp.length === 0 || y <= 0) return false;
    let totalBlocks = 0;
    let ffSeen = false;
    for (let i = 0; i < chp.length && y > 0; i++) {
        p = chp[i];
        let t = u16(p);
        let blocks = 0;
        for (; y > 0 && p < maxOffset; blocks++) {
            if (t === 0) {
                p += 2;
                break;
            }
            t += 7 - base;
            if (within(t, minOffset, maxOffset - 1)) {
                y += 10;
                if (!(head[p + 2] ?? 0)) y -= 10;
                if (head[t - 1] === 0xff) {
                    y += 15;
                    ffSeen = true;
                }
            } else y -= 15;
            p += 3;
            t = u16(p);
        }
        totalBlocks += blocks;
        if (blocks === 0) y -= 15;
    }
    if (totalBlocks > 1 && !ffSeen) y -= 50;
    return p <= maxOffset && y > 0;
}
