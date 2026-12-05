import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize } from 'lucide-react';
import type { CanvasPoint } from '../../Common/canvasGestures';
import PlotCanvas from '../signalPlot/PlotCanvas';
import { drawCursor, drawSeriesPlot, fitY, fullView, nearestSample, seriesBox, seriesColorOf } from '../signalPlot/drawSeries';
import { panView, zoomView, type Mapper, type View } from '../signalPlot/plotCore';
import type { Series, SeriesDoc } from '../signalPlot/types';
import { fmtNum } from '../touchstone/plot';
import styles from './TimeSeriesPlot.module.css';

// Lines over time (or one against another), drawn by the signal-plot viewer's
// own canvas parts: drag to pan, wheel to zoom the x axis (Shift: y), double
// click to fit.

interface TimeSeriesPlotProps {
    series: Series[];
    xLabel: string;
    yLabel: string;
    ariaLabel: string;
}

const ZOOM_STEP = 1.5;

const TimeSeriesPlot: React.FC<TimeSeriesPlotProps> = ({ series, xLabel, yLabel, ariaLabel }) => {
    const { t } = useTranslation();
    const doc = useMemo<SeriesDoc>(() => ({ kind: 'series', format: '', title: ariaLabel, series, select: 'overlay', xLabel, yLabel, info: [], notes: [] }), [series, xLabel, yLabel, ariaLabel]);
    const visible = useMemo(() => series.map((_, i) => i), [series]);
    const full = useMemo(() => fullView(doc, visible), [doc, visible]);
    const [state, setState] = useState<{ full: View; view: View }>({ full, view: full });
    // A new set of series starts from its own extent.
    if (state.full !== full) setState({ full, view: full });
    const setView = useCallback((f: (v: View) => View) => setState(s => ({ ...s, view: f(s.view) })), []);
    const [hover, setHover] = useState<{ x: number; at: CanvasPoint } | null>(null);
    const mapRef = useRef<Mapper | null>(null);
    const sizeRef = useRef({ w: 0, h: 0 });

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        mapRef.current = drawSeriesPlot(ctx, w, h, { doc, visible, view: state.view, showPeaks: false });
    }, [doc, visible, state.view]);
    const overlay = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        if (hover) drawCursor(ctx, seriesBox(w, h, doc), hover.at[0]);
    }, [hover, doc]);
    const zoomAt = (factor: number, axes: 'both' | 'x' | 'y', at?: CanvasPoint) => {
        const m = mapRef.current;
        setView(v => zoomView(v, factor, m && at ? m.dataX(at[0]) : (v.x0 + v.x1) / 2, m && at ? m.dataY(at[1]) : (v.y0 + v.y1) / 2, axes, full));
    };
    const reset = () => setView(() => full);

    return (
        <div className={styles.root}>
            <div className={`vw-stage ${styles.stage}`}>
                <PlotCanvas
                    ariaLabel={ariaLabel}
                    draw={draw}
                    drawOverlay={overlay}
                    onPan={(dx, dy) => setView(v => panView(v, seriesBox(sizeRef.current.w, sizeRef.current.h, doc), dx, dy, 'both', false))}
                    onZoom={(factor, at, event) => zoomAt(factor, event === null ? 'both' : event.shiftKey ? 'y' : 'x', at)}
                    onHover={at => setHover(at && mapRef.current ? { x: mapRef.current.dataX(at[0]), at } : null)}
                    onReset={reset}
                />
                {hover && (
                    <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.readout}`}>
                        <div className="vw-plate-dim">{xLabel} {fmtNum(hover.x, 6)}</div>
                        {series.slice(0, 8).map((s, i) => {
                            const n = nearestSample(s, hover.x);
                            return n && <div key={i}><span style={{ color: seriesColorOf(s, i) }}>{s.name} </span>{fmtNum(n.y, 6)}</div>;
                        })}
                    </div>
                )}
            </div>
            <div className={styles.bar}>
                <button type="button" className="ui-plain-button" onClick={() => zoomAt(ZOOM_STEP, 'x')} aria-label={t('preview.embedded.zoomIn')} title={t('preview.embedded.zoomIn')}>+</button>
                <button type="button" className="ui-plain-button" onClick={() => zoomAt(1 / ZOOM_STEP, 'x')} aria-label={t('preview.embedded.zoomOut')} title={t('preview.embedded.zoomOut')}>−</button>
                <button type="button" className="ui-plain-button" onClick={reset} aria-label={t('preview.embedded.fitAll')} title={t('preview.embedded.fitAll')}><Maximize size={14} /></button>
                <button type="button" className="ui-plain-button" onClick={() => setView(v => fitY(doc, visible, v))} aria-label={t('preview.embedded.fitY')} title={t('preview.embedded.fitY')}>y</button>
            </div>
        </div>
    );
};

export default TimeSeriesPlot;
