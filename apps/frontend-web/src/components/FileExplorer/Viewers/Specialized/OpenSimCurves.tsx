import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementSize } from '../Common/useElementWidth';
import type { MotionTable } from './model3dExtra/opensim';
import { OPENSIM_SERIES } from './model3dExtra/opensimPalette';
import styles from './OpenSimCurves.module.css';

const MARGIN = { left: 48, right: 12, top: 8, bottom: 22 };
const MAX_LIST = 600;

const nice = (x: number) => String(+x.toPrecision(3));

/** A column as the points to draw: at most two per pixel (the lowest and the highest of each stretch). */
function decimate(table: MotionTable, col: number, px: number, x: (t: number) => number, y: (v: number) => number): string {
    const v = table.data[col];
    const n = table.rows;
    const out: string[] = [];
    const buckets = Math.max(1, Math.floor(px));
    const per = Math.max(1, Math.ceil(n / buckets));
    for (let i = 0; i < n; i += per) {
        let lo = Infinity, hi = -Infinity, loAt = i, hiAt = i;
        for (let k = i; k < Math.min(n, i + per); k++) {
            const a = v[k];
            if (Number.isNaN(a)) continue;
            if (a < lo) { lo = a; loAt = k; }
            if (a > hi) { hi = a; hiAt = k; }
        }
        if (lo === Infinity) continue;
        const [first, second] = loAt <= hiAt ? [loAt, hiAt] : [hiAt, loAt];
        out.push(`${x(table.time[first]).toFixed(1)},${y(v[first]).toFixed(1)}`);
        if (second !== first) out.push(`${x(table.time[second]).toFixed(1)},${y(v[second]).toFixed(1)}`);
    }
    return out.join(' ');
}

const OpenSimCurves: React.FC<{ table: MotionTable }> = ({ table }) => {
    const { t } = useTranslation();
    const plotRef = useRef<HTMLDivElement>(null);
    const { width, height } = useElementSize(plotRef);
    const [picked, setPicked] = useState<number[]>(() => table.names.slice(0, 3).map((_, i) => i));

    const w = Math.max(0, width), h = Math.max(0, height);
    const t0 = table.time[0], t1 = table.time[table.rows - 1];
    const geometry = useMemo(() => {
        let lo = Infinity, hi = -Infinity;
        for (const c of picked) {
            for (const a of table.data[c]) {
                if (Number.isNaN(a)) continue;
                if (a < lo) lo = a;
                if (a > hi) hi = a;
            }
        }
        if (lo === Infinity) { lo = 0; hi = 1; }
        if (lo === hi) { lo -= 1; hi += 1; }
        return { lo, hi };
    }, [picked, table]);

    const innerW = w - MARGIN.left - MARGIN.right, innerH = h - MARGIN.top - MARGIN.bottom;
    const x = (time: number) => MARGIN.left + (t1 > t0 ? ((time - t0) / (t1 - t0)) * innerW : 0);
    const y = (v: number) => MARGIN.top + (1 - (v - geometry.lo) / (geometry.hi - geometry.lo)) * innerH;

    const toggle = (i: number) => setPicked(p => (p.includes(i) ? p.filter(k => k !== i) : [...p, i]));
    const unit = table.inDegrees === null ? '' : t(table.inDegrees ? 'preview.opensim.degrees' : 'preview.opensim.radians');
    const shown = table.names.slice(0, MAX_LIST);

    return (
        <div className={styles.pane}>
            <div className={styles.list}>
                {shown.map((name, i) => {
                    const on = picked.includes(i);
                    return (
                        <button key={i} type="button" className={styles.item} aria-pressed={on} title={name} onClick={() => toggle(i)}>
                            <span className={styles.swatch} style={{ background: on ? OPENSIM_SERIES[picked.indexOf(i) % OPENSIM_SERIES.length] : 'transparent' }} />
                            <span className="ui-text-ellipsis">{name}</span>
                        </button>
                    );
                })}
            </div>
            <div className={styles.main}>
                <div className={styles.meta}>
                    {[
                        table.name,
                        t('preview.opensim.rows', { count: table.rows }),
                        t('preview.opensim.columns', { count: table.names.length }),
                        unit,
                        table.skipped > 0 ? t('preview.opensim.skipped', { count: table.skipped }) : '',
                        table.cappedRows || table.cappedColumns ? t('preview.opensim.truncated') : '',
                    ].filter(Boolean).join(' · ')}
                </div>
                <div ref={plotRef} className={styles.plot}>
                    {w > 0 && h > 0 && innerW > 0 && innerH > 0 && (
                        <svg className={styles.svg} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={t('preview.opensim.plot')}>
                            <line className={styles.axis} x1={MARGIN.left} y1={MARGIN.top} x2={MARGIN.left} y2={MARGIN.top + innerH} />
                            <line className={styles.axis} x1={MARGIN.left} y1={MARGIN.top + innerH} x2={MARGIN.left + innerW} y2={MARGIN.top + innerH} />
                            <text className={styles.tick} x={MARGIN.left - 4} y={MARGIN.top + 8} textAnchor="end">{nice(geometry.hi)}</text>
                            <text className={styles.tick} x={MARGIN.left - 4} y={MARGIN.top + innerH} textAnchor="end">{nice(geometry.lo)}</text>
                            <text className={styles.tick} x={MARGIN.left} y={h - 6}>{nice(t0)}</text>
                            <text className={styles.tick} x={MARGIN.left + innerW} y={h - 6} textAnchor="end">{`${nice(t1)} ${table.timeLabel}`}</text>
                            {picked.map((c, k) => (
                                <polyline key={c} fill="none" strokeWidth={1.5} stroke={OPENSIM_SERIES[k % OPENSIM_SERIES.length]}
                                    points={decimate(table, c, innerW, x, y)} />
                            ))}
                        </svg>
                    )}
                </div>
            </div>
        </div>
    );
};

export default OpenSimCurves;
