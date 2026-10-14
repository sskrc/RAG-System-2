import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, AlertCircle, Loader2, Maximize2, PanelRight, Pause, Play, RotateCcw } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { decodeMdl, exprText, looksLikeMdl, norm, parseMDL, type GraphDef, type MdlModel, type MdlVar, type VarObj, type VarRole } from './vensim/mdlModel';
import { compileModel, runSim, SeriesCache, type CompiledSim, type IntegrationMethod } from './vensim/mdlSim';
import { C, diagramBBox, drawDiagram, drawPanels, fmt, graphPanels, hitTest, niceTicks, SERIES_COLORS, type ChartPanel } from './vensim/vensimDraw';
import { apiFetch } from '../../../../lib/api';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import styles from './VensimPreview.module.css';
import ViewerPanel from '../Common/ViewerPanel';

// Vensim .mdl viewer + in-browser simulator (SyntheSim style sliders).
// Everything is parsed and integrated on the client; the backend only serves the file.

interface VensimPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Tab = 'diagram' | 'graph' | 'table' | 'eq' | 'src';

/**
 * The colour a variable's role badge is drawn in.
 *
 * Drawing data, not chrome: these are the same values `vensimDraw` paints the
 * corresponding boxes on the diagram with, so the badge in the panel and the
 * shape on the canvas have to agree. Tokenising them would break that
 * agreement, which is the whole point of the badge.
 */
const ROLE_COLORS: Record<VarRole, string> = { stock: C.stock, flow: '#bcc6d4', aux: C.dim, const: C.const, lookup: '#9085e9' };

const FUNCS = new Set(['integ', 'if then else', 'min', 'max', 'abs', 'exp', 'ln', 'log', 'sqrt', 'sin', 'cos', 'tan', 'integer', 'modulo', 'step', 'pulse', 'pulse train', 'ramp', 'zidz', 'xidz', 'smooth', 'smoothi', 'smooth3', 'smooth3i', 'delay1', 'delay1i', 'delay3', 'delay3i', 'delay fixed', 'initial', 'active initial', 'with lookup', 'random uniform', 'random normal', 'sample if true', 'power', 'lookup extrapolate', 'a function of']);

