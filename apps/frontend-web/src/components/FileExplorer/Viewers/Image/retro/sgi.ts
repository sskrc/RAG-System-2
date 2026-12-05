import { at, checkSize, fail, newRgba, u16be, u32be, type Decoded } from './types';

export const SGI_MAGIC = 0x01da;

/** SGI image (.sgi .rgb .rgba .bw): 512-byte header, verbatim or RLE rows per channel, 1 or 2 bytes a sample, bottom row first. */
export const decodeSgi = (b: Uint8Array): Decoded => {
    if (b.length < 512 || u16be(b, 0) !== SGI_MAGIC) return fail('not an SGI file');
    const rle = b[2] === 1;
    const bpc = b[3];
    const dimension = u16be(b, 4);
    const width = u16be(b, 6);
    const height = dimension === 1 ? 1 : u16be(b, 8);
    const zsize = dimension < 3 ? 1 : u16be(b, 10);
    if ((bpc !== 1 && bpc !== 2) || zsize < 1 || zsize > 4) return fail('unsupported SGI layout');
    checkSize(width, height);
    // planes[c] is the c-th channel, `height` rows of `width` samples, scaled to 8 bits, bottom row first.
    const planes: Uint8Array[] = [];
    const rows = height * zsize;
    if (rle && 512 + rows * 8 > b.length) return fail('SGI tables are cut');
    for (let c = 0; c < zsize; c++) {
        const plane = new Uint8Array(width * height);
        for (let y = 0; y < height; y++) {
            const rowOut = y * width;
            if (!rle) {
                const base = 512 + (c * height + y) * width * bpc;
                for (let x = 0; x < width; x++) plane[rowOut + x] = bpc === 1 ? at(b, base + x) : at(b, base + x * 2);
            } else {
                const start = u32be(b, 512 + (y + c * height) * 4);
                let p = start;
                let x = 0;
                while (x < width && p < b.length) {
                    const code = bpc === 1 ? b[p] : u16be(b, p);
                    p += bpc;
                    const count = code & 0x7f;
                    if (count === 0) break;
                    if (code & 0x80) {
                        for (let i = 0; i < count && x < width; i++, x++) {
                            plane[rowOut + x] = at(b, p); // 16-bit: the high byte
                            p += bpc;
                        }
                    } else {
                        const v = at(b, p);
                        p += bpc;
                        for (let i = 0; i < count && x < width; i++, x++) plane[rowOut + x] = v;
                    }
                }
            }
        }
        planes.push(plane);
    }
    const rgba = newRgba(width, height);
    for (let y = 0; y < height; y++) {
        const src = (height - 1 - y) * width;
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            if (zsize <= 2) {
                const v = planes[0][src + x];
                rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
                rgba[o + 3] = zsize === 2 ? planes[1][src + x] : 255;
            } else {
                rgba[o] = planes[0][src + x];
                rgba[o + 1] = planes[1][src + x];
                rgba[o + 2] = planes[2][src + x];
                rgba[o + 3] = zsize === 4 ? planes[3][src + x] : 255;
            }
        }
    }
    const layout = ['Grey', 'Grey+alpha', 'RGB', 'RGBA'][zsize === 1 ? 0 : zsize === 2 ? 1 : zsize - 1];
    return { width, height, rgba, format: rle ? 'SGI RLE' : 'SGI', bits: `${layout} ${bpc * 8}-bit` };
};
