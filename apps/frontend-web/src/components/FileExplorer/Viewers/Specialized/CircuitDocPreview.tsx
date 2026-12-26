import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircuitBoard, Maximize2, Minus, PanelRight, Plus, RotateCcw, ScanLine } from 'lucide-react';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { replaceWithSvgMarkup, sanitizeSvgElement, sanitizeSvgMarkup } from '../../../../utils/svgSanitize';
import { type CanvasPoint } from '../Common/canvasGestures';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { useContentUrl } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import StatusPane from '../../../common/StatusPane';
import { fmtNum } from './touchstone/plot';
import PlotCanvas from './signalPlot/PlotCanvas';
import { drawCursor, drawSeriesPlot, fitY, fullView, nearestSample, seriesBox, seriesColorOf } from './signalPlot/drawSeries';
import { panView, zoomView, type Mapper, type View } from './signalPlot/plotCore';
import type { SeriesDoc } from './signalPlot/types';
import { drawScene } from './circuitFab/drawScene';
import { CircuitError, type CircuitDoc, type Table } from './circuitFab/model';
import { MAX_TEXT_BYTES, MAX_ZIP_BYTES, ZIP_EXTENSIONS, openCircuitDoc } from './circuitFab/open';
import styles from './CircuitDocPreview.module.css';

// Circuit and fabrication documents that parse to drawings, tables or
// waveforms: HP-GL plots, NC tool paths, LTspice schematics / symbols /
// waveforms, SPICE netlists, LEF / DEF, Liberty, SPEF, SDF, Fritzing and
// EasyEDA projects (circuitFab/open.ts).

interface CircuitDocPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'drawing' | 'images' | 'plot' | 'info' | 'graph' | 'text';
type Loaded = { key: string; doc?: CircuitDoc; truncated?: boolean; error?: string };

const extensionOf = (filename: string): string => /\.([^./\\]+)$/.exec(filename)?.[1].toLowerCase() ?? '';

const CircuitDocPreview: React.FC<CircuitDocPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const key = `${contentUrl}|${filename}`;
    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === key ? result : null;
    const doc = current?.doc ?? null;
    const [tab, setTab] = useState<Tab | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            const done = (r: Omit<Loaded, 'key'>) => { if (!signal.aborted) setResult({ key, ...r }); };
            try {
                const zip = ZIP_EXTENSIONS.has(extensionOf(filename));
                const head = await fetchHead(contentUrl, zip ? MAX_ZIP_BYTES : MAX_TEXT_BYTES, { signal });
                if (head.truncated && zip) return done({ error: 'TOO_BIG' });
                done({ doc: openCircuitDoc(filename, head.bytes), truncated: head.truncated });
            } catch (e) {
                done({ error: e instanceof CircuitError ? e.code : 'OTHER' });
            }
        })();
        return () => controller.abort();
    }, [key, contentUrl, filename]);

    const tabs = useMemo(() => {
        const items: { key: Tab; label: string }[] = [];
        if (!doc) return items;
        if (doc.views.length > 0) items.push({ key: 'drawing', label: t('preview.circuitFab.tabDrawing') });
        if (doc.series) items.push({ key: 'plot', label: t('preview.circuitFab.tabPlot') });
        if (doc.images?.length) items.push({ key: 'images', label: t('preview.circuitFab.tabImages') });
        items.push({ key: 'info', label: t('preview.circuitFab.tabInfo') });
        if (doc.dot) items.push({ key: 'graph', label: t('preview.circuitFab.tabGraph') });
        if (doc.text) items.push({ key: 'text', label: t('preview.circuitFab.tabText') });
        return items;
    }, [doc, t]);
    const active: Tab | null = tab && tabs.some(x => x.key === tab) ? tab : tabs[0]?.key ?? null;
    const label = (k: string) => t(`preview.circuitFab.k.${k}`, { defaultValue: k });
    const errorCode = current?.error;
    const notes = [...(doc?.notes ?? []), ...(current?.truncated ? ['CUT'] : [])];

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <CircuitBoard size={15} />
                <span className="vw-bar-title">{filename}</span>
                {doc && !narrow && <span className="vw-bar-note ui-text-ellipsis">{doc.format}</span>}
                {doc && tabs.length > 1 && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={active ?? 'info'} items={tabs} onChange={setTab} stretch={narrow} />
                    </div>
                )}
            </div>
            {!doc && (
                <div className={styles.statusArea}>
                    {!errorCode && <StatusPane tone="loading" overlay>{t('preview.circuitFab.loading')}</StatusPane>}
                    {errorCode && <StatusPane tone="error" overlay>{t(`preview.circuitFab.error.${errorCode}`, { defaultValue: t('preview.circuitFab.error.OTHER') })}</StatusPane>}
                </div>
            )}
            {doc && notes.length > 0 && <div className="vw-note vw-note--ruled">{notes.map(n => t(`preview.circuitFab.note.${n}`, { defaultValue: n })).join(' · ')}</div>}
            {doc && active === 'drawing' && <DrawingPane key={key} doc={doc} narrow={narrow} panel={panel} />}
            {doc && active === 'plot' && doc.series && <SeriesPane key={key} doc={doc.series} narrow={narrow} panel={panel} />}
            {doc && active === 'images' && doc.images && <ImagesPane images={doc.images} />}
            {doc && active === 'info' && <InfoPane doc={doc} label={label} />}
            {doc && active === 'graph' && doc.dot && <GraphPane dot={doc.dot} />}
            {doc && active === 'text' && <div className={`vw-scroll ${styles.scroll}`}><pre className={styles.text}>{doc.text}</pre></div>}
        </div>
    );
};

