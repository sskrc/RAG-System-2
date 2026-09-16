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

/**
 * Error / warning text for a message that floats over the DIAGRAM.
 *
 * The canvas paints its own fixed ground in every theme, so a message on top of
 * it belongs to the `--on-media-*` family and stays fixed with it: `--danger`
 * on `--danger-soft` is dark red on near-transparent red, which over a
 * near-black canvas is unreadable. There are no on-media status tokens, so
 * these two are the light-on-dark values the diagram already used.
 */
const ON_MEDIA_ERR = '#ffb3b3';
const ON_MEDIA_WARN = '#ffd9a3';

const badgeStyle = (color: string): React.CSSProperties => ({
    display: 'inline-block', padding: '0 var(--space-3)', border: `1px solid ${color}`, borderRadius: 'var(--radius-1)', color, fontSize: 'var(--text-1)', lineHeight: 'var(--leading-loose)', marginLeft: 'var(--space-3)', verticalAlign: 'middle', whiteSpace: 'nowrap',
});
/**
 * A block the viewer prints about the model: a compile error, a units warning,
 * "simulation finished". Chrome — the app reporting on itself — so it takes the
 * status tokens rather than the diagram's palette.
 */
const msgStyle = (kind: 'err' | 'warn' | 'ok'): React.CSSProperties => ({
    margin: 'var(--space-3) var(--space-2)', padding: 'var(--space-3) var(--space-4)', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    background: kind === 'err' ? 'var(--danger-soft)' : kind === 'warn' ? 'var(--warning-soft)' : 'var(--success-soft)',
    border: `1px solid ${kind === 'err' ? 'var(--danger-border)' : kind === 'warn' ? 'var(--warning-border)' : 'var(--success-border)'}`,
    color: kind === 'err' ? 'var(--danger)' : kind === 'warn' ? 'var(--warning)' : 'var(--success)',
});
/** `color` is a series colour (drawing data) when the chip is one of the plotted ones. */
const chipStyle = (on: boolean, color?: string): React.CSSProperties => ({
    padding: 'var(--space-1) var(--space-4)', borderRadius: 'var(--radius-3)', border: `1px solid ${on ? (color || 'var(--accent-primary)') : 'var(--border-color)'}`,
    color: on ? 'var(--text-primary)' : 'var(--text-muted)', cursor: 'pointer', fontSize: 'var(--text-2)', userSelect: 'none', background: on ? 'var(--accent-soft)' : 'transparent', whiteSpace: 'nowrap',
});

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
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{title}</h2>
                {subtitle && <small style={{ color: 'var(--text-muted)' }}>{subtitle}</small>}
                <div style={{ flex: 1 }} />
                {legend}
            </div>
            {children}
            <div ref={wrapRef} style={{ position: 'relative' }}>
                <canvas
                    ref={canvasRef}
                    style={{ width: '100%', display: 'block' }}
                    onPointerMove={e => { const i = idxAt(e); if (i === null) return; setHover(i); const r = e.currentTarget.getBoundingClientRect(); setTip({ x: e.clientX - r.left, y: e.clientY - r.top }); }}
                    onPointerLeave={() => { setHover(null); setTip(null); }}
                    onClick={e => { const i = idxAt(e); if (i !== null) onCursor(i); }}
                />
                {hover !== null && tip && times && (
                    // Chrome, not on-media: the plot is drawn on a transparent
                    // canvas over this card, so what is behind the tooltip is
                    // the card's own surface rather than the file's pixels.
                    <div style={{
                        position: 'absolute', left: Math.min(tip.x + 14, Math.max(0, wrapWidth - 190)), top: Math.max(4, tip.y - 20),
                        pointerEvents: 'none', background: 'var(--panel-strong)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', padding: 'var(--space-3) var(--space-4)',
                        fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', zIndex: 3,
                    }}>
                        <div style={{ color: 'var(--text-muted)', marginBottom: 'var(--space-1)' }}>Time = <b style={{ color: 'var(--text-primary)' }}>{fmt(times[hover])}</b></div>
                        {panels.flatMap(p => p.series.filter(s => !s.off)).map(s => (
                            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                {/* The series' own colour, as plotted. */}
                                <span style={{ width: '8px', height: '8px', borderRadius: 'var(--radius-1)', background: s.color, flex: '0 0 auto' }} />
                                <span style={{ flex: 1, color: 'var(--text-muted)', marginRight: 'var(--space-4)' }}>{s.name}</span>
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
                <div className="vw-bar" style={{ color: 'var(--warning)' }}><AlertCircle size={15} /> {t('preview.vensim.notMdl')}</div>
                <pre className="vw-code vw-scroll" style={{ flex: 1, margin: 0, padding: 'var(--space-5) var(--space-6)', overflow: 'auto', lineHeight: 'var(--leading-normal)' }}>{notMdl}</pre>
            </div>
        );
    }

    const renderDiagram = () => (
        // The sketch is drawn in Vensim's own palette, so this rectangle is a
        // media stage: its ground and everything floating on it stay fixed
        // across themes, because what is behind them is the file's picture.
        <div className="vw-stage" style={{ position: 'absolute', inset: 0 }}>
            <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', cursor: hover ? 'pointer' : 'grab', touchAction: 'none' }} />
            {model && model.views.length > 1 && (
                <div className="vw-plate" style={{ position: 'absolute', right: '10px', top: '10px', gap: 'var(--space-2)', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60%' }}>
                    {model.views.map((v, i) => (
                        <button key={i} className={`vw-media-btn${i === viewIdx ? ' is-active' : ''}`} onClick={() => { setViewIdx(i); viewRef.current.touched = false; requestAnimationFrame(() => fit(diagramBBox(v))); }}>{v.name}</button>
                    ))}
                </div>
            )}
            {(errors.length > 0 || simError) && !loading && (
                <div style={{ position: 'absolute', left: '10px', right: '10px', top: '10px', pointerEvents: 'none' }}>
                    <div className="vw-plate" style={{ display: 'inline-block', maxWidth: '100%', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: errors.length ? ON_MEDIA_ERR : ON_MEDIA_WARN }}>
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
                    <div style={{ position: 'absolute', left, top, maxWidth: '340px', pointerEvents: 'none', zIndex: 5, background: 'var(--on-media-plate-strong)', border: '1px solid var(--on-media-border)', borderRadius: 'var(--radius-2)', padding: 'var(--space-3) var(--space-4)', color: 'var(--on-media-text)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', boxShadow: 'var(--shadow-md)' }}>
                        <b>{hover.o.name}</b>
                        {v ? (
                            <>
                                <span style={badgeStyle(v.err ? C.neg : ROLE_COLORS[v.role])}>{roleLabel(v)}</span>
                                {v.units && <span style={{ color: 'var(--on-media-text-muted)' }}> {v.units}</span>}
                                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 'var(--space-1)' }}>{v.kind === 'stock' ? `INTEG(${exprText(v.eqText)})` : v.eqText}</div>
                                {v.err && <div style={{ color: C.neg }}>{v.err}</div>}
                                {sc && sc.has(v.key) && <div>t = {fmt(sc.times[cursor])}: <span style={{ color: C.sel, fontVariantNumeric: 'tabular-nums' }}>{fmt(sc.valueAt(v.key, cursor))}</span></div>}
                                {v.comment && <div style={{ color: 'var(--on-media-text-muted)' }}>{v.comment}</div>}
                            </>
                        ) : <div style={{ color: 'var(--on-media-text-muted)' }}>{hover.o.bits === 2 ? t('preview.vensim.shadowVar') : t('preview.vensim.undefinedEq')}</div>}
                    </div>
                );
            })()}
            {sc && !compact && (
                <div className="vw-plate vw-plate--bottom" style={{ width: 'min(560px, calc(100% - 24px))' }}>
                    <button onClick={togglePlay} title={t(playing ? 'preview.vensim.pause' : 'preview.vensim.play')} className="vw-media-btn" style={{ width: '30px', height: '26px' }}>
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    {/* `C.sel` is the amber the canvas draws the time cursor in:
                        the slider and the readout name the same instant. */}
                    <input type="range" min={0} max={sc.results.nsave - 1} value={cursor} step={1} onChange={e => { setPlaying(false); setCursorManual(+e.target.value); }} style={{ flex: 1, accentColor: C.sel, margin: 0 }} />
                    <div style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', minWidth: '110px', textAlign: 'right', fontSize: 'var(--text-2)' }}>
                        t = <b style={{ color: C.sel }}>{fmt(sc.times[cursor])}</b>{timeUnits ? ` ${timeUnits}` : ''}
                    </div>
                </div>
            )}
            {!compact && !narrow && model && (
                <div className="vw-plate vw-plate--bottom-left vw-plate-dim" style={{ bottom: sc ? '56px' : '12px', pointerEvents: 'none' }}>
                    <span>{t('preview.vensim.stocks')} {stockCount}</span>
                    <span>{t('preview.vensim.flows')} {flowCount}</span>
                    <span>{t('preview.vensim.variables')} {model.vars.size}</span>
                    {sc && <span>{t('preview.vensim.rows', { count: sc.results.nsave })}</span>}
                    {status && <span>X {status.x.toFixed(0)} Y {status.y.toFixed(0)}</span>}
                </div>
            )}
            {!narrow && <div className="vw-plate vw-plate--bottom-right vw-hint" style={{ bottom: sc && !compact ? '56px' : '12px' }}>{t('preview.vensim.panZoomHint')}</div>}
            {!compact && (
                <div className="vw-plate" style={{ position: 'absolute', top: model && model.views.length > 1 ? '48px' : '12px', right: '12px', flexDirection: 'column', padding: 'var(--space-2)' }}>
                    <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>+</button>
                    <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>−</button>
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
            <div style={{ position: 'absolute', inset: 0, overflow: 'auto', padding: 'var(--space-5)' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', maxWidth: '1200px' }}>
                    <ChartCard
                        title={t('preview.vensim.custom')} subtitle={t('preview.vensim.customHint')}
                        panels={customPanels} times={times} cursor={cursor} onCursor={setCursorManual} emptyText={empty} xlabel={xlabel}
                        legend={(
                            // Not `.vw-row`: a row is full width, and this one
                            // sits in a card's header beside the title.
                            <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', padding: '0 var(--space-2)', cursor: 'pointer', color: 'var(--text-muted)' }}>
                                <input type="checkbox" checked={customOverlay} onChange={e => setCustomOverlay(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                {t('preview.vensim.overlayAxes')}
                            </label>
                        )}
                    >
                        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-4)' }}>
                            {candidates.map(v => (
                                <span key={v.key} style={chipStyle(custom.includes(v.key), custom.includes(v.key) ? colorFor(v.key) : undefined)} onClick={() => toggleCustom(v.key)}>{v.name}</span>
                            ))}
                        </div>
                    </ChartCard>
                    {model.graphs.map((g: GraphDef) => {
                        const panels = sc ? graphPanels(model, sc, g).map(p => ({ ...p, series: p.series.map(s => ({ ...s, off: graphOff.has(g.key + '|' + s.key) })) })).filter(p => p.series.some(s => !s.off)) : [];
                        let ci = 0;
                        const legend = (
                            <div style={{ display: 'flex', gap: 'var(--space-3) var(--space-5)', flexWrap: 'wrap', alignItems: 'center' }}>
                                {g.groups.flat().filter(gv => sc?.has(gv.key)).map(gv => {
                                    const col = SERIES_COLORS[ci++ % 8];
                                    const id = g.key + '|' + gv.key;
                                    const off = graphOff.has(id);
                                    return (
                                        <span key={id} onClick={() => setGraphOff(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
                                            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', cursor: 'pointer', opacity: off ? 0.4 : 1, fontSize: 'var(--text-2)', userSelect: 'none' }}>
                                            {/* The series' own colour, as plotted. */}
                                            <span style={{ width: '14px', height: '3px', borderRadius: 'var(--radius-1)', background: col }} />
                                            {model.vars.get(gv.key)?.name ?? gv.name}
                                        </span>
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
            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', flexWrap: 'wrap', padding: 'var(--space-5) var(--space-5) var(--space-3)' }}>
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', flex: 1 }}>
                        {allVars.filter(v => !v.err && v.kind !== 'lookup' && !v.isControl && v.role !== 'const').map(v => (
                            <span key={v.key} style={chipStyle(effectiveTableVars.includes(v.key))} onClick={() => {
                                const cur = effectiveTableVars;
                                setTableVars(cur.includes(v.key) ? cur.filter(k => k !== v.key) : [...cur, v.key]);
                            }}>{v.name}</span>
                        ))}
                    </div>
                    <select value={tableStride} onChange={e => setTableStride(+e.target.value)} className="vw-field" style={{ textAlign: 'left' }}>
                        {[1, 2, 5, 10, 20].map(n => <option key={n} value={n}>{n === 1 ? t('preview.vensim.allRows') : t('preview.vensim.everyNRows', { count: n })}</option>)}
                    </select>
                    <button className="ui-tab-btn" onClick={() => { navigator.clipboard.writeText(tableCSV()).then(() => setFlash(t('preview.vensim.copied')), () => setFlash(t('preview.vensim.copyFailed'))); }}>{t('preview.vensim.copyCsv')}</button>
                    <button className="ui-tab-btn" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([tableCSV()], { type: 'text/csv' })); a.download = filename.replace(/\.mdl$/i, '') + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }}>{t('preview.vensim.downloadCsv')}</button>
                </div>
                <div className="vw-scroll" style={{ flex: 1, overflow: 'auto', padding: '0 var(--space-5) var(--space-5)' }}>
                    <table className="vw-table vw-table--numeric" style={{ width: 'auto', whiteSpace: 'nowrap' }}>
                        <thead>
                            <tr>
                                {/* The time column is frozen as well as sticky, so
                                    it needs the head's own opaque fill to cover the
                                    cells scrolling under it. */}
                                <th style={{ left: 0, zIndex: 2, background: 'var(--viewer-bar)' }}>Time{timeUnits ? ` (${timeUnits})` : ''}</th>
                                {effectiveTableVars.map(k => <th key={k} style={{ textAlign: 'right' }}>{model.vars.get(k)!.name}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(i => (
                                // The cursor row marks the instant the charts draw
                                // their amber cursor at, so it carries the warning
                                // wash rather than a neutral selection tint.
                                <tr key={i} onClick={() => setCursorManual(i)} style={{ background: i === cursor ? 'var(--warning-soft)' : undefined, cursor: 'pointer' }}>
                                    <td style={{ position: 'sticky', left: 0, background: 'var(--viewer-bar)', color: 'var(--text-muted)' }}>{fmt(r.times[i])}</td>
                                    {effectiveTableVars.map(k => <td key={k} style={{ textAlign: 'right' }}>{fmt(sc.valueAt(k, i))}</td>)}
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
            <div style={{ position: 'absolute', inset: 0, overflow: 'auto', padding: 'var(--space-5)' }}>
                <div style={{ maxWidth: '1000px' }}>
                    {secs.map(([role, title]) => {
                        const list = allVars.filter(v => (role === 'control' ? v.isControl : (!v.isControl && (v.err ? role === 'aux' : v.role === role))));
                        if (!list.length) return null;
                        return (
                            <div key={role}>
                                <h2 className="vw-section" style={{ fontSize: 'var(--text-2)', margin: 'var(--space-6) 0 var(--space-4)' }}>{title} ({list.length})</h2>
                                {list.map(v => (
                                    // `C.sel` for the selected card: the same amber
                                    // the canvas outlines the selected shape in, so
                                    // the two views agree on what is selected.
                                    <div key={v.key} id={`vensim-eq-${v.key}`} className="vw-card" style={{ padding: 'var(--space-4) var(--space-5)', borderColor: v.key === sel ? C.sel : undefined, borderRadius: 'var(--radius-2)', marginBottom: 'var(--space-3)' }}>
                                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                            <span style={{ fontWeight: 'var(--weight-semibold)', cursor: 'pointer' }} onClick={() => { selectVar(v.key); setTab('diagram'); focusVar(v.key); }}>{v.name}</span>
                                            <span style={badgeStyle(v.err ? C.neg : ROLE_COLORS[v.role])}>{roleLabel(v)}</span>
                                            {v.range && <span style={badgeStyle('var(--border-strong)')}>[{v.range.min ?? ''}, {v.range.max ?? ''}{v.range.step != null ? `, ${v.range.step}` : ''}]</span>}
                                            {sc && sc.has(v.key) && <span style={badgeStyle(C.sel)}>t={fmt(sc.times[cursor])}: {fmt(sc.valueAt(v.key, cursor))}</span>}
                                            <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginLeft: 'auto' }}>{v.units}</span>
                                        </div>
                                        <div className="vw-code" style={{ lineHeight: 'var(--leading-normal)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 'var(--space-1)' }}>
                                            = {v.kind === 'stock' ? <>INTEG( {highlightExpr(model, exprText(v.eqText))} )</> : highlightExpr(model, v.eqText)}
                                        </div>
                                        {v.err && <div style={{ ...msgStyle('err'), margin: 'var(--space-2) 0 0' }}>{v.err}</div>}
                                        {v.comment && <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)', whiteSpace: 'pre-wrap' }}>{v.comment}</div>}
                                        {(v.deps.size > 0 || v.usedBy.size > 0) && (
                                            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginTop: 'var(--space-2)' }}>
                                                {v.deps.size > 0 && <>{t('preview.vensim.uses')}: {[...v.deps].map((k, i) => <React.Fragment key={k}>{i > 0 && ', '}<span style={{ cursor: 'pointer' }} onClick={() => { selectVar(k); document.getElementById(`vensim-eq-${k}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }}>{model.vars.get(k)?.name ?? k}</span></React.Fragment>)}</>}
                                                {v.deps.size > 0 && v.usedBy.size > 0 && '  ·  '}
                                                {v.usedBy.size > 0 && <>→ {t('preview.vensim.affects')}: {[...v.usedBy].map((k, i) => <React.Fragment key={k}>{i > 0 && ', '}<span style={{ cursor: 'pointer' }} onClick={() => { selectVar(k); document.getElementById(`vensim-eq-${k}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }}>{model.vars.get(k)?.name ?? k}</span></React.Fragment>)}</>}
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
            <pre className="vw-code vw-scroll" style={{ position: 'absolute', inset: 0, margin: 0, padding: 'var(--space-6)', overflow: 'auto', lineHeight: 'var(--leading-loose)', whiteSpace: 'pre' }}>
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
            <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                <div className="vw-section">
                    {t('preview.vensim.simulation')}<span style={{ flex: 1 }} />
                    {sc && <span style={{ textTransform: 'none' }}>{t('preview.vensim.rows', { count: sc.results.nsave })} / {sc.results.ms.toFixed(1)} ms</span>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 'var(--space-2) var(--space-4)', alignItems: 'center', padding: '0 var(--space-2)' }}>
                    {([['INITIAL TIME', 'initial time', 0], ['FINAL TIME', 'final time', 100], ['TIME STEP', 'time step', 1], ['SAVEPER', 'saveper', 1]] as [string, string, number][]).map(([label, key, dflt]) => (
                        <React.Fragment key={key}>
                            <label style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>{label}{model.vars.get(key)?.units ? ` (${model.vars.get(key)!.units})` : ''}</label>
                            <input type="number" step="any" defaultValue={ctlValue(key, dflt)} key={`${key}-${ctlValue(key, dflt)}`} className="vw-field vw-field--numeric" style={{ width: '96px' }}
                                onBlur={e => { const x = parseFloat(e.target.value); if (Number.isFinite(x) && x !== ctlValue(key, dflt)) { setCursorAuto(true); setOverride(key, x); } }}
                                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                        </React.Fragment>
                    ))}
                    <label style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>{t('preview.vensim.integration')}</label>
                    <select value={method} onChange={e => setMethod(e.target.value as IntegrationMethod)} className="vw-field" style={{ width: '96px', textAlign: 'left' }}>
                        <option value="euler">Euler</option>
                        <option value="rk4">RK4</option>
                    </select>
                </div>
                <div style={{ marginTop: 'var(--space-2)' }}>
                    <label className="vw-row"><input type="checkbox" checked={showSpark} onChange={e => setShowSpark(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />{t('preview.vensim.showSparklines')}</label>
                    <label className="vw-row"><input type="checkbox" checked={showVals} onChange={e => setShowVals(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />{t('preview.vensim.showValues')}</label>
                </div>
                {errors.length > 0 && <div style={msgStyle('err')}>{t('preview.vensim.cannotSimulate')}:{'\n'}{errors.slice(0, 8).join('\n')}{errors.length > 8 ? `\n… +${errors.length - 8}` : ''}</div>}
                {!errors.length && simError && <div style={msgStyle('warn')}>{simError}</div>}
                {model.warnings.length > 0 && <div style={msgStyle('warn')}>{model.warnings.join('\n')}</div>}
                {sim?.initFallback && <div style={msgStyle('warn')}>{t('preview.vensim.initFallback')}</div>}

                {params.length > 0 && (
                    <>
                        <div className="vw-section">
                            {t('preview.vensim.parameters')}<span style={{ flex: 1 }} />
                            <button className="ui-tab-btn" style={{ padding: 'var(--space-1) var(--space-3)', fontSize: 'var(--text-1)' }} onClick={() => { setOverrides(prev => { const n = new Map(prev); for (const v of params) n.delete(v.key); return n; }); setCursorAuto(true); }}>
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
                                <div key={v.key} style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)', borderRadius: 'var(--radius-1)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                        {/* `C.const` is the colour the canvas draws a
                                            constant in, so an overridden parameter
                                            reads the same in the list as in the sketch. */}
                                        <span title={v.comment || ''} className="vw-row-name" style={{ cursor: 'pointer', color: changed ? C.const : undefined }} onClick={() => { selectVar(v.key); focusVar(v.key); }}>{v.name}</span>
                                        <input type="number" step="any" value={+val.toPrecision(8)} className="vw-field vw-field--numeric" style={{ width: '84px' }} onChange={e => { setCursorAuto(true); setOverride(v.key, parseFloat(e.target.value)); }} />
                                    </div>
                                    <input type="range" min={lo} max={hi} step={st} value={val} onChange={e => { setCursorAuto(true); setOverride(v.key, +e.target.value); }} style={{ width: '100%', margin: 'var(--space-2) 0 0', accentColor: C.const, height: '16px' }} />
                                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: 'var(--text-1)', fontVariantNumeric: 'tabular-nums', marginTop: '-2px' }}>
                                        <span>{fmt(lo)}</span><span>{v.units}</span><span>{fmt(hi)}</span>
                                    </div>
                                </div>
                            );
                        })}
                    </>
                )}

                <div className="vw-section">{t('preview.vensim.variables')}<span style={{ flex: 1 }} /><span>{model.vars.size}</span></div>
                <input className="glass-input" value={varFilter} onChange={e => setVarFilter(e.target.value)} placeholder={t('preview.vensim.search')} style={{ marginBottom: 'var(--space-2)' }} />
                {allVars.filter(v => !v.isControl && (!varFilter || v.name.toLowerCase().includes(varFilter.toLowerCase()))).map(v => {
                    const inC = custom.includes(v.key);
                    return (
                        <div key={v.key} className={`vw-row${v.key === sel ? ' is-active' : ''}`} onClick={() => { selectVar(v.key); focusVar(v.key); }} onDoubleClick={() => toggleCustom(v.key)}>
                            {/* Filled with the colour this variable is plotted in
                                once it is one of the custom series. */}
                            <span title={t('preview.vensim.toggleCustomHint')} onClick={e => { e.stopPropagation(); if (v.role !== 'const' && !v.err) toggleCustom(v.key); }}
                                style={{ width: '11px', height: '11px', borderRadius: '50%', flex: '0 0 auto', background: inC ? colorFor(v.key) : 'transparent', border: `1px solid ${inC ? colorFor(v.key) : 'var(--border-strong)'}` }} />
                            <span className="vw-row-name">{v.name}</span>
                            <span style={badgeStyle(v.err ? C.neg : ROLE_COLORS[v.role])}>{v.err ? '!' : roleLabel(v)}</span>
                            <span className="vw-row-count">{sc && sc.has(v.key) ? fmt(sc.valueAt(v.key, cursor)) : ''}</span>
                        </div>
                    );
                })}
                <div className="vw-note" style={{ marginTop: 'var(--space-4)' }}>{t('preview.vensim.variablesHint')}</div>
            </aside>
        );
    };

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <Activity size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {currentView && model && model.views.length > 1 && !narrow && <span className="vw-bar-note">{currentView.name}</span>}
                    <div className="vw-bar-tabs" style={{ display: 'flex', flexShrink: 0 }}>
                        <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                    <div className="vw-bar-actions">
                    {/* Always rendered so the tab group keeps its position when switching modes. */}
                    <button onClick={fitDiagram} disabled={tab !== 'diagram'} title={t('preview.fitToScreen')} className="ui-tab-btn" style={{ opacity: tab === 'diagram' ? 1 : 0.4, cursor: tab === 'diagram' ? 'pointer' : 'default' }}>
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                    <button
                        onClick={() => { if (!sim || sim.errors.length) { setFlash(t('preview.vensim.cannotRun')); return; } setCursorAuto(true); setOverrides(prev => new Map(prev)); setFlash(t('preview.vensim.simDone')); }}
                        className="ui-tab-btn" style={{ color: 'var(--accent-primary)', fontWeight: 'var(--weight-semibold)' }}>
                        <Play size={12} />{!narrow && <> {t('preview.vensim.run')}</>}
                    </button>
                    <button onClick={panel.toggle} title={t('preview.ic.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}><PanelRight size={13} /></button>
                    </div>
                </div>
            )}
            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
                    {/* The diagram canvas stays mounted so its viewport survives tab switches. */}
                    <div style={{ position: 'absolute', inset: 0, visibility: tab === 'diagram' ? 'visible' : 'hidden' }}>{renderDiagram()}</div>
                    {tab === 'graph' && renderGraphs()}
                    {tab === 'table' && renderTable()}
                    {tab === 'eq' && renderEquations()}
                    {tab === 'src' && renderSource()}
                    {/* `.status-pane` directly rather than <StatusPane>: these
                        two have to outrank the diagram's own hover readout,
                        which carries a z-index of its own. */}
                    {loading && (
                        <div className="status-pane status-pane--on-media status-pane--overlay" style={{ zIndex: 6 }}>
                            <Loader2 size={24} className="animate-spin" />
                            <span>{t('preview.loadingPreview')}</span>
                        </div>
                    )}
                    {error && (
                        <div className="status-pane status-pane--on-media status-pane--overlay status-pane--stacked status-pane--padded status-pane--error" style={{ zIndex: 6 }}>
                            <AlertCircle size={32} />
                            <span>{error}</span>
                        </div>
                    )}
                    {/* A toast that can land over the diagram or over a table, so
                        it is a plate rather than a tinted status block: a plate
                        reads on either ground, a `--success-soft` wash does not. */}
                    {flash && (
                        <div className="vw-plate" style={{ position: 'absolute', left: '50%', top: '14px', transform: 'translateX(-50%)', zIndex: 7, boxShadow: 'var(--shadow-md)' }}>{flash}</div>
                    )}
                </div>
                {panel.open && (
                    <>
                        {narrow && <div className="vw-scrim" onClick={panel.close} />}
                        {renderPanel()}
                    </>
                )}
            </div>
        </div>
    );
};

export default VensimPreview;
