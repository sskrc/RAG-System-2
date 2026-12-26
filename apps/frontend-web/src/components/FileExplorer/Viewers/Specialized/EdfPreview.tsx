import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Activity, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Clock, Minus, PanelRight, Plus, ScanLine,
} from 'lucide-react';
import { attachCanvasGestures } from '../Common/canvasGestures';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { openBiosignal } from './edf/openBiosignal';
import type { LoadedBytes } from './edf/biosignal';
import {
    EdfError, formatClock, formatDate, gapsInWindow, openEdf, prettyUnit, startSecondOfDay,
    type EdfFile, type EdfSignal,
} from './edf/edfParser';
import {
    autoScale, computeLayout, drawTraces, formatRelative, formatScale, formatValue, meanOf, rowAt, valueAt,
    type TraceRow,
} from './edf/edfDraw';
import { decodeVisible, windowCost } from './edf/edfWindow';
import { NO_FILTERS, filtersActive, type DisplayFilters } from './edf/filters';
import { traceColor } from './edf/palette';
import styles from './EdfPreview.module.css';
import ViewerPanel from '../Common/ViewerPanel';
import { useFileUrls } from '../Common/ShareContext';

// EDF / EDF+ / BDF biosignal viewer (EEG, ECG, PSG): stacked traces on a
// canvas in the manner of EDFbrowser, a time window that pages through the
// recording, per-channel and global amplitude, annotations as markers and as
// a list. Only the visible window is decoded; the file stays one ArrayBuffer.

interface EdfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** An MFF is a folder: how to go into it when it is not one. */
    onOpenAsFolder?: () => void;
}

type Tab = 'traces' | 'info';
type AxisMode = 'clock' | 'relative';

const SPANS = [1, 5, 10, 30, 60] as const;
/** Channels switched on at load; more are one click away in the panel. */
const DEFAULT_VISIBLE = 40;
/** Samples decoded per redraw before channels are dropped from the window. */
const MAX_WINDOW_SAMPLES = 12_000_000;
/** Rows in the annotation list; the markers on the traces are not capped. */
const MAX_LIST = 1500;
/** Bytes of a recording read at most; the records after that are not shown. */
const MAX_EDF_BYTES = 256 * 1024 * 1024;
/** Each gain step is √2, so two steps double the amplitude. */
const gainFactor = (exp: number) => Math.SQRT2 ** exp;

interface Loaded {
    file: EdfFile;
    /** Auto-scale half range per signal index. */
    scales: Map<number, number>;
    /** Only the head of the file was read (MAX_EDF_BYTES). */
    headOnly: boolean;
}

function fallbackHalf(sig: EdfSignal): number {
    const r = Math.abs(sig.physMax - sig.physMin) / 2;
    return r > 0 ? r : 1;
}

/**
 * A floor for the auto scale: a few quantisation steps, and 0.5 % of the
 * declared range, so a near-constant channel (temperature, an idle marker)
 * is not blown up into full-height staircase noise.
 */
const minHalf = (sig: EdfSignal) => Math.max(3 * Math.abs(sig.gain), 0.005 * Math.abs(sig.physMax - sig.physMin));

function computeScales(file: EdfFile, sigs: EdfSignal[], t0: number, span: number, filters: DisplayFilters): Map<number, number> {
    const segs = decodeVisible(file, sigs, t0, span, filters);
    const out = new Map<number, number>();
    sigs.forEach((s, i) => out.set(s.index, Math.max(minHalf(s), autoScale(segs[i], fallbackHalf(s)).halfRange)));
    return out;
}

