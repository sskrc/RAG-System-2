import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { GeoFeat } from './types';
import { PLAN_COLORS } from './palette';
import styles from './GeoPlanView.module.css';

/**
 * A map with no basemap: the coordinates are metres of a system this viewer
 * cannot place on the earth (or the file never names one), so the geometry is
 * drawn as a plan, north up, scaled to fit.
 */
const GeoPlanView: React.FC<{ features: GeoFeat[] }> = ({ features }) => {
    const { t } = useTranslation();
    const view = useMemo(() => {
        let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
        for (const f of features) for (const p of f.points) {
            if (p.lon < x0) x0 = p.lon; if (p.lon > x1) x1 = p.lon;
            if (p.lat < y0) y0 = p.lat; if (p.lat > y1) y1 = p.lat;
        }
        if (!Number.isFinite(x0)) return null;
        const w = x1 - x0 || 1;
        const h = y1 - y0 || 1;
        const pad = Math.max(w, h) * 0.06;
        return { x0: x0 - pad, y0: y0 - pad, w: w + pad * 2, h: h + pad * 2, width: w, height: h };
    }, [features]);
    if (!view) return null;
    const px = (x: number) => x - view.x0;
    const py = (y: number) => view.h - (y - view.y0); // north up
    const unit = Math.max(view.w, view.h);
    const dot = unit * 0.006;
    const labelled = features.filter(f => f.points.length === 1).length <= 60;
    const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(1)} m`);
    return (
        <div className={styles.plan}>
            <svg viewBox={`0 0 ${view.w} ${view.h}`} className={styles.planSvg} role="img" aria-label={t('preview.geoExtra.plan')}>
                {features.map((f, i) => {
                    const color = PLAN_COLORS[i % PLAN_COLORS.length];
                    if (f.points.length === 1) {
                        const p = f.points[0];
                        return (
                            <g key={f.id}>
                                <circle cx={px(p.lon)} cy={py(p.lat)} r={dot} fill={color} />
                                {labelled && f.name && <text x={px(p.lon) + dot * 1.6} y={py(p.lat)} fontSize={dot * 3} className={styles.planLabel}>{f.name}</text>}
                            </g>
                        );
                    }
                    const pts = f.points.map(p => `${px(p.lon)},${py(p.lat)}`).join(' ');
                    return f.kind === 'polygon'
                        ? <polygon key={f.id} points={pts} fill={color} fillOpacity={0.18} stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                        : <polyline key={f.id} points={pts} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />;
                })}
            </svg>
            <div className={styles.planScale}>
                {fmt(view.width)} x {fmt(view.height)}
            </div>
        </div>
    );
};

export default GeoPlanView;
