import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, Minus, Plus, RotateCcw } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useElementWidth } from '../Common/useElementWidth';
import { useContentUrl } from '../Common/ShareContext';
import { parsePerfetto, type PerfettoTrace, type PfSlice, type PfTrack } from './devForensic/perfetto';
import { RULER_H, drawLanes, drawRuler, formatNs, hit, layoutLanes } from './devForensic/timeline';
import { useForensic } from './devForensic/useForensic';
import styles from './PerfettoPreview.module.css';

// A Perfetto trace: its tracks as a timeline (zoom with the wheel, drag to move,
// click a slice), the slices summed by name, and the counters.

interface PerfettoPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'timeline' | 'slices' | 'counters' | 'packets';
const MAX_BYTES = 192 * 1024 * 1024;
const ROWS_LIMIT = 500;

const PerfettoPreview: React.FC<PerfettoPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const state = useForensic(contentUrl, MAX_BYTES, useCallback((bytes: Uint8Array) => parsePerfetto(bytes), []));
    const [tab, setTab] = useState<Tab>('timeline');
    const [view, setView] = useState<{ a: number; b: number } | null>(null);
    const [hover, setHover] = useState<{ x: number; y: number; slice: PfSlice; track: PfTrack } | null>(null);
    const [picked, setPicked] = useState<{ slice: PfSlice; track: PfTrack } | null>(null);
    const [query, setQuery] = useState('');
    const scrollRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rulerRef = useRef<HTMLCanvasElement>(null);
    const drag = useRef<{ x: number; a: number; b: number; moved: boolean } | null>(null);
    const width = useElementWidth(scrollRef);

    const trace: PerfettoTrace | null = state.status === 'ready' ? state.value : null;
    const needle = query.trim().toLowerCase();
    const shown = useMemo(() => (trace ? trace.tracks.filter(tr => !needle || tr.name.toLowerCase().includes(needle) || tr.slices.some(s => s.name.toLowerCase().includes(needle))) : []), [trace, needle]);
    const { lanes, height } = useMemo(() => layoutLanes(shown), [shown]);
    const total = trace ? Math.max(1, trace.end - trace.start) : 1;
    const a = view ? Math.max(0, Math.min(view.a, total - 1)) : 0;
    const b = view ? Math.min(total, Math.max(view.b, a + 1)) : total;

    useEffect(() => {
        const canvas = canvasRef.current;
        const ruler = rulerRef.current;
        if (!canvas || !ruler || !trace || tab !== 'timeline' || width <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        const paint = (c: HTMLCanvasElement, h: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
            c.width = Math.floor(width * dpr);
            c.height = Math.floor(h * dpr);
            const ctx = c.getContext('2d');
            if (!ctx) return;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            draw(ctx);
        };
        paint(canvas, Math.max(1, height), ctx => drawLanes(ctx, lanes, width, Math.max(1, height), trace.start, a, b, picked?.slice ?? null));
        paint(ruler, RULER_H, ctx => drawRuler(ctx, width, a, b));
    }, [trace, tab, width, lanes, height, a, b, picked]);

    // The wheel zooms around the pointer; it needs a listener that may cancel the page's scroll.
    useEffect(() => {
        const el = scrollRef.current;
        if (!el || tab !== 'timeline') return;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.shiftKey && Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
            if (!e.ctrlKey && !e.shiftKey && el.scrollHeight > el.clientHeight && !e.altKey) return;
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const focus = a + ((e.clientX - rect.left) / Math.max(1, rect.width)) * (b - a);
            const factor = e.deltaY < 0 ? 0.7 : 1 / 0.7;
            const na = Math.max(0, focus - (focus - a) * factor);
            const nb = Math.min(total, focus + (b - focus) * factor);
            setView(nb - na >= total ? null : { a: na, b: nb });
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [tab, a, b, total]);

    const sliceStats = useMemo(() => {
        if (!trace) return [];
        const map = new Map<string, { name: string; count: number; total: number; max: number }>();
        for (const tr of trace.tracks) for (const s of tr.slices) {
            let e = map.get(s.name);
            if (!e) { e = { name: s.name, count: 0, total: 0, max: 0 }; map.set(s.name, e); }
            e.count++;
            e.total += s.dur;
            if (s.dur > e.max) e.max = s.dur;
        }
        return [...map.values()].sort((x, y) => y.total - x.total);
    }, [trace]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.devForensic.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!trace) return null;

    const zoom = (factor: number) => {
        const mid = (a + b) / 2;
        const half = ((b - a) / 2) * factor;
        const na = Math.max(0, mid - half);
        const nb = Math.min(total, mid + half);
        setView(nb - na >= total ? null : { a: na, b: nb });
    };
    const pan = (fraction: number) => {
        const shift = (b - a) * fraction;
        const na = Math.max(0, Math.min(total - (b - a), a + shift));
        setView({ a: na, b: na + (b - a) });
    };
    const local = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, a, b, moved: false };
    };
    const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        if (d) {
            const dx = e.clientX - d.x;
            if (Math.abs(dx) > 3) d.moved = true;
            if (d.moved) {
                const shift = (-dx / Math.max(1, width)) * (d.b - d.a);
                const na = Math.max(0, Math.min(total - (d.b - d.a), d.a + shift));
                setView({ a: na, b: na + (d.b - d.a) });
                setHover(null);
                return;
            }
        }
        const { x, y } = local(e);
        const h = hit(lanes, width, trace.start, a, b, x, y);
        setHover(h ? { x, y, ...h } : null);
    };
    const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        drag.current = null;
        if (d && !d.moved) {
            const { x, y } = local(e);
            setPicked(hit(lanes, width, trace.start, a, b, x, y));
        }
    };
    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === '+' || e.key === '=') zoom(0.6);
        else if (e.key === '-') zoom(1 / 0.6);
        else if (e.key === 'ArrowLeft') pan(-0.2);
        else if (e.key === 'ArrowRight') pan(0.2);
        else if (e.key === '0' || e.key === 'Escape') { setView(null); setPicked(null); } else return;
        e.preventDefault();
    };
    const rel = (ts: number) => formatNs(ts - trace.start);

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Activity size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.devForensic.perfettoSummary', { tracks: trace.tracks.length, events: trace.events.toLocaleString('en-US'), duration: formatNs(total) })}</span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs<Tab>
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'timeline', label: t('preview.devForensic.tabTimeline') },
                            { key: 'slices', label: t('preview.devForensic.tabSlices') },
                            { key: 'counters', label: t('preview.devForensic.tabCounters') },
                            { key: 'packets', label: t('preview.devForensic.tabPackets') },
                        ]}
                    />
                </div>
            </div>
            {trace.cut && <div className="vw-note vw-note--ruled">{t('preview.devForensic.note.perfettoCut')}</div>}
            <div className={styles.body}>
                {tab === 'timeline' && (
                    <>
                        <div className={`vw-note vw-note--ruled ${styles.toolbar}`}>
                            <input
                                type="search" value={query} onChange={e => setQuery(e.target.value)}
                                placeholder={t('preview.devForensic.searchTracks')} className={`vw-field ${styles.search}`}
                                aria-label={t('preview.devForensic.searchTracks')}
                            />
                            <button type="button" className="ui-pill-action" onClick={() => zoom(0.6)} aria-label={t('preview.devForensic.zoomIn')} title={t('preview.devForensic.zoomIn')}><Plus size={14} /></button>
                            <button type="button" className="ui-pill-action" onClick={() => zoom(1 / 0.6)} aria-label={t('preview.devForensic.zoomOut')} title={t('preview.devForensic.zoomOut')}><Minus size={14} /></button>
                            <button type="button" className="ui-pill-action" onClick={() => { setView(null); setPicked(null); }} aria-label={t('preview.devForensic.zoomReset')} title={t('preview.devForensic.zoomReset')}><RotateCcw size={14} /></button>
                            <span className="vw-bar-note">{formatNs(a)} – {formatNs(b)}</span>
                        </div>
                        {picked && (
                            <div className={`vw-note vw-note--ruled ${styles.selected}`}>
                                {picked.slice.name || t('preview.devForensic.unnamed')} · {picked.track.name} · {t('preview.devForensic.sliceStart')} {rel(picked.slice.ts)} · {t('preview.devForensic.sliceDuration')} {formatNs(picked.slice.dur)}{picked.slice.cat ? ` · ${picked.slice.cat}` : ''}
                            </div>
                        )}
                        {shown.length === 0 ? (
                            <StatusPane tone="info">{t('preview.devForensic.noTracks')}</StatusPane>
                        ) : (
                            <div className={styles.stage}>
                                <canvas ref={rulerRef} className={styles.rulerCanvas} style={{ width, height: RULER_H }} aria-hidden="true" />
                                <div ref={scrollRef} className={styles.laneScroll}>
                                    <canvas
                                        ref={canvasRef}
                                        className={styles.canvas}
                                        style={{ width, height: Math.max(1, height) }}
                                        onPointerDown={onDown}
                                        onPointerMove={onMove}
                                        onPointerUp={onUp}
                                        onPointerLeave={() => setHover(null)}
                                        tabIndex={0}
                                        onKeyDown={onKey}
                                        role="application"
                                        aria-label={t('preview.devForensic.tabTimeline')}
                                    />
                                    {hover && (
                                        <div className={`vw-plate ${styles.tip}`} style={{ left: Math.min(hover.x + 12, Math.max(0, width - 260)), top: hover.y + 18 }}>
                                            <div className={styles.tipName}>{hover.slice.name || t('preview.devForensic.unnamed')}</div>
                                            <div>{t('preview.devForensic.sliceDuration')}: {formatNs(hover.slice.dur)}</div>
                                            <div>{t('preview.devForensic.sliceStart')}: {rel(hover.slice.ts)}</div>
                                            {hover.slice.cat && <div>{hover.slice.cat}</div>}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </>
                )}
                {tab === 'slices' && (
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead><tr><th>{t('preview.devForensic.col.name')}</th><th>{t('preview.devForensic.col.count')}</th><th>{t('preview.devForensic.col.totalTime')}</th><th>{t('preview.devForensic.col.longest')}</th></tr></thead>
                            <tbody>
                                {sliceStats.slice(0, ROWS_LIMIT).map(s => (
                                    <tr key={s.name} className="ui-state-row">
                                        <td className={styles.mono}>{s.name || t('preview.devForensic.unnamed')}</td>
                                        <td className={styles.num}>{s.count.toLocaleString('en-US')}</td>
                                        <td className={styles.num}>{formatNs(s.total)}</td>
                                        <td className={styles.num}>{formatNs(s.max)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {sliceStats.length > ROWS_LIMIT && <div className="vw-note">{t('preview.devForensic.rowsShown', { shown: ROWS_LIMIT, total: sliceStats.length })}</div>}
                    </div>
                )}
                {tab === 'counters' && (
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead><tr><th>{t('preview.devForensic.col.name')}</th><th>{t('preview.devForensic.col.samples')}</th><th>{t('preview.devForensic.col.min')}</th><th>{t('preview.devForensic.col.max')}</th><th>{t('preview.devForensic.col.last')}</th></tr></thead>
                            <tbody>
                                {trace.tracks.filter(tr => tr.counter.length > 0).map(tr => {
                                    const values = tr.counter.map(c => c[1]);
                                    return (
                                        <tr key={tr.uuid} className="ui-state-row">
                                            <td className={styles.mono}>{tr.name}</td>
                                            <td className={styles.num}>{values.length}</td>
                                            <td className={styles.num}>{values.reduce((m, v) => Math.min(m, v), Infinity)}</td>
                                            <td className={styles.num}>{values.reduce((m, v) => Math.max(m, v), -Infinity)}</td>
                                            <td className={styles.num}>{values[values.length - 1]}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                {tab === 'packets' && (
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead><tr><th>{t('preview.devForensic.col.kind')}</th><th>{t('preview.devForensic.col.count')}</th></tr></thead>
                            <tbody>
                                {trace.kinds.map(([k, n]) => (
                                    <tr key={k} className="ui-state-row"><td className={styles.mono}>{k}</td><td className={styles.num}>{n.toLocaleString('en-US')}</td></tr>
                                ))}
                            </tbody>
                        </table>
                        <div className="vw-note">{t('preview.devForensic.packetsNote', { count: trace.packets.toLocaleString('en-US') })}</div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default PerfettoPreview;