const EdfPreview: React.FC<EdfPreviewProps> = ({ fileUuid, filename, shareToken, onOpenAsFolder }) => {
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const { t } = useTranslation();
    // One result per file; anything keyed to another file means "still loading".
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [result, setResult] = useState<{ key: string; loaded?: Loaded; error?: { code: string; detail?: string } } | null>(null);
    const current = result?.key === loadKey ? result : null;
    const loading = current === null;
    const loaded = current?.loaded ?? null;
    const error = current?.error ?? null;
    const [tab, setTab] = useState<Tab>('traces');
    const [span, setSpan] = useState<number>(10);
    const [t0, setT0] = useState(0);
    const [gainExp, setGainExp] = useState(0);
    const [chanGain, setChanGain] = useState<Map<number, number>>(new Map());
    const [hidden, setHidden] = useState<Set<number>>(new Set());
    const [filters, setFilters] = useState<DisplayFilters>(NO_FILTERS);
    const [axis, setAxis] = useState<AxisMode>('clock');
    const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
    const [size, setSize] = useState({ w: 0, h: 0 });

    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    // ───────────────────────── load ─────────────────────────
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                // Only the head is downloaded; the records after it are not
                // shown. The whole file used to be read first (PA-211).
                // An MFF is a folder: it has no bytes of its own, its parts are read as the files in it.
                const head = /\.mff$/i.test(filename) ? { bytes: new Uint8Array(0), truncated: false } : await fetchHead(contentUrl, MAX_EDF_BYTES, { signal });
                if (signal.aborted) return;
                // EDF / BDF open here; BrainVision, GDF, XDF, WFDB and ISHNE bring their own reader
                // for the same model, and the first three look up files next to this one.
                const opened = await openBiosignal({
                    filename,
                    main: { bytes: head.bytes, truncated: head.truncated },
                    maxBytes: MAX_EDF_BYTES,
                    sibling: async (path, limit): Promise<LoadedBytes | null> => {
                        try {
                            const r = await fetchHead(urls.relativeAssetUrl(fileUuid, path), limit, { signal });
                            return { bytes: r.bytes, truncated: r.truncated };
                        } catch {
                            return null;
                        }
                    },
                }, bytes => openEdf(bytes));
                if (signal.aborted) return;
                const file = opened.file;
                const first = Math.min(10, file.duration || 10);
                const scales = computeScales(file, file.dataSignals, file.recordStarts[0] ?? 0, first, NO_FILTERS);
                if (signal.aborted) return;
                setResult({ key: loadKey, loaded: { file, scales, headOnly: opened.headOnly } });
                setHidden(new Set(file.dataSignals.slice(DEFAULT_VISIBLE).map(s => s.index)));
                setChanGain(new Map());
                setGainExp(0);
                setT0(0);
                setAxis(file.header.start ? 'clock' : 'relative');
            } catch (e) {
                if (signal.aborted) return;
                const err = e instanceof EdfError
                    ? { code: e.code, detail: e.message }
                    : { code: 'OTHER', detail: e instanceof Error ? e.message : String(e) };
                setResult({ key: loadKey, error: err });
            }
        })();
        return () => controller.abort();
    }, [loadKey, contentUrl, filename, fileUuid, urls]);

    // ───────────────────────── canvas size ─────────────────────────
    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
        ro.observe(el);
        return () => ro.disconnect();
    }, [tab, loaded]);

    const file = loaded?.file ?? null;
    const duration = file?.duration ?? 0;
    const maxT0 = Math.max(0, duration - span);
    const clampT = useCallback((v: number) => Math.min(Math.max(0, v), Math.max(0, duration - span)), [duration, span]);
    const tView = Math.min(t0, maxT0);

    const { visible, capped } = useMemo(() => {
        if (!file) return { visible: [] as EdfSignal[], capped: false };
        const on = file.dataSignals.filter(s => !hidden.has(s.index));
        const out: EdfSignal[] = [];
        let cost = 0;
        for (const s of on) {
            cost += windowCost([s], span);
            if (out.length && cost > MAX_WINDOW_SAMPLES) return { visible: out, capped: true };
            out.push(s);
        }
        return { visible: out, capped: false };
    }, [file, hidden, span]);

    const windowSegs = useMemo(
        () => (file ? decodeVisible(file, visible, tView, span, filters) : []),
        [file, visible, tView, span, filters],
    );

    const rows: TraceRow[] = useMemo(() => {
        if (!loaded) return [];
        return visible.map((sig, i) => {
            const auto = loaded.scales.get(sig.index) ?? fallbackHalf(sig);
            const half = auto / (gainFactor(gainExp) * gainFactor(chanGain.get(sig.index) ?? 0));
            return {
                label: sig.label,
                color: traceColor(sig.label, sig.transducer),
                segments: windowSegs[i] ?? [],
                center: meanOf(windowSegs[i] ?? []),
                halfRange: half,
                scaleText: formatScale(half, prettyUnit(sig.physDim)),
            };
        });
    }, [loaded, visible, windowSegs, gainExp, chanGain]);

    const windowAnnotations = useMemo(() => {
        if (!file) return [];
        const end = tView + span;
        return file.annotations.filter(a => a.onset < end && a.onset + (a.duration ?? 0) >= tView);
    }, [file, tView, span]);

    const gaps = useMemo(() => (file ? gapsInWindow(file, tView, tView + span) : []), [file, tView, span]);
    const clockAt0 = file && axis === 'clock' ? startSecondOfDay(file.header) : null;

    const layout = computeLayout(size.w, size.h, rows.length, narrow);
    const hoverRow = hover ? rowAt(layout, rows.length, hover.y) : null;
    const hoverInPlot = hover !== null && hover.x >= layout.plotX && hover.x <= layout.plotX + layout.plotW;
    const hoverT = hover && hoverInPlot ? tView + ((hover.x - layout.plotX) / layout.plotW) * span : null;

    // ───────────────────────── draw ─────────────────────────
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || tab !== 'traces' || size.w <= 0 || size.h <= 0) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = Math.round(size.w * dpr), H = Math.round(size.h * dpr);
        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawTraces(ctx, {
            width: size.w, height: size.h, narrow, t0: tView, span, rows,
            annotations: windowAnnotations, gaps, clockAt0,
            hoverX: hoverInPlot && hover ? hover.x : null, hoverRow,
        });
    }, [tab, size, narrow, tView, span, rows, windowAnnotations, gaps, clockAt0, hover, hoverInPlot, hoverRow]);

    // ───────────────────────── pan: drag + wheel ─────────────────────────
    // The shared input layer (canvasGestures.ts). The window's length is
    // picked from the steps above, so a drag, two fingers and the wheel all
    // move it along time.
    const panRef = useRef({ span, clampT, plotW: layout.plotW });
    useEffect(() => { panRef.current = { span, clampT, plotW: layout.plotW }; }, [span, clampT, layout.plotW]);
    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        const moveBy = (px: number) => {
            const { span: sp, clampT: clamp, plotW } = panRef.current;
            setT0((prev) => clamp(prev + (px / Math.max(1, plotW)) * sp));
        };
        return attachCanvasGestures(el, () => ({
            onPan: (dx, _dy, [x, y], e) => {
                moveBy(-dx);
                if (e.pointerType === 'mouse') setHover({ x, y });
            },
            onPinch: (_factor, _center, dx) => moveBy(-dx),
            onWheel: (_factor, _at, e) => {
                const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                moveBy(e.deltaMode === 1 ? d * 16 : d);
            },
            onHover: (at) => setHover(at ? { x: at[0], y: at[1] } : null),
        }));
    }, [tab, loaded]);

    // ───────────────────────── actions ─────────────────────────
    const page = (dir: number) => setT0(clampT(tView + dir * span));
    const jumpTo = (onset: number) => {
        setT0(clampT(onset - span * 0.1));
        if (narrow) panel.close();
    };
    const autoNow = () => {
        if (!file) return;
        const next = new Map(loaded!.scales);
        for (const [k, v] of computeScales(file, visible, tView, span, filters)) next.set(k, v);
        setResult({ key: loadKey, loaded: { ...loaded!, scales: next } });
        setGainExp(0);
        setChanGain(new Map());
    };
    const bumpChan = (idx: number, d: number) => setChanGain(prev => {
        const next = new Map(prev);
        next.set(idx, (next.get(idx) ?? 0) + d);
        return next;
    });
    const toggleChan = (idx: number) => setHidden(prev => {
        const next = new Set(prev);
        if (next.has(idx)) next.delete(idx); else next.add(idx);
        return next;
    });

    // ───────────────────────── render ─────────────────────────
    const h = file?.header;
    const kindLabel = h ? `${h.flavor.toUpperCase()}${h.plus ? `+${h.plus}` : ''}` : '';
    const folderButton = onOpenAsFolder && /\.mff$/i.test(filename) ? (
        <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
            {t('preview.folderFormat.openAsFolder')}
        </button>
    ) : null;
    const errorText = (() => {
        if (!error) return '';
        switch (error.code) {
            case 'BDF_FONT': return t('preview.edf.errBdfFont');
            case 'NOT_EDF': return t('preview.edf.errNotEdf');
            case 'TRUNCATED_HEADER': return t('preview.edf.errTruncated');
            case 'BAD_HEADER': return t('preview.edf.errBadHeader', { detail: error.detail ?? '' });
            case 'MISSING_FILE': return t('preview.edf.errMissingFile', { detail: (error.detail ?? '').replace(/^MISSING_FILE: /, '') });
            case 'UNSUPPORTED': return t('preview.edf.errUnsupported', { detail: (error.detail ?? '').replace(/^UNSUPPORTED: /, '') });
            default: return t('preview.edf.errOther', { detail: error.detail ?? '' });
        }
    })();

    const tabItems = [
        { key: 'traces' as Tab, label: t('preview.edf.tabTraces') },
        { key: 'info' as Tab, label: t('preview.edf.tabInfo') },
    ];
    const spanItems = SPANS.map(s => ({ key: String(s), label: t('preview.edf.seconds', { count: s }) }));
    const clockText = (sec: number) => (clockAt0 !== null ? formatClock(clockAt0 + sec) : formatRelative(sec));

    const hoverSig = hoverRow !== null ? visible[hoverRow] : undefined;
    const hoverVal = hoverSig && hoverT !== null ? valueAt(windowSegs[hoverRow!] ?? [], hoverT) : null;
    const startClock = file ? startSecondOfDay(file.header) : null;

    const annotationList = file?.annotations ?? [];
    const noData = !!file && (file.dataSignals.length === 0 || file.header.numRecords === 0 || file.header.recordDuration <= 0);

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Activity size={15} />
                <span className="vw-bar-title">{filename}</span>
                {h && !narrow && (
                    <span className="vw-bar-note ui-text-ellipsis">
                        {kindLabel} · {t('preview.edf.channelCount', { count: file!.dataSignals.length })} · {formatClock(duration, 0, false)}
                        {file!.annotations.length > 0 && <> · {t('preview.edf.annotations')} {file!.annotations.length}</>}
                    </span>
                )}
                {/* Nothing to switch between when the file did not open. */}
                {!error && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                )}
                {tab === 'traces' && file && noData && file.annotations.length > 0 && (
                    <div className="vw-bar-actions">
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.edf.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                )}
                {tab === 'traces' && file && !noData && (
                    <div className="vw-bar-actions">
                        <button className="ui-tab-btn" onClick={() => setGainExp(g => g - 1)} title={t('preview.edf.gainDown')}>
                            <Minus size={13} />
                        </button>
                        <button className="ui-tab-btn" onClick={autoNow} title={t('preview.edf.autoScaleHint')}>
                            <ScanLine size={13} />{!narrow && <> {t('preview.edf.autoScale')}</>}
                        </button>
                        <button className="ui-tab-btn" onClick={() => setGainExp(g => g + 1)} title={t('preview.edf.gainUp')}>
                            <Plus size={13} />
                        </button>
                        {startClock !== null && (
                            <button
                                className={`ui-tab-btn${axis === 'clock' ? ' is-active' : ''}`}
                                onClick={() => setAxis(a => (a === 'clock' ? 'relative' : 'clock'))}
                                title={t('preview.edf.axisToggle')}
                            >
                                <Clock size={13} />{!narrow && <> {axis === 'clock' ? t('preview.edf.axisClock') : t('preview.edf.axisRelative')}</>}
                            </button>
                        )}
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.edf.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                )}
            </div>

            {tab === 'traces' && (
                <>
                    <div className={styles.tracesArea}>
                        {/* The traces are drawn in their signal-type colours on
                            the fixed media ground, so this is a stage and what
                            floats on it uses the on-media plates. */}
                        <div className="vw-stage">
                            <div
                                ref={hostRef}
                                className={styles.panSurface}
                            >
                                <canvas ref={canvasRef} className={styles.traceCanvas} style={{ width: `${size.w}px`, height: `${size.h}px` }} />
                            </div>

                            {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.edf.parsing')}</StatusPane>}
                            {error && <StatusPane tone="error" overlay onMedia>{errorText}{folderButton}</StatusPane>}
                            {noData && (
                                <StatusPane tone="info" overlay onMedia stacked padded>
                                    {annotationList.length ? t('preview.edf.annotationsOnly') : t('preview.edf.noRecords')}
                                </StatusPane>
                            )}
                            {file && !noData && visible.length === 0 && (
                                <StatusPane tone="info" overlay onMedia>{t('preview.edf.noChannels')}</StatusPane>
                            )}

                            {file && !noData && hoverT !== null && (
                                <div className={`vw-plate vw-plate--block vw-plate--top-right ${styles.hoverReadout}`}>
                                    <div>
                                        {startClock !== null && <span>{formatClock(startClock + hoverT, 2)} </span>}
                                        <span className="vw-plate-dim">{formatRelative(hoverT, 2)}</span>
                                    </div>
                                    {hoverSig && (
                                        <div>
                                            <span className="vw-plate-dim">{hoverSig.label} </span>
                                            {hoverVal !== null ? `${formatValue(hoverVal)} ${prettyUnit(hoverSig.physDim)}` : '—'}
                                        </div>
                                    )}
                                </div>
                            )}
                            {file && !noData && !narrow && hover === null && (
                                <div className={`vw-plate vw-plate--bottom-right vw-hint ${styles.panHint}`}>
                                    {t('preview.edf.panHint')}
                                </div>
                            )}
                        </div>

                        {panel.open && file && (
                            <>
                                <ViewerPanel drawer={narrow} onClose={panel.close} wide className="vw-scroll">
                                    {!noData && <>
                                    <div className="vw-section">
                                        {t('preview.edf.channels')}<span className={styles.sectionSpacer} /><span>{file.dataSignals.filter(s => !hidden.has(s.index)).length} / {file.dataSignals.length}</span>
                                    </div>
                                    {file.dataSignals.map(sig => {
                                        const on = !hidden.has(sig.index);
                                        const g = chanGain.get(sig.index) ?? 0;
                                        return (
                                            // The channel's switch and its two gain buttons side by
                                            // side: buttons cannot nest, so the row is their frame and
                                            // keeps the row's look; the switch inside is a plain button.
                                            <div key={sig.index} className={`vw-row${on ? '' : ' is-off'}`}>
                                                <button
                                                    type="button"
                                                    className={`ui-plain-button ${styles.channelToggle}`}
                                                    onClick={() => toggleChan(sig.index)}
                                                    aria-pressed={on}
                                                    title={t('preview.edf.toggleChannel')}
                                                >
                                                    {/* The trace's own colour, as it is drawn. */}
                                                    <span className="vw-swatch" style={{ background: traceColor(sig.label, sig.transducer) }} />
                                                    <span className="vw-row-name">{sig.label}</span>
                                                    <span className="vw-row-count">{g !== 0 ? `×${gainFactor(g).toFixed(g % 2 ? 2 : 0)} ` : ''}{formatFs(sig.fs)}</span>
                                                </button>
                                                <button type="button" className="ui-icon-button" title={t('preview.edf.gainDown')} aria-label={t('preview.edf.gainDown')} onClick={() => bumpChan(sig.index, -1)}>
                                                    <Minus size={12} />
                                                </button>
                                                <button type="button" className="ui-icon-button" title={t('preview.edf.gainUp')} aria-label={t('preview.edf.gainUp')} onClick={() => bumpChan(sig.index, 1)}>
                                                    <Plus size={12} />
                                                </button>
                                            </div>
                                        );
                                    })}
                                    <div className={styles.channelBulkActions}>
                                        <button className="ui-tab-btn" onClick={() => setHidden(new Set())}>{t('preview.edf.showAll')}</button>
                                        <button className="ui-tab-btn" onClick={() => setHidden(new Set(file.dataSignals.map(s => s.index)))}>{t('preview.edf.hideAll')}</button>
                                    </div>
                                    {capped && <div className="vw-note">{t('preview.edf.windowCapped')}</div>}

                                    <div className="vw-section">{t('preview.edf.filters')}</div>
                                    <FilterRow label={t('preview.edf.highpass')} value={filters.highpass} options={[0, 0.5, 1]} off={t('preview.edf.off')}
                                        onChange={v => setFilters(f => ({ ...f, highpass: v }))} />
                                    <FilterRow label={t('preview.edf.lowpass')} value={filters.lowpass} options={[0, 35, 70]} off={t('preview.edf.off')}
                                        onChange={v => setFilters(f => ({ ...f, lowpass: v }))} />
                                    <FilterRow label={t('preview.edf.notch')} value={filters.notch} options={[0, 50, 60]} off={t('preview.edf.off')}
                                        onChange={v => setFilters(f => ({ ...f, notch: v }))} />
                                    <div className="vw-note">{filtersActive(filters) ? t('preview.edf.filterNoteOn') : t('preview.edf.filterNote')}</div>
                                    </>}

                                    <div className="vw-section">
                                        {t('preview.edf.annotations')}<span className={styles.sectionSpacer} /><span>{annotationList.length}</span>
                                    </div>
                                    {annotationList.length === 0 && <div className="vw-note">{t('preview.edf.noAnnotations')}</div>}
                                    {annotationList.slice(0, MAX_LIST).map((a, i) => {
                                        const inView = a.onset < tView + span && a.onset + (a.duration ?? 0) >= tView;
                                        return (
                                            <button type="button" aria-current={inView ? 'true' : undefined} key={i} className={`vw-row${inView ? ' is-active' : ''}`} onClick={() => jumpTo(a.onset)} title={a.text}>
                                                <span className="vw-row-count">{clockText(a.onset)}</span>
                                                <span className="vw-row-name">{a.text}</span>
                                                {a.duration ? <span className="vw-row-count">{formatDur(a.duration)}</span> : null}
                                            </button>
                                        );
                                    })}
                                    {(annotationList.length > MAX_LIST || file.annotationsCapped) && (
                                        <div className="vw-note">{t('preview.edf.listCapped', { count: Math.min(MAX_LIST, annotationList.length) })}</div>
                                    )}
                                </ViewerPanel>
                            </>
                        )}
                    </div>

                    {file && !noData && (
                        <div className={narrow ? 'vw-bar vw-bar--bottom vw-bar--wrap' : 'vw-bar vw-bar--bottom'}>
                            <button className="ui-icon-button" onClick={() => setT0(0)} disabled={tView <= 0} title={t('preview.edf.toStart')}>
                                <ChevronsLeft size={15} />
                            </button>
                            <button className="ui-icon-button" onClick={() => page(-1)} disabled={tView <= 0} title={t('preview.edf.prevPage')}>
                                <ChevronLeft size={15} />
                            </button>
                            <input
                                type="range"
                                min={0}
                                max={maxT0 || 0}
                                step={Math.max(0.01, span / 50)}
                                value={tView}
                                disabled={maxT0 <= 0}
                                onChange={e => setT0(clampT(+e.target.value))}
                                aria-label={t('preview.edf.position')}
                                className={styles.positionSlider}
                            />
                            <button className="ui-icon-button" onClick={() => page(1)} disabled={tView >= maxT0} title={t('preview.edf.nextPage')}>
                                <ChevronRight size={15} />
                            </button>
                            <button className="ui-icon-button" onClick={() => setT0(maxT0)} disabled={tView >= maxT0} title={t('preview.edf.toEnd')}>
                                <ChevronsRight size={15} />
                            </button>
                            <span className="vw-bar-note">
                                {clockText(tView)}{!narrow && <> – {clockText(tView + span)}</>}
                                {!narrow && <> · {formatRelative(tView)} / {formatClock(duration, 0, false)}</>}
                            </span>
                            <ViewModeTabs active={String(span)} items={spanItems} onChange={k => setSpan(Number(k))} />
                        </div>
                    )}
                    {file && !noData && (file.header.truncated || file.header.plus === 'D') && (
                        <div className="vw-note vw-note--ruled-top">
                            {/* Cut by us when only the head was read, not by the file. */}
                            {file.header.truncated && <span>{loaded?.headOnly ? t('preview.edf.headOnly', { mb: MAX_EDF_BYTES / 1048576 }) : t('preview.edf.truncated')} </span>}
                            {file.header.plus === 'D' && <span>{t('preview.edf.discontinuous')}</span>}
                        </div>
                    )}
                </>
            )}

            {tab === 'info' && file && h && (
                <div className={`vw-scroll ${styles.infoScroll}`}>
                    <div className="vw-section">{t('preview.edf.recordingSection')}</div>
                    <div className={`vw-kv ${styles.infoFields}`}>
                        <KV k={t('preview.edf.format')} v={`${kindLabel}${h.reserved && !h.plus ? ` (${h.reserved})` : ''}`} />
                        <KV k={t('preview.edf.version')} v={h.version} />
                        <KV k={t('preview.edf.startDate')} v={h.start ? `${formatDate(h.start)} ${formatClock(startClock ?? 0)}` : `${h.startDateRaw} ${h.startTimeRaw}`} />
                        <KV k={t('preview.edf.duration')} v={formatClock(duration, 0, false)} />
                        {(h.flavor === 'edf' || h.flavor === 'bdf') && (
                            <KV k={t('preview.edf.records')} v={`${h.numRecords}${h.numRecordsDeclared !== h.numRecords ? ` (${t('preview.edf.declared')} ${h.numRecordsDeclared})` : ''} × ${h.recordDuration} s`} />
                        )}
                        <KV k={t('preview.edf.signalCount')} v={`${h.ns} (${t('preview.edf.dataSignals', { count: file.dataSignals.length })})`} />
                        <KV k={t('preview.edf.annotations')} v={String(file.annotations.length)} />
                        <KV k={t('preview.edf.headerBytes')} v={String(h.headerBytes)} />
                    </div>

                    <div className="vw-section">{t('preview.edf.patientSection')}</div>
                    <div className={`vw-kv ${styles.infoFields}`}>
                        {h.patient ? (
                            <>
                                <KV k={t('preview.edf.patientCode')} v={h.patient.code} />
                                <KV k={t('preview.edf.sex')} v={h.patient.sex} />
                                <KV k={t('preview.edf.birthdate')} v={h.patient.birthdate} />
                                <KV k={t('preview.edf.patientName')} v={h.patient.name} />
                                {h.patient.extra && <KV k={t('preview.edf.extra')} v={h.patient.extra} />}
                            </>
                        ) : <KV k={t('preview.edf.patientRaw')} v={h.patientRaw} />}
                        {h.recording ? (
                            <>
                                <KV k={t('preview.edf.adminCode')} v={h.recording.adminCode} />
                                <KV k={t('preview.edf.technician')} v={h.recording.technician} />
                                <KV k={t('preview.edf.equipment')} v={h.recording.equipment} />
                                {h.recording.extra && <KV k={t('preview.edf.extra')} v={h.recording.extra} />}
                            </>
                        ) : <KV k={t('preview.edf.recordingRaw')} v={h.recordingRaw} />}
                    </div>

                    <div className="vw-section">{t('preview.edf.signalsSection')}</div>
                    <div className={`vw-scroll ${styles.signalTableScroll}`}>
                        <table className={`vw-table vw-table--numeric ${styles.signalTable}`}>
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>{t('preview.edf.colLabel')}</th>
                                    <th>{t('preview.edf.colUnit')}</th>
                                    <th>{t('preview.edf.colFs')}</th>
                                    <th>{t('preview.edf.colPhys')}</th>
                                    <th>{t('preview.edf.colDig')}</th>
                                    <th>{t('preview.edf.colPrefilter')}</th>
                                    <th>{t('preview.edf.colTransducer')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {h.signals.map(s => (
                                    <tr key={s.index}>
                                        <td>{s.index + 1}</td>
                                        <td>{s.label}</td>
                                        <td>{s.isAnnotation ? '—' : prettyUnit(s.physDim)}</td>
                                        <td>{s.isAnnotation ? '—' : formatFs(s.fs)}</td>
                                        <td>{s.isAnnotation ? '—' : `${s.physMin} … ${s.physMax}`}</td>
                                        <td>{s.isAnnotation ? '—' : `${s.digMin} … ${s.digMax}`}</td>
                                        <td>{s.prefilter}</td>
                                        <td>{s.transducer}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            {tab === 'info' && !file && (
                <div className={styles.infoStatusArea}>
                    {loading && <StatusPane tone="loading" overlay>{t('preview.edf.parsing')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay>{errorText}{folderButton}</StatusPane>}
                </div>
            )}
        </div>
    );
};

const KV: React.FC<{ k: string; v: string }> = ({ k, v }) => (
    <>
        <span className="vw-kv-key">{k}</span>
        <span className="vw-kv-value">{v || '—'}</span>
    </>
);

const FilterRow: React.FC<{ label: string; value: number; options: number[]; off: string; onChange: (v: number) => void }> = ({
    label, value, options, off, onChange,
}) => (
    <div className={`vw-row ${styles.filterRow}`}>
        <span className="vw-row-name">{label}</span>
        <ViewModeTabs
            active={String(value)}
            items={options.map(o => ({ key: String(o), label: o === 0 ? off : `${o} Hz` }))}
            onChange={k => onChange(Number(k))}
        />
    </div>
);

function formatFs(fs: number): string {
    return `${Number.isInteger(fs) ? fs : fs.toFixed(2)} Hz`;
}

function formatDur(d: number): string {
    return d >= 60 ? formatClock(d, 0, false) : `${+d.toFixed(2)} s`;
}

export default EdfPreview;
