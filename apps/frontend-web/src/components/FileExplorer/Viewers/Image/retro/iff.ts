import { ascii, checkSize, fail, newRgba, put, u16be, u32be, unpackBits, type Decoded } from './types';

/** IFF ILBM and PBM (Amiga, Deluxe Paint): BMHD, CMAP, CAMG, BODY; ByteRun1 compression; HAM, EHB and 24-bit deep. */
export const decodeIff = (b: Uint8Array): Decoded => {
    if (b.length < 12 || ascii(b, 0, 4) !== 'FORM') return fail('not an IFF file');
    const kind = ascii(b, 8, 4);
    if (kind !== 'ILBM' && kind !== 'PBM ') return fail('IFF is not a picture');
    let pos = 12;
    let bmhd: number | null = null;
    let cmap: Uint8Array | null = null;
    let camg = 0;
    let body: Uint8Array | null = null;
    while (pos + 8 <= b.length) {
        const id = ascii(b, pos, 4);
        const size = u32be(b, pos + 4);
        const data = b.subarray(pos + 8, Math.min(b.length, pos + 8 + size));
        if (id === 'BMHD') bmhd = pos + 8;
        else if (id === 'CMAP') cmap = data;
        else if (id === 'CAMG' && size >= 4) camg = u32be(b, pos + 8);
        else if (id === 'BODY') body = data;
        pos += 8 + size + (size & 1);
    }
    if (bmhd === null || !body) return fail('IFF has no header or body');
    const width = u16be(b, bmhd);
    const height = u16be(b, bmhd + 2);
    const planes = b[bmhd + 8];
    const masking = b[bmhd + 9];
    const compression = b[bmhd + 10];
    const transparent = u16be(b, bmhd + 12);
    checkSize(width, height);
    if (compression > 1 || planes < 1 || planes > 32) return fail('unsupported IFF layout');
    const rgba = newRgba(width, height);
    const ham = (camg & 0x800) !== 0 && planes >= 5 && planes <= 8 && kind === 'ILBM';
    const ehb = (camg & 0x80) !== 0 && planes === 6 && !ham;
    const deep = planes > 8;
    // the palette, as RGB triples (EHB: the second half is the first at half brightness)
    const colorCount = deep ? 0 : ham ? 1 << (planes - 2) : 1 << planes;
    const pal = new Uint8Array(256 * 3);
    if (cmap) pal.set(cmap.subarray(0, Math.min(cmap.length, colorCount * 3, 768)));
    else if (!deep) for (let i = 0; i < Math.min(256, colorCount); i++) pal[i * 3] = pal[i * 3 + 1] = pal[i * 3 + 2] = Math.round((i * 255) / Math.max(1, colorCount - 1));
    if (ehb) for (let i = 0; i < 32; i++) for (let c = 0; c < 3; c++) pal[(i + 32) * 3 + c] = pal[i * 3 + c] >> 1;

    const maskPlane = masking === 1 ? 1 : 0;
    const rowPlanes = (kind === 'PBM ' ? 0 : planes + maskPlane);
    const rowBytes = kind === 'PBM ' ? width + (width & 1) : ((width + 15) >> 4) * 2;
    const rowLen = kind === 'PBM ' ? rowBytes : rowBytes * rowPlanes;
    const row = new Uint8Array(rowLen);
    let p = 0;
    for (let y = 0; y < height; y++) {
        if (compression === 1) {
            p = unpackBits(body, p, row, 0, rowLen);
        } else {
            row.fill(0);
            row.set(body.subarray(p, p + rowLen));
            p += rowLen;
        }
        let hr = 0; let hg = 0; let hb = 0; // HAM's running colour
        for (let x = 0; x < width; x++) {
            let index = 0;
            let alpha = 255;
            if (kind === 'PBM ') {
                index = row[x];
            } else {
                for (let pl = 0; pl < planes; pl++) index |= ((row[pl * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) << pl;
                if (maskPlane) alpha = ((row[planes * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) ? 255 : 0;
            }
            const i = y * width + x;
            if (deep) {
                put(rgba, i, index & 255, (index >> 8) & 255, (index >> 16) & 255, planes === 32 ? (index >>> 24) : alpha);
            } else if (ham) {
                const shift = planes - 2;
                const val = index & ((1 << shift) - 1);
                const scaled = shift === 4 ? val * 17 : (val << 2) | (val >> 4);
                switch (index >> shift) {
                    case 0: hr = pal[val * 3]; hg = pal[val * 3 + 1]; hb = pal[val * 3 + 2]; break;
                    case 1: hb = scaled; break;
                    case 2: hr = scaled; break;
                    default: hg = scaled;
                }
                put(rgba, i, hr, hg, hb, alpha);
            } else {
                if (masking === 2 && index === transparent) alpha = 0;
                put(rgba, i, pal[index * 3], pal[index * 3 + 1], pal[index * 3 + 2], alpha);
            }
        }
    }
    const variant = ham ? `HAM${planes}` : ehb ? 'EHB' : '';
    return {
        width, height, rgba, format: `IFF ${kind.trim()}${variant ? ` ${variant}` : ''}`,
        ...(deep ? { bits: `${planes === 32 ? 'RGBA' : 'RGB'} ${planes}-bit` } : { colors: ham ? (planes === 6 ? 4096 : 262144) : ehb ? 64 : colorCount }),
    };
};
