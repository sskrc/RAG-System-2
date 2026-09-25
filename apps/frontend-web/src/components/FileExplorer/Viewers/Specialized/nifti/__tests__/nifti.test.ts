import { describe, expect, it } from 'vitest';
import { gzipSync } from 'fflate';
import { buildNifti, coordValues } from './buildNifti';
import { loadNifti, NiftiError, parseNiftiHeader, spatialUnit, temporalUnit, voxelColor, voxelValue } from '../niftiParser';
import { gunzipCapped, InflateTooLargeError, isGzip } from '../gzip';
import {
    applyAffine, colToVoxel, extractSlice, orientationOf, qformAffine, rowToVoxel, sliceGeometry, voxelSpacing,
    voxelToWorld, type Affine,
} from '../orientation';
import { formatValue, renderScalar, volumeStats } from '../render';
import { buildLut } from '../palette';

const DIMS: [number, number, number] = [4, 5, 6];
const base = { dim: [...DIMS], values: coordValues(...DIMS) };

const expectAffine = (a: Affine, b: number[][]) => {
    a.forEach((row, r) => row.forEach((x, c) => expect(x).toBeCloseTo(b[r][c], 5)));
};

describe('header', () => {
    it('reads a NIfTI-1 int16 header', () => {
        const bytes = buildNifti({ ...base, datatype: 4, pixdim: [1, 2, 3, 4], descrip: 'hello', xyztUnits: 2 | 8, intentCode: 5 });
        const h = parseNiftiHeader(bytes);
        expect(h.version).toBe(1);
        expect(h.littleEndian).toBe(true);
        expect(h.dim.slice(0, 4)).toEqual([3, 4, 5, 6]);
        expect(h.pixdim.slice(1, 4)).toEqual([2, 3, 4]);
        expect(h.datatypeName).toBe('INT16');
        expect(h.voxOffset).toBe(352);
        expect(h.descrip).toBe('hello');
        expect(h.intentCode).toBe(5);
        expect(spatialUnit(h.xyztUnits)).toBe('mm');
        expect(temporalUnit(h.xyztUnits)).toBe('s');
    });

    it('reads a byte-swapped (big-endian) file the same way', () => {
        const le = loadNifti(buildNifti({ ...base, datatype: 4, pixdim: [1, 2, 3, 4] }));
        const be = loadNifti(buildNifti({ ...base, datatype: 4, pixdim: [1, 2, 3, 4], littleEndian: false }));
        expect(be.header.littleEndian).toBe(false);
        expect(be.header.pixdim).toEqual(le.header.pixdim);
        expect(Array.from(be.data)).toEqual(Array.from(le.data));
        expect(voxelValue(be, 3, 4, 5)).toBe(543);
    });

    it('reads NIfTI-2 (540-byte header, int64 dims, double fields)', () => {
        const v = loadNifti(buildNifti({ ...base, version: 2, datatype: 16, pixdim: [1, 0.5, 0.5, 2], sclSlope: 2, sclInter: 1 }));
        expect(v.header.version).toBe(2);
        expect(v.header.voxOffset).toBe(544);
        expect([v.nx, v.ny, v.nz, v.nvol]).toEqual([4, 5, 6, 1]);
        expect(v.header.pixdim[1]).toBe(0.5);
        expect(voxelValue(v, 1, 2, 3)).toBe((321) * 2 + 1);
    });

    it('reads big-endian NIfTI-2 float64', () => {
        const v = loadNifti(buildNifti({ ...base, version: 2, datatype: 64, littleEndian: false }));
        expect(voxelValue(v, 2, 1, 4)).toBe(412);
    });

    it('rejects a .hdr/.img pair, a foreign file and a truncated file', () => {
        const pair = buildNifti({ ...base, datatype: 2, magic: 'ni1\0' });
        expect(() => parseNiftiHeader(pair)).toThrow(NiftiError);
        try { parseNiftiHeader(pair); } catch (e) { expect((e as NiftiError).code).toBe('PAIR_FILE'); }
        const junk = new TextEncoder().encode('not a nifti file at all, just text'.repeat(20));
        try { parseNiftiHeader(junk); } catch (e) { expect((e as NiftiError).code).toBe('NOT_NIFTI'); }
        const full = buildNifti({ ...base, datatype: 4 });
        try { loadNifti(full.subarray(0, full.length - 10)); } catch (e) { expect((e as NiftiError).code).toBe('TRUNCATED'); }
        expect.assertions(4);
    });

    it('rejects an unknown datatype', () => {
        const bytes = buildNifti({ ...base, datatype: 4 });
        new DataView(bytes.buffer).setInt16(70, 1536, true); // FLOAT128
        expect(() => loadNifti(bytes)).toThrow(/UNSUPPORTED_DTYPE/);
    });
});

