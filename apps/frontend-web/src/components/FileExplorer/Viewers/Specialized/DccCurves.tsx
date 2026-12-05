import React, { useMemo, useState } from 'react';
import type { MotionCurve } from './dcc/types';
import styles from './DccCurves.module.css';

interface DccCurvesProps {
    curves: MotionCurve[];
}

const WIDTH = 640;
const HEIGHT = 240;
const PAD = 24;

/** The motion curves of a file: the list on the left, the picked one drawn over its own time and value range. */
const DccCurves: React.FC<DccCurvesProps> = ({ curves }) => {
    const [picked, setPicked] = useState(0);
    const curve = curves[Math.min(picked, curves.length - 1)];
    const chart = useMemo(() => {
        const ts = curve.points.map((p) => p[0]);
        const vs = curve.points.map((p) => p[1]);
        const t0 = Math.min(...ts);
        const t1 = Math.max(...ts);
        let v0 = Math.min(...vs);
        let v1 = Math.max(...vs);
        if (v1 - v0 < 1e-9) { v0 -= 0.5; v1 += 0.5; }
        const x = (t: number) => PAD + ((t - t0) / Math.max(1e-9, t1 - t0)) * (WIDTH - 2 * PAD);
        const y = (v: number) => HEIGHT - PAD - ((v - v0) / (v1 - v0)) * (HEIGHT - 2 * PAD);
        return { d: curve.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' '), t0, t1, v0, v1 };
    }, [curve]);

    return (
        <div className={styles.root}>
            <div className={`vw-scroll ${styles.list}`}>
                {curves.map((c, i) => (
                    <button
                        key={`${c.target}-${c.id}-${i}`}
                        className={`vw-row${i === picked ? ' is-active' : ''}`}
                        aria-pressed={i === picked}
                        onClick={() => setPicked(i)}
                    >
                        <span className="vw-row-name">{c.id}</span>
                        <span className="vw-row-count">{c.target}</span>
                    </button>
                ))}
            </div>
            <div className={styles.chartArea}>
                <svg className={styles.chart} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={curve.id}>
                    <rect className={styles.frame} x={PAD} y={PAD} width={WIDTH - 2 * PAD} height={HEIGHT - 2 * PAD} />
                    <path className={styles.line} d={chart.d} strokeWidth={1.6} />
                    <text className={styles.axis} fontSize={11} x={PAD} y={HEIGHT - 6}>{chart.t0.toFixed(2)} s</text>
                    <text className={styles.axis} fontSize={11} x={WIDTH - PAD} y={HEIGHT - 6} textAnchor="end">{chart.t1.toFixed(2)} s</text>
                    <text className={styles.axis} fontSize={11} x={PAD} y={PAD - 8}>{chart.v0.toFixed(2)} … {chart.v1.toFixed(2)}</text>
                </svg>
            </div>
        </div>
    );
};

export default DccCurves;
