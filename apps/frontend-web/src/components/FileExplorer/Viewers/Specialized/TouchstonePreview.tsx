import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronLeft, ChevronRight, PanelRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { MAX_PORTS, parseTouchstone, type DataFormat, type Touchstone } from './touchstone/parser';
import {
    createTraceCache, gammaToZ, nearestIndex, returnLoss, stability2, vswr, type TraceCache,
} from './touchstone/derived';
import {
    drawSmith, drawXYPlot, fmtFreq, fmtNum, nearestSmithPoint, timeUnit,
    type SmithGeometry, type SmithTrace, type XYGeometry, type XYSeries,
} from './touchstone/plot';
import { STABILITY, traceStyle } from './touchstone/palette';

// Touchstone (.s1p … .s8p / .snp) network-parameter viewer: magnitude, phase,
// Smith chart, group delay, 2-port stability and a table. The plots are data
// drawn on the fixed media stage (like the other canvas viewers), so the
// readouts floating on them are on-media plates; the table and the panel are
// chrome and follow the theme.

interface TouchstonePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Tab = 'mag' | 'phase' | 'smith' | 'delay' | 'stability' | 'table';

/** Bytes decoded at most; a larger file shows its head and says so. */
const MAX_BYTES = 64 * 1024 * 1024;
const TABLE_PAGE = 200;
/** Above this port count the matrix grid is too dense to click; a list is shown instead. */
const GRID_MAX = 12;

interface Loaded { key: string; ts: Touchstone | null; error: string | null; bytesTruncated: boolean }

type Hover =
    | { tab: Tab; kind: 'xy'; index: number; pointer: [number, number] }
    | { tab: Tab; kind: 'smith'; trace: number; index: number; pointer: [number, number] };

const pairKey = (i: number, j: number) => `${i},${j}`;

function defaultSelection(ts: Touchstone): Set<string> {
    const n = ts.nPorts;
    const out = new Set<string>();
    if (n <= 2) { for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.add(pairKey(i, j)); return out; }
    // Port 1 driven: S11 and every Sj1, which is how a multiport is usually read first.
    for (let j = 0; j < Math.min(n, 4); j++) out.add(pairKey(j, 0));
    return out;
}

const paramName = (p: string, i: number, j: number, n: number) => (n >= 10 ? `${p}${i + 1},${j + 1}` : `${p}${i + 1}${j + 1}`);

const fmtZ = (z: [number, number]) =>
    `${fmtNum(z[0], 4)} ${z[1] >= 0 ? '+' : '−'} j${fmtNum(Math.abs(z[1]), 4)} Ω`;

/** One matrix entry at frequency k as the three numeric pairs the table can show. */
function formatPair(re: number, im: number, fmt: DataFormat): [string, string] {
    // DB/MA → RI → DB leaves ~1e-16 of rounding where the file wrote a round
    // number; show those as the 0 the file said.
    const clean = (v: number) => fmtNum(Math.abs(v) < 1e-12 ? 0 : v, 5);
    if (fmt === 'RI') return [clean(re), clean(im)];
    const m = Math.hypot(re, im), ang = (Math.atan2(im, re) * 180) / Math.PI;
    return fmt === 'DB' ? [clean(20 * Math.log10(m)), clean(ang)] : [clean(m), clean(ang)];
}

