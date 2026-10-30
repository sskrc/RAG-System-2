// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { useCanvasViewport } from '../useCanvasViewport';

// security-review-2026-10-10.md SD-31: fit() keeps to the same scale bounds as
// zoomAt, so a bounding box of 1e9 does not put the view at a scale the user
// could not reach by zooming.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Api = ReturnType<typeof useCanvasViewport>;

const mountViewport = (opts: { minScale?: number; maxScale?: number }): { api: () => Api; unmount: () => void } => {
    const held: { api?: Api } = {};
    const sink = (a: Api) => { held.api = a; };
    const Probe = ({ out }: { out: (a: Api) => void }) => {
        const a = useCanvasViewport({ ...opts, draw: () => {} });
        useEffect(() => out(a));
        return null;
    };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe out={sink} />));
    return { api: () => held.api as Api, unmount: () => act(() => root.unmount()) };
};

describe('useCanvasViewport fit (SD-31)', () => {
    it('keeps the fit scale within minScale and maxScale', () => {
        const { api, unmount } = mountViewport({ minScale: 0.05, maxScale: 40 });
        api().viewRef.current.w = 1000; api().viewRef.current.h = 700;
        act(() => api().fit([0, 0, 1e9, 1e9]));
        expect(api().viewRef.current.k).toBe(0.05);
        act(() => api().fit([0, 0, 1e-6, 1e-6]));
        expect(api().viewRef.current.k).toBe(40);
        unmount();
    });

    it('uses the wide default bounds when none are given', () => {
        const { api, unmount } = mountViewport({});
        api().viewRef.current.w = 1000; api().viewRef.current.h = 700;
        act(() => api().fit([0, 0, 2e9, 2e9]));
        expect(api().viewRef.current.k).toBeCloseTo(0.88 * 700 / 2e9, 12);
        act(() => api().fit([0, 0, 1e-12, 1e-12]));
        expect(api().viewRef.current.k).toBe(1e9);
        unmount();
    });
});

describe('useCanvasViewport fit releases the user\'s view', () => {
    it('clears touched so the viewer never has to', () => {
        const { api, unmount } = mountViewport({});
        api().viewRef.current.w = 1000; api().viewRef.current.h = 700;
        act(() => api().zoomAt(10, 10, 2));
        expect(api().viewRef.current.touched).toBe(true);
        act(() => api().fit([0, 0, 10, 10]));
        expect(api().viewRef.current.touched).toBe(false);
        unmount();
    });
});
