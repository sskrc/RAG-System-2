import React, { useEffect, useRef } from 'react';
import { useElementSize } from '../../Common/useElementWidth';
import { STAGE } from '../../Common/viewerPalette';
import styles from './ChartCanvas.module.css';

interface ChartCanvasProps {
    /** Paints one frame; coordinates are CSS pixels. The ground is already filled. */
    draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
    label: string;
    /** `wave` is a strip, `chart` a taller plot, `fill` takes the height of its parent. */
    shape: 'wave' | 'chart' | 'fill';
    /** A click or drag across the canvas, as a fraction of its width. */
    onSeek?: (fraction: number) => void;
}

const SHAPE_CLASS = { wave: styles.wave, chart: styles.chart, fill: styles.fill } as const;

/** A canvas that follows its box, repaints when `draw` changes, and reports pointer positions. */
export const ChartCanvas: React.FC<ChartCanvasProps> = ({ draw, label, shape, onSeek }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const { width, height } = useElementSize(hostRef);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || width <= 0 || height <= 0) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = Math.round(width * dpr), H = Math.round(height * dpr);
        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, width, height);
        draw(ctx, width, height);
    }, [draw, width, height]);

    const seekFrom = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!onSeek) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (r.width > 0) onSeek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    };

    return (
        <div ref={hostRef} className={`${styles.host} ${SHAPE_CLASS[shape]}`}>
            <canvas
                ref={canvasRef}
                role="img"
                aria-label={label}
                className={`${styles.canvas}${onSeek ? ` ${styles.seekable}` : ''}`}
                style={{ width: `${width}px`, height: `${height}px` }}
                onPointerDown={(e) => { if (onSeek) { e.currentTarget.setPointerCapture(e.pointerId); seekFrom(e); } }}
                onPointerMove={(e) => { if (e.buttons === 1) seekFrom(e); }}
            />
        </div>
    );
};

export default ChartCanvas;
