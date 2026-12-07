import React, { useEffect, useMemo, useRef } from 'react';
import { PLOT_INK, rampRgb } from './palette';
import styles from './MatPlot.module.css';

export type PlotData =
    | { mode: 'line'; series: { label: string; values: ArrayLike<number> }[] }
    | { mode: 'heat'; rows: number; cols: number; at: (row: number, col: number) => number };

const W = 640;
const H = 280;
const PAD = { l: 52, r: 12, t: 10, b: 22 };
const MAX_PTS = 1200;

const fmt = (x: number): string => (Number.isFinite(x) ? String(Number(x.toPrecision(4))) : '');

/** The polyline of a series, thinned to at most ~2 points per column (min and max of each bucket) so a million samples stay cheap. */
function thin(values: ArrayLike<number>): { x: number; y: number }[] {
    const n = values.length;
    const out: { x: number; y: number }[] = [];
    if (n <= MAX_PTS) {
        for (let i = 0; i < n; i++) if (Number.isFinite(values[i])) out.push({ x: i, y: values[i] });
        return out;
    }
    const buckets = MAX_PTS / 2;
    for (let b = 0; b < buckets; b++) {
        const from = Math.floor((b * n) / buckets);
        const to = Math.floor(((b + 1) * n) / buckets);
        let lo = Infinity, hi = -Infinity, ilo = from, ihi = from;
        for (let i = from; i < to; i++) {
            const v = values[i];
            if (!Number.isFinite(v)) continue;
            if (v < lo) { lo = v; ilo = i; }
            if (v > hi) { hi = v; ihi = i; }
        }
        if (lo === Infinity) continue;
        const pair = ilo < ihi ? [[ilo, lo], [ihi, hi]] : [[ihi, hi], [ilo, lo]];
        for (const [x, y] of pair) out.push({ x, y });
    }
    return out;
}

const MatPlot: React.FC<{ data: PlotData; ariaLabel: string }> = ({ data, ariaLabel }) => {
    const canvas = useRef<HTMLCanvasElement>(null);

    const line = useMemo(() => {
        if (data.mode !== 'line') return null;
        const lines = data.series.map(s => ({ label: s.label, pts: thin(s.values), n: s.values.length }));
        let y0 = Infinity, y1 = -Infinity, n = 1;
        for (const l of lines) {
            n = Math.max(n, l.n);
            for (const p of l.pts) { if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
        }
        if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
        if (y0 === y1) { y0 -= 1; y1 += 1; }
        return { lines, y0, y1, n };
    }, [data]);

    const heat = useMemo(() => {
        if (data.mode !== 'heat') return null;
        const step = Math.max(1, Math.ceil(Math.max(data.rows, data.cols) / 256));
        const rows = Math.ceil(data.rows / step);
        const cols = Math.ceil(data.cols / step);
        const values = new Float64Array(rows * cols);
        let lo = Infinity, hi = -Infinity;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const v = data.at(r * step, c * step);
                values[r * cols + c] = v;
                if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
            }
        }
        return { rows, cols, values, lo: Number.isFinite(lo) ? lo : 0, hi: Number.isFinite(hi) ? hi : 1 };
    }, [data]);

    useEffect(() => {
        const el = canvas.current;
        if (!el || !heat) return;
        el.width = heat.cols;
        el.height = heat.rows;
        const ctx = el.getContext('2d');
        if (!ctx) return;
        const img = ctx.createImageData(heat.cols, heat.rows);
        const span = heat.hi - heat.lo || 1;
        for (let i = 0; i < heat.values.length; i++) {
            const v = heat.values[i];
            const [r, g, b] = rampRgb((v - heat.lo) / span);
            img.data[i * 4] = r;
            img.data[i * 4 + 1] = g;
            img.data[i * 4 + 2] = b;
            img.data[i * 4 + 3] = Number.isFinite(v) ? 255 : 0;
        }
        ctx.putImageData(img, 0, 0);
    }, [heat]);

    if (heat) {
        return (
            <div className={`vw-scroll ${styles.root}`}>
                <canvas ref={canvas} className={styles.heat} role="img" aria-label={ariaLabel} style={{ aspectRatio: `${heat.cols} / ${heat.rows}` }} />
                <div className={styles.range}>{fmt(heat.lo)} … {fmt(heat.hi)}</div>
            </div>
        );
    }
    if (!line) return null;
    const px = (x: number) => PAD.l + (x / Math.max(1, line.n - 1)) * (W - PAD.l - PAD.r);
    const py = (y: number) => PAD.t + (1 - (y - line.y0) / (line.y1 - line.y0)) * (H - PAD.t - PAD.b);
    const gridY = [0, 0.25, 0.5, 0.75, 1].map(f => line.y0 + f * (line.y1 - line.y0));
    return (
        <div className={`vw-scroll ${styles.root}`}>
            <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
                {gridY.map((y, i) => (
                    <g key={i}>
                        <line className={styles.grid} x1={PAD.l} x2={W - PAD.r} y1={py(y)} y2={py(y)} />
                        <text className={styles.tick} x={PAD.l - 6} y={py(y) + 4} textAnchor="end">{fmt(y)}</text>
                    </g>
                ))}
                <line className={styles.axis} x1={PAD.l} x2={PAD.l} y1={PAD.t} y2={H - PAD.b} />
                <line className={styles.axis} x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
                <text className={styles.tick} x={PAD.l} y={H - 6}>1</text>
                <text className={styles.tick} x={W - PAD.r} y={H - 6} textAnchor="end">{line.n.toLocaleString()}</text>
                {line.lines.map((l, i) => (
                    <polyline
                        key={i}
                        className={styles.line}
                        stroke={PLOT_INK[i % PLOT_INK.length]}
                        points={l.pts.map(p => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(' ')}
                    />
                ))}
            </svg>
            {line.lines.length > 1 && (
                <div className={styles.legend}>
                    {line.lines.map((l, i) => (
                        <span key={i} className={styles.legendItem}>
                            <svg width="14" height="4" aria-hidden="true"><rect width="14" height="4" fill={PLOT_INK[i % PLOT_INK.length]} /></svg>
                            {l.label}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
};

export default MatPlot;
