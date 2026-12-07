import { grayToRaster, type Note, type Picture, type SliceModel } from './types';

// Elegoo / Anycubic .goo (GOO v3, the layout UVtools writes): a big-endian header with two RGB565 previews,
// then per layer a 70-byte definition, the run-length coded pixels (0x55 ... checksum) and "\r\n".

const MAGIC = [0x07, 0x00, 0x00, 0x00, 0x44, 0x4c, 0x50, 0x00];
const SMALL = 116;
const BIG = 290;
const MAX_LAYERS = 200000;
const LAYER_DEF_BYTES = 70;

export const isGoo = (b: Uint8Array): boolean => b.length > 195477 && MAGIC.every((v, i) => b[4 + i] === v);

const text = (b: Uint8Array, at: number, len: number): string => {
    let end = at;
    while (end < at + len && b[end] !== 0) end++;
    return new TextDecoder('utf-8').decode(b.subarray(at, end));
};

const preview = (dv: DataView, at: number, size: number): Picture => {
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        const v = dv.getUint16(at + i * 2, false);
        const r = (v >> 11) & 31, g = (v >> 5) & 63, bl = v & 31;
        rgba[i * 4] = (r << 3) | (r >> 2);
        rgba[i * 4 + 1] = (g << 2) | (g >> 4);
        rgba[i * 4 + 2] = (bl << 3) | (bl >> 2);
        rgba[i * 4 + 3] = 255;
    }
    return { kind: 'raster', width: size, height: size, rgba };
};

/** One layer's coded pixels into `gray`; false unless the checksum and the pixel count both fit. */
const decodeLayer = (data: Uint8Array, gray: Uint8Array): boolean => {
    if (data.length <= 3 || data[0] !== 0x55) return false;
    const last = data.length - 1;
    let sum = 0;
    for (let i = 1; i < last; i++) sum = (sum + data[i]) & 255;
    if (data[last] !== (~sum & 255)) return false;
    let pixel = 0;
    let color = 0;
    for (let i = 1; i < last; i++) {
        const head = data[i];
        const type = head >> 6;
        let run = 0;
        if (type === 0) color = 0;
        else if (type === 1) {
            if (i + 1 >= last) return false;
            color = data[++i];
        } else if (type === 2) {
            const diff = head & 0xf;
            const kind = (head >> 4) & 3;
            color = (kind < 2 ? color + diff : color - diff) & 255;
            if (kind & 1) {
                if (i + 1 >= last) return false;
                run = data[++i];
            } else run = 1;
        } else color = 255;
        if (type !== 2) {
            // the run length: the low nibble of the head and 0 to 3 more bytes above it
            const more = (head >> 4) & 3;
            if (i + more >= last) return false;
            run = head & 0xf;
            for (let k = 1; k <= more; k++) run += data[i + k] * 2 ** (4 + 8 * (k - 1));
            i += more;
        }
        if (run <= 0 || pixel + run > gray.length) return false;
        gray.fill(color, pixel, pixel + run);
        pixel += run;
    }
    return pixel === gray.length;
};

export const parseGoo = (b: Uint8Array): SliceModel => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const f = (at: number) => dv.getFloat32(at, false);
    const notes: Note[] = [];
    const smallAt = 194;
    const bigAt = smallAt + SMALL * SMALL * 2 + 2;
    const countAt = bigAt + BIG * BIG * 2 + 2;
    const layerCount = dv.getUint32(countAt, false);
    const resX = dv.getUint16(countAt + 4, false);
    const resY = dv.getUint16(countAt + 6, false);
    const base = countAt + 10; // after the two mirror flags: display width, height, machine z, layer height, exposure
    const layerDefs = dv.getUint32(base + 20 + 1 + 25 * 4 + 2 * 2 + 1 + 4 + 12 + 8, false);
    const grayLevel = b[layerDefs - 3];
    const printTime = dv.getUint32(base + 20 + 1 + 25 * 4 + 2 * 2 + 1, false);
    const plausible = layerCount > 0 && layerCount < MAX_LAYERS && resX > 0 && resY > 0 && layerDefs > 0 && layerDefs < b.length;
    const time = printTime ? `${Math.floor(printTime / 3600)} h ${Math.floor((printTime % 3600) / 60)} min` : '';
    const rows: [string, string][] = [
        ['version', text(b, 0, 4)],
        ['software', `${text(b, 12, 32)} ${text(b, 44, 24)}`.trim()],
        ['created', text(b, 68, 24)],
        ['machine', text(b, 92, 32)],
        ['machineType', text(b, 124, 32)],
        ['profile', text(b, 156, 32)],
        ['resolution', `${resX} × ${resY}`],
        ['display', `${f(base).toFixed(2)} × ${f(base + 4).toFixed(2)} mm`],
        ['layers', String(layerCount)],
        ['layerHeight', `${f(base + 12).toFixed(3)} mm`],
        ['exposure', `${f(base + 16).toFixed(2)} s`],
        ['printTime', time],
        ['antiAlias', String(dv.getUint16(188, false))],
    ];
    const previews = [
        { name: 'large', picture: preview(dv, bigAt, BIG) },
        { name: 'small', picture: preview(dv, smallAt, SMALL) },
    ];
    if (!plausible) {
        notes.push({ key: 'headerUnreadable' });
        return { format: 'GOO', groups: [{ title: 'header', rows: rows.filter(([, v]) => v) }], layerCount: 0, layer: null, previews, notes };
    }
    // The layers are stored one after another: walk them once to learn where each coded block lies.
    const blocks: { at: number; size: number }[] = [];
    for (let p = layerDefs; blocks.length < layerCount && p + LAYER_DEF_BYTES <= b.length;) {
        const size = dv.getUint32(p + LAYER_DEF_BYTES - 4, false);
        if (p + LAYER_DEF_BYTES + size > b.length) break;
        blocks.push({ at: p + LAYER_DEF_BYTES, size });
        p += LAYER_DEF_BYTES + size + 2;
    }
    if (blocks.length < layerCount) notes.push({ key: 'cutShort' });
    const total = resX * resY;
    const layer = (i: number): Picture | null => {
        const block = blocks[i];
        if (!block) return null;
        const gray = new Uint8Array(total);
        if (block.size > 3 && !decodeLayer(b.subarray(block.at, block.at + block.size), gray)) return null;
        if (grayLevel === 0) for (let k = 0; k < total; k++) gray[k] *= 17;
        return grayToRaster(gray, resX, resY);
    };
    return { format: 'GOO', groups: [{ title: 'header', rows: rows.filter(([, v]) => v) }], layerCount: blocks.length, layer, previews, notes };
};
