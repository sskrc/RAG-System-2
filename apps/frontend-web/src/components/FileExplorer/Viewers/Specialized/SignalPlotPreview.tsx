import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, Minus, PanelRight, Plus, RotateCcw, ScanLine } from 'lucide-react';
import type { CanvasPoint } from '../Common/canvasGestures';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import ViewerPanel from '../Common/ViewerPanel';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { fmtNum } from './touchstone/plot';
import PlotCanvas from './signalPlot/PlotCanvas';
import { openSignal } from './signalPlot/openSignal';
import { seriesColor } from './signalPlot/palette';
import { drawCursor, drawSeriesPlot, fitY, fullView, nearestSample, seriesBox, seriesColorOf } from './signalPlot/drawSeries';
import { MAX_DRAWN, axisColumn, axisRange, drawFcsPlot, fromAxis } from './signalPlot/drawFcs';
import { WIGGLE_MAX_TRACES, buildSectionImage, drawSegyPlot, segyFullView, type SegyMode } from './signalPlot/drawSegy';
import { curveStats, depthRange, drawLasPlot, lasLayout } from './signalPlot/drawLas';
import { CURSOR_COLOR } from './signalPlot/palette';
import { panView, plotBox, zoomView, type Mapper, type View } from './signalPlot/plotCore';
import { MAX_SIGNAL_BYTES, SignalError, type FcsDoc, type LasDoc, type SegyDoc, type SeriesDoc, type SignalDoc } from './signalPlot/types';
import styles from './SignalPlotPreview.module.css';

// Spectra, chromatograms, seismograms, cytometry and well logs: each format is
// parsed to one of four shapes (signalPlot/types.ts) and drawn on a canvas with
// wheel / drag zoom and pan.

interface SignalPlotPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'plot' | 'info' | 'text';

const MAX_TEXT_CHARS = 400_000;

type Loaded = { key: string; doc?: SignalDoc; truncated?: boolean; error?: { code: string; detail?: string } };