interface PanelState { open: boolean; toggle: () => void; close: () => void }

const ZOOM_STEP = 1.5;
const NO_LAYERS_HIDDEN: ReadonlySet<string> = new Set();

/* ───────────────────────── drawing ───────────────────────── */

const DrawingPane: React.FC<{ doc: CircuitDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const view = doc.views[Math.min(index, doc.views.length - 1)];
    const [hiddenState, setHiddenState] = useState<{ view: string; ids: ReadonlySet<string> }>({ view: '', ids: new Set() });
    const hidden = hiddenState.view === view.id ? hiddenState.ids : NO_LAYERS_HIDDEN;
    const viewRef = useRef(view);
    const hiddenRef = useRef(hidden);
    useEffect(() => { viewRef.current = view; hiddenRef.current = hidden; });

    const { canvasRef, fit, requestDraw, zoomCenter } = useCanvasViewport({
        yUp: doc.views[0].yUp,
        maxScale: 1e7,
        draw: useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => drawScene(ctx, v, viewRef.current, hiddenRef.current), []),
    });
    useEffect(() => { fit(view.bounds); }, [view, fit]);
    useEffect(() => { requestDraw(); }, [hidden, requestDraw]);

    const toggle = (id: string) => {
        const next = new Set(hidden);
        if (next.has(id)) next.delete(id); else next.add(id);
        setHiddenState({ view: view.id, ids: next });
    };
    const layerName = (l: { label: string; id: string }) => t(`preview.circuitFab.k.${l.label}`, { defaultValue: l.label });

    return (
        <div className={styles.workspace}>
            <div className={styles.column}>
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-tab-btn" onClick={() => fit(view.bounds)} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><Maximize2 size={13} /></button>
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} aria-label={t('preview.circuitFab.togglePanel')} title={t('preview.circuitFab.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}><PanelRight size={13} /></button>
                    </div>
                </div>
                <div className="vw-stage">
                    <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={view.label} />
                    {!view.bounds && <StatusPane tone="info" overlay onMedia>{t('preview.circuitFab.nothingDrawn')}</StatusPane>}
                    <div className={`vw-plate ${styles.zoomControls}`}>
                        <button type="button" onClick={() => zoomCenter(1.3)} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')} className={`vw-media-btn ${styles.zoomButton}`}><Plus size={13} /></button>
                        <button type="button" onClick={() => zoomCenter(1 / 1.3)} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')} className={`vw-media-btn ${styles.zoomButton}`}><Minus size={13} /></button>
                    </div>
                    {!narrow && <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.circuitFab.panZoomHint')}</div>}
                </div>
            </div>
            {panel.open && (
                <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                    {doc.views.length > 1 && (
                        <>
                            <div className="vw-section">{t('preview.circuitFab.views')}<span className={styles.spacer} /><span>{doc.views.length}</span></div>
                            {doc.views.slice(0, 1000).map((v, i) => (
                                <button type="button" key={v.id} aria-current={i === index ? 'true' : undefined} className={`vw-row${i === index ? ' is-active' : ''}`} onClick={() => setIndex(i)}>
                                    <span className="vw-row-name">{v.label}</span>
                                </button>
                            ))}
                        </>
                    )}
                    <div className="vw-section">{t('preview.circuitFab.layers')}<span className={styles.spacer} /><span>{view.layers.length}</span></div>
                    {view.layers.map(l => {
                        const on = !hidden.has(l.id);
                        return (
                            <div key={l.id} className={`vw-row${on ? '' : ' is-off'}`}>
                                <button type="button" className={`ui-plain-button ${styles.toggle}`} aria-pressed={on} onClick={() => toggle(l.id)}>
                                    <span className="vw-swatch" style={{ background: l.color }} />
                                    <span className="vw-row-name">{layerName(l)}</span>
                                    <span className="vw-row-count">{l.items.length}</span>
                                </button>
                            </div>
                        );
                    })}
                </ViewerPanel>
            )}
        </div>
    );
};

/* ───────────────────────── waveform ───────────────────────── */

function useKeyedView(key: string, full: View) {
    const [state, setState] = useState<{ key: string; view: View } | null>(null);
    const view = state?.key === key ? state.view : full;
    const viewRef = useRef(view);
    useEffect(() => { viewRef.current = view; });
    const set = useCallback((v: View) => setState({ key, view: v }), [key]);
    const reset = useCallback(() => setState(null), []);
    return { view, viewRef, set, reset };
}

const SeriesPane: React.FC<{ doc: SeriesDoc; narrow: boolean; panel: PanelState }> = ({ doc, narrow, panel }) => {
    const { t } = useTranslation();
    const [visible, setVisible] = useState<number[]>(() => doc.series.slice(0, Math.min(6, doc.series.length)).map((_, i) => i));
    const [hover, setHover] = useState<{ x: number; at: CanvasPoint } | null>(null);
    const full = useMemo(() => fullView(doc, visible), [doc, visible]);
    const { view, viewRef, set, reset } = useKeyedView(visible.join(','), full);
    const mapRef = useRef<Mapper | null>(null);
    const sizeRef = useRef({ w: 0, h: 0 });

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        sizeRef.current = { w, h };
        mapRef.current = drawSeriesPlot(ctx, w, h, { doc, visible, view, showPeaks: false });
    }, [doc, visible, view]);
    const overlay = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        if (hover) drawCursor(ctx, seriesBox(w, h, doc), hover.at[0]);
    }, [hover, doc]);
    const zoomAt = (factor: number, axes: 'both' | 'x' | 'y', at?: CanvasPoint) => {
        const m = mapRef.current, v = viewRef.current;
        const ax = m && at ? m.dataX(at[0]) : (v.x0 + v.x1) / 2, ay = m && at ? m.dataY(at[1]) : (v.y0 + v.y1) / 2;
        set(zoomView(v, factor, ax, ay, axes, full));
    };
    const nearest = hover ? visible.map(i => ({ i, s: nearestSample(doc.series[i], hover.x) })) : [];
    return (
        <div className={styles.workspace}>
            <div className={styles.column}>
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-tab-btn" onClick={() => zoomAt(ZOOM_STEP, 'x')} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')}><Plus size={13} /></button>
                        <button type="button" className="ui-tab-btn" onClick={() => zoomAt(1 / ZOOM_STEP, 'x')} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')}><Minus size={13} /></button>
                        <button type="button" className="ui-tab-btn" onClick={() => set(fitY(doc, visible, viewRef.current))} aria-label={t('preview.circuitFab.fitY')} title={t('preview.circuitFab.fitY')}><ScanLine size={13} /></button>
                        <button type="button" className="ui-tab-btn" onClick={reset} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><RotateCcw size={13} /></button>
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} aria-label={t('preview.circuitFab.togglePanel')} title={t('preview.circuitFab.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}><PanelRight size={13} /></button>
                    </div>
                </div>
                <div className="vw-stage">
                    <PlotCanvas
                        ariaLabel={doc.title}
                        draw={draw}
                        drawOverlay={overlay}
                        onPan={(dx, dy) => { const { w, h } = sizeRef.current; set(panView(viewRef.current, seriesBox(w, h, doc), dx, dy, 'both', false)); }}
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
                </div>
            </div>
            {panel.open && (
                <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                    <div className="vw-section">{t('preview.circuitFab.series')}<span className={styles.spacer} /><span>{visible.length} / {doc.series.length}</span></div>
                    {doc.series.slice(0, 256).map((s, i) => {
                        const on = visible.includes(i);
                        return (
                            <div key={s.name} className={`vw-row${on ? '' : ' is-off'}`}>
                                <button type="button" className={`ui-plain-button ${styles.toggle}`} aria-pressed={on} onClick={() => setVisible(v => (on ? v.filter(q => q !== i) : [...v, i].sort((a, b) => a - b)))}>
                                    <span className="vw-swatch" style={{ background: seriesColorOf(s, i) }} />
                                    <span className="vw-row-name">{s.name}</span>
                                </button>
                            </div>
                        );
                    })}
                </ViewerPanel>
            )}
        </div>
    );
};