describe('datatypes and scaling', () => {
    it.each([
        [2, 'UINT8'], [256, 'INT8'], [4, 'INT16'], [512, 'UINT16'], [8, 'INT32'], [768, 'UINT32'],
        [16, 'FLOAT32'], [64, 'FLOAT64'], [1024, 'INT64'],
    ])('datatype %i (%s) returns the stored value', (dt) => {
        const values = dt === 2 || dt === 256 ? coordValues(4, 5, 6).map(v => v % 100) : coordValues(4, 5, 6);
        const v = loadNifti(buildNifti({ dim: [4, 5, 6], values, datatype: dt }));
        expect(voxelValue(v, 3, 2, 1)).toBe(values[3 + 4 * (2 + 5 * 1)]);
    });

    it('applies scl_slope / scl_inter, and ignores slope 0', () => {
        const scaled = loadNifti(buildNifti({ ...base, datatype: 4, sclSlope: 0.5, sclInter: -10 }));
        expect(voxelValue(scaled, 2, 3, 4)).toBe(432 * 0.5 - 10);
        const none = loadNifti(buildNifti({ ...base, datatype: 4, sclSlope: 0, sclInter: 99 }));
        expect(voxelValue(none, 2, 3, 4)).toBe(432);
    });

    it('reads RGB24 as three components per voxel', () => {
        const values: number[] = [];
        for (let n = 0; n < 4 * 5 * 6; n++) values.push(n % 256, 7, 200);
        const v = loadNifti(buildNifti({ ...base, values, datatype: 128 }));
        expect(v.components).toBe(3);
        expect(voxelColor(v, 1, 1, 0)).toEqual([5, 7, 200]);
    });

    it('walks 4D volumes', () => {
        const v = loadNifti(buildNifti({ dim: [4, 5, 6, 3], values: coordValues(4, 5, 6, 3), datatype: 4 }));
        expect(v.nvol).toBe(3);
        expect(voxelValue(v, 1, 2, 3, 2)).toBe(2321);
    });

    it('copies an unaligned payload instead of failing', () => {
        const v = loadNifti(buildNifti({ ...base, datatype: 16, voxOffset: 353 }));
        expect(voxelValue(v, 3, 4, 5)).toBe(543);
    });
});

describe('gzip', () => {
    it('detects and inflates .nii.gz', async () => {
        const raw = buildNifti({ ...base, datatype: 4, pixdim: [1, 2, 2, 2] });
        const gz = gzipSync(raw);
        expect(isGzip(gz)).toBe(true);
        expect(isGzip(raw)).toBe(false);
        const out = await gunzipCapped(gz, { chunk: 64 });
        expect(out.length).toBe(raw.length);
        expect(voxelValue(loadNifti(out), 3, 4, 5)).toBe(543);
    });

    it('stops when the output would exceed the cap', async () => {
        const gz = gzipSync(new Uint8Array(1 << 20));
        await expect(gunzipCapped(gz, { limit: 1 << 16 })).rejects.toBeInstanceOf(InflateTooLargeError);
    });
});

