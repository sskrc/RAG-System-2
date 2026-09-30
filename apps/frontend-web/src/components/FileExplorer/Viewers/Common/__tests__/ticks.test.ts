import { describe, expect, it } from 'vitest';
import { MAX_TICKS, niceStep, niceTicks, tickValues } from '../ticks';

const ulp = (x: number) => {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setFloat64(0, x);
    buf.setBigUint64(0, buf.getBigUint64(0) + 1n);
    return buf.getFloat64(0) - x;
};

describe('tickValues', () => {
    it('lists the multiples of the step in the range, with 0 snapped', () => {
        expect(tickValues(0, 10, 2)).toEqual([0, 2, 4, 6, 8, 10]);
        expect(tickValues(-0.3, 0.3, 0.1).map(v => +v.toFixed(10))).toEqual([-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3]);
        expect(tickValues(-0.3, 0.3, 0.1)[3]).toBe(0);
        expect(tickValues(1.5, 1.7, 1)).toEqual([]);
    });

    it('returns nothing for a bad step or range', () => {
        expect(tickValues(0, 1, 0)).toEqual([]);
        expect(tickValues(0, 1, -1)).toEqual([]);
        expect(tickValues(0, 1, NaN)).toEqual([]);
        expect(tickValues(0, Infinity, 1)).toEqual([]);
        expect(tickValues(2, 1, 1)).toEqual([]);
    });

    it('gives one tick for a step below the float spacing (PA-206, PA-229, PA-235)', () => {
        // `v += step` never moved here: the loop pushed until the tab ran out of memory.
        expect(tickValues(1e16, 1e16 + 4, 0.5)).toHaveLength(1);
        expect(tickValues(6000, 6000 + 2 * ulp(6000), 1e-13)).toHaveLength(1);
    });

    it('caps the count', () => {
        expect(tickValues(0, 1e9, 1)).toHaveLength(MAX_TICKS);
        expect(tickValues(0, 1e9, 1, 10)).toHaveLength(10);
    });
});

describe('niceStep / niceTicks', () => {
    it('rounds up or to the nearest 1-2-5 step', () => {
        expect([0.7, 1, 1.2, 2, 2.1, 5, 6].map(v => niceStep(v))).toEqual([1, 1, 2, 2, 5, 5, 10]);
        expect([1.2, 1.6, 2.9, 3.1, 6.9, 7.2].map(v => niceStep(v, 'nearest'))).toEqual([1, 2, 2, 5, 5, 10]);
        expect(niceStep(0)).toBe(0);
        expect(niceStep(Infinity)).toBe(0);
        expect(niceStep(5e-324)).toBe(0);
    });

    it('makes about `count` ticks', () => {
        expect(niceTicks(0, 10, 5)).toEqual({ ticks: [0, 2, 4, 6, 8, 10], step: 2 });
        expect(niceTicks(3, 3, 5)).toEqual({ ticks: [3], step: 0 });
        expect(niceTicks(-Infinity, 0, 5).ticks).toEqual([]);
    });

    it('returns for ranges a few ulps wide, at any magnitude', () => {
        for (const x of [1e9, 6000, 1e16, 1.1e15, -1e300]) {
            const t0 = performance.now();
            const r = niceTicks(x, x + 3 * ulp(x), 8);
            expect(performance.now() - t0).toBeLessThan(20);
            expect(r.ticks.length).toBeLessThanOrEqual(MAX_TICKS);
        }
    });
});