const TouchstonePreview: React.FC<TouchstonePreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [tab, setTab] = useState<Tab>('mag');
    const [selection, setSelection] = useState<{ ts: Touchstone; set: Set<string> } | null>(null);
    const [logPref, setLogPref] = useState<boolean | null>(null);
    const [unwrapPhase, setUnwrapPhase] = useState(true);
    const [tableFmt, setTableFmt] = useState<DataFormat | null>(null);
    const [tableView, setTableView] = useState<'net' | 'noise'>('net');
    const [page, setPage] = useState(0);
    const [hover, setHover] = useState<Hover | null>(null);
    const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

    const rootRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const xyGeomRef = useRef<XYGeometry | null>(null);
    const smithGeomRef = useRef<SmithGeometry | null>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    // ── load ──
    useEffect(() => {
        let cancelled = false;
        const key = `${fileUuid}|${shareToken ?? ''}`;
        (async () => {
            try {
                // Only the head is downloaded: the cap used to be applied after
                // the whole file was already in memory (PA-211).
                const read = await fetchHead(buildContentUrl(fileUuid, shareToken), MAX_BYTES);
                if (cancelled) return;
                const bytesTruncated = read.truncated;
                const bytes = read.bytes;
                // A NUL in the head means binary content under a Touchstone name.
                const head = bytes.subarray(0, 4096);
                if (head.includes(0)) throw new Error('NOT_TOUCHSTONE');
                let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
                if (bytesTruncated) text = text.slice(0, text.lastIndexOf('\n') + 1);
                const ts = parseTouchstone(text, filename);
                if (!cancelled) setLoaded({ key, ts, error: null, bytesTruncated });
            } catch (e) {
                if (!cancelled) setLoaded({ key, ts: null, error: e instanceof Error ? e.message : String(e), bytesTruncated: false });
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, filename]);

    const current = loaded && loaded.key === `${fileUuid}|${shareToken ?? ''}` ? loaded : null;
    const ts = current?.ts ?? null;
    const loading = !current;
    const error = current?.error ?? null;

    // ── derived state ──
    const matrix = ts ? (ts.s ?? ts.raw) : null;
    const pLabel = ts ? (ts.s ? 'S' : ts.param) : 'S';
    const cache: TraceCache | null = useMemo(
        () => (ts && matrix ? createTraceCache(matrix, ts.nPorts, ts.freqs) : null),
        [ts, matrix],
    );
    const selected = useMemo(
        () => (ts ? (selection && selection.ts === ts ? selection.set : defaultSelection(ts)) : new Set<string>()),
        [ts, selection],
    );
    const selPairs = useMemo(() => {
        if (!ts) return [] as [number, number][];
        const out: [number, number][] = [];
        for (let i = 0; i < ts.nPorts; i++) for (let j = 0; j < ts.nPorts; j++) if (selected.has(pairKey(i, j))) out.push([i, j]);
        return out;
    }, [ts, selected]);
    const logAuto = !!ts && ts.freqs.length > 1 && ts.freqs[0] > 0 && ts.freqs[ts.freqs.length - 1] / ts.freqs[0] >= 100;
    const logX = logPref ?? logAuto;
    const hasSmith = !!ts?.s;
    const hasStability = !!ts?.s && ts.nPorts === 2;
    const stab = useMemo(() => (ts?.s && ts.nPorts === 2 ? stability2(ts.s, ts.freqs.length) : null), [ts]);
    const fmt = tableFmt ?? ts?.format ?? 'DB';
    const activeTab: Tab = (tab === 'smith' && !hasSmith) || (tab === 'stability' && !hasStability) ? 'mag' : tab;
    const nf = ts?.freqs.length ?? 0;

    const setSel = (next: Set<string>) => { if (ts) setSelection({ ts, set: next }); };
    const togglePair = (i: number, j: number) => {
        const next = new Set(selected);
        const k = pairKey(i, j);
        if (next.has(k)) next.delete(k); else next.add(k);
        setSel(next);
    };
    const selectWhere = (pred: (i: number, j: number) => boolean) => {
        if (!ts) return;
        const next = new Set<string>();
        for (let i = 0; i < ts.nPorts; i++) for (let j = 0; j < ts.nPorts; j++) if (pred(i, j)) next.add(pairKey(i, j));
        setSel(next);
    };

    // Series for the XY tabs.
    const xy = useMemo(() => {
        if (!ts || !cache) return null;
        if (activeTab === 'stability') {
            if (!stab) return null;
            return {
                series: [
                    { id: 'K', y: stab.k, color: STABILITY.k, dash: [] },
                    { id: '|Δ|', y: stab.delta, color: STABILITY.delta, dash: [] },
                    { id: 'μ', y: stab.mu, color: STABILITY.mu, dash: [6, 4] },
                ] as XYSeries[],
                yLabel: t('preview.touchstone.stabilityAxis'),
                unit: '', mul: 1,
            };
        }
        if (activeTab !== 'mag' && activeTab !== 'phase' && activeTab !== 'delay') return null;
        const series: XYSeries[] = [];
        let mul = 1, unit = '';
        if (activeTab === 'delay') {
            let maxAbs = 0;
            for (const [i, j] of selPairs) {
                const d = cache.delay(i, j);
                for (let k = 0; k < d.length; k++) if (Number.isFinite(d[k]) && Math.abs(d[k]) > maxAbs) maxAbs = Math.abs(d[k]);
            }
            ({ mul, unit } = timeUnit(maxAbs || 1e-9));
        }
        for (const [i, j] of selPairs) {
            const st = traceStyle(i, j, ts.nPorts);
            let y: Float64Array;
            if (activeTab === 'mag') y = cache.db(i, j);
            else if (activeTab === 'phase') y = cache.phase(i, j, unwrapPhase);
            else {
                const d = cache.delay(i, j);
                y = new Float64Array(d.length);
                for (let k = 0; k < d.length; k++) y[k] = d[k] * mul;
            }
            series.push({ id: pairKey(i, j), y, color: st.color, dash: st.dash });
        }
        const yLabel = activeTab === 'mag' ? t('preview.touchstone.magAxis')
            : activeTab === 'phase' ? t('preview.touchstone.phaseAxis')
                : t('preview.touchstone.delayAxis', { unit });
        return { series, yLabel, unit, mul };
    }, [ts, cache, activeTab, selPairs, unwrapPhase, stab, t]);

    const smithTraces = useMemo(() => {
        if (!ts || !cache || !ts.s || activeTab !== 'smith') return [] as (SmithTrace & { port: number })[];
        return selPairs.filter(([i, j]) => i === j).map(([i]) => {
            const tr = cache.trace(i, i);
            const st = traceStyle(i, i, ts.nPorts);
            return { id: pairKey(i, i), re: tr.re, im: tr.im, color: st.color, dash: st.dash, port: i };
        });
    }, [ts, cache, activeTab, selPairs]);

    // ── stage size ──
    useEffect(() => {
        const el = stageRef.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const liveHover = hover && hover.tab === activeTab ? hover : null;

    // ── draw ──
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !ts || activeTab === 'table' || size.w < 2 || size.h < 2) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(size.w * dpr);
        canvas.height = Math.round(size.h * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (activeTab === 'smith') {
            xyGeomRef.current = null;
            smithGeomRef.current = drawSmith(ctx, size.w, size.h, smithTraces,
                liveHover?.kind === 'smith' ? { trace: liveHover.trace, index: liveHover.index } : null);
            return;
        }
        smithGeomRef.current = null;
        if (!xy) return;
        xyGeomRef.current = drawXYPlot(ctx, size.w, size.h, {
            freqs: ts.freqs,
            series: xy.series,
            logX,
            yLabel: xy.yLabel,
            xLabel: t('preview.touchstone.freqAxis'),
            hoverIndex: liveHover?.kind === 'xy' ? liveHover.index : null,
            pointer: liveHover?.kind === 'xy' ? liveHover.pointer : null,
            yRange: activeTab === 'phase' && !unwrapPhase ? [-180, 180] : undefined,
            refLines: activeTab === 'stability' ? [{ y: 1, color: STABILITY.unity }] : undefined,
            compact,
        });
    }, [ts, activeTab, size, xy, smithTraces, liveHover, logX, unwrapPhase, compact, t]);

    const onPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!ts) return;
        const r = e.currentTarget.getBoundingClientRect();
        const sx = e.clientX - r.left, sy = e.clientY - r.top;
        if (activeTab === 'smith') {
            const g = smithGeomRef.current;
            const hit = g ? nearestSmithPoint(g, smithTraces, sx, sy) : null;
            setHover(hit ? { tab: activeTab, kind: 'smith', trace: hit.trace, index: hit.index, pointer: [sx, sy] } : null);
            return;
        }
        const g = xyGeomRef.current;
        if (!g || sx < g.x0 || sx > g.x1 || sy < g.y0 || sy > g.y1) { setHover(null); return; }
        const index = nearestIndex(ts.freqs, g.xToF(sx));
        setHover({ tab: activeTab, kind: 'xy', index, pointer: [sx, sy] });
    };

    // ── readout ──
    const readout = (() => {
        if (!ts || !liveHover || !cache) return null;
        if (liveHover.kind === 'smith') {
            const tr = smithTraces[liveHover.trace];
            if (!tr) return null;
            const k = liveHover.index;
            const g: [number, number] = [tr.re[k], tr.im[k]];
            const m = Math.hypot(g[0], g[1]);
            const z = gammaToZ(g, ts.refs[tr.port]);
            return (
                <>
                    <div className="vw-plate-dim">{fmtFreq(ts.freqs[k])}</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                        {/* The trace's own colour, as plotted. */}
                        <span style={{ width: '8px', height: '8px', borderRadius: 'var(--radius-1)', background: tr.color, flex: 'none' }} />
                        <b>{paramName('S', tr.port, tr.port, ts.nPorts)}</b>
                        <span>{fmtNum(m, 4)} ∠ {fmtNum((Math.atan2(g[1], g[0]) * 180) / Math.PI, 4)}°</span>
                    </div>
                    <div><span className="vw-plate-dim">Z </span>{fmtZ(z)}</div>
                    <div><span className="vw-plate-dim">VSWR </span>{fmtNum(vswr(m), 4)}<span className="vw-plate-dim"> · {t('preview.touchstone.returnLoss')} </span>{fmtNum(returnLoss(m), 4)} dB</div>
                </>
            );
        }
        if (!xy) return null;
        const k = liveHover.index;
        const unit = activeTab === 'mag' ? ' dB' : activeTab === 'phase' ? '°' : activeTab === 'delay' ? ` ${xy.unit}` : '';
        return (
            <>
                <div className="vw-plate-dim">{fmtFreq(ts.freqs[k])}</div>
                {xy.series.map(s => {
                    const [i, j] = s.id.includes(',') ? s.id.split(',').map(Number) : [-1, -1];
                    const label = i >= 0 ? paramName(pLabel, i, j, ts.nPorts) : s.id;
                    const v = s.y[k];
                    let extra: string | null = null;
                    if (activeTab === 'mag' && i === j && i >= 0 && ts.s) extra = `VSWR ${fmtNum(vswr(10 ** (v / 20)), 4)}`;
                    return (
                        <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            {/* The trace's own colour, as plotted. */}
                            <span style={{ width: '8px', height: '8px', borderRadius: 'var(--radius-1)', background: s.color, flex: 'none' }} />
                            <span style={{ flex: 1 }} className="vw-plate-dim">{label}</span>
                            <b>{fmtNum(v, 5)}{unit}</b>
                            {extra && <span className="vw-plate-dim">{extra}</span>}
                        </div>
                    );
                })}
            </>
        );
    })();

    const readoutPos = (() => {
        if (!liveHover || narrow) return null;
        const [px, py] = liveHover.pointer;
        const left = px + 16 + 240 > size.w ? Math.max(4, px - 16 - 240) : px + 16;
        const top = Math.max(4, Math.min(py - 12, size.h - 160));
        return { left, top };
    })();

    // ── table ──
    const tableRows = useMemo(() => {
        if (!ts || activeTab !== 'table') return null;
        const total = tableView === 'noise' ? ts.noise.length : nf;
        const from = Math.min(page * TABLE_PAGE, Math.max(0, total - 1));
        const to = Math.min(total, from + TABLE_PAGE);
        return { total, from, to };
    }, [ts, activeTab, tableView, nf, page]);

    const tabItems = [
        { key: 'mag' as Tab, label: t('preview.touchstone.tabMag') },
        { key: 'phase' as Tab, label: t('preview.touchstone.tabPhase') },
        ...(hasSmith ? [{ key: 'smith' as Tab, label: narrow ? t('preview.touchstone.tabSmithShort') : t('preview.touchstone.tabSmith') }] : []),
        { key: 'delay' as Tab, label: t('preview.touchstone.tabDelay') },
        ...(hasStability ? [{ key: 'stability' as Tab, label: t('preview.touchstone.tabStability') }] : []),
        { key: 'table' as Tab, label: t('preview.touchstone.tabTable') },
    ];

    const errorText = (code: string) => {
        if (code === 'NOT_TOUCHSTONE') return t('preview.touchstone.notTouchstone');
        if (code === 'NO_DATA') return t('preview.touchstone.noData');
        if (code === 'NO_PORTS') return t('preview.touchstone.noPorts');
        if (code.startsWith('TOO_MANY_PORTS:')) return t('preview.touchstone.tooManyPorts', { count: Number(code.slice(15)), max: MAX_PORTS });
        return t('preview.touchstone.parseFailed', { message: code });
    };

    const isXY = activeTab === 'mag' || activeTab === 'phase' || activeTab === 'delay' || activeTab === 'stability';
    const noTraces = !!ts && ((isXY && activeTab !== 'stability' && selPairs.length === 0) || (activeTab === 'smith' && smithTraces.length === 0));
    const freqRange = ts && nf ? `${fmtFreq(ts.freqs[0])} – ${fmtFreq(ts.freqs[nf - 1])}` : '';
    const refText = ts ? (ts.refs.every(r => r === ts.refs[0]) ? `${fmtNum(ts.refs[0], 6)} Ω` : ts.refs.map(r => fmtNum(r, 6)).join(' / ') + ' Ω') : '';

    const warnKeys: Record<string, string> = {
        portsInferred: t('preview.touchstone.warnPortsInferred'),
        nonMonotonic: t('preview.touchstone.warnNonMonotonic'),
        incomplete: t('preview.touchstone.warnIncomplete'),
        convertFailed: t('preview.touchstone.warnConvertFailed'),
        freqCountMismatch: t('preview.touchstone.warnFreqCountMismatch'),
        mixedMode: t('preview.touchstone.warnMixedMode'),
    };

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <Activity size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {ts && !narrow && (
                        <span className="vw-bar-note">
                            {t('preview.touchstone.summary', { ports: ts.nPorts, param: ts.param, count: nf })}
                        </span>
                    )}
                    {ts && (
                        <div className="vw-bar-tabs">
                            <ViewModeTabs active={activeTab} items={tabItems} onChange={setTab} stretch={narrow} />
                        </div>
                    )}
                    <div className="vw-bar-actions">
                        {ts && isXY && (
                            <button onClick={() => setLogPref(!logX)} className={`ui-tab-btn${logX ? ' is-active' : ''}`} title={t('preview.touchstone.logFreqTitle')}>
                                {t('preview.touchstone.logFreq')}
                            </button>
                        )}
                        {ts && activeTab === 'phase' && (
                            <button onClick={() => setUnwrapPhase(u => !u)} className={`ui-tab-btn${unwrapPhase ? ' is-active' : ''}`} title={t('preview.touchstone.unwrapTitle')}>
                                {t('preview.touchstone.unwrap')}
                            </button>
                        )}
                        {ts && (
                            <button onClick={panel.toggle} title={t('preview.touchstone.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                                <PanelRight size={13} />
                            </button>
                        )}
                    </div>
                </div>
            )}
            {ts && (ts.truncated || current?.bytesTruncated) && (
                <div className="vw-note vw-note--ruled">{t('preview.touchstone.truncated', { count: nf })}</div>
            )}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                <div ref={stageRef} className="vw-stage" style={{ display: activeTab === 'table' ? 'none' : undefined }}>
                    <canvas
                        ref={canvasRef}
                        style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none', cursor: 'crosshair' }}
                        onPointerMove={onPointer}
                        onPointerDown={onPointer}
                        onPointerLeave={() => setHover(null)}
                    />
                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.touchstone.loading')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay onMedia>{errorText(error)}</StatusPane>}
                    {noTraces && (
                        <StatusPane overlay onMedia filled={false} padded>
                            {activeTab === 'smith' ? t('preview.touchstone.smithNoTrace') : t('preview.touchstone.noSelection')}
                        </StatusPane>
                    )}
                    {readout && !noTraces && (
                        <div
                            className={`vw-plate vw-plate--block${readoutPos ? '' : ' vw-plate--top-left'}`}
                            style={{ pointerEvents: 'none', zIndex: 2, ...(readoutPos ? { position: 'absolute', left: readoutPos.left, top: readoutPos.top, minWidth: '160px' } : {}) }}
                        >
                            {readout}
                        </div>
                    )}
                    {ts && !compact && !narrow && !noTraces && isXY && activeTab !== 'stability' && selPairs.length > 0 && selPairs.length <= 16 && (
                        <div className="vw-plate vw-plate--top-right" style={{ pointerEvents: 'none', flexWrap: 'wrap', maxWidth: '50%', justifyContent: 'flex-end' }}>
                            {selPairs.map(([i, j]) => (
                                <span key={pairKey(i, j)} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                    {/* The trace's own colour, as plotted. */}
                                    <span style={{ width: '10px', height: '3px', background: traceStyle(i, j, ts.nPorts).color }} />
                                    {paramName(pLabel, i, j, ts.nPorts)}
                                </span>
                            ))}
                        </div>
                    )}
                    {ts && !compact && !narrow && activeTab === 'stability' && (
                        <div className="vw-plate vw-plate--top-right" style={{ pointerEvents: 'none' }}>
                            {(['k', 'delta', 'mu'] as const).map(k => (
                                <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                    {/* The stability trace's own colour, as plotted. */}
                                    <span style={{ width: '10px', height: '3px', background: STABILITY[k] }} />
                                    {k === 'k' ? 'K' : k === 'delta' ? '|Δ|' : 'μ'}
                                </span>
                            ))}
                        </div>
                    )}
                    {ts && !compact && !narrow && !liveHover && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">
                            {activeTab === 'smith' ? t('preview.touchstone.smithHint') : activeTab === 'stability' ? t('preview.touchstone.stabilityHint') : t('preview.touchstone.hoverHint')}
                        </div>
                    )}
                </div>

                {activeTab === 'table' && ts && tableRows && (
                    <div className="vw-ground" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="vw-bar vw-bar--wrap">
                            {ts.noise.length > 0 && (
                                <ViewModeTabs
                                    active={tableView}
                                    items={[
                                        { key: 'net' as const, label: t('preview.touchstone.tableNetwork') },
                                        { key: 'noise' as const, label: t('preview.touchstone.tableNoise') },
                                    ]}
                                    onChange={(v) => { setTableView(v); setPage(0); }}
                                />
                            )}
                            {tableView === 'net' && (
                                <ViewModeTabs
                                    active={fmt}
                                    items={(['DB', 'MA', 'RI'] as DataFormat[]).map(f => ({ key: f, label: f }))}
                                    onChange={setTableFmt}
                                />
                            )}
                            <span style={{ flex: 1 }} />
                            <span className="vw-bar-note">
                                {t('preview.touchstone.pageRange', { from: tableRows.from + 1, to: tableRows.to, total: tableRows.total })}
                            </span>
                            <button className="ui-tab-btn" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))} title={t('preview.touchstone.prevPage')}>
                                <ChevronLeft size={13} />
                            </button>
                            <button className="ui-tab-btn" disabled={tableRows.to >= tableRows.total} onClick={() => setPage(p => p + 1)} title={t('preview.touchstone.nextPage')}>
                                <ChevronRight size={13} />
                            </button>
                        </div>
                        <div className="vw-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                            {tableView === 'net' ? (
                                selPairs.length === 0 ? (
                                    <StatusPane tone="info" filled={false}>{t('preview.touchstone.noSelection')}</StatusPane>
                                ) : (
                                    <table className="vw-table vw-table--numeric vw-table--grid">
                                        <thead>
                                            <tr>
                                                <th>{t('preview.touchstone.frequency')}</th>
                                                {selPairs.map(([i, j]) => {
                                                    const name = paramName(pLabel, i, j, ts.nPorts);
                                                    const [a, b] = fmt === 'RI' ? ['Re', 'Im'] : fmt === 'DB' ? ['dB', '∠°'] : ['|·|', '∠°'];
                                                    return (
                                                        <React.Fragment key={pairKey(i, j)}>
                                                            <th>{name} {a}</th>
                                                            <th>{name} {b}</th>
                                                        </React.Fragment>
                                                    );
                                                })}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {matrix && Array.from({ length: tableRows.to - tableRows.from }, (_, r) => {
                                                const k = tableRows.from + r;
                                                return (
                                                    <tr key={k}>
                                                        <td>{fmtFreq(ts.freqs[k], 8)}</td>
                                                        {selPairs.map(([i, j]) => {
                                                            const p = 2 * ((k * ts.nPorts + i) * ts.nPorts + j);
                                                            const [a, b] = formatPair(matrix[p], matrix[p + 1], fmt);
                                                            return (
                                                                <React.Fragment key={pairKey(i, j)}>
                                                                    <td>{a}</td>
                                                                    <td>{b}</td>
                                                                </React.Fragment>
                                                            );
                                                        })}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                )
                            ) : (
                                <table className="vw-table vw-table--numeric vw-table--grid">
                                    <thead>
                                        <tr>
                                            <th>{t('preview.touchstone.frequency')}</th>
                                            <th>NFmin [dB]</th>
                                            <th>|Γopt|</th>
                                            <th>∠Γopt [°]</th>
                                            <th>Rn/R₀</th>
                                            <th>Rn [Ω]</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {ts.noise.slice(tableRows.from, tableRows.to).map((p, r) => (
                                            <tr key={tableRows.from + r}>
                                                <td>{fmtFreq(p.f, 8)}</td>
                                                <td>{fmtNum(p.nfMin, 4)}</td>
                                                <td>{fmtNum(Math.hypot(p.gOpt[0], p.gOpt[1]), 4)}</td>
                                                <td>{fmtNum((Math.atan2(p.gOpt[1], p.gOpt[0]) * 180) / Math.PI, 4)}</td>
                                                <td>{fmtNum(p.rn / ts.refs[0], 4)}</td>
                                                <td>{fmtNum(p.rn, 4)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                )}

                {panel.open && ts && (
                    <>
                        {narrow && <div className="vw-scrim" onClick={panel.close} />}
                        <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                            <div className="vw-section">
                                {t('preview.touchstone.params')}
                                <span style={{ flex: 1 }} />
                                <span>{selPairs.length}/{ts.nPorts * ts.nPorts}</span>
                            </div>
                            {ts.nPorts <= GRID_MAX ? (
                                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${ts.nPorts}, minmax(0, 1fr))`, gap: 'var(--space-2)' }}>
                                    {Array.from({ length: ts.nPorts * ts.nPorts }, (_, q) => {
                                        const i = Math.floor(q / ts.nPorts), j = q % ts.nPorts;
                                        const on = selected.has(pairKey(i, j));
                                        return (
                                            <button
                                                key={q}
                                                className={`vw-row${on ? ' is-active' : ' is-off'}`}
                                                onClick={() => togglePair(i, j)}
                                                title={paramName(pLabel, i, j, ts.nPorts)}
                                                style={{ justifyContent: 'center', padding: 'var(--space-2) 0', fontSize: ts.nPorts > 4 ? 'var(--text-1)' : undefined }}
                                            >
                                                {/* The trace's own colour, as plotted. */}
                                                {ts.nPorts <= 6 && <span className="vw-swatch" style={{ background: traceStyle(i, j, ts.nPorts).color }} />}
                                                <span>{ts.nPorts > 4 ? paramName('', i, j, ts.nPorts) : paramName(pLabel, i, j, ts.nPorts)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div>
                                    {Array.from({ length: ts.nPorts * ts.nPorts }, (_, q) => {
                                        const i = Math.floor(q / ts.nPorts), j = q % ts.nPorts;
                                        const on = selected.has(pairKey(i, j));
                                        return (
                                            <button key={q} className={`vw-row${on ? ' is-active' : ' is-off'}`} onClick={() => togglePair(i, j)}>
                                                {/* The trace's own colour, as plotted. */}
                                                <span className="vw-swatch" style={{ background: traceStyle(i, j, ts.nPorts).color }} />
                                                <span className="vw-row-name">{paramName(pLabel, i, j, ts.nPorts)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', marginTop: 'var(--space-4)' }}>
                                <button className="ui-tab-btn" onClick={() => selectWhere(() => true)}>{t('preview.touchstone.selectAll')}</button>
                                <button className="ui-tab-btn" onClick={() => selectWhere((i, j) => i === j)}>{t('preview.touchstone.selectReflection')}</button>
                                <button className="ui-tab-btn" onClick={() => selectWhere((i, j) => i !== j)}>{t('preview.touchstone.selectTransmission')}</button>
                                <button className="ui-tab-btn" onClick={() => selectWhere(() => false)}>{t('preview.touchstone.selectNone')}</button>
                            </div>

                            <div className="vw-section">{t('preview.touchstone.info')}</div>
                            <div className="vw-kv">
                                <span className="vw-kv-key">{t('preview.touchstone.version')}</span>
                                <span className="vw-kv-value">{ts.version === 2 ? '2.0' : '1.x'}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.ports')}</span>
                                <span className="vw-kv-value">{ts.nPorts}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.points')}</span>
                                <span className="vw-kv-value">{nf}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.range')}</span>
                                <span className="vw-kv-value">{freqRange}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.paramType')}</span>
                                <span className="vw-kv-value">{ts.param}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.dataFormat')}</span>
                                <span className="vw-kv-value">{ts.format} · {ts.freqUnit}</span>
                                <span className="vw-kv-key">{t('preview.touchstone.reference')}</span>
                                <span className="vw-kv-value">{refText}</span>
                                {ts.nPorts === 2 && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.touchstone.twoPortOrder')}</span>
                                        <span className="vw-kv-value">{(ts.twoPortOrder === '21_12' ? ['11', '21', '12', '22'] : ['11', '12', '21', '22']).map(k => ts.param + k).join(' ')}</span>
                                    </>
                                )}
                                {ts.matrixFormat !== 'Full' && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.touchstone.matrixFormat')}</span>
                                        <span className="vw-kv-value">{ts.matrixFormat}</span>
                                    </>
                                )}
                                <span className="vw-kv-key">{t('preview.touchstone.optionLine')}</span>
                                <span className="vw-kv-value" style={{ fontFamily: 'var(--font-mono)' }}>{ts.optionLine && ts.optionLine !== '#' ? ts.optionLine : `${ts.optionLine ?? ''} ${t('preview.touchstone.optionDefault')}`.trim()}</span>
                            </div>
                            {(ts.param === 'Y' || ts.param === 'Z') && ts.s && (
                                <div className="vw-note">{t('preview.touchstone.converted', { from: ts.param })}</div>
                            )}
                            {!ts.s && <div className="vw-note">{t('preview.touchstone.rawShown', { param: ts.param })}</div>}
                            {ts.warnings.map(w => (
                                <div key={w} className="vw-note">{warnKeys[w]}</div>
                            ))}

                            {ts.noise.length > 0 && (
                                <>
                                    <div className="vw-section">{t('preview.touchstone.noise')}</div>
                                    <div className="vw-note">
                                        {t('preview.touchstone.noiseSummary', { count: ts.noise.length, from: fmtFreq(ts.noise[0].f), to: fmtFreq(ts.noise[ts.noise.length - 1].f) })}
                                    </div>
                                </>
                            )}

                            {ts.comments.length > 0 && (
                                <>
                                    <div className="vw-section">{t('preview.touchstone.comments')}</div>
                                    <div className="vw-code" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                                        {ts.comments.slice(0, 200).join('\n')}
                                    </div>
                                </>
                            )}
                        </aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default TouchstonePreview;
