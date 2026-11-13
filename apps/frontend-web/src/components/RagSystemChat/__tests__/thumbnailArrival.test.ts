import { describe, expect, it } from 'vitest';
import { thumbnailArrivedFor } from '../thumbnailArrival';

describe('thumbnailArrivedFor', () => {
    const watched = new Set(['7']);
    it('answers attributes_changed of a watched inode only', () => {
        expect(thumbnailArrivedFor({ type: 'attributes_changed', ino: 7 }, watched)).toBe(7);
        expect(thumbnailArrivedFor({ type: 'attributes_changed', ino: 8 }, watched)).toBeNull();
        expect(thumbnailArrivedFor({ type: 'file_modified', ino: 7 }, watched)).toBeNull();
    });
});
