import { useCallback, useEffect, useRef } from 'react';
import { attachCanvasGestures, type CanvasPoint } from './canvasGestures';

// Shared 2D canvas viewport, the transform layer over `canvasGestures`: pan
// with drag / one finger, zoom with wheel or two-finger pinch, double click
// or fit() to frame a bounding box. Every 2D viewer with a world view (DXF,
// GDS, xschem, KiCad, FITS) uses it, so they all feel the same
// (architecture-review-stage-hooks-2026-10-18.md).

export type Bounds = [number, number, number, number]; // x0, y0, x1, y1 (world)

export interface Viewport2D {
    k: number;
    ox: number;
    oy: number;
    w: number;
    h: number;
    dpr: number;
    yUp: boolean;
    bbox: Bounds | null;
    touched: boolean;
    mouse: [number, number] | null;
    mouseScreen: [number, number] | null;
}

export interface CanvasViewportOptions {
    yUp?: boolean;
    minScale?: number;
    maxScale?: number;
    fitRatio?: number;
    maxFitScale?: number;
    draw: (ctx: CanvasRenderingContext2D, view: Viewport2D) => void;
    onHover?: (world: [number, number] | null, screen: [number, number] | null) => void;
    onClick?: (world: [number, number], e: PointerEvent) => void;
    onViewChange?: (view: Viewport2D) => void;
}

export const toWorld = (v: Viewport2D, sx: number, sy: number): [number, number] =>
    [(sx - v.ox) / v.k, v.yUp ? (v.oy - sy) / v.k : (sy - v.oy) / v.k];

export const toScreen = (v: Viewport2D, wx: number, wy: number): [number, number] =>
    [wx * v.k + v.ox, v.yUp ? v.oy - wy * v.k : wy * v.k + v.oy];

export function useCanvasViewport(options: CanvasViewportOptions) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const optionsRef = useRef(options);
    useEffect(() => { optionsRef.current = options; });

    const viewRef = useRef<Viewport2D>({
        k: 1, ox: 0, oy: 0, w: 1, h: 1, dpr: 1,
        yUp: !!options.yUp, bbox: null, touched: false, mouse: null, mouseScreen: null,
    });
    const rafRef = useRef(0);

    const drawNow = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const v = viewRef.current;
        ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
        optionsRef.current.draw(ctx, v);
        optionsRef.current.onViewChange?.(v);
    }, []);

    const requestDraw = useCallback(() => {
        if (rafRef.current) return;
        rafRef.current = requestAnimationFrame(() => {
            rafRef.current = 0;
            drawNow();
        });
    }, [drawNow]);

    const fit = useCallback((bbox?: Bounds | null) => {
        const v = viewRef.current;
        if (bbox) v.bbox = bbox;
        // Framing is the viewer asking for the whole view back: whatever the
        // user panned or zoomed no longer counts, so callers never reset it.
        v.touched = false;
        const b = v.bbox;
        if (!b || !Number.isFinite(b[0]) || !Number.isFinite(b[2])) return;
        const bw = Math.max(b[2] - b[0], 1e-9);
        const bh = Math.max(b[3] - b[1], 1e-9);
        const ratio = optionsRef.current.fitRatio ?? 0.88;
        let k = ratio * Math.min(v.w / bw, v.h / bh);
        const maxFit = optionsRef.current.maxFitScale;
        if (maxFit !== undefined) k = Math.min(k, maxFit);
        // The same bounds as zoomAt: a bounding box 1e9 wide must not put the
        // view at a scale the user could never reach by zooming (SD-31).
        v.k = Math.max(optionsRef.current.minScale ?? 1e-9, Math.min(optionsRef.current.maxScale ?? 1e9, k));
        const cx = (b[0] + b[2]) / 2;
        const cy = (b[1] + b[3]) / 2;
        v.ox = v.w / 2 - cx * v.k;
        v.oy = v.yUp ? v.h / 2 + cy * v.k : v.h / 2 - cy * v.k;
        drawNow();
    }, [drawNow]);

    const centerOn = useCallback((wx: number, wy: number, scale?: number) => {
        const v = viewRef.current;
        if (scale !== undefined) v.k = scale;
        v.ox = v.w / 2 - wx * v.k;
        v.oy = v.yUp ? v.h / 2 + wy * v.k : v.h / 2 - wy * v.k;
        v.touched = true;
        requestDraw();
    }, [requestDraw]);

    const zoomAt = useCallback((sx: number, sy: number, factor: number) => {
        const v = viewRef.current;
        const minK = optionsRef.current.minScale ?? 1e-9;
        const maxK = optionsRef.current.maxScale ?? 1e9;
        const nk = Math.max(minK, Math.min(maxK, v.k * factor));
        v.ox = sx - (sx - v.ox) * (nk / v.k);
        v.oy = sy - (sy - v.oy) * (nk / v.k);
        v.k = nk;
        v.touched = true;
        requestDraw();
    }, [requestDraw]);

    const zoomCenter = useCallback((factor: number) => {
        const v = viewRef.current;
        zoomAt(v.w / 2, v.h / 2, factor);
    }, [zoomAt]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const parent = canvas.parentElement;
        const v = viewRef.current;

        const resize = () => {
            const r = canvas.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            if (r.width < 2 || r.height < 2) return;
            v.w = r.width; v.h = r.height; v.dpr = dpr;
            canvas.width = Math.round(r.width * dpr);
            canvas.height = Math.round(r.height * dpr);
            if (v.bbox && !v.touched) fit();
            else drawNow();
        };

        const clampK = (k: number) => Math.max(optionsRef.current.minScale ?? 1e-9, Math.min(optionsRef.current.maxScale ?? 1e9, k));
        // Zoom by `factor` keeping the world point under `at` where it is.
        const zoomAround = (factor: number, [sx, sy]: CanvasPoint) => {
            const nk = clampK(v.k * factor);
            v.ox = sx - (sx - v.ox) * (nk / v.k);
            v.oy = sy - (sy - v.oy) * (nk / v.k);
            v.k = nk;
        };
        const pointAt = (at: CanvasPoint | null) => {
            v.mouse = at ? toWorld(v, at[0], at[1]) : null;
            v.mouseScreen = at;
        };
        const detachGestures = attachCanvasGestures(canvas, () => ({
            onPan: (dx, dy, at) => {
                v.touched = true;
                v.ox += dx;
                v.oy += dy;
                pointAt(at);
                requestDraw();
            },
            onPinch: (factor, center, dx, dy) => {
                v.touched = true;
                v.ox += dx;
                v.oy += dy;
                zoomAround(factor, center);
                requestDraw();
            },
            onWheel: (factor, at) => {
                v.touched = true;
                zoomAround(factor, at);
                pointAt(at);
                requestDraw();
            },
            onHover: (at) => {
                pointAt(at);
                optionsRef.current.onHover?.(v.mouse, at);
                optionsRef.current.onViewChange?.(v);
            },
            onClick: (at, event) => optionsRef.current.onClick?.(toWorld(v, at[0], at[1]), event),
            onDoubleClick: () => fit(),
            onDragChange: (dragging) => { canvas.style.cursor = dragging ? 'grabbing' : 'grab'; },
        }));

        const ro = new ResizeObserver(resize);
        ro.observe(parent ?? canvas);
        resize();

        return () => {
            ro.disconnect();
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
            detachGestures();
        };
    }, [drawNow, fit, requestDraw]);

    return { canvasRef, viewRef, fit, requestDraw, drawNow, centerOn, zoomAt, zoomCenter };
}

export default useCanvasViewport;