/* ───────────────────────── tables ───────────────────────── */

const InfoPane: React.FC<{ doc: CircuitDoc; label: (k: string) => string }> = ({ doc, label }) => {
    const { t } = useTranslation();
    const [filter, setFilter] = useState('');
    const [pick, setPick] = useState('');
    const keys = doc.detail?.keys;
    const chosen = keys && keys.includes(pick) ? pick : keys?.[0] ?? '';
    const detailTables = useMemo(() => (doc.detail && chosen ? doc.detail.build(chosen) : []), [doc, chosen]);
    return (
        <div className={`vw-scroll ${styles.scroll}`}>
            <div className="vw-kv">
                {doc.info.map(([k, v], i) => (
                    <React.Fragment key={`${k}${i}`}>
                        <span className="vw-kv-key">{label(k)}</span>
                        <span className="vw-kv-value">{v || '—'}</span>
                    </React.Fragment>
                ))}
            </div>
            {(doc.tables.length > 1 || (doc.tables[0]?.total ?? 0) > 20) && (
                <input type="search" className={styles.filter} value={filter} onChange={e => setFilter(e.target.value)} placeholder={t('preview.circuitFab.filter')} aria-label={t('preview.circuitFab.filter')} />
            )}
            {doc.tables.map(tb => <TableView key={tb.title} table={tb} filter={filter} label={label} />)}
            {doc.detail && keys && (
                <>
                    <div className="vw-section">{label(doc.detail.label)}</div>
                    <select className={styles.select} value={chosen} onChange={e => setPick(e.target.value)} aria-label={label(doc.detail.label)}>
                        {keys.map(k => <option key={k} value={k}>{k}</option>)}
                    </select>
                    {detailTables.map(tb => <TableView key={`${chosen}:${tb.title}`} table={tb} filter="" label={label} />)}
                </>
            )}
        </div>
    );
};

