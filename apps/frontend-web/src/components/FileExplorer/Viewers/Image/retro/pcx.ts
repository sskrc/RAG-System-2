import { at, checkSize, fail, newRgba, put, u16le, type Decoded } from './types';

/** ZSoft PCX: 128-byte header, RLE scanlines of planes, a 256-colour palette after the data (or 16 colours in the header). */
export const decodePcx = (b: Uint8Array): Decoded => {
    if (b.length < 128 || b[0] !== 0x0a) return fail('not a PCX file');
    const bpp = b[3];
    const width = u16le(b, 8) - u16le(b, 4) + 1;
    const height = u16le(b, 10) - u16le(b, 6) + 1;
    const planes = b[65];
    const bytesPerLine = u16le(b, 66);
    checkSize(width, height);
    if (![1, 2, 4, 8].includes(bpp) || planes < 1 || planes > 4 || bytesPerLine < Math.ceil((width * bpp) / 8)) {
        return fail('unsupported PCX layout');
    }
    const lineLen = bytesPerLine * planes;
    const scan = new Uint8Array(lineLen);
    const rgba = newRgba(width, height);
    // The VGA palette trails an 8-bit single-plane file: 0x0C, then 768 bytes.
    let vga: number | null = null;
    if (bpp === 8 && planes === 1 && b.length >= 769 && b[b.length - 769] === 0x0c) vga = b.length - 768;
    const palette = (i: number): [number, number, number] => {
        if (vga !== null) return [b[vga + i * 3], b[vga + i * 3 + 1], b[vga + i * 3 + 2]];
        if (bpp === 8) return [i, i, i];
        if (bpp === 1 && planes === 1) return i ? [255, 255, 255] : [0, 0, 0];
        return [b[16 + i * 3], b[16 + i * 3 + 1], b[16 + i * 3 + 2]];
    };
    let pos = 128;
    for (let y = 0; y < height; y++) {
        let o = 0;
        while (o < lineLen && pos < b.length) {
            let v = b[pos++];
            let run = 1;
            if ((v & 0xc0) === 0xc0) {
                run = v & 0x3f;
                v = at(b, pos++);
            }
            for (let i = 0; i < run && o < lineLen; i++) scan[o++] = v;
        }
        for (let x = 0; x < width; x++) {
            if (bpp === 8 && planes >= 3) {
                put(rgba, y * width + x, scan[x], scan[bytesPerLine + x], scan[bytesPerLine * 2 + x], planes === 4 ? scan[bytesPerLine * 3 + x] : 255);
            } else if (bpp === 8) {
                const [r, g, bl] = palette(scan[x]);
                put(rgba, y * width + x, r, g, bl);
            } else {
                // bit planes: plane p contributes bit p of the index
                let index = 0;
                for (let p = 0; p < planes; p++) {
                    const bit = x * bpp;
                    const byte = scan[p * bytesPerLine + (bit >> 3)];
                    const v = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
                    index |= v << (p * bpp);
                }
                const [r, g, bl] = palette(index);
                put(rgba, y * width + x, r, g, bl);
            }
        }
    }
    const depth = bpp * planes;
    return {
        width, height, rgba, format: 'PCX',
        ...(depth <= 8 ? { colors: 1 << depth } : { bits: depth === 24 ? 'RGB 24-bit' : 'RGBA 32-bit' }),
    };
};