describe('affine', () => {
    it('falls back to pixdim scaling with no qform / sform', () => {
        const h = parseNiftiHeader(buildNifti({ ...base, datatype: 2, values: base.values.map(() => 0), pixdim: [1, 2, 3, 4] }));
        const { affine, source } = voxelToWorld(h);
        expect(source).toBe('pixdim');
        expectAffine(affine, [[2, 0, 0, 0], [0, 3, 0, 0], [0, 0, 4, 0]]);
    });

    it('builds the qform from the quaternion, with qfac', () => {
        // 180° about z: b=c=0, d=1 → a=0; flips x and y. qfac=-1 flips z.
        const h = parseNiftiHeader(buildNifti({
            ...base, datatype: 4, pixdim: [-1, 2, 3, 4], qformCode: 1, quatern: [0, 0, 1], qoffset: [10, 20, 30],
        }));
        expectAffine(qformAffine(h), [[-2, 0, 0, 10], [0, -3, 0, 20], [0, 0, -4, 30]]);
        expect(voxelToWorld(h).source).toBe('qform');
    });

    it('prefers the sform when sform_code > 0', () => {
        const srow = [[0, 0, -2, 90], [2, 0, 0, -126], [0, 2, 0, -72]];
        const h = parseNiftiHeader(buildNifti({ ...base, datatype: 4, qformCode: 1, sformCode: 4, srow }));
        const { affine, source } = voxelToWorld(h);
        expect(source).toBe('sform');
        expectAffine(affine, srow);
        expect(applyAffine(affine, 1, 2, 3)).toEqual([84, -124, -68]);
        expect(voxelSpacing(affine)).toEqual([2, 2, 2]);
    });
});

describe('orientation', () => {
    it('identity is RAS', () => {
        const o = orientationOf([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]);
        expect(o.code).toBe('RAS');
        expect(o.axisOf).toEqual([0, 1, 2]);
        expect(o.flip).toEqual([false, false, false]);
    });

    it('the qform 180° flip is LPI', () => {
        const o = orientationOf([[-2, 0, 0, 0], [0, -3, 0, 0], [0, 0, -4, 0]]);
        expect(o.code).toBe('LPI');
        expect(o.flip).toEqual([true, true, true]);
    });

    it('a permuted sform (voxel k runs along -x) maps axes', () => {
        const o = orientationOf([[0, 0, -2, 0], [2, 0, 0, 0], [0, 2, 0, 0]]);
        // i → +y (A), j → +z (S), k → -x (L)
        expect(o.code).toBe('ASL');
        expect(o.axisOf).toEqual([2, 0, 1]);
        expect(o.flip).toEqual([true, false, false]);
    });

    it('picks the nearest axis for an oblique matrix', () => {
        const c = Math.cos(0.3), s = Math.sin(0.3);
        const o = orientationOf([[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0]]);
        expect(o.code).toBe('RAS');
        expect(o.obliqueDeg).toBeCloseTo(17.19, 1);
    });
});

