import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronDown, ChevronRight, Maximize2, PanelLeft, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { apiFetch } from '../../../../lib/api';
import {
    VcdError, VcdParser, countVars, valueAt, varPath,
    type VcdFile, type VcdScope, type VcdVar,
} from './vcd/vcdParser';
import { formatTime, formatTimescale, formatValue, type Radix } from './vcd/vcdFormat';
import { ROW_H, RULER_H, drawWaves, snapTime, type DrawRow } from './vcd/vcdDraw';

// VCD waveform viewer (GTKWave-like): scope tree on the left, a names/values
// column (chrome), and the waveform canvas on a media stage. Wheel / pinch
// zooms the time axis, drag pans (both axes), click places the cursor.

interface VcdPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

/** Bytes of text decoded at most; the rest of a bigger dump is dropped with a note. */
const MAX_BYTES = 128 * 1024 * 1024;
const DEFAULT_SIGNALS = 20;
const MAX_VISIBLE = 1000;
const MAX_TREE_VARS = 500;
const MAX_MATCHES = 300;
const MAX_K = 400; // px per tick

type ErrorState = { code: 'NOT_VCD' | 'NO_SIGNALS' | 'FETCH' | 'PARSE'; detail?: string };

interface ViewState { t0: number; k: number; w: number; h: number; dpr: number; touched: boolean }

interface DrawData { rows: DrawRow[]; radix: Radix; cursor: number | null; selected: number; file: VcdFile | null }

const nextFrame = () => new Promise<void>(r => setTimeout(r, 0));

function defaultExpanded(root: VcdScope): Set<string> {
    const out = new Set<string>();
    const walk = (s: VcdScope, depth: number) => {
        if (depth > 2) return;
        out.add(s.path);
        for (const c of s.scopes) walk(c, depth + 1);
    };
    walk(root, 0);
    return out;
}

