// Multi-Picture Object (.mpo): several JPEGs in one file, found through the MP Index
// (the 'MPF' APP2 segment of the first image); a plain scan for the next JPEG is the fallback.

const isJpegAt = (b: Uint8Array, o: number) => o >= 0 && o + 3 <= b.length && b[o] === 0xff && b[o + 1] === 0xd8 && b[o + 2] === 0xff;
const MAX_IMAGES = 16;

const viaMpIndex = (b: Uint8Array): Uint8Array[] | null => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = 2;
    while (p + 4 <= b.length && b[p] === 0xff) {
        const marker = b[p + 1];
        if (marker === 0xda || marker === 0xd9) break;
        const len = dv.getUint16(p + 2, false);
        if (marker === 0xe2 && b[p + 4] === 0x4d && b[p + 5] === 0x50 && b[p + 6] === 0x46 && b[p + 7] === 0) {
            const base = p + 8;
            const le = b[base] === 0x49;
            const u16 = (o: number) => dv.getUint16(o, le);
            const u32 = (o: number) => dv.getUint32(o, le);
            if (base + 8 > b.length) return null;
            const ifd = base + u32(base + 4);
            if (ifd + 2 > b.length) return null;
            const n = u16(ifd);
            for (let i = 0; i < n && ifd + 2 + i * 12 + 12 <= b.length; i++) {
                const e = ifd + 2 + i * 12;
                if (u16(e) !== 0xb002) continue;
                const count = u32(e + 4);
                const at = base + u32(e + 8);
                const images: Uint8Array[] = [];
                for (let k = 0; k < Math.min(count / 16, MAX_IMAGES); k++) {
                    const r = at + k * 16;
                    if (r + 16 > b.length) break;
                    const size = u32(r + 4), off = u32(r + 8);
                    const start = k === 0 ? 0 : base + off;
                    if (isJpegAt(b, start) && start + size <= b.length && size > 4) images.push(b.subarray(start, start + size));
                }
                return images.length ? images : null;
            }
            return null;
        }
        p += 2 + len;
    }
    return null;
};

const viaScan = (b: Uint8Array): Uint8Array[] => {
    const starts = [0];
    for (let i = 2; i + 3 < b.length && starts.length < MAX_IMAGES; i++) {
        if (b[i - 2] === 0xff && b[i - 1] === 0xd9 && isJpegAt(b, i)) starts.push(i);
    }
    return starts.map((s, i) => b.subarray(s, starts[i + 1] ?? b.length));
};

/** The JPEGs of an MPO, the base (left) view first. */
export const extractMpo = (b: Uint8Array): Uint8Array[] => {
    if (!isJpegAt(b, 0)) throw new Error('not a JPEG');
    const indexed = viaMpIndex(b);
    return indexed && indexed.length > 1 ? indexed : viaScan(b);
};
