import { describe, expect, it } from 'vitest';
import { buildNifti } from './buildNifti';
import { loadNifti } from '../niftiParser';
import { MAX_SLICE_PIXELS, extractSlice, orientationOf, sliceGeometry, sliceStride, strideSize } from '../orientation';
import { renderColor } from '../render';

// security-review-fixes-2026-10-10.md SD-38: a slice has no pixel limit of its own;
// only the volume's bytes were limited.

const ras = orientationOf([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]);

describe('sliceStride (SD-38)', () => {
    it('is 1 for any ordinary slice', () => {
        expect(sliceStride({ width: 512, height: 512 })).toBe(1);
        expect(sliceStride({ width: 2048, height: 2048 })).toBe(1);
    });

    it('keeps the sampled slice within the limit, however flat and wide', () => {
        for (const [w, h] of [[16384, 16384], [32768, 32767], [1 << 20, 1024], [1 << 30, 1], [3001, 2999]]) {
            const s = sliceStride({ width: w, height: h });
            expect(strideSize(w, s) * strideSize(h, s)).toBeLessThanOrEqual(MAX_SLICE_PIXELS);
            // And no coarser than needed.
            if (s > 1) expect(strideSize(w, s - 1) * strideSize(h, s - 1)).toBeGreaterThan(MAX_SLICE_PIXELS);
        }
        expect(sliceStride({ width: 16384, height: 16384 })).toBe(8);
    });
});

describe('extractSlice with a stride (SD-38)', () => {
    const W = 50, H = 30;
    const values = Array.from({ length: W * H }, (_, i) => i);
    const vol = loadNifti(buildNifti({ dim: [W, H, 1], datatype: 8, values }));
    const g = sliceGeometry('axial', [W, H, 1], ras, [1, 1, 1], 'neurological');

    it('keeps every voxel at stride 1', () => {
        const out = extractSlice(vol, g, 0, 0, new Float32Array(W * H));
        expect(out[0]).toBeDefined();
        expect(out.length).toBe(W * H);
    });

    it('takes every third column and row, from the same voxels', () => {
        const full = extractSlice(vol, g, 0, 0, new Float32Array(W * H));
        const sw = strideSize(g.width, 3), sh = strideSize(g.height, 3);
        const small = extractSlice(vol, g, 0, 0, new Float32Array(sw * sh), 3);
        for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
            expect(small[r * sw + c]).toBe(full[r * 3 * g.width + c * 3]);
        }
    });

    it('colour slices sample the same way', () => {
        const rgb = loadNifti(buildNifti({ dim: [W, H, 1], datatype: 128, values: Array.from({ length: W * H * 3 }, (_, i) => i % 251) }));
        const gc = sliceGeometry('axial', [W, H, 1], ras, [1, 1, 1], 'neurological');
        const sw = strideSize(gc.width, 4), sh = strideSize(gc.height, 4);
        const out = new Uint8ClampedArray(sw * sh * 4);
        renderColor(rgb, gc, 0, 0, out, 4);
        expect(out[3]).toBe(255);
        expect(out[(sw * sh - 1) * 4 + 3]).toBe(255);
    });
});
