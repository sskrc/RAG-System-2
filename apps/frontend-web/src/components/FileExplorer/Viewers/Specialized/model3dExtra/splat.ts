/**
 * 3D Gaussian Splatting files, read into one shape: for each splat a centre, a
 * scale on each axis, an orientation (a quaternion) and a colour with opacity.
 *
 *   .splat   antimatter15: 32 bytes per splat - centre f32 x3, scale f32 x3
 *            (already exponentiated), RGBA u8 x4, rotation u8 x4 (w, x, y, z as (v-128)/128).
 *   .ksplat  mkkellogg: a 4096-byte header, 1024 bytes per section, then the
 *            splats. Level 0 is float32 everywhere; levels 1 and 2 keep the centre as a
 *            u16 offset inside a bucket and the scale and rotation as half floats.
 *   .spz     Niantic: gzip of a 16-byte header and then, field by field for all
 *            splats, 24-bit fixed-point centres, alphas, colours, log-scales and
 *            packed rotations (versions 2 and 3).
 */
import { gunzipSync } from 'fflate';
import { boundedCount } from '../../Common/parseLimits';

/** Splats kept for drawing; a larger file is thinned evenly. */
const MAX_SPLATS = 400_000;

export interface SplatCloud {
    count: number;
    /** Splats in the file, before thinning. */
    total: number;
    centers: Float32Array;
    /** Scale on each axis (linear). */
    scales: Float32Array;
    /** Unit quaternions as (w, x, y, z). */
    rotations: Float32Array;
    /** RGBA, each 0..1. */
    colors: Float32Array;
    /** Up as the format means it: the .splat family has y pointing down. */
    yDown: boolean;
}

class SplatError extends Error {}

function allocate(total: number, yDown: boolean): { cloud: SplatCloud; keep: (i: number) => number } {
    const count = Math.min(total, MAX_SPLATS);
    const step = total / count;
    return {
        keep: (i) => Math.floor(i * step),
        cloud: {
            count, total, yDown,
            centers: new Float32Array(count * 3),
            scales: new Float32Array(count * 3),
            rotations: new Float32Array(count * 4),
            colors: new Float32Array(count * 4),
        },
    };
}

function normalizeInto(out: Float32Array, at: number, w: number, x: number, y: number, z: number) {
    const n = Math.hypot(w, x, y, z) || 1;
    out[at] = w / n; out[at + 1] = x / n; out[at + 2] = y / n; out[at + 3] = z / n;
}

export function parseSplat(bytes: Uint8Array): SplatCloud {
    const total = Math.floor(bytes.length / 32);
    if (total < 1) throw new SplatError('empty');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const { cloud, keep } = allocate(total, true);
    for (let i = 0; i < cloud.count; i++) {
        const at = keep(i) * 32;
        for (let k = 0; k < 3; k++) {
            cloud.centers[i * 3 + k] = view.getFloat32(at + k * 4, true);
            cloud.scales[i * 3 + k] = view.getFloat32(at + 12 + k * 4, true);
        }
        for (let k = 0; k < 4; k++) cloud.colors[i * 4 + k] = bytes[at + 24 + k] / 255;
        normalizeInto(cloud.rotations, i * 4, (bytes[at + 28] - 128) / 128, (bytes[at + 29] - 128) / 128, (bytes[at + 30] - 128) / 128, (bytes[at + 31] - 128) / 128);
    }
    return cloud;
}

const KSPLAT_HEADER = 4096;
const KSPLAT_SECTION = 1024;
const KSPLAT_BUCKET_BYTES = 12;

function halfToFloat(h: number): number {
    const e = (h >> 10) & 0x1f;
    const m = h & 0x3ff;
    const v = e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15);
    return h & 0x8000 ? -v : v;
}

// Bytes before the splat records of each field, per compression level (mkkellogg SplatBuffer.CompressionLevels).
const KSPLAT_LEVELS = [
    { center: 12, scale: 12, rotation: 16, color: 4, shBytes: 4 },
    { center: 6, scale: 6, rotation: 8, color: 4, shBytes: 2 },
    { center: 6, scale: 6, rotation: 8, color: 4, shBytes: 1 },
] as const;

