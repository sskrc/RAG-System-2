import { grayToRaster, type Note, type Picture, type SliceModel } from './types';

// ChiTuBox resin files: CBDDLP (and the Anycubic .photon it descends from) and CTB.
// The header, the two previews and the layer table are shared; the layers' run-length
// codings differ, and a decoding is accepted only when it fills the screen exactly.

const HEADER_BYTES = 112;
const MAX_LAYER_DEFS = 200000;

export const isChitu = (b: Uint8Array): boolean => {
    if (b.length < HEADER_BYTES) return false;
    const magic = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
    return magic === 0x12fd0019 || magic === 0x12fd0086 || magic === 0x12fd0106 || magic === 0x12fd0107 || magic === 0x12fd0000;
};

interface Header {
    magic: number; version: number; bed: [number, number, number]; layerHeight: number; exposure: number; bottomExposure: number;
    lightOff: number; bottomLayers: number; resX: number; resY: number; largePreview: number; layerDefs: number; layerCount: number;
    smallPreview: number; printTime: number; antiAlias: number; encryptionKey: number;
}

const readHeader = (dv: DataView): Header => ({
    magic: dv.getUint32(0, true), version: dv.getUint32(4, true),
    bed: [dv.getFloat32(8, true), dv.getFloat32(12, true), dv.getFloat32(16, true)],
    layerHeight: dv.getFloat32(32, true), exposure: dv.getFloat32(36, true), bottomExposure: dv.getFloat32(40, true),
    lightOff: dv.getFloat32(44, true), bottomLayers: dv.getUint32(48, true), resX: dv.getUint32(52, true), resY: dv.getUint32(56, true),
    largePreview: dv.getUint32(60, true), layerDefs: dv.getUint32(64, true), layerCount: dv.getUint32(68, true),
    smallPreview: dv.getUint32(72, true), printTime: dv.getUint32(76, true), antiAlias: dv.getUint32(92, true),
    encryptionKey: dv.getUint32(100, true),
});

/** A preview: RGB565 with a repeat flag (bit 5) followed by a 12-bit repeat count. Null unless it fills the picture. */
const decodePreview = (b: Uint8Array, dv: DataView, at: number): Picture | null => {
    if (at <= 0 || at + 16 > b.length) return null;
    const w = dv.getUint32(at, true), h = dv.getUint32(at + 4, true), off = dv.getUint32(at + 8, true), len = dv.getUint32(at + 12, true);
    if (!w || !h || w * h > 4_000_000 || off + len > b.length) return null;
    const rgba = new Uint8ClampedArray(w * h * 4);
    let px = 0;
    for (let n = off; n + 1 < off + len && px < w * h;) {
        const dot = b[n] | (b[n + 1] << 8);
        n += 2;
        let repeat = 1;
        if (dot & 0x20) {
            if (n + 1 >= off + len + 1) break;
            repeat = ((b[n] | (b[n + 1] << 8)) & 0xfff) + 1;
            n += 2;
        }
        const r5 = (dot >> 11) & 31, g5 = (dot >> 6) & 31, b5 = dot & 31;
        const r = (r5 << 3) | (r5 >> 2), g = (g5 << 3) | (g5 >> 2), bl = (b5 << 3) | (b5 >> 2);
        for (let k = 0; k < repeat && px < w * h; k++, px++) {
            rgba[px * 4] = r; rgba[px * 4 + 1] = g; rgba[px * 4 + 2] = bl; rgba[px * 4 + 3] = 255;
        }
    }
    return px === w * h ? { kind: 'raster', width: w, height: h, rgba } : null;
};

/** CBDDLP / photon layer: bytes of (colour bit << 7 | run length). The mask is added into `gray` (1 per set pixel). */
const addCbddlpMask = (data: Uint8Array, gray: Uint8Array): boolean => {
    let p = 0;
    for (const byte of data) {
        const run = byte & 0x7f;
        if (p + run > gray.length) return false;
        if (byte & 0x80) for (let k = 0; k < run; k++) gray[p + k]++;
        p += run;
    }
    return p === gray.length;
};

/** CTB layer: a 7-bit grey in each code, bit 7 says a run length of 1 to 4 bytes follows. */
const decodeCtbLayer = (data: Uint8Array, gray: Uint8Array): boolean => {
    let p = 0;
    for (let i = 0; i < data.length;) {
        const code = data[i++];
        let color = code & 0x7f;
        color = (color << 1) | (color >> 6);
        let run = 1;
        if (code & 0x80) {
            const s = data[i++];
            if (s === undefined) return false;
            if ((s & 0x80) === 0) run = s;
            else if ((s & 0xc0) === 0x80) run = ((s & 0x3f) << 8) | data[i++];
            else if ((s & 0xe0) === 0xc0) { run = ((s & 0x1f) << 16) | (data[i] << 8) | data[i + 1]; i += 2; }
            else if ((s & 0xf0) === 0xe0) { run = ((s & 0x0f) << 24) | (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]; i += 3; }
            else return false;
        }
        if (p + run > gray.length) return false;
        gray.fill(color, p, p + run);
        p += run;
    }
    return p === gray.length;
};

