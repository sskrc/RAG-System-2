import { describe, expect, it } from 'vitest';
import { arrayMax, arrayMin } from '../arrayExtent';

describe('arrayMax / arrayMin', () => {
    it('agrees with Math.max / Math.min on ordinary input', () => {
        const cases: number[][] = [[], [3], [1, 5, 2], [-1, -7], [Infinity, 1], [2, NaN, 3], [NaN]];
        for (const values of cases) {
            expect(Object.is(arrayMax(values), Math.max(...values))).toBe(true);
            expect(Object.is(arrayMin(values), Math.min(...values))).toBe(true);
        }
    });

    it('reads typed arrays and picks a field', () => {
        expect(arrayMax(new Uint8Array([4, 40, 9]))).toBe(40);
        expect(arrayMin(new Float64Array([4, -2.5]))).toBe(-2.5);
        const notes = [{ t: 1, d: 2 }, { t: 5, d: 1 }];
        expect(arrayMax(notes, n => n.t + n.d)).toBe(6);
        expect(arrayMin(notes, (n, i) => n.t * 10 + i)).toBe(10);
    });

    it('handles more values than fit on the stack as arguments', () => {
        // Math.max(...values) throws RangeError somewhere above ~125 000.
        const values = new Float64Array(2_000_000).map((_, i) => (i * 7919) % 1_000_003);
        expect(() => Math.max(...values)).toThrow(RangeError);
        expect(arrayMax(values)).toBe(1_000_002);
        expect(arrayMin(values)).toBe(0);
    });
});
