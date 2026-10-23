import { describe, expect, it } from 'vitest';
import { nextSpeed, wrapStep } from '../useFramePlayback';

describe('wrapStep', () => {
    it('wraps at both ends', () => {
        expect(wrapStep(3, 1, 4)).toBe(0);
        expect(wrapStep(0, -1, 4)).toBe(3);
        expect(wrapStep(1, 1, 4)).toBe(2);
    });

    it('stays at 0 with nothing to show', () => {
        expect(wrapStep(0, 1, 0)).toBe(0);
    });
});

describe('nextSpeed', () => {
    it('cycles 1×, 2×, 0.5×', () => {
        expect(nextSpeed(1)).toBe(2);
        expect(nextSpeed(2)).toBe(0.5);
        expect(nextSpeed(0.5)).toBe(1);
    });
});