const SignalPlotPreview: React.FC<SignalPlotPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === loadKey ? result : null;
    const doc = current?.doc ?? null;
    const error = current?.error ?? null;
    const [tab, setTab] = useState<Tab>('plot');
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_SIGNAL_BYTES, { signal });
                if (signal.aborted) return;
                const parsed = openSignal(filename, head.bytes);
                setResult({ key: loadKey, doc: parsed, truncated: head.truncated });
            } catch (e) {
                if (signal.aborted) return;
                const err = e instanceof SignalError
                    ? { code: e.code, detail: e.message }
                    : { code: 'OTHER', detail: e instanceof Error ? e.message : String(e) };
                setResult({ key: loadKey, error: err });
            }
        })();
        return () => controller.abort();
    }, [loadKey, contentUrl, filename]);

    const text = doc ? textOf(doc) : null;
    const tabItems = useMemo(() => {
        const items: { key: Tab; label: string }[] = [
            { key: 'plot', label: t('preview.signalPlot.tabPlot') },
            { key: 'info', label: t('preview.signalPlot.tabInfo') },
        ];
        if (text) items.push({ key: 'text', label: t('preview.signalPlot.tabText') });
        return items;
    }, [t, text]);
    const activeTab = tab === 'text' && !text ? 'plot' : tab;
    const errorText = error ? `${t(`preview.signalPlot.error.${error.code}`, { defaultValue: t('preview.signalPlot.error.OTHER') })}${error.detail && error.detail !== error.code ? ` (${error.detail})` : ''}` : '';

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Activity size={15} />
                <span className="vw-bar-title">{filename}</span>
                {doc && !narrow && <span className="vw-bar-note ui-text-ellipsis">{doc.format}</span>}
                {doc && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={activeTab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                )}
                {doc && activeTab === 'plot' && (
                    <div className="vw-bar-actions">
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} aria-label={t('preview.signalPlot.togglePanel')} title={t('preview.signalPlot.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                )}
            </div>
            {!doc && (
                <div className={styles.statusArea}>
                    {!error && <StatusPane tone="loading" overlay>{t('preview.signalPlot.loading')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay>{errorText}</StatusPane>}
                </div>
            )}
            {doc && current?.truncated && <div className="vw-note vw-note--ruled">{t('preview.signalPlot.headOnly', { mb: MAX_SIGNAL_BYTES / 1048576 })}</div>}
            {doc && activeTab === 'plot' && <PlotBody key={loadKey} doc={doc} narrow={narrow} panel={panel} />}
            {doc && activeTab === 'info' && <InfoBody doc={doc} />}
            {doc && activeTab === 'text' && text && (
                <div className={`vw-scroll ${styles.scroll}`}><pre className={styles.text}>{text}</pre></div>
            )}
        </div>
    );
};

function textOf(doc: SignalDoc): string | null {
    const raw = doc.kind === 'segy' ? doc.textHeader : doc.kind === 'fcs' ? null : doc.rawText;
    if (!raw) return null;
    return raw.length > MAX_TEXT_CHARS ? raw.slice(0, MAX_TEXT_CHARS) : raw;
}

interface PanelState { open: boolean; toggle: () => void; close: () => void }

const PlotBody: React.FC<{ doc: SignalDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    switch (doc.kind) {
        case 'series': return <SeriesPane doc={doc} narrow={narrow} panel={panel} />;
        case 'fcs': return <FcsPane doc={doc} narrow={narrow} panel={panel} />;
        case 'segy': return <SegyPane doc={doc} narrow={narrow} panel={panel} />;
        default: return <LasPane doc={doc} narrow={narrow} panel={panel} />;
    }
};

/* ───────────────────────── shared pieces ───────────────────────── */

const ZoomButtons: React.FC<{ onIn: () => void; onOut: () => void; onReset: () => void; onFit?: () => void }> = ({ onIn, onOut, onReset, onFit }) => {
    const { t } = useTranslation();
    return (
        <>
            <button type="button" className="ui-tab-btn" onClick={onIn} aria-label={t('preview.signalPlot.zoomIn')} title={t('preview.signalPlot.zoomIn')}><Plus size={13} /></button>
            <button type="button" className="ui-tab-btn" onClick={onOut} aria-label={t('preview.signalPlot.zoomOut')} title={t('preview.signalPlot.zoomOut')}><Minus size={13} /></button>
            {onFit && <button type="button" className="ui-tab-btn" onClick={onFit} aria-label={t('preview.signalPlot.fitY')} title={t('preview.signalPlot.fitY')}><ScanLine size={13} /></button>}
            <button type="button" className="ui-tab-btn" onClick={onReset} aria-label={t('preview.signalPlot.reset')} title={t('preview.signalPlot.reset')}><RotateCcw size={13} /></button>
        </>
    );
};

const Frame: React.FC<{ narrow: boolean; panel: PanelState; actions: React.ReactNode; stage: React.ReactNode; side: React.ReactNode }> = ({ narrow, panel, actions, stage, side }) => (
    <div className={styles.area}>
        <div className={styles.column}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}><div className="vw-bar-actions">{actions}</div></div>
            <div className="vw-stage">{stage}</div>
        </div>
        {panel.open && <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">{side}</ViewerPanel>}
    </div>
);

const Hint: React.FC<{ show: boolean; textKey: string }> = ({ show, textKey }) => {
    const { t } = useTranslation();
    return show ? <div className={`vw-plate vw-plate--bottom-right vw-hint ${styles.hint}`}>{t(textKey)}</div> : null;
};

/** The view the user has moved, valid only for the key it was moved under. */
function useKeyedView(key: string, full: View) {
    const [state, setState] = useState<{ key: string; view: View } | null>(null);
    const view = state?.key === key ? state.view : full;
    const viewRef = useRef(view);
    useEffect(() => { viewRef.current = view; });
    const set = useCallback((v: View) => setState({ key, view: v }), [key]);
    const reset = useCallback(() => setState(null), []);
    return { view, viewRef, set, reset };
}

const ZOOM_STEP = 1.5;

/* ───────────────────────── series ───────────────────────── */

const SeriesPane: React.FC<{ doc: SeriesDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const [visible, setVisible] = useState<number[]>(() => (doc.select === 'single' ? [0] : doc.series.slice(0, 12).map((_, i) => i)));
    const [showPeaks, setShowPeaks] = useState(true);
    const [hover, setHover] = useState<{ x: number; at: CanvasPoint } | null>(null);
    const full = useMemo(() => fullView(doc, visible), [doc, visible]);
    const { view, viewRef, set, reset } = useKeyedView(visible.join(','), full);
    const mapRef = useRef<Mapper | null>(null);
    const sizeRef = useRef({ w: 0, h: 0 });
    const asc = !doc.xReverse;

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        mapRef.current = drawSeriesPlot(ctx, w, h, { doc, visible, view, showPeaks });
    }, [doc, visible, view, showPeaks]);
    const overlay = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        if (hover) drawCursor(ctx, seriesBox(w, h, doc), hover.at[0]);
    }, [hover, doc]);

    const zoomAt = (factor: number, axes: 'both' | 'x' | 'y', at?: CanvasPoint) => {
        const m = mapRef.current;
        const v = viewRef.current;
        const ax = m && at ? m.dataX(at[0]) : (v.x0 + v.x1) / 2, ay = m && at ? m.dataY(at[1]) : (v.y0 + v.y1) / 2;
        set(zoomView(v, factor, ax, ay, axes, full));
    };

    const nearest = hover ? visible.map(i => ({ i, s: nearestSample(doc.series[i], hover.x) })) : [];
    return (
        <Frame
            narrow={narrow}
            panel={panel}
            actions={<ZoomButtons onIn={() => zoomAt(ZOOM_STEP, 'x')} onOut={() => zoomAt(1 / ZOOM_STEP, 'x')} onReset={reset} onFit={() => set(fitY(doc, visible, viewRef.current))} />}
            stage={(
                <>
                    <PlotCanvas
                        ariaLabel={doc.title}
                        draw={draw}
                        drawOverlay={overlay}
                        onPan={(dx, dy) => {
                            const { w, h } = sizeRef.current;
                            set(panView(viewRef.current, seriesBox(w, h, doc), dx, dy, 'both', !asc));
                        }}
                        onZoom={(factor, at, event) => zoomAt(factor, event === null ? 'both' : event.shiftKey ? 'y' : 'x', at)}
                        onHover={at => setHover(at && mapRef.current ? { x: mapRef.current.dataX(at[0]), at } : null)}
                        onReset={reset}
                    />
                    {hover && (
                        <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.readout}`}>
                            <div className="vw-plate-dim">{doc.xLabel} {fmtNum(hover.x, 6)}</div>
                            {nearest.slice(0, 8).map(({ i, s }) => s && (
                                <div key={i}><span style={{ color: seriesColorOf(doc.series[i], i) }}>{doc.series[i].name} </span>{fmtNum(s.y, 6)}</div>
                            ))}
                        </div>
                    )}
                    <Hint show={!narrow && !hover} textKey="preview.signalPlot.hintSeries" />
                </>
            )}
            side={(
                <>
                    <div className="vw-section">{t('preview.signalPlot.series')}<span className={styles.spacer} /><span>{visible.length} / {doc.series.length}</span></div>
                    {doc.series.slice(0, 128).map((s, i) => {
                        const on = visible.includes(i);
                        return (
                            <div key={i} className={`vw-row${on ? '' : ' is-off'}`}>
                                <button
                                    type="button"
                                    className={`ui-plain-button ${styles.toggle}`}
                                    aria-pressed={on}
                                    onClick={() => setVisible(v => (doc.select === 'single' ? [i] : on ? v.filter(q => q !== i) : [...v, i].sort((a, b) => a - b)))}
                                >
                                    <span className="vw-swatch" style={{ background: seriesColorOf(s, i) }} />
                                    <span className="vw-row-name">{s.name}</span>
                                    <span className="vw-row-count">{s.x.length}</span>
                                </button>
                            </div>
                        );
                    })}
                    {doc.peaks && doc.peaks.length > 0 && !doc.sticks && (
                        <div className="vw-row">
                            <button type="button" className={`ui-plain-button ${styles.toggle}`} aria-pressed={showPeaks} onClick={() => setShowPeaks(p => !p)}>
                                <span className="vw-row-name">{t('preview.signalPlot.peaks')}</span>
                                <span className="vw-row-count">{doc.peaks.length}</span>
                            </button>
                        </div>
                    )}
                </>
            )}
        />
    );
};

/* ───────────────────────── flow cytometry ───────────────────────── */

const FcsPane: React.FC<{ doc: FcsDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const isScatter = (n: string) => /^(FSC|SSC)/i.test(n);
    const firstX = Math.max(0, doc.params.findIndex(p => isScatter(p.name)));
    const [xi, setXi] = useState(firstX);
    const [yi, setYi] = useState(() => {
        const j = doc.params.findIndex((p, i) => i !== firstX && isScatter(p.name));
        return j >= 0 ? j : Math.min(1, doc.params.length - 1) === firstX ? -1 : Math.min(1, doc.params.length - 1);
    });
    const [logs, setLogs] = useState<Record<number, boolean>>({});
    const logOf = (i: number) => logs[i] ?? doc.params[i].decades > 0;
    const xLog = logOf(xi), yLog = yi >= 0 && logOf(yi);
    const px = doc.params[xi], py = yi >= 0 ? doc.params[yi] : null;
    const xs = useMemo(() => axisColumn(doc, px, xLog), [doc, px, xLog]);
    const ys = useMemo(() => (py ? axisColumn(doc, py, yLog) : null), [doc, py, yLog]);
    const full = useMemo<View>(() => {
        const [x0, x1] = axisRange(px, xLog);
        const [y0, y1] = py ? axisRange(py, yLog) : [0, 1];
        return { x0, x1, y0, y1 };
    }, [px, py, xLog, yLog]);
    const { view, viewRef, set, reset } = useKeyedView(`${xi}|${yi}|${xLog}|${yLog}`, full);
    const mapRef = useRef<Mapper | null>(null);
    const sizeRef = useRef({ w: 0, h: 0 });
    const [hover, setHover] = useState<{ x: number; y: number } | null>(null);

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        const r = drawFcsPlot(ctx, w, h, { xName: px.name, yName: py?.name ?? null, xLog, yLog, xs, ys, view });
        mapRef.current = r.m;
    }, [px, py, xLog, yLog, xs, ys, view]);

    const zoomAt = (factor: number, at?: CanvasPoint) => {
        const m = mapRef.current, v = viewRef.current;
        const ax = m && at ? m.dataX(at[0]) : (v.x0 + v.x1) / 2, ay = m && at ? m.dataY(at[1]) : (v.y0 + v.y1) / 2;
        set(zoomView(v, factor, ax, ay, py ? 'both' : 'x', full));
    };
    const label = (p: { name: string; stain: string }) => (p.stain ? `${p.name} · ${p.stain}` : p.name);

    return (
        <Frame
            narrow={narrow}
            panel={panel}
            actions={(
                <>
                    <button type="button" className={`ui-tab-btn${xLog ? ' is-active' : ''}`} aria-pressed={xLog} onClick={() => setLogs(l => ({ ...l, [xi]: !xLog }))}>{t('preview.signalPlot.logX')}</button>
                    {py && <button type="button" className={`ui-tab-btn${yLog ? ' is-active' : ''}`} aria-pressed={yLog} onClick={() => setLogs(l => ({ ...l, [yi]: !yLog }))}>{t('preview.signalPlot.logY')}</button>}
                    <ZoomButtons onIn={() => zoomAt(ZOOM_STEP)} onOut={() => zoomAt(1 / ZOOM_STEP)} onReset={reset} />
                </>
            )}
            stage={(
                <>
                    <PlotCanvas
                        ariaLabel={doc.title}
                        draw={draw}
                        onPan={(dx, dy) => {
                            const { w, h } = sizeRef.current;
                            set(panView(viewRef.current, plotBox(w, h), dx, dy, py ? 'both' : 'x'));
                        }}
                        onZoom={(factor, at) => zoomAt(factor, at)}
                        onHover={at => {
                            const m = mapRef.current;
                            setHover(at && m ? { x: fromAxis(m.dataX(at[0]), xLog), y: fromAxis(m.dataY(at[1]), yLog) } : null);
                        }}
                        onReset={reset}
                    />
                    {hover && (
                        <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.readout}`}>
                            <div><span className="vw-plate-dim">{px.name} </span>{fmtNum(hover.x, 4)}</div>
                            {py && <div><span className="vw-plate-dim">{py.name} </span>{fmtNum(hover.y, 4)}</div>}
                        </div>
                    )}
                    <div className={`vw-plate vw-plate--top-left ${styles.readout}`}>
                        {doc.events < MAX_DRAWN ? t('preview.signalPlot.events', { count: doc.events }) : t('preview.signalPlot.eventsDrawn', { count: doc.events, drawn: MAX_DRAWN })}
                    </div>
                    <Hint show={!narrow && !hover} textKey="preview.signalPlot.hintBoth" />
                </>
            )}
            side={(
                <>
                    <div className="vw-section">{t('preview.signalPlot.parameters')}<span className={styles.spacer} /><span>{doc.params.length}</span></div>
                    <div className="vw-row">
                        <button type="button" className={`ui-plain-button ${styles.toggle}`} aria-pressed={yi < 0} onClick={() => setYi(yi < 0 ? (xi === 0 ? Math.min(1, doc.params.length - 1) : 0) : -1)}>
                            <span className="vw-row-name">{t('preview.signalPlot.histogram')}</span>
                        </button>
                    </div>
                    {doc.params.map((p, i) => (
                        <div key={p.index} className="vw-row">
                            <span className="vw-row-name" title={label(p)}>{label(p)}</span>
                            <span className={styles.axisButtons}>
                                <button type="button" className={`ui-tab-btn${xi === i ? ' is-active' : ''}`} aria-pressed={xi === i} aria-label={`${t('preview.signalPlot.axisX')} ${p.name}`} title={`${t('preview.signalPlot.axisX')} ${p.name}`} onClick={() => setXi(i)}>X</button>
                                <button type="button" className={`ui-tab-btn${yi === i ? ' is-active' : ''}`} aria-pressed={yi === i} aria-label={`${t('preview.signalPlot.axisY')} ${p.name}`} title={`${t('preview.signalPlot.axisY')} ${p.name}`} onClick={() => setYi(i)}>Y</button>
                            </span>
                        </div>
                    ))}
                </>
            )}
        />
    );
};