export function parseKsplat(bytes: Uint8Array): SplatCloud {
    if (bytes.length < KSPLAT_HEADER) throw new SplatError('not a .ksplat file');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const maxSections = view.getUint32(4, true);
    const sections = view.getUint32(8, true);
    const total = view.getUint32(16, true);
    const level = view.getUint16(20, true);
    const lv = KSPLAT_LEVELS[level];
    if (!lv) throw new SplatError(`compression level ${level} is not supported`);
    if (maxSections > 1024 || sections > maxSections) throw new SplatError('bad section table');
    const { cloud } = allocate(boundedCount(total, total, 50_000_000), true);
    // Sections sit one after another; every section reserves its bucket table and maxCount records.
    // Sections past `sections` are empty slots (maxSplatCount 0) but their headers still count.
    let dataAt = KSPLAT_HEADER + maxSections * KSPLAT_SECTION;
    interface Rec {
        at: number; stride: number; count: number; buckets: number;
        bucketSize: number; fullBuckets: number; partial: Uint32Array | null; sf: number; sr: number;
    }
    const records: Rec[] = [];
    let seen = 0;
    for (let s = 0; s < maxSections; s++) {
        const head = KSPLAT_HEADER + s * KSPLAT_SECTION;
        const count = view.getUint32(head, true);
        const maxCount = view.getUint32(head + 4, true);
        const bucketSize = view.getUint32(head + 8, true);
        const bucketCount = view.getUint32(head + 12, true);
        const blockSize = view.getFloat32(head + 16, true);
        const bucketBytes = view.getUint16(head + 20, true) || KSPLAT_BUCKET_BYTES;
        const scaleRange = view.getUint32(head + 24, true) || 32767;
        const fullBuckets = view.getUint32(head + 32, true);
        const partialCount = view.getUint32(head + 36, true);
        const shDegree = view.getUint16(head + 40, true);
        const shValues = shDegree === 1 ? 9 : shDegree === 2 ? 24 : shDegree === 3 ? 45 : 0;
        const stride = lv.center + lv.scale + lv.rotation + lv.color + shValues * lv.shBytes;
        const base = dataAt;
        const metaBytes = level >= 1 ? partialCount * 4 : 0;
        const bucketsBytes = level >= 1 ? bucketBytes * bucketCount + metaBytes : 0;
        dataAt += bucketsBytes + maxCount * stride;
        if (s >= sections) continue;
        const partial = level >= 1 && partialCount > 0 && base + metaBytes <= bytes.length
            ? new Uint32Array(partialCount).map((_, i) => view.getUint32(base + i * 4, true)) : null;
        records.push({
            at: base + bucketsBytes, stride, count, buckets: base + metaBytes,
            bucketSize, fullBuckets, partial, sf: blockSize / 2 / scaleRange, sr: scaleRange,
        });
        seen += count;
    }
    if (seen < 1 || dataAt > bytes.length + 1) throw new SplatError('the file is shorter than its header says');
    // Which record holds splat n, and its index inside the section.
    const locate = (n: number): { rec: Rec; local: number } | null => {
        let rest = n;
        for (const rec of records) {
            if (rest < rec.count) return { rec, local: rest };
            rest -= rec.count;
        }
        return null;
    };
    const bucketOf = (rec: Rec, local: number): number => {
        const inFull = rec.fullBuckets * rec.bucketSize;
        if (local < inFull) return Math.floor(local / rec.bucketSize);
        let from = inFull;
        let bucket = rec.fullBuckets;
        for (const len of rec.partial ?? []) {
            if (local < from + len) break;
            from += len;
            bucket++;
        }
        return bucket;
    };
    const f = (at: number, i: number) => (level === 0 ? view.getFloat32(at + i * 4, true) : halfToFloat(view.getUint16(at + i * 2, true)));
    const kept = Math.min(cloud.count, seen);
    for (let i = 0; i < kept; i++) {
        const hit = locate(Math.floor((i * seen) / kept));
        if (!hit) break;
        const { rec, local } = hit;
        const at = rec.at + local * rec.stride;
        if (at + lv.center + lv.scale + lv.rotation + lv.color > bytes.length) break;
        const sAt = at + lv.center;
        const rAt = sAt + lv.scale;
        const cAt = rAt + lv.rotation;
        if (level === 0) {
            for (let k = 0; k < 3; k++) cloud.centers[i * 3 + k] = view.getFloat32(at + k * 4, true);
        } else {
            const bAt = rec.buckets + bucketOf(rec, local) * KSPLAT_BUCKET_BYTES;
            for (let k = 0; k < 3; k++) {
                cloud.centers[i * 3 + k] = (view.getUint16(at + k * 2, true) - rec.sr) * rec.sf + view.getFloat32(bAt + k * 4, true);
            }
        }
        for (let k = 0; k < 3; k++) cloud.scales[i * 3 + k] = f(sAt, k);
        normalizeInto(cloud.rotations, i * 4, f(rAt, 0), f(rAt, 1), f(rAt, 2), f(rAt, 3));
        for (let k = 0; k < 4; k++) cloud.colors[i * 4 + k] = bytes[cAt + k] / 255;
    }
    cloud.count = kept;
    cloud.total = seen;
    return cloud;
}

