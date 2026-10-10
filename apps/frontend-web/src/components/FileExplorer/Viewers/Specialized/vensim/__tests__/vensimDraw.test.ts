import { describe, expect, it } from 'vitest';
import { drawDiagram, drawPanels, gridDots, niceTicks, type DiagramDrawState } from '../vensimDraw';
import type { Viewport2D } from '../../../Common/useCanvasViewport';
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

describe('Vensim background grid (SD-31)', () => {
    const view = (k: number, ox: number, oy: number, w = 1000, h = 700): Viewport2D => ({
        k, ox, oy, w, h, dpr: 1, yUp: false, bbox: null, touched: false, mouse: null, mouseScreen: null,
    });

    it('keeps the 50 and 100 unit steps of an ordinary view', () => {
        const near = gridDots(view(1, 0, 0));
        expect(near.xs.slice(0, 3)).toEqual([0, 50, 100]);
        const far = gridDots(view(0.5, 0, 0));
        expect(far.xs.slice(0, 3)).toEqual([0, 100, 200]);
    });

    it('draws a bounded number of dots when a diagram 1e9 wide is fitted', () => {
        // The fit scale of a 1e9 wide bounding box is ~1e-6: the old loop ran 1e9 / 100 times per axis.
        const g = gridDots(view(1e-6, 500, 350));
        expect(g.xs.length).toBeLessThanOrEqual(400);
        expect(g.ys.length).toBeLessThanOrEqual(400);
        expect(g.xs.length * g.ys.length).toBeLessThan(200_000);
        // Closer than 8 px would only paint a smear: the step is widened instead.
        expect(g.xs.length).toBeLessThan(1000 / 8 + 2);
    });

    it('returns on a view whose bounds are a few ulps apart', () => {
        // x += 100 did not advance past 1e19.
        const g = gridDots(view(0.44, -1e19 * 0.44, 0, 1000, 700));
        expect(g.xs.length).toBeLessThanOrEqual(400);
    });

    it('draws a diagram zoomed far out in bounded time', () => {
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        drawDiagram(ctx, view(1e-8, 0, 0), {
            model: { vars: new Map(), views: [{ name: 'v', objs: [], byId: new Map() }] }, viewIdx: 0,
            sc: null, cursor: 0, sel: null, hover: null, showSpark: false, showVals: false,
            emptyText: '', noSketchText: '', pendingText: '',
        } as unknown as DiagramDrawState);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(calls.get('fillRect') ?? 0).toBeLessThan(200_000);
    });
});
