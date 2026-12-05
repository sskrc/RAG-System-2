import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GeoSeries } from './types';
import { SERIES_COLORS } from './palette';
import styles from './GeoSeriesChart.module.css';

const W = 640;
const H = 96;

const formatX = (kind: GeoSeries['xKind'], x: number): string => {
    if (kind === 'distance') return x >= 1000 ? `${(x / 1000).toFixed(2)} km` : `${Math.round(x)} m`;
    if (kind === 'time') {
        const s = Math.round(x);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const sec = s % 60;
        return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
    }
    return `#${Math.round(x)}`;
};

const formatY = (y: number): string => (Math.abs(y) >= 100 ? String(Math.round(y)) : y.toFixed(1));

const Chart: React.FC<{ series: GeoSeries; color: string }> = ({ series, color }) => {
    const { t } = useTranslation();
    const [hover, setHover] = useState<number | null>(null);
    const geom = useMemo(() => {
        const n = series.xs.length;
        const x0 = series.xs[0];
        const x1 = series.xs[n - 1];
        let lo = Infinity;
        let hi = -Infinity;
        for (const y of series.ys) { if (y < lo) lo = y; if (y > hi) hi = y; }
        const spanY = hi - lo || 1;
        const spanX = x1 - x0 || 1;
        const px = (x: number) => ((x - x0) / spanX) * W;
        const py = (y: number) => H - 6 - ((y - lo) / spanY) * (H - 12);
        const points = series.xs.map((x, i) => `${px(x).toFixed(1)},${py(series.ys[i]).toFixed(1)}`).join(' ');
        return { lo, hi, px, py, points, x0, spanX };
    }, [series]);

    const onMove = (event: React.PointerEvent<SVGSVGElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0) return;
        const x = geom.x0 + ((event.clientX - rect.left) / rect.width) * geom.spanX;
        // Nearest sample by bisection: the xs are ascending.
        let a = 0;
        let b = series.xs.length - 1;
        while (b - a > 1) { const m = (a + b) >> 1; if (series.xs[m] < x) a = m; else b = m; }
        setHover(Math.abs(series.xs[a] - x) <= Math.abs(series.xs[b] - x) ? a : b);
    };

    const label = t(`preview.geoExtra.series.${series.labelKey}`);
    return (
        <figure className={styles.chart}>
            <figcaption className={styles.chartCaption}>
                <span className={styles.swatch} style={{ background: color }} />
                <strong>{label}</strong>
                <span className={styles.chartRange}>
                    {formatY(geom.lo)} - {formatY(geom.hi)} {series.unit}
                </span>
                {hover != null && (
                    <span className={styles.chartReadout}>
                        {formatX(series.xKind, series.xs[hover])}: {formatY(series.ys[hover])} {series.unit}
                    </span>
                )}
            </figcaption>
            <svg
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                className={styles.chartSvg}
                role="img"
                aria-label={label}
                onPointerMove={onMove}
                onPointerLeave={() => setHover(null)}
            >
                <line x1={0} x2={W} y1={H - 6} y2={H - 6} className={styles.axis} />
                <polyline points={geom.points} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                {hover != null && (
                    <line
                        x1={geom.px(series.xs[hover])}
                        x2={geom.px(series.xs[hover])}
                        y1={0}
                        y2={H}
                        className={styles.cursor}
                        vectorEffect="non-scaling-stroke"
                    />
                )}
            </svg>
            <div className={styles.chartAxisLabels}>
                <span>{formatX(series.xKind, series.xs[0])}</span>
                <span>{formatX(series.xKind, series.xs[series.xs.length - 1])}</span>
            </div>
        </figure>
    );
};

const GeoSeriesChart: React.FC<{ series: GeoSeries[] }> = ({ series }) => (
    <div className={styles.charts}>
        {series.map((s, i) => <Chart key={s.id} series={s} color={SERIES_COLORS[i % SERIES_COLORS.length]} />)}
    </div>
);

export default GeoSeriesChart;