const SH_C0 = 0.282095;

export function parseSpz(gzipped: Uint8Array): SplatCloud {
    let bytes: Uint8Array;
    try {
        bytes = gunzipSync(gzipped);
    } catch {
        throw new SplatError('not a gzip stream');
    }
    if (bytes.length < 16) throw new SplatError('too short');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x5053474e) throw new SplatError('not an .spz file');
    const version = view.getUint32(4, true);
    const total = view.getUint32(8, true);
    const fractionalBits = bytes[13];
    if (version !== 2 && version !== 3) throw new SplatError(`version ${version} is not supported`);
    const rotBytes = version === 3 ? 4 : 3;
    if (16 + total * (9 + 1 + 3 + 3 + rotBytes) > bytes.length || total < 1) throw new SplatError('the file is shorter than its header says');
    const { cloud, keep } = allocate(total, false);
    const posAt = 16;
    const alphaAt = posAt + total * 9;
    const colorAt = alphaAt + total;
    const scaleAt = colorAt + total * 3;
    const rotAt = scaleAt + total * 3;
    const fixed = 1 / (1 << fractionalBits);
    const int24 = (at: number) => {
        const v = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
        return (v & 0x800000) !== 0 ? v - 0x1000000 : v;
    };
    for (let i = 0; i < cloud.count; i++) {
        const n = keep(i);
        for (let k = 0; k < 3; k++) {
            cloud.centers[i * 3 + k] = int24(posAt + n * 9 + k * 3) * fixed;
            cloud.scales[i * 3 + k] = Math.exp(bytes[scaleAt + n * 3 + k] / 16 - 10);
            cloud.colors[i * 4 + k] = Math.min(1, Math.max(0, ((bytes[colorAt + n * 3 + k] / 255 - 0.5) / 0.15) * SH_C0 + 0.5));
        }
        cloud.colors[i * 4 + 3] = bytes[alphaAt + n] / 255;
        const r = rotAt + n * rotBytes;
        if (version === 3) {
            const packed = view.getUint32(r, true);
            const largest = packed >>> 30;
            const q = [0, 0, 0, 0];
            let rest = packed;
            let sum = 0;
            for (let c = 3; c >= 0; c--) {
                if (c === largest) continue;
                const magnitude = rest & 511;
                const negative = (rest >>> 9) & 1;
                rest >>>= 10;
                q[c] = (Math.SQRT1_2 * magnitude) / 511 * (negative ? -1 : 1);
                sum += q[c] * q[c];
            }
            q[largest] = Math.sqrt(Math.max(0, 1 - sum));
            // stored as (x, y, z, w)
            normalizeInto(cloud.rotations, i * 4, q[3], q[0], q[1], q[2]);
        } else {
            const x = bytes[r] / 127.5 - 1, y = bytes[r + 1] / 127.5 - 1, z = bytes[r + 2] / 127.5 - 1;
            normalizeInto(cloud.rotations, i * 4, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)), x, y, z);
        }
    }
    return cloud;
}
