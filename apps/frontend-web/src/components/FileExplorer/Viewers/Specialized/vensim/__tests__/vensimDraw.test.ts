import { describe, expect, it } from 'vitest';
import { drawPanels, niceTicks } from '../vensimDraw';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';

describe('Vensim chart ticks (PA-229)', () => {
    it('keeps rounding to the nearest 1-2-5 step', () => {
        expect(niceTicks(0, 100, 4)).toEqual({ ticks: [0, 20, 40, 60, 80, 100], step: 20 });
        expect(niceTicks(0, 1, 100).step).toBe(0.01);
    });

    it('draws a series near 1e16 that moves by a few ulps, and returns', () => {
        // x += st never advanced here: the chart froze, then threw on the array length.
        const times = new Float64Array([1e16, 1e16 + 2, 1e16 + 4]);
        const data = new Float64Array([1e16, 1e16 + 2, 1e16 + 4]);
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        const geometry = drawPanels(ctx, 0, 0, 800, 400, [{ series: [{ key: 'x', name: 'x', data, color: '#fff' }] }], times, { labels: true });
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(geometry).not.toBeNull();
        expect(calls.get('fillText') ?? 0).toBeLessThan(100);
    });
});
