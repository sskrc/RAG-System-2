import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'fflate';
import { buildNifti, coordValues } from './buildNifti';
import { fetchNiftiBytes } from '../fetchNifti';
import { InflateTooLargeError } from '../gzip';
import { NiftiError, loadNifti, voxelValue } from '../niftiParser';
import { FAKE_CHUNK, bytesFile, serveFile } from '../../../../../../lib/__tests__/fakeRangeServer';

const vol = () => buildNifti({ dim: [4, 5, 6], datatype: 4, values: coordValues(4, 5, 6), pixdim: [1, 2, 2, 2] });
const concat = (a: Uint8Array, b: Uint8Array) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const served = (log: { served: number }[]) => log.reduce((s, r) => s + r.served, 0);

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('fetchNiftiBytes (PA-211)', () => {
    it('reads a .nii only as far as the voxel data, not the bytes after it', async () => {
        const raw = vol();
        const log = serveFile(bytesFile(concat(raw, new Uint8Array(8 << 20))));
        const bytes = await fetchNiftiBytes('/api/fs/files/x');
        expect(bytes.length).toBe(raw.length);
        expect(voxelValue(loadNifti(bytes), 3, 4, 5)).toBe(543);
        expect(served(log)).toBeLessThanOrEqual(raw.length + FAKE_CHUNK);
    });

    it('inflates a .nii.gz on the way', async () => {
        const raw = vol();
        serveFile(bytesFile(gzipSync(raw)));
        const progress: number[] = [];
        const bytes = await fetchNiftiBytes('/api/fs/files/x', { onInflate: n => progress.push(n) });
        expect(bytes.length).toBe(raw.length);
        expect(voxelValue(loadNifti(bytes), 3, 4, 5)).toBe(543);
        expect(progress.length).toBeGreaterThan(0);
    });

    it('refuses an oversized volume after its header, without downloading it', async () => {
        // A header claiming 4096^3 int16 voxels (128 GiB), followed by 32 MiB of data.
        const header = buildNifti({ dim: [1, 1, 1], datatype: 4, values: [0] });
        const dv = new DataView(header.buffer);
        dv.setInt16(42, 4096, true);
        dv.setInt16(44, 4096, true);
        dv.setInt16(46, 4096, true);
        const file = concat(header, new Uint8Array(32 << 20));
        for (const body of [file, gzipSync(file, { level: 1 })]) {
            const log = serveFile(bytesFile(body));
            await expect(fetchNiftiBytes('/api/fs/files/x')).rejects.toSatisfy(
                (e: unknown) => e instanceof NiftiError && e.code === 'TOO_LARGE',
            );
            expect(served(log)).toBeLessThanOrEqual(2 * FAKE_CHUNK);
            vi.unstubAllGlobals();
        }
    });

    it('stops inflating a gzip bomb at the limit', async () => {
        // Not a NIfTI header at all would be refused at once; this one is a
        // valid header whose data runs past the limit.
        const raw = buildNifti({ dim: [64, 64, 64], datatype: 4, values: new Array(64 * 64 * 64).fill(1) });
        serveFile(bytesFile(gzipSync(raw)));
        await expect(fetchNiftiBytes('/api/fs/files/x', { limit: 1 << 16 })).rejects.toBeInstanceOf(InflateTooLargeError);
    });

    it('refuses what is not NIfTI after the first bytes', async () => {
        const log = serveFile(bytesFile(new Uint8Array(16 << 20).fill(65)));
        await expect(fetchNiftiBytes('/api/fs/files/x')).rejects.toSatisfy(
            (e: unknown) => e instanceof NiftiError && e.code === 'NOT_NIFTI',
        );
        expect(served(log)).toBeLessThanOrEqual(FAKE_CHUNK);
    });
});
