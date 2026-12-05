import { at, checkSize, fail, newRgba, put, u32be, type Decoded } from './types';

const RAS_MAGIC = 0x59a66a95;

/** Sun raster (.ras .sun): 32-byte header, optional colour map, rows padded to 16 bits, optionally byte-run encoded. */
export const decodeRas = (b: Uint8Array): Decoded => {
    if (b.length < 32 || u32be(b, 0) !== RAS_MAGIC) return fail('not a Sun raster file');
    const width = u32be(b, 4);
    const height = u32be(b, 8);
    const depth = u32be(b, 12);
    const length = u32be(b, 16);
    const type = u32be(b, 20);
    const mapType = u32be(b, 24);
    const mapLength = u32be(b, 28);
    checkSize(width, height);
    if (![1, 8, 24, 32].includes(depth) || type > 3 || mapType > 2 || mapLength > b.length) return fail('unsupported Sun raster layout');
    const mapStart = 32;
    const dataStart = mapStart + mapLength;
    const rowBytes = ((width * depth + 15) >> 4) * 2;
    const need = rowBytes * height;
    let raw: Uint8Array;
    if (type === 2) {
        // byte-encoded: 0x80 n v is n+1 copies of v, 0x80 0 is a literal 0x80
        raw = new Uint8Array(need);
        let o = 0;
        let p = dataStart;
        while (o < need && p < b.length) {
            const v = b[p++];
            if (v !== 0x80) {
                raw[o++] = v;
                continue;
            }
            const n = at(b, p++);
            if (n === 0) {
                raw[o++] = 0x80;
            } else {
                const val = at(b, p++);
                for (let i = 0; i <= n && o < need; i++) raw[o++] = val;
            }
        }
    } else {
        raw = b.subarray(dataStart, dataStart + Math.max(need, length));
    }
    let colors: Uint8Array | null = null;
    if (mapType === 1 && mapLength >= 3) {
        const n = mapLength / 3;
        colors = new Uint8Array(n * 3);
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) colors[i * 3 + c] = b[mapStart + c * n + i];
    }
    const rgba = newRgba(width, height);
    const bgr = type !== 3;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const row = y * rowBytes;
            const i = y * width + x;
            if (depth === 1) {
                const bit = (at(raw, row + (x >> 3)) >> (7 - (x & 7))) & 1;
                // 1-bit rasters are 1 = black unless a colour map says otherwise
                if (colors && colors.length >= 6) put(rgba, i, colors[bit * 3], colors[bit * 3 + 1], colors[bit * 3 + 2]);
                else put(rgba, i, bit ? 0 : 255, bit ? 0 : 255, bit ? 0 : 255);
            } else if (depth === 8) {
                const v = at(raw, row + x);
                if (colors) put(rgba, i, colors[v * 3] ?? 0, colors[v * 3 + 1] ?? 0, colors[v * 3 + 2] ?? 0);
                else put(rgba, i, v, v, v);
            } else {
                const o = row + x * (depth / 8) + (depth === 32 ? 1 : 0);
                const c0 = at(raw, o);
                const c1 = at(raw, o + 1);
                const c2 = at(raw, o + 2);
                if (bgr) put(rgba, i, c2, c1, c0);
                else put(rgba, i, c0, c1, c2);
            }
        }
    }
    return {
        width, height, rgba, format: type === 2 ? 'Sun raster RLE' : 'Sun raster',
        ...(depth <= 8 ? { colors: colors ? colors.length / 3 : 1 << depth } : { bits: `RGB ${depth}-bit` }),
    };
};
