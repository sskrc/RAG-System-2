// FreeSurfer MGH (.mgh) and its gzip form (.mgz): a 284 byte big-endian header
// (version, width, height, depth, frames, data type, dof, and, when "good RAS"
// is set, voxel sizes, the three direction cosines and the centre in RAS), the
// samples with x fastest, and tags after them.
// https://surfer.nmr.mgh.harvard.edu/fswiki/FsTutorial/MghFormat

import { Gunzip } from 'fflate';
import { AbortedError, isGzip } from './gzip';
import { NiftiError } from './niftiParser';
import {
    SCALAR_TYPES, decodeSamples, fetchBytes, rawToVolume, sampleBytes,
    type MedContext, type MedVolume, type RawSpec, type ScalarType,
} from './rawVolume';

const HEADER_BYTES = 284;

const TYPES: Record<number, ScalarType> = {
    0: SCALAR_TYPES.uint8,
    1: SCALAR_TYPES.int32,
    3: SCALAR_TYPES.float32,
    4: SCALAR_TYPES.int16,
};
const TYPE_LABELS: Record<number, string> = { 0: 'UCHAR', 1: 'INT', 2: 'LONG', 3: 'FLOAT', 4: 'SHORT', 5: 'BITMAP', 6: 'TENSOR' };

interface MghHeader { spec: RawSpec; info: [string, string][] }

function parseHeader(bytes: Uint8Array): MghHeader {
    if (bytes.length < HEADER_BYTES) throw new NiftiError('TRUNCATED', 'MGH header');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getInt32(0) !== 1) throw new NiftiError('BAD_HEADER', 'MGH version');
    const w = dv.getInt32(4), h = dv.getInt32(8), d = dv.getInt32(12), frames = dv.getInt32(16), typeCode = dv.getInt32(20);
    const type = TYPES[typeCode];
    if (!type) throw new NiftiError('UNSUPPORTED_DTYPE', `MGH type ${typeCode} (${TYPE_LABELS[typeCode] ?? '?'})`);
    if (!(w > 0 && h > 0 && d > 0 && frames > 0)) throw new NiftiError('BAD_DIMS', `${w} ${h} ${d} ${frames}`);
    const good = dv.getInt16(28) !== 0;
    const size = good ? [dv.getFloat32(30), dv.getFloat32(34), dv.getFloat32(38)] : [1, 1, 1];
    // Direction cosines, one column per voxel axis; the default is FreeSurfer's coronal LIA.
    const cos = good
        ? [0, 1, 2].map((i) => [dv.getFloat32(42 + i * 12), dv.getFloat32(46 + i * 12), dv.getFloat32(50 + i * 12)])
        : [[-1, 0, 0], [0, 0, -1], [0, 1, 0]];
    const centre = good ? [dv.getFloat32(78), dv.getFloat32(82), dv.getFloat32(86)] : [0, 0, 0];
    const step = cos.map((c, i) => c.map((v) => v * size[i]));
    const half = [w / 2, h / 2, d / 2];
    const origin = [0, 1, 2].map((r) => centre[r] - (step[0][r] * half[0] + step[1][r] * half[1] + step[2][r] * half[2]));
    const sizes = frames > 1 ? [w, h, d, frames] : [w, h, d];
    const spec: RawSpec = {
        type,
        littleEndian: false,
        sizes,
        spatial: sizes.map((_, i) => i < 3),
        directions: sizes.map((_, i) => (i < 3 ? step[i] : null)),
        spacing: sizes.map((_, i) => (i < 3 ? size[i] || 1 : 1)),
        origin,
        signs: [1, 1, 1],
        oriented: good,
        unit: 2,
    };
    const info: [string, string][] = [
        ['version', '1'],
        ['dimensions', sizes.join(' x ')],
        ['voxel size (mm)', size.map((v) => +v.toFixed(4)).join(' x ')],
        ['data type', TYPE_LABELS[typeCode] ?? String(typeCode)],
        ['orientation', good ? 'from the header (RAS)' : 'not stored (coronal LIA assumed)'],
    ];
    return { spec, info };
}

/** The gzip body inflated only as far as the header says the samples reach (the tags after them are not read). */
async function inflateSamples(body: Uint8Array, isCancelled: () => boolean): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let have = 0;
    let need = -1;
    let failure: Error | null = null;
    const gunzip = new Gunzip((chunk) => {
        if (need >= 0 && have >= need) return;
        parts.push(chunk.slice());
        have += chunk.length;
        if (need < 0 && have >= HEADER_BYTES) {
            const head = new Uint8Array(HEADER_BYTES);
            let at = 0;
            for (const p of parts) { head.set(p.subarray(0, Math.min(p.length, HEADER_BYTES - at)), at); at += p.length; if (at >= HEADER_BYTES) break; }
            try {
                need = HEADER_BYTES + sampleBytes(parseHeader(head).spec);
            } catch (e) {
                failure = e as Error;
                need = 0;
            }
        }
    });
    const step = 1 << 18;
    for (let off = 0; off < body.length; off += step) {
        gunzip.push(body.subarray(off, Math.min(body.length, off + step)), off + step >= body.length);
        if (failure) throw failure;
        if (need >= 0 && have >= need) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (isCancelled()) throw new AbortedError();
    }
    if (need > 0 && have < need) throw new NiftiError('TRUNCATED', `${have} < ${need}`);
    const out = new Uint8Array(have);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

export async function loadMgh(ctx: MedContext): Promise<MedVolume> {
    const body = (await fetchBytes(ctx.contentUrl, { signal: ctx.signal }))!;
    if (ctx.signal.aborted) throw new AbortedError();
    const bytes = isGzip(body) ? await inflateSamples(body, () => ctx.signal.aborted) : body;
    const { spec, info } = parseHeader(bytes);
    const need = sampleBytes(spec);
    if (bytes.length < HEADER_BYTES + need) throw new NiftiError('TRUNCATED', `${bytes.length - HEADER_BYTES} < ${need}`);
    const { data, converted } = decodeSamples(spec.type, false, bytes.subarray(HEADER_BYTES, HEADER_BYTES + need));
    return { vol: rawToVolume(spec, data, converted), format: 'FreeSurfer MGH', info };
}
