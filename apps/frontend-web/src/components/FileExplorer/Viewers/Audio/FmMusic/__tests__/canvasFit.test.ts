import { describe, expect, it } from 'vitest';
import { fitCanvas } from '../canvasFit';

describe('fitCanvas', () => {
    it('makes the backing store one pixel per device pixel, and says it did', () => {
        const canvas = { width: 300, height: 150 };
        expect(fitCanvas(canvas, 878, 154, 1)).toEqual({ dpr: 1, resized: true });
        expect(canvas).toEqual({ width: 878, height: 154 });
        expect(fitCanvas(canvas, 878, 154, 2)).toEqual({ dpr: 2, resized: true });
        expect(canvas).toEqual({ width: 1756, height: 308 });
    });

    it('leaves a store that is right alone (setting a canvas size blanks it)', () => {
        const canvas = { width: 1756, height: 308 };
        expect(fitCanvas(canvas, 878, 154, 2).resized).toBe(false);
        expect(fitCanvas(canvas, 878, 154, 2).resized).toBe(false);
    });

    it('follows the ratio alone: the same CSS size at another ratio is another store', () => {
        const canvas = { width: 0, height: 0 };
        fitCanvas(canvas, 100, 40, 1);
        expect(fitCanvas(canvas, 100, 40, 1.5)).toEqual({ dpr: 1.5, resized: true });
        expect(canvas).toEqual({ width: 150, height: 60 });
        expect(fitCanvas(canvas, 100, 40, 1).resized).toBe(true);
    });

    it('follows the size alone', () => {
        const canvas = { width: 0, height: 0 };
        fitCanvas(canvas, 100, 40, 2);
        expect(fitCanvas(canvas, 120, 40, 2).resized).toBe(true);
        expect(fitCanvas(canvas, 120, 50, 2).resized).toBe(true);
    });

    it('does not go past 2x, and takes a ratio that is not a number as 1', () => {
        const canvas = { width: 0, height: 0 };
        expect(fitCanvas(canvas, 100, 40, 3).dpr).toBe(2);
        expect(fitCanvas(canvas, 100, 40, 0).dpr).toBe(1);
        expect(fitCanvas(canvas, 100, 40, Number.NaN).dpr).toBe(1);
    });
});