describe('slice geometry and extraction', () => {
    const ras = orientationOf([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]);
    const vol = loadNifti(buildNifti({ ...base, datatype: 4 }));
    const sp: [number, number, number] = [1, 1, 1];

    it('axial, radiological: R on the left, A on top', () => {
        const g = sliceGeometry('axial', DIMS, ras, sp, 'radiological');
        expect([g.width, g.height, g.fixedAxis]).toEqual([4, 5, 2]);
        expect(g.labels).toEqual(['R', 'L', 'A', 'P']);
        // Screen left column is the most-R voxel (largest i in a RAS volume).
        expect(colToVoxel(g, 0)).toBe(3);
        // Top row is the most anterior (largest j).
        expect(rowToVoxel(g, 0)).toBe(4);
        const out = extractSlice(vol, g, 2, 0, new Float32Array(20));
        expect(out[0]).toBe(200 + 40 + 3);
        expect(out[19]).toBe(200 + 0 + 0);
    });

    it('axial, neurological: R on the right', () => {
        const g = sliceGeometry('axial', DIMS, ras, sp, 'neurological');
        expect(g.labels).toEqual(['L', 'R', 'A', 'P']);
        const out = extractSlice(vol, g, 0, 0, new Float32Array(20));
        expect(out[0]).toBe(40); // i=0 (L), j=4 (A)
    });

    it('coronal and sagittal', () => {
        const c = sliceGeometry('coronal', DIMS, ras, sp, 'radiological');
        expect([c.width, c.height, c.fixedAxis]).toEqual([4, 6, 1]);
        expect(c.labels).toEqual(['R', 'L', 'S', 'I']);
        const co = extractSlice(vol, c, 1, 0, new Float32Array(24));
        expect(co[0]).toBe(500 + 10 + 3); // top row = max k, left = max i

        const s = sliceGeometry('sagittal', DIMS, ras, sp, 'radiological');
        expect([s.width, s.height, s.fixedAxis]).toEqual([5, 6, 0]);
        expect(s.labels).toEqual(['A', 'P', 'S', 'I']);
        const sa = extractSlice(vol, s, 2, 0, new Float32Array(30));
        expect(sa[0]).toBe(500 + 40 + 2); // left = anterior = max j
    });

    it('a flipped (LPI) volume is shown in the same orientation as RAS', () => {
        const lpi = orientationOf([[-1, 0, 0, 0], [0, -1, 0, 0], [0, 0, -1, 0]]);
        const g = sliceGeometry('axial', DIMS, lpi, sp, 'radiological');
        // R is at i=0 now, so screen-left is voxel 0; A is at j=0 → top row is j=0.
        expect(colToVoxel(g, 0)).toBe(0);
        expect(rowToVoxel(g, 0)).toBe(0);
        const out = extractSlice(vol, g, 5, 0, new Float32Array(20));
        expect(out[0]).toBe(500);
    });

    it('a permuted volume uses the right voxel axes and aspect', () => {
        const o = orientationOf([[0, 0, -2, 0], [3, 0, 0, 0], [0, 4, 0, 0]]);
        const spc = voxelSpacing([[0, 0, -2, 0], [3, 0, 0, 0], [0, 4, 0, 0]]);
        const g = sliceGeometry('axial', DIMS, o, spc, 'radiological');
        // x ← k (flipped), y ← i, fixed z ← j
        expect([g.hAxis, g.vAxis, g.fixedAxis]).toEqual([2, 0, 1]);
        expect([g.width, g.height]).toEqual([6, 4]);
        expect([g.pixelW, g.pixelH]).toEqual([2, 3]);
        // Radiological left = R = +x = k decreasing → left column is k=0.
        expect(colToVoxel(g, 0)).toBe(0);
        const out = extractSlice(vol, g, 1, 0, new Float32Array(24));
        // top row = max i (3), left = k 0, j fixed 1.
        expect(out[0]).toBe(0 + 10 + 3);
        expect(out[1]).toBe(100 + 10 + 3);
    });

    it('extracts from the requested volume of a 4D series', () => {
        const v4 = loadNifti(buildNifti({ dim: [4, 5, 6, 2], values: coordValues(4, 5, 6, 2), datatype: 16 }));
        const g = sliceGeometry('axial', DIMS, ras, sp, 'neurological');
        const out = extractSlice(v4, g, 0, 1, new Float32Array(20));
        expect(out[0]).toBe(1000 + 40);
    });
});

describe('stats and rendering', () => {
    it('computes min / max and percentiles with scaling', () => {
        const v = loadNifti(buildNifti({ ...base, datatype: 4, sclSlope: 2 }));
        const s = volumeStats(v, 0);
        expect(s.min).toBe(0);
        expect(s.max).toBe(543 * 2);
        expect(s.p2).toBeGreaterThanOrEqual(0);
        expect(s.p98).toBeLessThanOrEqual(s.max);
        expect(s.p98).toBeGreaterThan(s.p2);
    });

    it('maps through the window and the LUT, NaN transparent', () => {
        const out = new Uint8ClampedArray(16);
        renderScalar(new Float32Array([0, 50, 100, NaN]), 4, 0, 100, buildLut('grayscale'), out);
        expect(Array.from(out.subarray(0, 4))).toEqual([0, 0, 0, 255]);
        expect(out[4]).toBe(128);
        expect(Array.from(out.subarray(8, 12))).toEqual([255, 255, 255, 255]);
        expect(out[15]).toBe(0);
    });

    it('builds the three LUTs', () => {
        expect(Array.from(buildLut('hot').subarray(255 * 3))).toEqual([255, 255, 255]);
        expect(Array.from(buildLut('viridis').subarray(0, 3))).toEqual([0x44, 0x01, 0x54]);
    });

    it('formats values', () => {
        expect(formatValue(12300.4)).toBe('12300');
        expect(formatValue(0.1)).toBe('0.1');
        expect(formatValue(42)).toBe('42');
        expect(formatValue(1e-5)).toBe('1.000e-5');
    });
});