/* ───────────────────────── SEG-Y ───────────────────────── */

const SegyPane: React.FC<{ doc: SegyDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const [mode, setMode] = useState<SegyMode>('density');
    const [gainExp, setGainExp] = useState(0);
    const gain = 1.5 ** gainExp;
    const full = useMemo(() => segyFullView(doc), [doc]);
    const { view, viewRef, set, reset } = useKeyedView('segy', full);
    const image = useMemo(() => buildSectionImage(doc, gain), [doc, gain]);
    const mapRef = useRef<Mapper | null>(null);
    const sizeRef = useRef({ w: 0, h: 0 });
    const [hover, setHover] = useState<{ trace: number; time: number; amp: number } | null>(null);
    const [wiggleOn, setWiggleOn] = useState(false);

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        const r = drawSegyPlot(ctx, w, h, { doc, image, view, mode, gain });
        mapRef.current = r.m;
        setWiggleOn(r.wiggle);
    }, [doc, image, view, mode, gain]);

    const zoomAt = (factor: number, axes: 'both' | 'x' | 'y', at?: CanvasPoint) => {
        const m = mapRef.current, v = viewRef.current;
        const ax = m && at ? m.dataX(at[0]) : (v.x0 + v.x1) / 2, ay = m && at ? m.dataY(at[1]) : (v.y0 + v.y1) / 2;
        set(zoomView(v, factor, ax, ay, axes, full));
    };

    return (
        <Frame
            narrow={narrow}
            panel={panel}
            actions={(
                <>
                    <ViewModeTabs
                        active={mode}
                        items={[{ key: 'density', label: t('preview.signalPlot.density') }, { key: 'wiggle', label: t('preview.signalPlot.wiggle') }]}
                        onChange={setMode}
                    />
                    <button type="button" className="ui-tab-btn" onClick={() => setGainExp(g => g - 1)} aria-label={t('preview.signalPlot.gainDown')} title={t('preview.signalPlot.gainDown')}><Minus size={13} /></button>
                    <button type="button" className="ui-tab-btn" onClick={() => setGainExp(g => g + 1)} aria-label={t('preview.signalPlot.gainUp')} title={t('preview.signalPlot.gainUp')}><Plus size={13} /></button>
                    <ZoomButtons onIn={() => zoomAt(ZOOM_STEP, 'both')} onOut={() => zoomAt(1 / ZOOM_STEP, 'both')} onReset={reset} />
                </>
            )}
            stage={(
                <>
                    <PlotCanvas
                        ariaLabel={doc.title}
                        draw={draw}
                        onPan={(dx, dy) => {
                            const { w, h } = sizeRef.current;
                            set(panView(viewRef.current, plotBox(w, h), dx, dy, 'both', false, true));
                        }}
                        onZoom={(factor, at, event) => zoomAt(factor, event?.shiftKey ? 'x' : 'both', at)}
                        onHover={at => {
                            const m = mapRef.current;
                            if (!at || !m) { setHover(null); return; }
                            const trace = Math.round(m.dataX(at[0]));
                            const time = m.dataY(at[1]);
                            const s = Math.round((time - doc.delay) / doc.dt);
                            setHover(trace >= 0 && trace < doc.traces && s >= 0 && s < doc.samples ? { trace, time, amp: doc.data[trace * doc.samples + s] } : null);
                        }}
                        onReset={reset}
                    />
                    {hover && (
                        <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.readout}`}>
                            <div><span className="vw-plate-dim">{t('preview.signalPlot.trace')} </span>{hover.trace + 1}</div>
                            <div><span className="vw-plate-dim">t </span>{fmtNum(hover.time, 5)} s</div>
                            <div><span className="vw-plate-dim">{t('preview.signalPlot.amplitude')} </span>{fmtNum(hover.amp, 4)}</div>
                        </div>
                    )}
                    {mode === 'wiggle' && !wiggleOn && (
                        <div className={`vw-plate vw-plate--top-left ${styles.readout}`}>{t('preview.signalPlot.zoomForWiggle', { count: WIGGLE_MAX_TRACES })}</div>
                    )}
                    <Hint show={!narrow && !hover} textKey="preview.signalPlot.hintBoth" />
                </>
            )}
            side={(
                <>
                    <div className="vw-section">{t('preview.signalPlot.section')}</div>
                    <div className="vw-kv">
                        <span className="vw-kv-key">{t('preview.signalPlot.traces')}</span><span className="vw-kv-value">{doc.traces}</span>
                        <span className="vw-kv-key">{t('preview.signalPlot.samples')}</span><span className="vw-kv-value">{doc.samples}</span>
                        <span className="vw-kv-key">{t('preview.signalPlot.interval')}</span><span className="vw-kv-value">{fmtNum(doc.dt * 1e6, 6)} µs</span>
                    </div>
                </>
            )}
        />
    );
};

/* ───────────────────────── well log ───────────────────────── */

const LasPane: React.FC<{ doc: LasDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const [visible, setVisible] = useState<number[]>(() => doc.curves.slice(1, 7).map((_, i) => i + 1));
    const stats = useMemo(() => doc.curves.map(curveStats), [doc]);
    const full = useMemo(() => depthRange(doc), [doc]);
    const { view, viewRef, set, reset } = useKeyedView('las', full);
    const sizeRef = useRef({ w: 0, h: 0 });
    const [hover, setHover] = useState<{ depth: number; at: CanvasPoint } | null>(null);

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        drawLasPlot(ctx, w, h, { doc, visible, stats, view });
    }, [doc, visible, stats, view]);
    const overlay = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        if (!hover) return;
        const { depthBox } = lasLayout(w, h, visible.length);
        ctx.strokeStyle = CURSOR_COLOR;
        ctx.globalAlpha = 0.7;
        ctx.beginPath();
        ctx.moveTo(depthBox.x, Math.round(hover.at[1]) + 0.5);
        ctx.lineTo(depthBox.x + depthBox.w, Math.round(hover.at[1]) + 0.5);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }, [hover, visible.length]);

    const depthAt = (y: number) => {
        const { w, h } = sizeRef.current;
        const b = lasLayout(w, h, visible.length).depthBox;
        const v = viewRef.current;
        return v.y0 + ((y - b.y) / b.h) * (v.y1 - v.y0);
    };
    const zoomAt = (factor: number, at?: CanvasPoint) => {
        const v = viewRef.current;
        set(zoomView(v, factor, at ? depthAt(at[1]) : (v.y0 + v.y1) / 2, at ? depthAt(at[1]) : (v.y0 + v.y1) / 2, 'y', full));
    };
    const valueAt = (ci: number, depth: number): number | null => {
        const d = doc.curves[0].data;
        let best = -1, bd = Infinity;
        // Depth is monotonic: a binary search would do, but the table is at most a few hundred thousand rows and hover is rare.
        const asc = d[0] <= d[d.length - 1];
        let lo = 0, hi = d.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (asc ? d[mid] < depth : d[mid] > depth) lo = mid + 1; else hi = mid; }
        for (const i of [lo - 1, lo]) if (i >= 0 && i < d.length && Math.abs(d[i] - depth) < bd) { bd = Math.abs(d[i] - depth); best = i; }
        if (best < 0) return null;
        const v = doc.curves[ci].data[best];
        return Number.isNaN(v) ? null : v;
    };

    return (
        <Frame
            narrow={narrow}
            panel={panel}
            actions={<ZoomButtons onIn={() => zoomAt(ZOOM_STEP)} onOut={() => zoomAt(1 / ZOOM_STEP)} onReset={reset} />}
            stage={(
                <>
                    <PlotCanvas
                        ariaLabel={doc.title}
                        draw={draw}
                        drawOverlay={overlay}
                        onPan={(_dx, dy) => {
                            const { w, h } = sizeRef.current;
                            const b = lasLayout(w, h, visible.length).depthBox;
                            set(panView(viewRef.current, b, 0, dy, 'y', false, true));
                        }}
                        onZoom={(factor, at) => zoomAt(factor, at)}
                        onHover={at => setHover(at ? { depth: depthAt(at[1]), at } : null)}
                        onReset={reset}
                    />
                    {hover && (
                        <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.readout}`}>
                            <div className="vw-plate-dim">{doc.curves[0].name} {fmtNum(hover.depth, 6)}</div>
                            {visible.slice(0, 8).map((ci, k) => {
                                const v = valueAt(ci, hover.depth);
                                return <div key={ci}><span style={{ color: seriesColor(k) }}>{doc.curves[ci].name} </span>{v === null ? '—' : fmtNum(v, 5)}</div>;
                            })}
                        </div>
                    )}
                    {visible.length === 0 && <StatusPane tone="info" overlay onMedia>{t('preview.signalPlot.noCurves')}</StatusPane>}
                    <Hint show={!narrow && !hover} textKey="preview.signalPlot.hintDepth" />
                </>
            )}
            side={(
                <>
                    <div className="vw-section">{t('preview.signalPlot.curves')}<span className={styles.spacer} /><span>{visible.length} / {doc.curves.length - 1}</span></div>
                    {doc.curves.slice(1).map((c, j) => {
                        const ci = j + 1;
                        const on = visible.includes(ci);
                        const k = visible.indexOf(ci);
                        return (
                            <div key={ci} className={`vw-row${on ? '' : ' is-off'}`}>
                                <button
                                    type="button"
                                    className={`ui-plain-button ${styles.toggle}`}
                                    aria-pressed={on}
                                    title={c.description}
                                    onClick={() => setVisible(v => (on ? v.filter(q => q !== ci) : v.length >= 12 ? v : [...v, ci]))}
                                >
                                    <span className="vw-swatch" style={on ? { background: seriesColor(k) } : undefined} />
                                    <span className="vw-row-name">{c.name}</span>
                                    <span className="vw-row-count">{c.unit}</span>
                                </button>
                            </div>
                        );
                    })}
                    <div className="vw-note">{t('preview.signalPlot.curveLimit')}</div>
                </>
            )}
        />
    );
};

