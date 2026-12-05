import { MicroscopyError, checkPlane, samplesOf, type MicroPlane } from './types';

// The first image of a baseline TIFF (strips, no compression): what the
// planes inside an Olympus .oib are. Anything else is refused by name.

const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

export function decodeTiffPlane(bytes: Uint8Array): MicroPlane {
    const le = bytes[0] === 0x49;
    if (bytes.length < 8 || !(le || bytes[0] === 0x4d) || bytes[0] !== bytes[1]) throw new MicroscopyError('NOT_FORMAT', 'TIFF');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint16(2, le) !== 42) throw new MicroscopyError('UNSUPPORTED', 'BigTIFF');
    const ifd = dv.getUint32(4, le);
    if (ifd + 2 > bytes.length) throw new MicroscopyError('TRUNCATED', 'TIFF directory');
    const count = dv.getUint16(ifd, le);
    const tags = new Map<number, number[]>();
    for (let i = 0; i < count; i++) {
        const o = ifd + 2 + i * 12;
        if (o + 12 > bytes.length) break;
        const tag = dv.getUint16(o, le);
        const type = dv.getUint16(o + 2, le);
        const n = dv.getUint32(o + 4, le);
        const size = (TYPE_BYTES[type] ?? 1) * n;
        const at = size <= 4 ? o + 8 : dv.getUint32(o + 8, le);
        if (n > 1 << 20 || at + size > bytes.length) continue;
        const vals: number[] = [];
        for (let k = 0; k < n; k++) {
            const p = at + k * (TYPE_BYTES[type] ?? 1);
            vals.push(type === 3 ? dv.getUint16(p, le) : type === 4 ? dv.getUint32(p, le) : type === 1 ? bytes[p] : 0);
        }
        tags.set(tag, vals);
    }
    const one = (tag: number, fallback: number) => tags.get(tag)?.[0] ?? fallback;
    const width = one(256, 0), height = one(257, 0);
    const bits = one(258, 1), compression = one(259, 1), spp = one(277, 1), format = one(339, 1);
    if (compression !== 1) throw new MicroscopyError('UNSUPPORTED', `TIFF compression ${compression}`);
    if (spp !== 1 || (bits !== 8 && bits !== 16 && bits !== 32)) throw new MicroscopyError('UNSUPPORTED', `TIFF ${spp} x ${bits} bit`);
    const bytesPer = bits / 8;
    checkPlane(width, height, bytesPer);
    const offsets = tags.get(273), counts = tags.get(279);
    if (!offsets) throw new MicroscopyError('UNSUPPORTED', 'TIFF without strips');
    const out = new Uint8Array(width * height * bytesPer);
    let at = 0;
    for (let s = 0; s < offsets.length && at < out.length; s++) {
        const len = Math.min(counts?.[s] ?? out.length - at, out.length - at, bytes.length - offsets[s]);
        if (len <= 0) break;
        out.set(bytes.subarray(offsets[s], offsets[s] + len), at);
        at += len;
    }
    if (at < out.length) throw new MicroscopyError('TRUNCATED', 'TIFF strips');
    const kind = format === 3 ? 'f' : format === 2 ? 'i' : 'u';
    return { width, height, data: samplesOf(out, width * height, kind, bytesPer, le) };
}