/**
 * The layer coding of CTB files with an encryption key in the header: an XOR with a keystream seeded by
 * the key and the layer's index (no secret beyond the header). Files of magic 0x12fd0107 are AES-encrypted
 * with keys that belong to the slicer and are not read.
 */
const decryptLayer = (data: Uint8Array, seed: number, layerIndex: number): Uint8Array => {
    const init = (Math.imul(seed, 0x2d83cdac) + 0xd8a83423) | 0;
    let key = Math.imul(Math.imul(layerIndex, 0x1e1530cd) + 0xec3d47cd | 0, init);
    const out = new Uint8Array(data.length);
    let index = 0;
    for (let i = 0; i < data.length; i++) {
        out[i] = data[i] ^ ((key >>> (8 * index)) & 255);
        if (++index === 4) { index = 0; key = (key + init) | 0; }
    }
    return out;
};

export const parseChitu = (b: Uint8Array): SliceModel => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const h = readHeader(dv);
    const isCtb = h.magic === 0x12fd0086 || h.magic === 0x12fd0106 || h.magic === 0x12fd0107;
    const plausible = h.resX > 0 && h.resX < 20000 && h.resY > 0 && h.resY < 20000 && h.layerCount > 0 && h.layerCount < MAX_LAYER_DEFS
        && h.layerDefs > 0 && h.layerDefs < b.length;
    const notes: Note[] = [];
    const format = h.magic === 0x12fd0019 ? 'CBDDLP' : h.magic === 0x12fd0000 ? 'PHOTON' : `CTB v${h.version}`;
    if (!plausible) {
        notes.push({ key: 'headerUnreadable' });
        return { format, groups: [{ title: 'header', rows: [['version', String(h.version)]] }], layerCount: 0, layer: null, previews: [], notes };
    }
    const previews = [['large', h.largePreview], ['small', h.smallPreview]].flatMap(([name, at]): { name: string; picture: Picture }[] => {
        const picture = decodePreview(b, dv, at as number);
        return picture ? [{ name: name as string, picture }] : [];
    });
    const time = h.printTime ? `${Math.floor(h.printTime / 3600)} h ${Math.floor((h.printTime % 3600) / 60)} min` : '';
    const rows: [string, string][] = [
        ['version', String(h.version)],
        ['bed', h.bed.map((v) => v.toFixed(1)).join(' × ') + ' mm'],
        ['resolution', `${h.resX} × ${h.resY}`],
        ['layers', String(h.layerCount)],
        ['layerHeight', `${h.layerHeight.toFixed(3)} mm`],
        ['exposure', `${h.exposure} s`],
        ['bottomExposure', `${h.bottomExposure} s (${h.bottomLayers})`],
        ['lightOff', `${h.lightOff} s`],
        ['printTime', time],
        ['antiAlias', h.antiAlias ? String(h.antiAlias) : ''],
    ];
    const aa = Math.max(1, Math.min(16, h.antiAlias || 1));
    const aesEncrypted = h.magic === 0x12fd0107;
    if (aesEncrypted) notes.push({ key: 'encrypted' });
    const total = h.resX * h.resY;
    const def = (index: number) => {
        const o = h.layerDefs + index * 36;
        if (o + 36 > b.length) return null;
        return { address: dv.getUint32(o + 12, true), size: dv.getUint32(o + 16, true) };
    };
    const layer = !aesEncrypted
        ? (i: number): Picture | null => {
            if (i < 0 || i >= h.layerCount) return null;
            const gray = new Uint8Array(total);
            if (!isCtb) {
                // One mask per anti-alias level; every level's layers are stored together.
                for (let a = 0; a < aa; a++) {
                    const d = def(a * h.layerCount + i);
                    if (!d || d.address + d.size > b.length) return null;
                    if (!addCbddlpMask(b.subarray(d.address, d.address + d.size), gray)) return null;
                }
                if (aa > 1) for (let k = 0; k < total; k++) gray[k] = Math.round((gray[k] * 255) / aa);
                else for (let k = 0; k < total; k++) gray[k] = gray[k] ? 255 : 0;
            } else {
                const d = def(i);
                if (!d || d.address + d.size > b.length) return null;
                // Version 3 files put a block of per-layer settings before the coded pixels.
                const attempts = [0, 84];
                const ok = attempts.some((skip) => {
                    if (d.size <= skip) return false;
                    const coded = b.subarray(d.address + skip, d.address + d.size);
                    return decodeCtbLayer(h.encryptionKey ? decryptLayer(coded, h.encryptionKey, i) : coded, gray);
                });
                if (!ok) return null;
            }
            return grayToRaster(gray, h.resX, h.resY);
        }
        : null;
    return { format, groups: [{ title: 'header', rows: rows.filter(([, v]) => v) }], layerCount: h.layerCount, layer, previews, notes };
};
