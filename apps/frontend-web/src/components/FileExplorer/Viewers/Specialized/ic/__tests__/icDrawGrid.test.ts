import { describe, expect, it } from 'vitest';
import { drawLayout } from '../icDraw';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';
import type { Viewport2D } from '../../../Common/useCanvasViewport';

// security-review-2026-10-10.md SD-31: the layout grid is counted by index.

const view = (k: number, ox: number, oy: number): Viewport2D => ({
    k, ox, oy, w: 1000, h: 700, dpr: 1, yUp: true, bbox: null, touched: false, mouse: null, mouseScreen: null,
});
const empty = { layers: new Map(), buckets: new Map() };

describe('GDS layout grid (SD-31)', () => {
    it('draws a few dozen grid lines of an ordinary view', () => {
        const { ctx, calls } = countingContext();
        drawLayout(ctx, view(1, 500, 350), empty);
        expect(calls.get('moveTo') ?? 0).toBeGreaterThan(2);
        expect(calls.get('moveTo') ?? 0).toBeLessThan(100);
    });

    it('returns on a view a few ulps wide at 1e20', () => {
        // x ~ 1e20 at k 0.025: step 5000 < ulp/2 (8192) and `x += step` stayed put.
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        drawLayout(ctx, view(0.025, -1e20 * 0.025, 1e20 * 0.025), empty);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(calls.get('moveTo') ?? 0).toBeLessThan(2100);
    });
});
