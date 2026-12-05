import { checkSize, fail, type Decoded } from './types';

/** PFM (portable float map): "PF" (RGB) or "Pf" (grey), "w h", a scale whose sign is the byte order, float rows from the bottom. */
export const decodePfm = (b: Uint8Array): Decoded => {
    let pos = 0;
    const token = (): string => {
        while (pos < b.length && b[pos] <= 32) pos++;
        const start = pos;
        while (pos < b.length && b[pos] > 32) pos++;
        let s = '';
        for (let i = start; i < pos; i++) s += String.fromCharCode(b[i]);
        return s;
    };
    const magic = token();
    if (magic !== 'PF' && magic !== 'Pf') return fail('not a PFM file');
    const width = parseInt(token(), 10);
    const height = parseInt(token(), 10);
    const scale = parseFloat(token());
    pos++; // one whitespace byte before the samples
    checkSize(width, height);
    if (!Number.isFinite(scale) || scale === 0) return fail('bad PFM scale');
    const channels = magic === 'PF' ? 3 : 1;
    if (b.length - pos < width * height * channels * 4) return fail('PFM data is cut');
    const view = new DataView(b.buffer, b.byteOffset + pos);
    const little = scale < 0;
    const data = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
        const dstRow = height - 1 - y; // rows are stored bottom to top
        for (let x = 0; x < width; x++) {
            for (let c = 0; c < 3; c++) {
                const src = ((y * width + x) * channels + (channels === 3 ? c : 0)) * 4;
                data[(dstRow * width + x) * 3 + c] = view.getFloat32(src, little);
            }
        }
    }
    return {
        width, height, rgba: new Uint8ClampedArray(width * height * 4), format: 'PFM', bits: channels === 3 ? 'RGB float' : 'Grey float',
        hdr: { data, linear: true },
    };
};
