import React, { useEffect, useMemo, useRef } from 'react';
import { useElementSize } from '../../Common/useElementWidth';
import { attachCanvasGestures, type CanvasPoint } from '../../Common/canvasGestures';
import styles from './PlotCanvas.module.css';

interface PlotCanvasProps {
    ariaLabel: string;
    /** Paints the plot; runs again whenever its identity (or the size) changes. */
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    /** Paints the cursor on a second layer, so moving it does not redraw the plot. */
    drawOverlay?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    onPan: (dx: number, dy: number, at: CanvasPoint) => void;
    onZoom: (factor: number, at: CanvasPoint, event: WheelEvent | null) => void;
    onHover: (at: CanvasPoint | null) => void;
    onReset: () => void;
}

function useLayer(draw: ((ctx: CanvasRenderingContext2D, w: number, h: number) => void) | undefined, size: { w: number; h: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const cv = ref.current;
        if (!cv || size.w < 2 || size.h < 2) return;
        const dpr = window.devicePixelRatio || 1;
        const pw = Math.round(size.w * dpr), ph = Math.round(size.h * dpr);
        if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size.w, size.h);
        draw?.(ctx, size.w, size.h);
    }, [draw, size]);
    return ref;
}

const PlotCanvas: React.FC<PlotCanvasProps> = ({ ariaLabel, draw, drawOverlay, onPan, onZoom, onHover, onReset }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const box = useElementSize(hostRef);
    const size = useMemo(() => ({ w: box.width, h: box.height }), [box.width, box.height]);
    const handlers = useRef({ onPan, onZoom, onHover, onReset });
    useEffect(() => { handlers.current = { onPan, onZoom, onHover, onReset }; });

    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        return attachCanvasGestures(el, () => ({
            onPan: (dx, dy, at) => handlers.current.onPan(dx, dy, at),
            onPinch: (factor, center, dx, dy) => { handlers.current.onPan(dx, dy, center); handlers.current.onZoom(factor, center, null); },
            onWheel: (factor, at, event) => handlers.current.onZoom(factor, at, event),
            onHover: at => handlers.current.onHover(at),
            onDoubleClick: () => handlers.current.onReset(),
        }));
    }, []);

    const plotRef = useLayer(draw, size);
    const overlayRef = useLayer(drawOverlay, size);
    return (
        <div ref={hostRef} className={styles.host} role="img" aria-label={ariaLabel}>
            <canvas ref={plotRef} className={styles.layer} />
            <canvas ref={overlayRef} className={`${styles.layer} ${styles.overlay}`} />
        </div>
    );
};

export default PlotCanvas;