/** Highlight an equation body: variables, functions and numbers. */
function highlightExpr(m: MdlModel, text: string): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    const re = /([\p{L}_][\p{L}\p{N}_ ]*[\p{L}\p{N}_]|[\p{L}_])|(\d+\.?\d*(?:[eE][+-]?\d+)?)/gu;
    let last = 0, i = 0, mm: RegExpExecArray | null;
    while ((mm = re.exec(text))) {
        if (mm.index > last) out.push(text.slice(last, mm.index));
        if (mm[1] !== undefined) {
            const k = norm(mm[1]);
            // An equation is the file speaking, so the three things this
            // distinguishes are syntax roles: a reference to another variable
            // is the identifier role, a Vensim builtin the function role, a
            // literal the number role.
            if (m.vars.has(k)) out.push(<span key={i++} className="vw-syn-key">{mm[1]}</span>);
            else if (FUNCS.has(k)) out.push(<span key={i++} className="vw-syn-function">{mm[1]}</span>);
            else out.push(mm[1]);
        } else {
            out.push(<span key={i++} className="vw-syn-number">{mm[2]}</span>);
        }
        last = mm.index + mm[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
}

/* ───────────────────────── chart card ───────────────────────── */
interface ChartCardProps {
    title: string;
    subtitle?: string;
    legend?: React.ReactNode;
    children?: React.ReactNode;
    panels: ChartPanel[];
    times: Float64Array | null;
    cursor: number;
    onCursor: (row: number) => void;
    emptyText: string;
    xlabel: string;
}
const ChartCard: React.FC<ChartCardProps> = ({ title, subtitle, legend, children, panels, times, cursor, onCursor, emptyText, xlabel }) => {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const geoRef = useRef<{ x0: number; x1: number } | null>(null);
    const [hover, setHover] = useState<number | null>(null);
    const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
    const [wrapWidth, setWrapWidth] = useState(300);

    const draw = useCallback(() => {
        const wrap = wrapRef.current, canvas = canvasRef.current;
        if (!wrap || !canvas) return;
        const W = Math.max(200, wrap.clientWidth);
        const H = Math.min(560, Math.max(160, panels.length * (panels.length > 1 ? 120 : 220) + 30));
        const dpr = window.devicePixelRatio || 1;
        canvas.style.height = `${H}px`;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        if (!times || !panels.length) {
            // The chart's own dim ink; a canvas cannot read a custom property,
            // and this is the same value the axes and labels are drawn in.
            ctx.fillStyle = C.dim; ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(emptyText, W / 2, H / 2);
            geoRef.current = null;
            return;
        }
        const g = drawPanels(ctx, 0, 0, W, H, panels, times, { labels: true, cursor, hover, xlabel });
        geoRef.current = g ? { x0: g.x0, x1: g.x1 } : null;
    }, [panels, times, cursor, hover, emptyText, xlabel]);

    useEffect(() => {
        const wrap = wrapRef.current;
        if (!wrap) return;
        const ro = new ResizeObserver(() => setWrapWidth(wrap.clientWidth));
        ro.observe(wrap);
        return () => ro.disconnect();
    }, []);
    useEffect(() => { draw(); }, [draw, wrapWidth]);

    const idxAt = (e: React.PointerEvent | React.MouseEvent) => {
        const g = geoRef.current, canvas = canvasRef.current;
        if (!g || !canvas || !times) return null;
        const r = canvas.getBoundingClientRect();
        const f = (e.clientX - r.left - g.x0) / (g.x1 - g.x0);
        return Math.max(0, Math.min(times.length - 1, Math.round(f * (times.length - 1))));
    };

    return (
        <div className="vw-card">
            <div className={styles.chartHeader}>
                <h2 className={styles.chartTitle}>{title}</h2>
                {subtitle && <small className={styles.chartSubtitle}>{subtitle}</small>}
                <div className={styles.chartHeaderSpacer} />
                {legend}
            </div>
            {children}
            <div ref={wrapRef} className={styles.plotWrap}>
                {/* pointer-only: a click puts the time cursor there; the time
                    slider and the table rows move it from the keyboard. */}
                <canvas
                    ref={canvasRef}
                    className={styles.chartCanvas}
                    onPointerMove={e => { const i = idxAt(e); if (i === null) return; setHover(i); const r = e.currentTarget.getBoundingClientRect(); setTip({ x: e.clientX - r.left, y: e.clientY - r.top }); }}
                    onPointerLeave={() => { setHover(null); setTip(null); }}
                    onClick={e => { const i = idxAt(e); if (i !== null) onCursor(i); }}
                />
                {hover !== null && tip && times && (
                    // Chrome, not on-media: the plot is drawn on a transparent
                    // canvas over this card, so what is behind the tooltip is
                    // the card's own surface rather than the file's pixels.
                    <div className={styles.chartTooltip} style={{
                        left: Math.min(tip.x + 14, Math.max(0, wrapWidth - 190)),
                        top: Math.max(4, tip.y - 20),
                    }}>
                        <div className={styles.tooltipTime}>Time = <b className={styles.tooltipTimeValue}>{fmt(times[hover])}</b></div>
                        {panels.flatMap(p => p.series.filter(s => !s.off)).map(s => (
                            <div key={s.key} className={styles.tooltipSeriesRow}>
                                {/* The series' own colour, as plotted. */}
                                <span className={styles.tooltipSwatch} style={{ background: s.color }} />
                                <span className={styles.tooltipSeriesName}>{s.name}</span>
                                <b>{fmt(s.data[hover])}</b>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

/* ───────────────────────── main component ───────────────────────── */
const VensimPreview: React.FC<VensimPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [notMdl, setNotMdl] = useState<string | null>(null);
    const [model, setModel] = useState<MdlModel | null>(null);
    const [sim, setSim] = useState<CompiledSim | null>(null);
    const [sc, setSc] = useState<SeriesCache | null>(null);
    const [simError, setSimError] = useState<string | null>(null);
    const [overrides, setOverrides] = useState<Map<string, number>>(new Map());
    const [method, setMethod] = useState<IntegrationMethod>('euler');
    const [tab, setTab] = useState<Tab>('diagram');
    const [viewIdx, setViewIdx] = useState(0);
    const [sel, setSel] = useState<string | null>(null);
    const [hover, setHover] = useState<{ o: VarObj; sp: [number, number] } | null>(null);
    const [cursor, setCursor] = useState(0);
    const [cursorAuto, setCursorAuto] = useState(true);
    const [playing, setPlaying] = useState(false);
    const [showSpark, setShowSpark] = useState(true);
    const [showVals, setShowVals] = useState(true);
    const [custom, setCustom] = useState<string[]>([]);
    const [customOverlay, setCustomOverlay] = useState(false);
    const [graphOff, setGraphOff] = useState<Set<string>>(new Set());
    const [tableVars, setTableVars] = useState<string[] | null>(null);
    const [tableStride, setTableStride] = useState(1);
    const [varFilter, setVarFilter] = useState('');
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);
    const [flash, setFlash] = useState<string | null>(null);
    const [status, setStatus] = useState<{ x: number; y: number; k: number; w: number; h: number } | null>(null);

    const drawRef = useRef({ model, sc, cursor, sel, hoverKey: hover?.o.key ?? null, viewIdx, showSpark, showVals });
    const labelsRef = useRef({ noSketch: '', pending: '' });
    useEffect(() => {
        drawRef.current = { model, sc, cursor, sel, hoverKey: hover?.o.key ?? null, viewIdx, showSpark, showVals };
        labelsRef.current = { noSketch: t('preview.vensim.noSketch'), pending: t('preview.vensim.resultsPending') };
    });

    const { canvasRef, viewRef, fit, requestDraw, centerOn, zoomCenter } = useCanvasViewport({
        yUp: false,
        minScale: 0.05,
        maxScale: 40,
        fitRatio: 0.9,
        maxFitScale: 2.2,
        draw: useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            const d = drawRef.current;
            if (!d.model) { ctx.fillStyle = C.canvas; ctx.fillRect(0, 0, v.w, v.h); return; }
            drawDiagram(ctx, v, {
                model: d.model, viewIdx: d.viewIdx, sc: d.sc, cursor: d.cursor, sel: d.sel, hover: d.hoverKey,
                showSpark: d.showSpark, showVals: d.showVals, emptyText: '', noSketchText: labelsRef.current.noSketch, pendingText: labelsRef.current.pending,
            });
        }, []),
        onHover: useCallback((w: [number, number] | null, sp: [number, number] | null) => {
            const d = drawRef.current;
            if (!d.model || !w || !sp) { setHover(h => (h ? null : h)); return; }
            const view = d.model.views[d.viewIdx];
            const o = view ? hitTest(view, w[0], w[1]) : null;
            setHover(h => {
                if (!o) return h ? null : h;
                if (h && h.o === o && h.sp[0] === sp[0] && h.sp[1] === sp[1]) return h;
                return { o, sp };
            });
        }, []),
        onClick: useCallback((w: [number, number], e: PointerEvent) => {
            const d = drawRef.current;
            if (!d.model) return;
            const view = d.model.views[d.viewIdx];
            const o = view ? hitTest(view, w[0], w[1]) : null;
            if (o) {
                if (e.shiftKey || e.ctrlKey || e.metaKey) {
                    const mv = d.model.vars.get(o.key);
                    if (mv && mv.role !== 'const') setCustom(c => (c.includes(o.key) ? c.filter(k => k !== o.key) : (c.length >= 8 ? c : [...c, o.key])));
                } else setSel(s => (s === o.key ? null : o.key));
            } else setSel(null);
        }, []),
        onViewChange: useCallback((v: Viewport2D) => {
            if (!v.mouse) { setStatus(s => (s ? null : s)); return; }
            setStatus({ x: v.mouse[0], y: v.mouse[1], k: v.k, w: v.w, h: v.h });
        }, []),
    });

    // Declared after the ref-sync effect above so the canvas redraws with fresh state.
    useEffect(() => { requestDraw(); }, [model, sc, cursor, sel, hover, viewIdx, showSpark, showVals, requestDraw]);

    // load + parse + compile
    useEffect(() => {
        let cancelled = false;
        setLoading(true); setError(null); setNotMdl(null); setModel(null); setSim(null); setSc(null); setSimError(null);
        setOverrides(new Map()); setSel(null); setHover(null); setCustom([]); setTableVars(null); setViewIdx(0); setCursorAuto(true); setPlaying(false);
        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const text = decodeMdl(await res.arrayBuffer());
                if (cancelled) return;
                if (!looksLikeMdl(text)) { setNotMdl(text.slice(0, 20000)); setLoading(false); return; }
                const m = parseMDL(text, filename);
                let compiled: CompiledSim;
                try { compiled = compileModel(m); }
                catch (e) { compiled = { vars: [], byKey: new Map(), errors: ['compile error: ' + (e instanceof Error ? e.message : String(e))], stateful: [], n: 0, rngSeed: 0, constOrder: [], auxOrder: [], initOrder: null, initFallback: false, stocks: [] }; }
                setModel(m);
                setSim(compiled);
                setLoading(false);
                viewRef.current.touched = false;
                const view = m.views[0];
                requestAnimationFrame(() => fit(view ? diagramBBox(view) : [0, 0, 400, 300]));
            } catch (e) {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : String(e));
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, filename, shareToken, fit, viewRef]);

    // run the simulation whenever inputs change
    useEffect(() => {
        if (!sim || sim.errors.length) { setSc(null); return; }
        try {
            const { results, error: err } = runSim(sim, overrides, method);
            if (results) {
                setSc(new SeriesCache(sim, results));
                setCursor(c => (cursorAuto ? results.nsave - 1 : Math.min(c, results.nsave - 1)));
            } else setSc(null);
            setSimError(err);
        } catch (e) {
            setSc(null);
            setSimError('run error: ' + (e instanceof Error ? e.message : String(e)));
        }
    }, [sim, overrides, method, cursorAuto]);

    // playback
    useEffect(() => {
        if (!playing || !sc) return;
        const total = sc.results.nsave;
        const per = 6000 / total;
        let last = performance.now();
        let raf = 0;
        const step = (now: number) => {
            const adv = Math.floor((now - last) / per);
            if (adv >= 1) {
                last += adv * per;
                setCursor(c => {
                    const n = c + adv;
                    if (n >= total - 1) { setPlaying(false); return total - 1; }
                    return n;
                });
            }
            raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [playing, sc]);

    useEffect(() => {
        if (!flash) return;
        const id = setTimeout(() => setFlash(null), 1800);
        return () => clearTimeout(id);
    }, [flash]);

    const setCursorManual = (i: number) => {
        if (!sc) return;
        setCursorAuto(false);
        setCursor(Math.max(0, Math.min(sc.results.nsave - 1, i)));
    };
    const togglePlay = () => {
        if (!sc) return;
        if (!playing && cursor >= sc.results.nsave - 1) { setCursorAuto(false); setCursor(0); }
        setPlaying(p => !p);
    };

    const currentView = model?.views[viewIdx];
    const fitDiagram = useCallback(() => {
        const m = model;
        if (!m) return;
        const view = m.views[viewIdx];
        viewRef.current.touched = false;
        fit(view ? diagramBBox(view) : [0, 0, 400, 300]);
    }, [model, viewIdx, fit, viewRef]);

    const focusVar = (key: string) => {
        if (!model) return;
        let found: { o: VarObj; i: number } | null = null;
        model.views.forEach((v, i) => {
            if (found) return;
            const o = v.objs.find((x): x is VarObj => x.type === 'var' && x.key === key && !x.hid);
            if (o) found = { o, i };
        });
        if (!found) return;
        const f: { o: VarObj; i: number } = found;
        if (f.i !== viewIdx) { setViewIdx(f.i); setTab('diagram'); }
        const k = viewRef.current.k < 0.8 ? 1.2 : viewRef.current.k;
        requestAnimationFrame(() => centerOn(f.o.x, f.o.y, k));
    };

    const selectVar = (key: string) => setSel(s => (s === key ? null : key));
    const toggleCustom = (key: string) => {
        setCustom(c => {
            if (c.includes(key)) return c.filter(k => k !== key);
            if (c.length >= 8) { setFlash(t('preview.vensim.customLimit')); return c; }
            return [...c, key];
        });
    };
    const colorFor = (key: string) => SERIES_COLORS[Math.max(0, custom.indexOf(key)) % 8];

    const setOverride = (key: string, value: number) => {
        if (!Number.isFinite(value)) return;
        setOverrides(prev => { const n = new Map(prev); n.set(key, value); return n; });
    };

    /* derived */
    const timeUnits = useMemo(() => {
        if (!model) return '';
        const v = model.vars.get('time step') || model.vars.get('final time');
        return v ? v.units : '';
    }, [model]);
    const allVars = useMemo(() => (model ? model.order.map(k => model.vars.get(k)!) : []), [model]);
    const params = useMemo(() => allVars.filter(v => v.role === 'const' && !v.isControl && !v.err), [allVars]);
    const errors = useMemo(() => [...(model?.errors ?? []), ...(sim?.errors ?? [])], [model, sim]);
    const stockCount = useMemo(() => allVars.filter(v => v.kind === 'stock').length, [allVars]);
    const flowCount = useMemo(() => allVars.filter(v => v.isFlow).length, [allVars]);
    const times = sc ? sc.times : null;

    const effectiveTableVars = useMemo(() => {
        if (!model || !sc) return [];
        if (tableVars) return tableVars.filter(k => sc.has(k));
        const tdef = model.tables[0];
        if (tdef) return tdef.groups.flat().map(g => g.key).filter(k => sc.has(k));
        return model.order.filter(k => { const v = model.vars.get(k)!; return !v.err && (v.kind === 'stock' || v.isFlow) && sc.has(k); });
    }, [model, sc, tableVars]);

    const tableCSV = () => {
        if (!model || !sc) return '';
        const r = sc.results;
        const q = (s: string | number) => '"' + String(s).replace(/"/g, '""') + '"';
        const lines = [['Time', ...effectiveTableVars.map(k => model.vars.get(k)!.name)].map(q).join(',')];
        for (let i = 0; i < r.nsave; i++) lines.push([r.times[i], ...effectiveTableVars.map(k => sc.valueAt(k, i) ?? '')].join(','));
        return '\uFEFF' + lines.join('\r\n');
    };

    const roleLabel = (v: MdlVar) => (v.err ? t('preview.vensim.roleError') : t(`preview.vensim.role_${v.role}`));

    const ctlValue = (key: string, dflt: number) => {
        if (overrides.has(key)) return overrides.get(key)!;
        const v = model?.vars.get(key);
        if (v?.expr?.k === 'num') return v.expr.v;
        if (sc) return ({ 'initial time': sc.results.t0, 'final time': sc.results.tf, 'time step': sc.results.dt, saveper: sc.results.sp } as Record<string, number>)[key] ?? dflt;
        return dflt;
    };

    /* ───────── render helpers ───────── */
    const tabItems = [
        { key: 'diagram' as Tab, label: t('preview.vensim.diagram') },
        { key: 'graph' as Tab, label: t('preview.vensim.graphs') },
        { key: 'table' as Tab, label: t('preview.vensim.table') },
        { key: 'eq' as Tab, label: t('preview.vensim.equations') },
        { key: 'src' as Tab, label: t('preview.vensim.source') },
    ];

    if (notMdl !== null) {
        return (
            <div className="vw-shell">
                {/* The viewer apologising for the file rather than titling it. */}
                <div className={`vw-bar ${styles.notMdlBar}`}><AlertCircle size={15} /> {t('preview.vensim.notMdl')}</div>
                <pre className={`vw-code vw-scroll ${styles.notMdlSource}`}>{notMdl}</pre>
            </div>
        );
    }

    const renderDiagram = () => (
        // The sketch is drawn in Vensim's own palette, so this rectangle is a
        // media stage: its ground and everything floating on it stay fixed
        // across themes, because what is behind them is the file's picture.
        <div className={`vw-stage ${styles.diagramStage}`}>
            <canvas ref={canvasRef} className={`${styles.diagramCanvas} ${hover ? styles.diagramCanvasHovering : styles.diagramCanvasIdle}`} />
            {model && model.views.length > 1 && (
                <div className={`vw-plate ${styles.viewSwitcher}`}>
                    {model.views.map((v, i) => (
                        <button key={i} className={`vw-media-btn${i === viewIdx ? ' is-active' : ''}`} onClick={() => { setViewIdx(i); viewRef.current.touched = false; requestAnimationFrame(() => fit(diagramBBox(v))); }}>{v.name}</button>
                    ))}
                </div>
            )}
            {(errors.length > 0 || simError) && !loading && (
                <div className={styles.errorOverlay}>
                    {/* On the canvas, not on the app: `--danger` is a dark red on a
                        near-transparent red wash, which over a near-black diagram is
                        unreadable. `.vw-plate-danger` / `-warning` are the two tints
                        that survive a dark plate in either theme. */}
                    <div className={`vw-plate vw-plate--block ${errors.length ? 'vw-plate-danger' : 'vw-plate-warning'} ${styles.errorPlate}`}>
                        {errors.length ? `${t('preview.vensim.cannotSimulate')}: ${errors[0]}${errors.length > 1 ? ` … +${errors.length - 1}` : ''}` : simError}
                    </div>
                </div>
            )}
            {hover && model && (() => {
                const v = model.vars.get(hover.o.key);
                const w = status?.w ?? 800, h = status?.h ?? 600;
                const left = hover.sp[0] + 16 > w - 300 ? Math.max(4, hover.sp[0] - 300) : hover.sp[0] + 16;
                const top = hover.sp[1] + 16 > h - 140 ? Math.max(4, hover.sp[1] - 140) : hover.sp[1] + 16;
                return (
                    // A multi-line readout on the stage. `.vw-plate` is a
                    // single-line flex pill, so this one keeps its own box and
                    // takes the `--on-media-*` values directly: the theme must
                    // not lighten it, because the diagram behind it does not.
                    <div className={styles.hoverReadout} style={{ left, top }}>
                        <b>{hover.o.name}</b>
                        {v ? (
                            <>
                                <span className={styles.badge} style={{ color: v.err ? C.neg : ROLE_COLORS[v.role] }}>{roleLabel(v)}</span>
                                {v.units && <span className={styles.hoverUnits}> {v.units}</span>}
                                <div className={styles.hoverEquation}>{v.kind === 'stock' ? `INTEG(${exprText(v.eqText)})` : v.eqText}</div>
                                {v.err && <div style={{ color: C.neg }}>{v.err}</div>}
                                {sc && sc.has(v.key) && <div>t = {fmt(sc.times[cursor])}: <span className={styles.hoverValue} style={{ color: C.sel }}>{fmt(sc.valueAt(v.key, cursor))}</span></div>}
                                {v.comment && <div className={styles.hoverComment}>{v.comment}</div>}
                            </>
                        ) : <div className={styles.hoverUndefinedNote}>{hover.o.bits === 2 ? t('preview.vensim.shadowVar') : t('preview.vensim.undefinedEq')}</div>}
                    </div>
                );
            })()}
            {sc && !compact && (
                <div className={`vw-plate vw-plate--bottom ${styles.playbackBar}`}>
                    <button onClick={togglePlay} title={t(playing ? 'preview.vensim.pause' : 'preview.vensim.play')} className={`vw-media-btn ${styles.playButton}`}>
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    {/* `C.sel` is the amber the canvas draws the time cursor in:
                        the slider and the readout name the same instant. */}
                    <input type="range" min={0} max={sc.results.nsave - 1} value={cursor} step={1} onChange={e => { setPlaying(false); setCursorManual(+e.target.value); }} className={styles.timeSlider} style={{ accentColor: C.sel }} />
                    <div className={styles.timeReadout}>
                        t = <b style={{ color: C.sel }}>{fmt(sc.times[cursor])}</b>{timeUnits ? ` ${timeUnits}` : ''}
                    </div>
                </div>
            )}
            {!compact && !narrow && model && (
                <div className={`vw-plate vw-plate--bottom-left vw-plate-dim ${styles.modelStats} ${sc ? styles.modelStatsWithPlayback : styles.modelStatsNoPlayback}`}>
                    <span>{t('preview.vensim.stocks')} {stockCount}</span>
                    <span>{t('preview.vensim.flows')} {flowCount}</span>
                    <span>{t('preview.vensim.variables')} {model.vars.size}</span>
                    {sc && <span>{t('preview.vensim.rows', { count: sc.results.nsave })}</span>}
                    {status && <span>X {status.x.toFixed(0)} Y {status.y.toFixed(0)}</span>}
                </div>
            )}
            {!narrow && <div className={`vw-plate vw-plate--bottom-right vw-hint ${(sc && !compact) ? styles.panZoomHintWithPlayback : styles.panZoomHintNoPlayback}`}>{t('preview.vensim.panZoomHint')}</div>}
            {!compact && (
                <div className={`vw-plate ${styles.zoomControls} ${(model && model.views.length > 1) ? styles.zoomControlsMultiView : styles.zoomControlsSingleView}`}>
                    <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} className={`vw-media-btn ${styles.zoomButton}`}>+</button>
                    <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} className={`vw-media-btn ${styles.zoomButton}`}>−</button>
                </div>
            )}
        </div>
    );

    const renderGraphs = () => {
        if (!model) return null;
        const xlabel = 'Time' + (timeUnits ? ` (${timeUnits})` : '');
        const empty = sc ? t('preview.vensim.selectVariables') : t('preview.vensim.noResults');
        const customPanels: ChartPanel[] = sc
            ? (() => {
                const ser = custom.map(k => ({ key: k, name: model.vars.get(k)!.name, data: sc.series(k), color: colorFor(k) })).filter(s => s.data) as ChartPanel['series'];
                return customOverlay ? (ser.length ? [{ series: ser }] : []) : ser.map(s => ({ series: [s] }));
            })()
            : [];
        const candidates = allVars.filter(v => !v.err && v.kind !== 'lookup' && !v.isControl && v.role !== 'const');
        return (
            <div className={styles.graphsScroll}>
                <div className={styles.chartList}>
                    <ChartCard
                        title={t('preview.vensim.custom')} subtitle={t('preview.vensim.customHint')}
                        panels={customPanels} times={times} cursor={cursor} onCursor={setCursorManual} emptyText={empty} xlabel={xlabel}
                        legend={(
                            // Not `.vw-row`: a row is full width, and this one
                            // sits in a card's header beside the title.
                            <label className={styles.overlayToggle}>
                                <input type="checkbox" checked={customOverlay} onChange={e => setCustomOverlay(e.target.checked)} className={styles.overlayCheckbox} />
                                {t('preview.vensim.overlayAxes')}
                            </label>
                        )}
                    >
                        <div className={styles.customChips}>
                            {candidates.map(v => (
                                <button type="button" aria-pressed={custom.includes(v.key)} key={v.key} className={`ui-plain-button ${styles.chip} ${custom.includes(v.key) ? styles.chipOn : styles.chipOff}`} style={custom.includes(v.key) ? { borderColor: colorFor(v.key) } : undefined} onClick={() => toggleCustom(v.key)}>{v.name}</button>
                            ))}
                        </div>
                    </ChartCard>
                    {model.graphs.map((g: GraphDef) => {
                        const panels = sc ? graphPanels(model, sc, g).map(p => ({ ...p, series: p.series.map(s => ({ ...s, off: graphOff.has(g.key + '|' + s.key) })) })).filter(p => p.series.some(s => !s.off)) : [];
                        let ci = 0;
                        const legend = (
                            <div className={styles.graphLegend}>
                                {g.groups.flat().filter(gv => sc?.has(gv.key)).map(gv => {
                                    const col = SERIES_COLORS[ci++ % 8];
                                    const id = g.key + '|' + gv.key;
                                    const off = graphOff.has(id);
                                    return (
                                        <button type="button" aria-pressed={!off} key={id} onClick={() => setGraphOff(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
                                            className={`ui-plain-button ${styles.legendItem} ${off ? styles.legendItemHidden : styles.legendItemShown}`}>
                                            {/* The series' own colour, as plotted. */}
                                            <span className={styles.legendSwatch} style={{ background: col }} />
                                            {model.vars.get(gv.key)?.name ?? gv.name}
                                        </button>
                                    );
                                })}
                            </div>
                        );
                        return (
                            <ChartCard key={g.key} title={g.title} subtitle={g.groups.length > 1 ? t('preview.vensim.axesSplit', { count: g.groups.length }) : undefined}
                                legend={legend} panels={panels} times={times} cursor={cursor} onCursor={setCursorManual} emptyText={empty} xlabel={xlabel} />
                        );
                    })}
                    {!model.graphs.length && <div className="vw-note">{t('preview.vensim.noGraphDefs')}</div>}
                </div>
            </div>
        );
    };

    const renderTable = () => {
        if (!model) return null;
        if (!sc) return <StatusPane overlay filled={false} padded>{t('preview.vensim.noResults')}</StatusPane>;
        const r = sc.results;
        const rows: number[] = [];
        for (let i = 0; i < r.nsave; i += tableStride) rows.push(i);
        return (
            <div className={styles.tableView}>
                <div className={styles.tableToolbar}>
                    <div className={styles.tableVarChips}>
                        {allVars.filter(v => !v.err && v.kind !== 'lookup' && !v.isControl && v.role !== 'const').map(v => (
                            <button type="button" aria-pressed={effectiveTableVars.includes(v.key)} key={v.key} className={`ui-plain-button ${styles.chip} ${effectiveTableVars.includes(v.key) ? styles.chipOn : styles.chipOff}`} onClick={() => {
                                const cur = effectiveTableVars;
                                setTableVars(cur.includes(v.key) ? cur.filter(k => k !== v.key) : [...cur, v.key]);
                            }}>{v.name}</button>
                        ))}
                    </div>
                    <select value={tableStride} onChange={e => setTableStride(+e.target.value)} className={`vw-field ${styles.strideSelect}`}>
                        {[1, 2, 5, 10, 20].map(n => <option key={n} value={n}>{n === 1 ? t('preview.vensim.allRows') : t('preview.vensim.everyNRows', { count: n })}</option>)}
                    </select>
                    <button className="ui-tab-btn" onClick={() => { void copyTextToClipboard(tableCSV()).then((copied) => setFlash(t(copied ? 'preview.vensim.copied' : 'preview.vensim.copyFailed'))); }}>{t('preview.vensim.copyCsv')}</button>
                    <button className="ui-tab-btn" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([tableCSV()], { type: 'text/csv' })); a.download = filename.replace(/\.mdl$/i, '') + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }}>{t('preview.vensim.downloadCsv')}</button>
                </div>
                <div className={`vw-scroll ${styles.tableScroll}`}>
                    <table className={`vw-table vw-table--numeric ${styles.dataTable}`}>
                        <thead>
                            <tr>
                                {/* The time column is frozen as well as sticky, so
                                    it needs the head's own opaque fill to cover the
                                    cells scrolling under it. */}
                                <th className={styles.timeHeader}>Time{timeUnits ? ` (${timeUnits})` : ''}</th>
                                {effectiveTableVars.map(k => <th key={k} className={styles.valueHeader}>{model.vars.get(k)!.name}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(i => (
                                // The cursor row marks the instant the charts draw
                                // their amber cursor at, so it carries the warning
                                // wash rather than a neutral selection tint.
                                // pointer-only: anywhere on the row moves the cursor; the time
                                // is its button, and its click is this one (it has none of its own).
                                <tr key={i} onClick={() => setCursorManual(i)} className={`${styles.timeRow} ${(i === cursor) ? styles.timeRowAtCursor : ''}`}>
                                    <td className={styles.timeCell}>
                                        <button type="button" className="ui-plain-button" aria-current={i === cursor ? 'true' : undefined}>{fmt(r.times[i])}</button>
                                    </td>
                                    {effectiveTableVars.map(k => <td key={k} className={styles.valueCell}>{fmt(sc.valueAt(k, i))}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        );
    };

    const renderEquations = () => {
        if (!model) return null;
        const secs: [VarRole | 'control', string][] = [
            ['stock', t('preview.vensim.secStocks')], ['flow', t('preview.vensim.secFlows')], ['aux', t('preview.vensim.secAux')],
            ['const', t('preview.vensim.secConst')], ['lookup', t('preview.vensim.secLookup')], ['control', t('preview.vensim.secControl')],
        ];
        return (
            <div className={styles.equationsScroll}>
                <div className={styles.equationList}>
                    {secs.map(([role, title]) => {
                        const list = allVars.filter(v => (role === 'control' ? v.isControl : (!v.isControl && (v.err ? role === 'aux' : v.role === role))));
                        if (!list.length) return null;
                        return (
                            <div key={role}>
                                <h2 className={`vw-section ${styles.equationGroupTitle}`}>{title} ({list.length})</h2>
                                {list.map(v => (
                                    // `C.sel` for the selected card: the same amber
                                    // the canvas outlines the selected shape in, so
                                    // the two views agree on what is selected.
                                    <div key={v.key} id={`vensim-eq-${v.key}`} className={`vw-card ${styles.equationCard}`} style={{ borderColor: v.key === sel ? C.sel : undefined }}>
                                        <div className={styles.equationHeader}>
                                            <button type="button" className={`ui-plain-button ${styles.equationName}`} onClick={() => { selectVar(v.key); setTab('diagram'); focusVar(v.key); }}>{v.name}</button>
                                            <span className={styles.badge} style={{ color: v.err ? C.neg : ROLE_COLORS[v.role] }}>{roleLabel(v)}</span>
                                            {v.range && <span className={`${styles.badge} ${styles.rangeBadge}`}>[{v.range.min ?? ''}, {v.range.max ?? ''}{v.range.step != null ? `, ${v.range.step}` : ''}]</span>}
                                            {sc && sc.has(v.key) && <span className={styles.badge} style={{ color: C.sel }}>t={fmt(sc.times[cursor])}: {fmt(sc.valueAt(v.key, cursor))}</span>}
                                            <span className={styles.equationUnits}>{v.units}</span>
                                        </div>
                                        <div className={`vw-code ${styles.equationBody}`}>
                                            = {v.kind === 'stock' ? <>INTEG( {highlightExpr(model, exprText(v.eqText))} )</> : highlightExpr(model, v.eqText)}
                                        </div>
                                        {v.err && <div className={`${styles.message} ${styles.messageError} ${styles.equationError}`}>{v.err}</div>}
                                        {v.comment && <div className={styles.equationComment}>{v.comment}</div>}
                                        {(v.deps.size > 0 || v.usedBy.size > 0) && (
                                            <div className={styles.equationDeps}>
                                                {v.deps.size > 0 && <>{t('preview.vensim.uses')}: {[...v.deps].map((k, i) => <React.Fragment key={k}>{i > 0 && ', '}<button type="button" className={`ui-plain-button ${styles.depLink}`} onClick={() => { selectVar(k); document.getElementById(`vensim-eq-${k}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }}>{model.vars.get(k)?.name ?? k}</button></React.Fragment>)}</>}
                                                {v.deps.size > 0 && v.usedBy.size > 0 && '  ·  '}
                                                {v.usedBy.size > 0 && <>→ {t('preview.vensim.affects')}: {[...v.usedBy].map((k, i) => <React.Fragment key={k}>{i > 0 && ', '}<button type="button" className={`ui-plain-button ${styles.depLink}`} onClick={() => { selectVar(k); document.getElementById(`vensim-eq-${k}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }}>{model.vars.get(k)?.name ?? k}</button></React.Fragment>)}</>}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    };

    const renderSource = () => {
        if (!model) return null;
        const si = model.src.indexOf('\\\\\\---///');
        const eq = si >= 0 ? model.src.slice(0, si) : model.src;
        const sk = si >= 0 ? model.src.slice(si) : '';
        return (
            <pre className={`vw-code vw-scroll ${styles.sourceCode}`}>
                {/* A `~` line carries the units and documentation, a `{...}` line
                    a macro or group marker, and everything after the sketch
                    delimiter is the drawing, not the model. All three are
                    commentary around the equations, so all three take the one
                    comment role rather than the three separate greys they had —
                    none of which had a light value. */}
                {eq.split('\n').map((line, i) => {
                    const tl = line.trim();
                    const cls = tl.startsWith('~') || tl.startsWith('{') ? 'vw-syn-comment' : undefined;
                    return <React.Fragment key={i}><span className={cls}>{line}</span>{'\n'}</React.Fragment>;
                })}
                <span className="vw-syn-comment">{sk}</span>
            </pre>
        );
    };

    const renderPanel = () => {
        if (!model) return null;
        return (
            <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                <div className="vw-section">
                    {t('preview.vensim.simulation')}<span className={styles.sectionSpacer} />
                    {sc && <span className={styles.simTiming}>{t('preview.vensim.rows', { count: sc.results.nsave })} / {sc.results.ms.toFixed(1)} ms</span>}
                </div>
                <div className={styles.simControls}>
                    {([['INITIAL TIME', 'initial time', 0], ['FINAL TIME', 'final time', 100], ['TIME STEP', 'time step', 1], ['SAVEPER', 'saveper', 1]] as [string, string, number][]).map(([label, key, dflt]) => (
                        <React.Fragment key={key}>
                            <label className={styles.controlLabel}>{label}{model.vars.get(key)?.units ? ` (${model.vars.get(key)!.units})` : ''}</label>
                            <input type="number" step="any" defaultValue={ctlValue(key, dflt)} key={`${key}-${ctlValue(key, dflt)}`} className={`vw-field vw-field--numeric ${styles.controlInput}`}
                                onBlur={e => { const x = parseFloat(e.target.value); if (Number.isFinite(x) && x !== ctlValue(key, dflt)) { setCursorAuto(true); setOverride(key, x); } }}
                                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                        </React.Fragment>
                    ))}
                    <label className={styles.controlLabel}>{t('preview.vensim.integration')}</label>
                    <select value={method} onChange={e => setMethod(e.target.value as IntegrationMethod)} className={`vw-field ${styles.methodSelect}`}>
                        <option value="euler">Euler</option>
                        <option value="rk4">RK4</option>
                    </select>
                </div>
                <div className={styles.displayOptions}>
                    <label className="vw-row"><input type="checkbox" checked={showSpark} onChange={e => setShowSpark(e.target.checked)} className={styles.displayOptionCheckbox} />{t('preview.vensim.showSparklines')}</label>
                    <label className="vw-row"><input type="checkbox" checked={showVals} onChange={e => setShowVals(e.target.checked)} className={styles.displayOptionCheckbox} />{t('preview.vensim.showValues')}</label>
                </div>
                {errors.length > 0 && <div className={`${styles.message} ${styles.messageError} ${styles.panelMessage}`}>{t('preview.vensim.cannotSimulate')}:{'\n'}{errors.slice(0, 8).join('\n')}{errors.length > 8 ? `\n… +${errors.length - 8}` : ''}</div>}
                {!errors.length && simError && <div className={`${styles.message} ${styles.messageWarning} ${styles.panelMessage}`}>{simError}</div>}
                {model.warnings.length > 0 && <div className={`${styles.message} ${styles.messageWarning} ${styles.panelMessage}`}>{model.warnings.join('\n')}</div>}
                {sim?.initFallback && <div className={`${styles.message} ${styles.messageWarning} ${styles.panelMessage}`}>{t('preview.vensim.initFallback')}</div>}

                {params.length > 0 && (
                    <>
                        <div className="vw-section">
                            {t('preview.vensim.parameters')}<span className={styles.sectionSpacer} />
                            <button className={`ui-tab-btn ${styles.resetButton}`} onClick={() => { setOverrides(prev => { const n = new Map(prev); for (const v of params) n.delete(v.key); return n; }); setCursorAuto(true); }}>
                                <RotateCcw size={10} /> {t('preview.reset')}
                            </button>
                        </div>
                        {params.map(v => {
                            const base = v.expr?.k === 'num' ? v.expr.v : (sc?.valueAt(v.key, 0) ?? 0);
                            const val = overrides.has(v.key) ? overrides.get(v.key)! : base;
                            let lo: number, hi: number, st: number;
                            if (v.range && v.range.min != null && v.range.max != null && v.range.max > v.range.min) { lo = v.range.min; hi = v.range.max; st = v.range.step || (hi - lo) / 100; }
                            else { const b = base || 0; lo = Math.min(0, 2 * b); hi = Math.max(0, 2 * b); if (hi === lo) { lo = -1; hi = 1; } st = niceTicks(lo, hi, 100).step; }
                            if (val < lo) lo = val; if (val > hi) hi = val;
                            const changed = overrides.has(v.key) && overrides.get(v.key) !== base;
                            return (
                                <div key={v.key} className={styles.paramItem}>
                                    <div className={styles.paramHeader}>
                                        {/* `C.const` is the colour the canvas draws a
                                            constant in, so an overridden parameter
                                            reads the same in the list as in the sketch. */}
                                        <button type="button" title={v.comment || ''} className={`ui-plain-button vw-row-name ${styles.paramName}`} style={{ color: changed ? C.const : undefined }} onClick={() => { selectVar(v.key); focusVar(v.key); }}>{v.name}</button>
                                        <input type="number" step="any" value={+val.toPrecision(8)} className={`vw-field vw-field--numeric ${styles.paramInput}`} onChange={e => { setCursorAuto(true); setOverride(v.key, parseFloat(e.target.value)); }} />
                                    </div>
                                    <input type="range" min={lo} max={hi} step={st} value={val} onChange={e => { setCursorAuto(true); setOverride(v.key, +e.target.value); }} className={styles.paramSlider} style={{ accentColor: C.const }} />
                                    <div className={styles.paramScale}>
                                        <span>{fmt(lo)}</span><span>{v.units}</span><span>{fmt(hi)}</span>
                                    </div>
                                </div>
                            );
                        })}
                    </>
                )}

                <div className="vw-section">{t('preview.vensim.variables')}<span className={styles.sectionSpacer} /><span>{model.vars.size}</span></div>
                <input className={`glass-input ${styles.varSearch}`} value={varFilter} onChange={e => setVarFilter(e.target.value)} placeholder={t('preview.vensim.search')} />
                {allVars.filter(v => !v.isControl && (!varFilter || v.name.toLowerCase().includes(varFilter.toLowerCase()))).map(v => {
                    const inC = custom.includes(v.key);
                    return (
                        // Two controls side by side - the series switch and the
                        // variable itself - since buttons cannot nest.
                        <div key={v.key} className={`vw-row${v.key === sel ? ' is-active' : ''}`}>
                            {/* Filled with the colour this variable is plotted in
                                once it is one of the custom series. A constant
                                or a broken variable cannot be plotted, so it
                                has no switch to press. */}
                            {v.role !== 'const' && !v.err ? (
                                <button
                                    type="button"
                                    title={t('preview.vensim.toggleCustomHint')}
                                    aria-label={t('preview.vensim.toggleCustomHint')}
                                    aria-pressed={inC}
                                    onClick={() => toggleCustom(v.key)}
                                    className={`ui-plain-button ${styles.customToggle} ${inC ? styles.customToggleOn : styles.customToggleOff}`}
                                    style={inC ? { color: colorFor(v.key) } : undefined}
                                />
                            ) : (
                                <span className={`${styles.customToggle} ${styles.customToggleOff}`} />
                            )}
                            {/* pointer-only: a double click is the switch beside it. */}
                            <button
                                type="button"
                                className={`ui-plain-button ${styles.varMain}`}
                                onClick={() => { selectVar(v.key); focusVar(v.key); }}
                                onDoubleClick={() => toggleCustom(v.key)}
                                aria-current={v.key === sel ? 'true' : undefined}
                            >
                                <span className="vw-row-name">{v.name}</span>
                                <span className={styles.badge} style={{ color: v.err ? C.neg : ROLE_COLORS[v.role] }}>{v.err ? '!' : roleLabel(v)}</span>
                                <span className="vw-row-count">{sc && sc.has(v.key) ? fmt(sc.valueAt(v.key, cursor)) : ''}</span>
                            </button>
                        </div>
                    );
                })}
                <div className={`vw-note ${styles.variablesHint}`}>{t('preview.vensim.variablesHint')}</div>
            </ViewerPanel>
        );
    };

    return (
        <div ref={rootRef} className={`vw-shell ${compact ? styles.shellCompact : styles.shellFull}`}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <Activity size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {currentView && model && model.views.length > 1 && !narrow && <span className="vw-bar-note">{currentView.name}</span>}
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                    <div className="vw-bar-actions">
                    {/* Always rendered so the tab group keeps its position when switching modes. */}
                    <button onClick={fitDiagram} disabled={tab !== 'diagram'} title={t('preview.fitToScreen')} className={`ui-tab-btn ${(tab === 'diagram') ? styles.fitButtonAvailable : styles.fitButtonUnavailable}`}>
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                    <button
                        onClick={() => { if (!sim || sim.errors.length) { setFlash(t('preview.vensim.cannotRun')); return; } setCursorAuto(true); setOverrides(prev => new Map(prev)); setFlash(t('preview.vensim.simDone')); }}
                        className={`ui-tab-btn ${styles.runButton}`}>
                        <Play size={12} />{!narrow && <> {t('preview.vensim.run')}</>}
                    </button>
                    <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.ic.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}><PanelRight size={13} /></button>
                    </div>
                </div>
            )}
            <div className={styles.viewerBody}>
                <div className={styles.contentPane}>
                    {/* The diagram canvas stays mounted so its viewport survives tab switches. */}
                    <div className={`${styles.diagramLayer} ${(tab === 'diagram') ? styles.diagramLayerActive : styles.diagramLayerInactive}`}>{renderDiagram()}</div>
                    {tab === 'graph' && renderGraphs()}
                    {tab === 'table' && renderTable()}
                    {tab === 'eq' && renderEquations()}
                    {tab === 'src' && renderSource()}
                    {/* `.status-pane` directly rather than <StatusPane>: these
                        two have to outrank the diagram's own hover readout,
                        which carries a z-index of its own. */}
                    {loading && (
                        <div className={`status-pane status-pane--on-media status-pane--overlay ${styles.statusOverlay}`}>
                            <Loader2 size={24} className="animate-spin" />
                            <span>{t('preview.loadingPreview')}</span>
                        </div>
                    )}
                    {error && (
                        <div className={`status-pane status-pane--on-media status-pane--overlay status-pane--stacked status-pane--padded status-pane--error ${styles.statusOverlay}`}>
                            <AlertCircle size={32} />
                            <span>{error}</span>
                        </div>
                    )}
                    {/* A toast that can land over the diagram or over a table, so
                        it is a plate rather than a tinted status block: a plate
                        reads on either ground, a `--success-soft` wash does not. */}
                    {flash && (
                        <div className={`vw-plate ${styles.flashToast}`}>{flash}</div>
                    )}
                </div>
                {panel.open && (
                    <>
                        {renderPanel()}
                    </>
                )}
            </div>
        </div>
    );
};

export default VensimPreview;