const TableView: React.FC<{ table: Table; filter: string; label: (k: string) => string }> = ({ table, filter, label }) => {
    const { t } = useTranslation();
    const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
    const rows = useMemo(() => {
        const f = filter.trim().toLowerCase();
        let out = f ? table.rows.filter(r => r.some(c => c.toLowerCase().includes(f))) : table.rows;
        if (sort) {
            const numeric = table.numeric?.includes(sort.col);
            out = [...out].sort((a, b) => (numeric ? (parseFloat(a[sort.col]) || 0) - (parseFloat(b[sort.col]) || 0) : a[sort.col].localeCompare(b[sort.col])) * sort.dir);
        }
        return out;
    }, [table, filter, sort]);
    if (filter && rows.length === 0) return null;
    // A title that is a key is translated; a computed one (a timing arc) is shown as it is.
    const title = /^[a-zA-Z0-9]+$/.test(table.title) ? label(table.title) : table.title;
    return (
        <>
            <div className="vw-section">{title}<span className={styles.spacer} /><span>{table.rows.length < table.total ? t('preview.circuitFab.headRows', { shown: table.rows.length, total: table.total }) : table.total}</span></div>
            <div className={`vw-scroll ${styles.tableScroll}`}>
                <table className={`vw-table ${table.numeric ? 'vw-table--numeric' : ''} ${styles.table}`}>
                    <thead>
                        <tr>
                            {table.columns.map((c, i) => (
                                <th key={`${c}${i}`} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                                    <button type="button" className={`ui-plain-button ${styles.sortButton}`} onClick={() => setSort(s => (s?.col === i ? (s.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 }))}>
                                        {/^[a-zA-Z0-9]+$/.test(c) && !/^[-\d.e]+$/i.test(c) ? label(c) : c}
                                    </button>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                </table>
            </div>
        </>
    );
};

/* ───────────────────────── pictures and graph ───────────────────────── */

const SvgPicture: React.FC<{ markup: string; name: string }> = ({ markup, name }) => {
    const ref = useRef<HTMLDivElement>(null);
    const clean = useMemo(() => sanitizeSvgMarkup(markup), [markup]);
    useLayoutEffect(() => {
        const host = ref.current;
        if (!host) return;
        replaceWithSvgMarkup(host, clean);
        for (const svg of Array.from(host.children)) { (svg as SVGElement).style.maxWidth = '100%'; (svg as SVGElement).style.height = 'auto'; }
    }, [clean]);
    return <div ref={ref} className={styles.picture} role="img" aria-label={name} />;
};

const ImagesPane: React.FC<{ images: { name: string; markup: string }[] }> = ({ images }) => (
    <div className={`vw-scroll ${styles.scroll}`}>
        {images.map(im => (
            <figure key={im.name} className={styles.figure}>
                <SvgPicture markup={im.markup} name={im.name} />
                <figcaption className={styles.caption}>{im.name}</figcaption>
            </figure>
        ))}
    </div>
);

const GraphPane: React.FC<{ dot: string }> = ({ dot }) => {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const [state, setState] = useState<{ dot: string; error?: string } | null>(null);
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const { instance } = await import('@viz-js/viz');
                const viz = await instance();
                if (cancelled) return;
                // Graphviz writes what it is given into the drawing; the same cleaning as for any generated SVG.
                const svg = sanitizeSvgElement(viz.renderSVGElement(dot));
                svg.style.maxWidth = '100%';
                svg.style.height = 'auto';
                ref.current?.replaceChildren(svg);
                setState({ dot });
            } catch (e) {
                if (!cancelled) setState({ dot, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [dot]);
    const ready = state?.dot === dot;
    return (
        <div className={`vw-scroll ${styles.scroll} ${styles.graphMat}`}>
            {!ready && <StatusPane tone="loading" overlay>{t('preview.circuitFab.drawingGraph')}</StatusPane>}
            {ready && state?.error && <StatusPane tone="error" overlay>{state.error}</StatusPane>}
            <div ref={ref} />
        </div>
    );
};

export default CircuitDocPreview;
