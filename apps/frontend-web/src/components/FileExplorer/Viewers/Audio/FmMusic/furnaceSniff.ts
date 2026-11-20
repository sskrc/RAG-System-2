/* Whether the first bytes of a file are a Furnace module (`.fur`) or a DefleMask one (`.dmf`).

   Both are zlib streams (the engine reads them raw as well), so the file's own mark is read after the first block is unpacked: Furnace's is `-Furnace module-`
   (or `Furnace-B module`, an older variant the engine reads) and DefleMask's `.DelekDefleMask.`. `.dmf` is also the extension of X-Tracker's modules, which the
   tracker player plays, so neither extension is taken by its name. The server's sniff is this (core/src/song_text.rs: `furnace_kind`), and the two must agree;
   furnaceSniff.test.ts and the Rust test hold the same examples (fm-music-viewer-f10-2026-11-20.md). */

import { Unzlib } from 'fflate';

export type FurnaceKind = 'fur' | 'dmf';

/** How many first bytes are looked at (the server's FURNACE_HEAD_BYTES): a zlib stream's first block is far shorter. */
const FURNACE_HEAD_BYTES = 4096;
/** The largest module the viewer reads, as the file is (the engine's SONG_MAX): a module is a few hundred KiB at most, and the stream is compressed. */
export const FURNACE_FILE_MAX = 8 * 1024 * 1024;

const MARKS: readonly (readonly [string, FurnaceKind])[] = [['-Furnace module-', 'fur'], ['Furnace-B module', 'fur'], ['.DelekDefleMask.', 'dmf']];

function markOf(bytes: Uint8Array): FurnaceKind | null {
    if (bytes.length < 16) return null;
    for (const [mark, kind] of MARKS) {
        let same = true;
        for (let i = 0; same && i < 16; i++) same = bytes[i] === mark.charCodeAt(i);
        if (same) return kind;
    }
    return null;
}

export function furnaceKind(head: Uint8Array): FurnaceKind | null {
    const part = head.length > FURNACE_HEAD_BYTES ? head.subarray(0, FURNACE_HEAD_BYTES) : head;
    const raw = markOf(part);
    if (raw) return raw;
    // a zlib header: the low nibble of the first byte is 8 (deflate) and the 16 bits are a multiple of 31
    if (part.length < 2 || (part[0] & 0x0f) !== 8 || ((part[0] << 8) | part[1]) % 31 !== 0) return null;
    const unpacked = new Uint8Array(16);
    let filled = 0;
    try {
        const stream = new Unzlib((chunk) => {
            const take = Math.min(16 - filled, chunk.length);
            unpacked.set(chunk.subarray(0, take), filled);
            filled += take;
        });
        stream.push(part, false);
    } catch {
        // a damaged or cut stream: what was unpacked before it is what there is
    }
    return filled === 16 ? markOf(unpacked) : null;
}
