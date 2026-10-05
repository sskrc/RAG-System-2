/*
 * `.ts` is both TypeScript source and an MPEG transport stream, and the
 * extension cannot tell them apart; the preview opened every TypeScript file
 * in the video player (PA-319). A transport stream is a run of fixed-size
 * packets that each start with the sync byte 0x47: 188 bytes (broadcast),
 * 192 (Blu-ray / AVCHD, a 4-byte timestamp first) or 204 (with Reed-Solomon
 * parity). Text never has 0x47 ('G') at that spacing three times over.
 */

/** Bytes to read to decide: three packets of the longest kind. */
export const MPEG_TS_SNIFF_BYTES = 204 * 3;

const LAYOUTS: Array<{ size: number; lead: number }> = [
    { size: 188, lead: 0 },
    { size: 192, lead: 4 },
    { size: 204, lead: 0 },
];

export function isMpegTsHead(bytes: Uint8Array): boolean {
    return LAYOUTS.some(({ size, lead }) => {
        let packets = 0;
        for (let off = lead; off < bytes.length; off += size) {
            if (bytes[off] !== 0x47) return false;
            packets += 1;
        }
        // One sync byte could be chance; ask for the whole packet run the
        // head can hold, and at least two.
        return packets >= 2;
    });
}
