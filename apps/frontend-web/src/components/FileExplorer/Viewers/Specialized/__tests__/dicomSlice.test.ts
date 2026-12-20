import { describe, expect, it } from 'vitest';
import { sliceDimension } from '../dicomSlice';

// chat-view-file-as-image-remaining-2026-12-01.md R1: the slice asked is along the dimension that has them.
describe('the dimension of a DICOM\'s slices', () => {
    it('is the frames\' of a multi-frame file, which DWV puts past the one it scrolls', () => {
        expect(sliceDimension(2, [128, 128, 1, 3])).toBe(3);
    });

    it('is the scrolled one when that has the slices', () => {
        expect(sliceDimension(2, [128, 128, 40])).toBe(2);
        expect(sliceDimension(2, [128, 128, 40, 5])).toBe(2);
    });

    it('is none for a single image, and never one of the plane\'s', () => {
        expect(sliceDimension(2, [128, 128, 1])).toBeUndefined();
        expect(sliceDimension(0, [128, 128, 1])).toBeUndefined();
    });
});
