import { useCallback, useEffect, useRef } from 'react';

// Shared 2D canvas viewport: pan with drag / one finger, zoom with wheel or
// two-finger pinch, double click or fit() to frame a bounding box. Used by the
// GDS layout, xschem schematic and Vensim diagram previews so they all feel
// the same as DxfPreview (drag = move, wheel = zoom).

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
        const b = v.bbox;
        if (!b || !Number.isFinite(b[0]) || !Number.isFinite(b[2])) return;
        v.touched = false;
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

        const pos = (e: PointerEvent | WheelEvent): [number, number] => {
            const r = canvas.getBoundingClientRect();
            return [e.clientX - r.left, e.clientY - r.top];
        };
        const pts = new Map<number, [number, number]>();
        let pinch: { d: number; k: number; wx: number; wy: number } | null = null;
        let moved = false;
        let downAt: [number, number] | null = null;
        const minK = () => optionsRef.current.minScale ?? 1e-9;
        const maxK = () => optionsRef.current.maxScale ?? 1e9;
        const clampK = (k: number) => Math.max(minK(), Math.min(maxK(), k));
        const pinchState = () => {
            const a = [...pts.values()];
            const d = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
            const mx = (a[0][0] + a[1][0]) / 2;
            const my = (a[0][1] + a[1][1]) / 2;
            const w = toWorld(v, mx, my);
            return { d: Math.max(d, 1e-6), k: v.k, wx: w[0], wy: w[1] };
        };

        const onDown = (e: PointerEvent) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
            pts.set(e.pointerId, pos(e));
            pinch = pts.size >= 2 ? pinchState() : null;
            moved = false;
            downAt = pos(e);
            canvas.style.cursor = 'grabbing';
        };
        const onMove = (e: PointerEvent) => {
            const p = pos(e);
            if (!pts.has(e.pointerId)) {
                v.mouse = toWorld(v, p[0], p[1]);
                v.mouseScreen = p;
                optionsRef.current.onHover?.(v.mouse, p);
                optionsRef.current.onViewChange?.(v);
                return;
            }
            const prev = pts.get(e.pointerId)!;
            pts.set(e.pointerId, p);
            if (downAt && Math.hypot(p[0] - downAt[0], p[1] - downAt[1]) > 3) moved = true;
            v.touched = true;
            if (pts.size >= 2) {
                const a = [...pts.values()];
                const d = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
                const mx = (a[0][0] + a[1][0]) / 2;
                const my = (a[0][1] + a[1][1]) / 2;
                if (!pinch) pinch = pinchState();
                v.k = clampK(pinch.k * d / pinch.d);
                v.ox = mx - pinch.wx * v.k;
                v.oy = v.yUp ? my + pinch.wy * v.k : my - pinch.wy * v.k;
            } else {
                v.ox += p[0] - prev[0];
                v.oy += p[1] - prev[1];
                v.mouse = toWorld(v, p[0], p[1]);
                v.mouseScreen = p;
            }
            requestDraw();
        };
        const onUp = (e: PointerEvent) => {
            const had = pts.delete(e.pointerId);
            pinch = pts.size >= 2 ? pinchState() : null;
            if (!pts.size) {
                canvas.style.cursor = 'grab';
                if (had && !moved && downAt) {
                    optionsRef.current.onClick?.(toWorld(v, downAt[0], downAt[1]), e);
                }
                downAt = null;
            }
        };
        const onLeave = () => {
            v.mouse = null;
            v.mouseScreen = null;
            optionsRef.current.onHover?.(null, null);
            optionsRef.current.onViewChange?.(v);
        };
        const onDblClick = () => fit();
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const p = pos(e);
            // A trackpad pinch arrives as ctrl+wheel: give it more travel.
            const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
            const nk = clampK(v.k * f);
            v.touched = true;
            v.ox = p[0] - (p[0] - v.ox) * (nk / v.k);
            v.oy = p[1] - (p[1] - v.oy) * (nk / v.k);
            v.k = nk;
            v.mouse = toWorld(v, p[0], p[1]);
            v.mouseScreen = p;
            requestDraw();
        };

        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointercancel', onUp);
        canvas.addEventListener('pointerleave', onLeave);
        canvas.addEventListener('dblclick', onDblClick);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        const ro = new ResizeObserver(resize);
        ro.observe(parent ?? canvas);
        resize();

        return () => {
            ro.disconnect();
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
            canvas.removeEventListener('pointerdown', onDown);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointercancel', onUp);
            canvas.removeEventListener('pointerleave', onLeave);
            canvas.removeEventListener('dblclick', onDblClick);
            canvas.removeEventListener('wheel', onWheel);
        };
    }, [drawNow, fit, requestDraw]);

    return { canvasRef, viewRef, fit, requestDraw, drawNow, centerOn, zoomAt, zoomCenter };
}

export default useCanvasViewport;
