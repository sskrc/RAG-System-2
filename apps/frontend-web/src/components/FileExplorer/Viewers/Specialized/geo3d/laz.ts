import type { EarthDoc } from '../earthSci/types';
import { readLas } from '../earthSci/pointCloud';

// LAZ: laz-perf (WASM, from /libs/laz-perf/) decompresses the points one by
// one; every STEP-th is kept and written back as an uncompressed LAS, which
// the earth-science viewer's own LAS reader turns into the point cloud. The
// file's real point count is put back into the facts afterwards.

const KEEP = 1_200_000;
const MAX_POINTS = 120_000_000;

export async function readLaz(bytes: Uint8Array): Promise<EarthDoc> {
    if (bytes.length < 227 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'LASF') throw new Error('not a LAS / LAZ file');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const minor = bytes[25];
    const headerSize = dv.getUint16(94, true);
    const dataStart = dv.getUint32(96, true);
    if ((bytes[104] & 0x80) === 0) return readLas(bytes); // an uncompressed file under a .laz name
    const wide = minor >= 4 && headerSize >= 375;
    const declared = wide ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);

    const { createLazPerf } = await import('laz-perf');
    const lp = await createLazPerf({ locateFile: () => '/libs/laz-perf/laz-perf.wasm' });
    const filePtr = lp._malloc(bytes.length);
    lp.HEAPU8.set(bytes, filePtr);
    const zip = new lp.LASZip();
    let pointPtr = 0;
    try {
        zip.open(filePtr, bytes.length);
        const count = Math.min(zip.getCount(), MAX_POINTS);
        const len = zip.getPointLength();
        const step = Math.max(1, Math.ceil(count / KEEP));
        const kept = Math.ceil(count / step);
        const out = new Uint8Array(dataStart + kept * len);
        out.set(bytes.subarray(0, dataStart));
        pointPtr = lp._malloc(len);
        let w = dataStart;
        for (let i = 0; i < count; i++) {
            zip.getPoint(pointPtr);
            if (i % step === 0) { out.set(lp.HEAPU8.subarray(pointPtr, pointPtr + len), w); w += len; }
        }
        out[104] &= 0x3f;
        const odv = new DataView(out.buffer);
        odv.setUint16(105, len, true);
        odv.setUint32(107, kept, true);
        if (wide) odv.setBigUint64(247, BigInt(kept), true);
        const doc = readLas(out);
        const total = declared || count;
        doc.label = doc.label.replace('LAS', 'LAZ');
        if (doc.cloud) {
            doc.cloud.total = total;
            const at = doc.facts.findIndex((f) => f.label === 'points');
            const shown = doc.cloud.count;
            const text = `${total.toLocaleString()}${shown < total ? ` (${shown.toLocaleString()} shown)` : ''}`;
            if (at >= 0) doc.facts[at] = { label: 'points', value: text };
        }
        if (zip.getCount() > MAX_POINTS) doc.notes.push('partial');
        return doc;
    } finally {
        if (pointPtr) lp._free(pointPtr);
        lp._free(filePtr);
        zip.delete();
    }
}
