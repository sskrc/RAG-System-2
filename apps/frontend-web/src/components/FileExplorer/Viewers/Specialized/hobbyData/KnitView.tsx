import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Grid3x3 } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import { PAPER } from '../../Common/viewerPalette';
import RawText from './RawText';
import type { KnitChart, KnitFloss } from './knit';
import styles from './KnitView.module.css';

interface KnitViewProps {
    chart: KnitChart;
    filename: string;
    decode: () => string;
}

const SIZES = [4, 8, 12, 18, 26];
const MAX_CANVAS = 16000;

/** Dark or light ink for a thread-coloured cell, by its luminance. */
const inkFor = (hex: string): string => {
    const n = parseInt(hex.slice(1), 16);
    const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.55 ? PAPER.ink : PAPER.bg;
};

function drawChart(canvas: HTMLCanvasElement, chart: KnitChart, cell: number) {
    const w = chart.width * cell;
    const h = chart.height * cell;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = PAPER.bg;
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < chart.height; y++) {
        for (let x = 0; x < chart.width; x++) {
            const i = chart.cells[y * chart.width + x];
            if (i < 0) continue;
            const f = chart.floss[i];
            ctx.fillStyle = f.color || PAPER.inkMuted;
            ctx.fillRect(x * cell, y * cell, cell, cell);
            if (cell >= 12 && f.symbol) {
                ctx.fillStyle = inkFor(f.color || PAPER.inkMuted);
                ctx.font = `${Math.round(cell * 0.7)}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(f.symbol, x * cell + cell / 2, y * cell + cell / 2);
            }
        }
    }
    if (cell >= 8) {
        ctx.lineWidth = 1;
        for (let x = 0; x <= chart.width; x++) {
            ctx.strokeStyle = x % 10 === 0 ? PAPER.inkMuted : PAPER.rule;
            ctx.beginPath(); ctx.moveTo(x * cell + 0.5, 0); ctx.lineTo(x * cell + 0.5, h); ctx.stroke();
        }
        for (let y = 0; y <= chart.height; y++) {
            ctx.strokeStyle = y % 10 === 0 ? PAPER.inkMuted : PAPER.rule;
            ctx.beginPath(); ctx.moveTo(0, y * cell + 0.5); ctx.lineTo(w, y * cell + 0.5); ctx.stroke();
        }
    }
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, cell / 6);
    for (const b of chart.back) {
        ctx.strokeStyle = (b.palette >= 0 && chart.floss[b.palette].color) || PAPER.ink;
        ctx.beginPath(); ctx.moveTo(b.x1 * cell, b.y1 * cell); ctx.lineTo(b.x2 * cell, b.y2 * cell); ctx.stroke();
    }
}

/** An OXS cross-stitch / knitting chart: a grid of thread colours with its legend. */
const KnitView: React.FC<KnitViewProps> = ({ chart, filename, decode }) => {
    const { t } = useTranslation();
    const [raw, setRaw] = useState(false);
    const [sizeIndex, setSizeIndex] = useState(2);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const decodeRaw = useCallback(() => decode(), [decode]);
    // Keep the canvas inside what a browser can allocate.
    const fitting = SIZES.filter(sz => chart.width * sz <= MAX_CANVAS && chart.height * sz <= MAX_CANVAS);
    const cell = Math.min(SIZES[sizeIndex], fitting.length ? fitting[fitting.length - 1] : 1);

    useEffect(() => {
        if (!raw && canvasRef.current) drawChart(canvasRef.current, chart, cell);
    }, [chart, cell, raw]);

    const legend: KnitFloss[] = chart.floss.filter(f => f.count > 0);
    const total = legend.reduce((s, f) => s + f.count, 0);
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Grid3x3 size={16} />
                <span className="vw-bar-title">{chart.title || filename}</span>
                <span className="vw-bar-note">{t('preview.hobbyData.knit.stats', { w: chart.width, h: chart.height, n: total.toLocaleString() })}</span>
                <div className="vw-bar-actions">
                    {!raw && SIZES.map((s, i) => (
                        <button key={s} type="button" className="ui-icon-button" aria-pressed={sizeIndex === i} onClick={() => setSizeIndex(i)}>{s}</button>
                    ))}
                    <ViewModeTabs
                        active={raw ? 'raw' : 'chart'}
                        onChange={k => setRaw(k === 'raw')}
                        items={[{ key: 'chart', label: t('preview.hobbyData.knit.chart') }, { key: 'raw', label: t('preview.hobbyData.raw') }]}
                    />
                </div>
            </div>
            {raw && <RawText decode={decodeRaw} />}
            {!raw && (
                <div className={styles.body}>
                    <div className={`vw-scroll ${styles.canvasScroll}`}>
                        <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={t('preview.hobbyData.knit.chart')} />
                    </div>
                    <aside className={`vw-scroll ${styles.side}`}>
                        <div className="vw-section">{t('preview.hobbyData.knit.legend')}</div>
                        {legend.map(f => (
                            <div key={f.index} className={styles.floss}>
                                <span className="vw-swatch" style={{ background: f.color || undefined }} />
                                <span className={styles.symbol}>{f.symbol}</span>
                                <span>{[f.number, f.name].filter(Boolean).join(' ')}</span>
                                <span className={styles.count}>{f.count.toLocaleString()}</span>
                            </div>
                        ))}
                        {chart.info.length > 0 && (
                            <div className="vw-kv">
                                {chart.info.map(([k, v]) => (
                                    <React.Fragment key={k}>
                                        <span className="vw-kv-key">{t(`preview.hobbyData.knit.info.${k}`, { defaultValue: k })}</span>
                                        <span className="vw-kv-value">{v}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                    </aside>
                </div>
            )}
        </div>
    );
};

export default KnitView;