/* ───────────────────────── info tab ───────────────────────── */

const KV: React.FC<{ k: string; v: string }> = ({ k, v }) => (
    <>
        <span className="vw-kv-key">{k}</span>
        <span className="vw-kv-value">{v || '—'}</span>
    </>
);

const InfoBody: React.FC<{ doc: SignalDoc }> = ({ doc }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-scroll ${styles.scroll}`}>
            <div className="vw-section">{t('preview.signalPlot.fileSection')}</div>
            <div className="vw-kv">{doc.info.map(([k, v], i) => <KV key={`${k}${i}`} k={k} v={v} />)}</div>
            {doc.notes.length > 0 && <div className="vw-note">{doc.notes.join(' · ')}</div>}
            {doc.kind === 'fcs' && (
                <>
                    <div className="vw-section">{t('preview.signalPlot.parameters')}</div>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className={`vw-table vw-table--numeric ${styles.table}`}>
                            <thead><tr><th>#</th><th>{t('preview.signalPlot.name')}</th><th>{t('preview.signalPlot.stain')}</th><th>{t('preview.signalPlot.range')}</th><th>{t('preview.signalPlot.scale')}</th><th>min</th><th>max</th></tr></thead>
                            <tbody>
                                {doc.params.map(p => (
                                    <tr key={p.index}>
                                        <td>{p.index + 1}</td><td>{p.name}</td><td>{p.stain}</td><td>{fmtNum(p.range, 6)}</td>
                                        <td>{p.decades > 0 ? t('preview.signalPlot.logScale') : t('preview.signalPlot.linearScale')}</td>
                                        <td>{fmtNum(p.min, 4)}</td><td>{fmtNum(p.max, 4)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="vw-section">{t('preview.signalPlot.keywords')}</div>
                    <div className="vw-kv">{doc.keywords.map(([k, v], i) => <KV key={`${k}${i}`} k={k} v={v} />)}</div>
                </>
            )}
            {doc.kind === 'las' && (
                <>
                    <div className="vw-section">{t('preview.signalPlot.curves')}</div>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className={`vw-table ${styles.table}`}>
                            <thead><tr><th>{t('preview.signalPlot.name')}</th><th>{t('preview.signalPlot.unit')}</th><th>{t('preview.signalPlot.description')}</th></tr></thead>
                            <tbody>{doc.curves.map((c, i) => <tr key={i}><td>{c.name}</td><td>{c.unit}</td><td>{c.description}</td></tr>)}</tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
};

export default SignalPlotPreview;