const VcdPreview: React.FC<VcdPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<ErrorState | null>(null);
    const [file, setFile] = useState<VcdFile | null>(null);
    const [bytesCut, setBytesCut] = useState(false);
    const [visible, setVisible] = useState<number[]>([]);
    const [radix, setRadix] = useState<Radix>('hex');
    const [cursor, setCursor] = useState<number | null>(null);
    const [selected, setSelected] = useState(-1);
    const [expanded, setExpanded] = useState<Set<string>>(new Set());
    const [filter, setFilter] = useState('');

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const namesRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<ViewState>({ t0: 0, k: 1, w: 1, h: 1, dpr: 1, touched: false });
    const scrollRef = useRef(0);
    const drawRef = useRef<DrawData>({ rows: [], radix: 'hex', cursor: null, selected: -1, file: null });
    const pickRef = useRef<(time: number, row: number) => void>(() => {});
    const rafRef = useRef(0);

    // ───────────────────────── load ─────────────────────────
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setFile(null);
        setProgress(0);
        (async () => {
            try {
                let buf: ArrayBuffer;
                try {
                    const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                    buf = await res.arrayBuffer();
                } catch (e) {
                    if (!cancelled) { setError({ code: 'FETCH', detail: e instanceof Error ? e.message : String(e) }); setLoading(false); }
                    return;
                }
                if (cancelled) return;
                const bytes = new Uint8Array(buf);
                // Binary content under a .vcd name (a disc image, say) is not a dump.
                const head = bytes.subarray(0, 4096);
                if (head.includes(0)) throw new VcdError('NOT_VCD');
                const cut = bytes.byteLength > MAX_BYTES;
                const text = new TextDecoder().decode(cut ? bytes.subarray(0, MAX_BYTES) : bytes);
                const parser = new VcdParser(text);
                while (!parser.step()) {
                    setProgress(parser.progress);
                    await nextFrame();
                    if (cancelled) return;
                }
                const f = parser.file;
                setFile(f);
                setBytesCut(cut);
                setVisible(f.vars.slice(0, DEFAULT_SIGNALS).map(v => v.index));
                setExpanded(defaultExpanded(f.root));
                setCursor(null);
                setSelected(-1);
                setLoading(false);
            } catch (e) {
                if (cancelled) return;
                if (e instanceof VcdError) setError({ code: e.code === 'NO_SIGNALS' ? 'NO_SIGNALS' : 'NOT_VCD' });
                else setError({ code: 'PARSE', detail: e instanceof Error ? e.message : String(e) });
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken]);

    const rows = useMemo<DrawRow[]>(() => {
        if (!file) return [];
        return visible.map(i => {
            const v = file.vars[i];
            return { v, wave: file.waves.get(v.id)! };
        });
    }, [file, visible]);

    // ───────────────────────── canvas ─────────────────────────
    const drawNow = useCallback(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const v = viewRef.current;
        const d = drawRef.current;
        ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
        drawWaves(ctx, {
            w: v.w, h: v.h, t0: v.t0, k: v.k, scrollTop: scrollRef.current,
            rows: d.rows, radix: d.radix, cursor: d.cursor, selected: d.selected,
            timescale: d.file?.timescale ?? null, endTime: d.file?.endTime ?? 0,
        });
    }, []);

    const requestDraw = useCallback(() => {
        if (rafRef.current) return;
        rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; drawNow(); });
    }, [drawNow]);

    const span = useCallback(() => {
        const f = drawRef.current.file;
        return f ? Math.max(f.endTime - f.startTime, 1) : 1;
    }, []);

    const clampView = useCallback(() => {
        const v = viewRef.current;
        const f = drawRef.current.file;
        const s = span();
        const minK = v.w / (s * 8);
        v.k = Math.max(minK, Math.min(MAX_K, v.k));
        // Keep at least most of the window over the dump.
        const vis = v.w / v.k;
        if (f) v.t0 = Math.max(f.startTime - vis * 0.1, Math.min(f.endTime - vis * 0.1, v.t0));
    }, [span]);

    const fitView = useCallback(() => {
        const v = viewRef.current;
        const f = drawRef.current.file;
        if (!f) return;
        const s = span();
        v.k = Math.min(MAX_K, (v.w * 0.98) / s);
        v.t0 = f.startTime - (v.w * 0.01) / v.k;
        v.touched = false;
        requestDraw();
    }, [span, requestDraw]);

    const zoomAt = useCallback((x: number, factor: number) => {
        const v = viewRef.current;
        const tAt = v.t0 + x / v.k;
        v.k *= factor;
        clampView();
        v.t0 = tAt - x / v.k;
        clampView();
        v.touched = true;
        requestDraw();
    }, [clampView, requestDraw]);

    // Keep what the draw reads in a ref (never assigned during render).
    useEffect(() => {
        drawRef.current = { rows, radix, cursor, selected, file };
        pickRef.current = (time, row) => { setCursor(time); setSelected(row); };
        requestDraw();
    });

    // A new dump: frame it whole.
    useEffect(() => {
        if (!file) return;
        drawRef.current = { ...drawRef.current, file };
        fitView();
    }, [file, fitView]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const v = viewRef.current;

        const resize = () => {
            const r = canvas.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) return;
            v.w = r.width; v.h = r.height; v.dpr = window.devicePixelRatio || 1;
            canvas.width = Math.round(r.width * v.dpr);
            canvas.height = Math.round(r.height * v.dpr);
            if (!v.touched) fitView();
            drawNow();
        };
        const pos = (e: PointerEvent | WheelEvent): [number, number] => {
            const r = canvas.getBoundingClientRect();
            return [e.clientX - r.left, e.clientY - r.top];
        };
        const pts = new Map<number, [number, number]>();
        let pinch: { d: number; k: number; tMid: number } | null = null;
        let downAt: [number, number] | null = null;
        let moved = false;
        const pinchState = () => {
            const a = [...pts.values()];
            const mx = (a[0][0] + a[1][0]) / 2;
            return { d: Math.max(Math.abs(a[0][0] - a[1][0]), 20), k: v.k, tMid: v.t0 + mx / v.k };
        };
        const scrollBy = (dy: number) => {
            const el = namesRef.current;
            if (el) el.scrollTop = el.scrollTop - dy;
        };

        const onDown = (e: PointerEvent) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
            pts.set(e.pointerId, pos(e));
            pinch = pts.size >= 2 ? pinchState() : null;
            moved = pts.size >= 2;
            downAt = pos(e);
        };
        const onMove = (e: PointerEvent) => {
            const prev = pts.get(e.pointerId);
            if (!prev) return;
            const p = pos(e);
            pts.set(e.pointerId, p);
            if (downAt && Math.hypot(p[0] - downAt[0], p[1] - downAt[1]) > 4) moved = true;
            if (!moved) return;
            v.touched = true;
            if (pts.size >= 2) {
                const a = [...pts.values()];
                const d = Math.max(Math.abs(a[0][0] - a[1][0]), 20);
                const mx = (a[0][0] + a[1][0]) / 2;
                if (!pinch) pinch = pinchState();
                v.k = pinch.k * d / pinch.d;
                clampView();
                v.t0 = pinch.tMid - mx / v.k;
                clampView();
            } else {
                v.t0 -= (p[0] - prev[0]) / v.k;
                clampView();
                scrollBy(p[1] - prev[1]);
            }
            requestDraw();
        };
        const onUp = (e: PointerEvent) => {
            const had = pts.delete(e.pointerId);
            pinch = pts.size >= 2 ? pinchState() : null;
            if (!pts.size) {
                if (had && !moved && downAt) {
                    const [x, y] = downAt;
                    const time = snapTime(drawRef.current.rows, v.t0 + x / v.k, v.k);
                    const row = y < RULER_H ? -1 : Math.floor((y - RULER_H + scrollRef.current) / ROW_H);
                    pickRef.current(time, row < drawRef.current.rows.length ? row : -1);
                }
                downAt = null;
            }
        };
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const [x] = pos(e);
            if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                v.t0 += (e.shiftKey ? e.deltaY || e.deltaX : e.deltaX) / v.k;
                v.touched = true;
                clampView();
                requestDraw();
                return;
            }
            zoomAt(x, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
        };
        const onDbl = () => fitView();

        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointercancel', onUp);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('dblclick', onDbl);
        const ro = new ResizeObserver(resize);
        ro.observe(canvas.parentElement ?? canvas);
        resize();
        return () => {
            ro.disconnect();
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
            canvas.removeEventListener('pointerdown', onDown);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointercancel', onUp);
            canvas.removeEventListener('wheel', onWheel);
            canvas.removeEventListener('dblclick', onDbl);
        };
    }, [clampView, drawNow, fitView, requestDraw, zoomAt]);

    const zoomCenter = (f: number) => zoomAt(viewRef.current.w / 2, f);

    // ───────────────────────── signals ─────────────────────────
    const visibleSet = useMemo(() => new Set(visible), [visible]);

    const toggleVar = (i: number) => {
        setVisible(prev => (prev.includes(i) ? prev.filter(x => x !== i) : prev.length >= MAX_VISIBLE ? prev : [...prev, i]));
    };
    const toggleScopeVars = (s: VcdScope) => {
        const ids = s.vars.map(v => v.index);
        const allOn = ids.length > 0 && ids.every(i => visibleSet.has(i));
        setVisible(prev => {
            if (allOn) { const drop = new Set(ids); return prev.filter(x => !drop.has(x)); }
            const have = new Set(prev);
            const add = ids.filter(i => !have.has(i));
            return [...prev, ...add].slice(0, MAX_VISIBLE);
        });
    };
    const toggleExpand = (path: string) => {
        setExpanded(prev => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path); else next.add(path);
            return next;
        });
    };

    const values = useMemo(() => rows.map(r => {
        if (cursor === null) return '';
        const raw = valueAt(r.wave, cursor);
        return raw === null ? '' : formatValue(r.wave.kind, r.v.width, raw, radix);
    }), [rows, cursor, radix]);

    const matches = useMemo(() => {
        const q = filter.trim().toLowerCase();
        if (!file || !q) return null;
        const out: VcdVar[] = [];
        let total = 0;
        for (const v of file.vars) {
            if (varPath(v).toLowerCase().includes(q)) {
                total++;
                if (out.length < MAX_MATCHES) out.push(v);
            }
        }
        return { list: out, total };
    }, [file, filter]);

    const varRow = (v: VcdVar, showPath: boolean) => (
        <label key={v.index} className={`vw-row${visibleSet.has(v.index) ? '' : ' is-off'}`} title={varPath(v)}>
            <input type="checkbox" checked={visibleSet.has(v.index)} onChange={() => toggleVar(v.index)} style={{ accentColor: 'var(--accent-primary)' }} />
            <span className="vw-row-name">{showPath ? varPath(v) : v.name + v.range}</span>
            <span className="vw-row-count">{v.width > 1 ? v.width : v.type === 'real' ? 'real' : ''}</span>
        </label>
    );

    const renderScope = (s: VcdScope): React.ReactNode => {
        const open = expanded.has(s.path);
        const direct = s.vars.map(v => v.index);
        const allOn = direct.length > 0 && direct.every(i => visibleSet.has(i));
        return (
            <div key={s.path}>
                <div className="vw-row" onClick={() => toggleExpand(s.path)} title={s.path}>
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {direct.length > 0 && (
                        <input
                            type="checkbox"
                            checked={allOn}
                            onClick={e => e.stopPropagation()}
                            onChange={() => toggleScopeVars(s)}
                            style={{ accentColor: 'var(--accent-primary)' }}
                        />
                    )}
                    <span className="vw-row-name">{s.name} <span className="vw-row-count">{s.type}</span></span>
                    <span className="vw-row-count">{countVars(s)}</span>
                </div>
                {open && (
                    <div className="vw-tree-children">
                        {s.vars.slice(0, MAX_TREE_VARS).map(v => varRow(v, false))}
                        {s.vars.length > MAX_TREE_VARS && (
                            <div className="vw-note">{t('preview.vcd.moreInScope', { count: s.vars.length - MAX_TREE_VARS })}</div>
                        )}
                        {s.scopes.map(renderScope)}
                    </div>
                )}
            </div>
        );
    };

    const radixItems: { key: Radix; label: string }[] = [
        { key: 'hex', label: t('preview.vcd.radixHex') },
        { key: 'bin', label: t('preview.vcd.radixBin') },
        { key: 'dec', label: t('preview.vcd.radixDec') },
        { key: 'sdec', label: t('preview.vcd.radixSigned') },
    ];

    const ts = file?.timescale ?? null;
    const errorText = error
        ? error.code === 'NOT_VCD' ? t('preview.vcd.notVcd')
            : error.code === 'NO_SIGNALS' ? t('preview.vcd.noSignals')
                : error.code === 'FETCH' ? t('preview.vcd.fetchError', { message: error.detail ?? '' })
                    : t('preview.vcd.parseError', { message: error.detail ?? '' })
        : '';

    const namesWidth = compact || narrow ? 132 : 240;

    const panelBody = file && (
        <>
            <input
                className="vw-field"
                type="search"
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder={t('preview.vcd.search')}
                style={{ width: '100%', marginBottom: 'var(--space-3)' }}
            />
            {matches ? (
                <>
                    <div className="vw-section">{t('preview.vcd.matches')}<span style={{ flex: 1 }} /><span>{matches.total}</span></div>
                    {matches.list.map(v => varRow(v, true))}
                    {matches.total > matches.list.length && (
                        <div className="vw-note">{t('preview.vcd.moreMatches', { count: matches.total - matches.list.length })}</div>
                    )}
                </>
            ) : (
                <>
                    <div className="vw-section">{t('preview.vcd.scopes')}<span style={{ flex: 1 }} /><span>{file.vars.length}</span></div>
                    {file.root.vars.slice(0, MAX_TREE_VARS).map(v => varRow(v, false))}
                    {file.root.scopes.map(renderScope)}
                </>
            )}
            <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-4)', flexWrap: 'wrap' }}>
                <button className="ui-tab-btn" onClick={() => setVisible([])}>{t('preview.vcd.hideAll')}</button>
                <button className="ui-tab-btn" onClick={() => setVisible(file.vars.slice(0, DEFAULT_SIGNALS).map(v => v.index))}>
                    <RotateCcw size={12} /> {t('preview.vcd.resetSignals')}
                </button>
            </div>
            {visible.length >= MAX_VISIBLE && <div className="vw-note">{t('preview.vcd.visibleCap', { count: MAX_VISIBLE })}</div>}

            <div className="vw-section">{t('preview.vcd.info')}</div>
            <div className="vw-kv">
                {file.version && <><span className="vw-kv-key">{t('preview.vcd.version')}</span><span className="vw-kv-value">{file.version}</span></>}
                {file.date && <><span className="vw-kv-key">{t('preview.vcd.date')}</span><span className="vw-kv-value">{file.date}</span></>}
                <span className="vw-kv-key">{t('preview.vcd.timescale')}</span><span className="vw-kv-value">{formatTimescale(ts) || t('preview.vcd.noTimescale')}</span>
                <span className="vw-kv-key">{t('preview.vcd.changes')}</span><span className="vw-kv-value">{file.changeCount.toLocaleString()}</span>
                <span className="vw-kv-key">{t('preview.vcd.idCodes')}</span><span className="vw-kv-value">{file.waves.size.toLocaleString()}</span>
            </div>
        </>
    );

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <Activity size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {file && (
                        <span className="vw-bar-note ui-text-ellipsis">
                            {formatTimescale(ts) || t('preview.vcd.noTimescale')}
                            {' · '}{t('preview.vcd.endTime', { time: formatTime(file.endTime, ts) })}
                            {' · '}{t('preview.vcd.signalCount', { count: file.vars.length })}
                        </span>
                    )}
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={radix} items={radixItems} onChange={setRadix} stretch={narrow} />
                    </div>
                    <div className="vw-bar-actions">
                        <button onClick={() => zoomCenter(1.5)} title={t('preview.zoomIn')} className="ui-tab-btn"><ZoomIn size={13} /></button>
                        <button onClick={() => zoomCenter(1 / 1.5)} title={t('preview.zoomOut')} className="ui-tab-btn"><ZoomOut size={13} /></button>
                        <button onClick={fitView} title={t('preview.fitToScreen')} className="ui-tab-btn">
                            <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                        </button>
                        <button onClick={panel.toggle} title={t('preview.vcd.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelLeft size={13} />
                        </button>
                    </div>
                </div>
            )}
            {file && (file.truncated || bytesCut) && (
                <div className="vw-note vw-note--ruled">
                    {bytesCut
                        ? t('preview.vcd.truncatedBytes', { mb: Math.round(MAX_BYTES / 1048576) })
                        : t('preview.vcd.truncatedChanges', { count: file.changeCount })}
                </div>
            )}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                {panel.open && file && !narrow && (
                    <aside className="vw-panel vw-panel--left vw-scroll">{panelBody}</aside>
                )}

                {/* Signal names and the values under the cursor: app chrome. */}
                <div
                    ref={namesRef}
                    className="vw-scroll"
                    onScroll={e => { scrollRef.current = e.currentTarget.scrollTop; requestDraw(); }}
                    style={{
                        flex: `0 0 ${namesWidth}px`, width: `${namesWidth}px`, overflowY: 'auto', overflowX: 'hidden',
                        background: 'var(--bar-sunken)', borderRight: '1px solid var(--border-color)', fontSize: 'var(--text-2)',
                    }}
                >
                    <div
                        style={{
                            position: 'sticky', top: 0, zIndex: 1, height: `${RULER_H}px`, display: 'flex', alignItems: 'center',
                            gap: 'var(--space-3)', padding: '0 var(--space-3)', background: 'var(--viewer-bar)',
                            borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)',
                        }}
                    >
                        <span style={{ flex: 1 }}>{t('preview.vcd.signal')}</span>
                        <span className="ui-text-ellipsis" style={{ fontVariantNumeric: 'tabular-nums' }} title={t('preview.vcd.cursor')}>
                            {cursor !== null ? formatTime(cursor, ts) : '—'}
                        </span>
                    </div>
                    {rows.map((r, i) => (
                        <div
                            key={r.v.index}
                            className={`vw-row${i === selected ? ' is-active' : ''}`}
                            style={{ height: `${ROW_H}px`, borderRadius: 0 }}
                            onClick={() => setSelected(i === selected ? -1 : i)}
                            title={varPath(r.v)}
                        >
                            <span className="vw-row-name">{r.v.name}{r.v.range}</span>
                            <span className="vw-row-count ui-text-ellipsis" style={{ fontFamily: 'var(--font-mono)', maxWidth: '50%' }}>
                                {values[i]}
                            </span>
                        </div>
                    ))}
                    {/* Room for the last row to scroll above the canvas bottom edge. */}
                    <div style={{ height: `${ROW_H}px` }} />
                </div>

                {/* The waveform is drawn in the signal-state colours on a fixed
                    ground, so this is a media stage in every theme. */}
                <div className="vw-stage">
                    <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair', touchAction: 'none' }} />
                    {file && rows.length === 0 && !loading && (
                        <div className="vw-plate vw-plate--block" style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }}>
                            {t('preview.vcd.noneShown')}
                        </div>
                    )}
                    {file && !loading && !narrow && !compact && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.vcd.hint')}</div>
                    )}
                    {compact && file && (
                        <div className="vw-plate vw-plate--bottom-right">
                            <button onClick={fitView} title={t('preview.fitToScreen')} className="vw-media-btn"><Maximize2 size={13} /></button>
                        </div>
                    )}
                </div>

                {loading && (
                    <StatusPane tone="loading" overlay onMedia>
                        {progress > 0 ? t('preview.vcd.parsingProgress', { percent: Math.round(progress * 100) }) : t('preview.vcd.loading')}
                    </StatusPane>
                )}
                {error && <StatusPane tone="error" overlay onMedia>{errorText}</StatusPane>}

                {panel.open && file && narrow && (
                    <>
                        <div className="vw-scrim" onClick={panel.close} />
                        <aside className="vw-panel vw-panel--drawer vw-scroll">{panelBody}</aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default VcdPreview;
