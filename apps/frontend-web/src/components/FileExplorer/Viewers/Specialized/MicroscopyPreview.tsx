import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Microscope, PanelRight } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { CfbError } from './cfb/cfbReader';
import { openMicroscopy } from './microscopy/open';
import { CHANNEL_TINTS, GRAY_TINT, tintCss } from './microscopy/palette';
import { compositeLayers, planeStats, type Layer, type PlaneStats } from './microscopy/render';
import { MicroscopyError, type MicroFile, type MicroPlane, type MicroSeries } from './microscopy/types';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { useFileUrls } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import styles from './MicroscopyPreview.module.css';

// Microscopy image stacks and ophthalmic OCT: Zeiss CZI, Leica LIF, Nikon ND2,
// Olympus OIB, PixInsight XISF and Topcon / Heidelberg OCT (microscopy/). The
// file is opened by byte ranges, so a plane is read when it is shown. Channels
// are drawn as tinted layers added together, each with its own display range.

interface MicroscopyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** A slide that is a file and its folder (MIRAX, Hamamatsu VMS) is opened by the caller, which reads it through the folder's routes; keep it stable (useCallback). */
    open?: (signal: AbortSignal) => Promise<MicroFile>;
}

type LoadState =
    | { kind: 'loading' }
    | { kind: 'ready'; file: MicroFile }
    | { kind: 'error'; code: string; detail: string };

interface CachedPlane { plane: MicroPlane; stats: PlaneStats }
interface Shown { key: string; layers: { channel: number; plane: MicroPlane }[] }

const PLANE_CACHE = 24;

const toError = (e: unknown): { code: string; detail: string } => {
    if (e instanceof MicroscopyError) return { code: e.code, detail: e.detail };
    if (e instanceof CfbError) return { code: 'CFB', detail: e.message };
    return { code: 'GENERIC', detail: e instanceof Error ? e.message : String(e) };
};

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : v.toPrecision(3));

const labelKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

const tintOf = (series: MicroSeries, c: number): number =>
    series.sizeC === 1 ? GRAY_TINT : series.channels[c]?.color ?? CHANNEL_TINTS[c % CHANNEL_TINTS.length];

const MicroscopyPreview: React.FC<MicroscopyPreviewProps> = ({ fileUuid, filename, shareToken, open }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const rootRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    const [state, setState] = useState<LoadState>({ kind: 'loading' });
    const [seriesIndex, setSeriesIndex] = useState(0);
    const [z, setZ] = useState(0);
    const [time, setTime] = useState(0);
    const [hidden, setHidden] = useState<Record<string, boolean>>({});
    const [windows, setWindows] = useState<Record<string, { lo: number; hi: number }>>({});
    const [extents, setExtents] = useState<Record<string, { min: number; max: number }>>({});
    const [shown, setShown] = useState<Shown | null>(null);
    const [planeError, setPlaneError] = useState<string | null>(null);
    const cache = useRef(new Map<string, CachedPlane>());

    const loadKey = `${contentUrl}\u0000${filename}`;
    const [loadedKey, setLoadedKey] = useState(loadKey);
    if (loadedKey !== loadKey) {
        setLoadedKey(loadKey);
        setState({ kind: 'loading' });
        setSeriesIndex(0);
        setZ(0);
        setTime(0);
        setHidden({});
        setWindows({});
        setExtents({});
        setShown(null);
        setPlaneError(null);
    }

    useEffect(() => {
        const abort = new AbortController();
        cache.current.clear();
        (open ? open(abort.signal) : openMicroscopy(contentUrl, filename, abort.signal, (path) => urls.relativeAssetUrl(fileUuid, path)))
            .then((file) => { if (!abort.signal.aborted) setState({ kind: 'ready', file }); })
            .catch((e) => { if (!abort.signal.aborted) setState({ kind: 'error', ...toError(e) }); });
        return () => abort.abort();
    }, [contentUrl, filename, urls, fileUuid, open]);

    const file = state.kind === 'ready' ? state.file : null;
    const series: MicroSeries | null = file ? file.series[Math.min(seriesIndex, file.series.length - 1)] : null;
    const zIndex = series ? Math.min(z, series.sizeZ - 1) : 0;
    const tIndex = series ? Math.min(time, series.sizeT - 1) : 0;
    const winKey = (c: number) => `${seriesIndex}:${c}`;
    const visible = useMemo(
        () => (series ? Array.from({ length: series.sizeC }, (_, c) => c).filter((c) => !hidden[`${seriesIndex}:${c}`]) : []),
        [series, hidden, seriesIndex],
    );

    // Read the planes the picture needs (one per shown channel).
    useEffect(() => {
        if (!series) return;
        let cancelled = false;
        (async () => {
            try {
                const got = await Promise.all(visible.map(async (c) => {
                    const key = `${loadKey}/${seriesIndex}/${c}/${zIndex}/${tIndex}`;
                    let hit = cache.current.get(key);
                    if (!hit) {
                        const plane = await series.plane(c, zIndex, tIndex);
                        hit = { plane, stats: planeStats(plane.data) };
                        cache.current.set(key, hit);
                        if (cache.current.size > PLANE_CACHE) cache.current.delete(cache.current.keys().next().value as string);
                    }
                    return { c, hit };
                }));
                if (cancelled) return;
                setPlaneError(null);
                setWindows((prev) => {
                    const next = { ...prev };
                    for (const { c, hit } of got) if (!next[`${seriesIndex}:${c}`]) next[`${seriesIndex}:${c}`] = series.rgb ? { lo: 0, hi: 255 } : { lo: hit.stats.lo, hi: hit.stats.hi };
                    return next;
                });
                setExtents((prev) => {
                    const next = { ...prev };
                    for (const { c, hit } of got) {
                        const k = `${seriesIndex}:${c}`;
                        const old = next[k];
                        next[k] = { min: Math.min(old?.min ?? Infinity, hit.stats.min), max: Math.max(old?.max ?? -Infinity, hit.stats.max) };
                    }
                    return next;
                });
                setShown({ key: `${seriesIndex}/${zIndex}/${tIndex}`, layers: got.map(({ c, hit }) => ({ channel: c, plane: hit.plane })) });
            } catch (e) {
                if (!cancelled) setPlaneError(toError(e).detail || toError(e).code);
            }
        })();
        return () => { cancelled = true; };
    }, [series, visible, seriesIndex, zIndex, tIndex, loadKey]);

    // Draw the layers.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !series || !shown || shown.layers.length === 0) return;
        const first = shown.layers[0].plane;
        if (shown.layers.some((l) => l.plane.width !== first.width || l.plane.height !== first.height)) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = first.width;
        canvas.height = first.height;
        const layers: Layer[] = shown.layers.map(({ channel, plane }) => {
            const w = windows[`${seriesIndex}:${channel}`];
            return { data: plane.data, lo: w?.lo ?? 0, hi: w?.hi ?? 1, color: tintOf(series, channel) };
        });
        const image = ctx.createImageData(first.width, first.height);
        compositeLayers(layers, first.width * first.height, image.data);
        ctx.putImageData(image, 0, 0);
    }, [shown, windows, series, seriesIndex]);

    const errorText = (): string | null => {
        if (state.kind !== 'error') return planeError ? t('preview.microscopy.errPlane', { message: planeError }) : null;
        switch (state.code) {
            case 'NOT_FORMAT': return t('preview.microscopy.errNotFormat', { detail: state.detail });
            case 'UNSUPPORTED': return t('preview.microscopy.errUnsupported', { detail: state.detail });
            case 'TOO_LARGE': return t('preview.microscopy.errTooLarge', { detail: state.detail });
            case 'TRUNCATED': return t('preview.microscopy.errTruncated', { detail: state.detail });
            case 'CFB': return t('preview.microscopy.errContainer', { detail: state.detail });
            default: return t('preview.microscopy.errGeneric', { message: state.detail });
        }
    };
    const error = errorText();

    const infoLabel = (label: string) => t(`preview.microscopy.label.${labelKey(label)}`, { defaultValue: label });
    const dims = series
        ? [
            `${series.width} x ${series.height}`,
            series.sizeC > 1 ? t('preview.microscopy.nChannels', { count: series.sizeC }) : null,
            series.sizeZ > 1 ? t(series.zLabel === 'bscan' ? 'preview.microscopy.nBscans' : 'preview.microscopy.nZ', { count: series.sizeZ }) : null,
            series.sizeT > 1 ? t('preview.microscopy.nT', { count: series.sizeT }) : null,
            t('preview.microscopy.bits', { count: series.bits }),
        ].filter(Boolean).join(' · ')
        : '';

    const setWindow = (c: number, patch: Partial<{ lo: number; hi: number }>) =>
        setWindows((prev) => {
            const cur = prev[winKey(c)] ?? { lo: 0, hi: 1 };
            return { ...prev, [winKey(c)]: { ...cur, ...patch } };
        });
    const autoWindow = () => {
        if (!shown || series?.rgb) return;
        setWindows((prev) => {
            const next = { ...prev };
            for (const { channel, plane } of shown.layers) {
                const s = planeStats(plane.data);
                next[`${seriesIndex}:${channel}`] = { lo: s.lo, hi: s.hi };
            }
            return next;
        });
    };
    const selectSeries = (i: number) => {
        setSeriesIndex(i);
        setZ(0);
        setTime(0);
        setShown(null);
    };

    return (
        <div ref={rootRef} className={`vw-shell ${styles.shell}`}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Microscope size={15} />
                <span className="vw-bar-title">{filename}</span>
                {file && !narrow && <span className="vw-bar-note ui-text-ellipsis">{file.format}{dims ? ` · ${dims}` : ''}</span>}
                <div className="vw-bar-actions">
                    {series && !series.rgb && (
                        <button type="button" className="ui-tab-btn" onClick={autoWindow} title={t('preview.microscopy.autoRange')} aria-label={t('preview.microscopy.autoRange')}>
                            <Maximize2 size={13} />{!narrow && <> {t('preview.microscopy.autoRange')}</>}
                        </button>
                    )}
                    {file && (
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.microscopy.togglePanel')} aria-label={t('preview.microscopy.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    )}
                </div>
            </div>

            <div className={styles.body}>
                <div className="vw-stage">
                    <canvas ref={canvasRef} className={styles.canvas} aria-label={filename} />
                    {state.kind === 'loading' && <StatusPane tone="loading" overlay onMedia>{t('preview.microscopy.loading')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay onMedia>{error}</StatusPane>}
                    {series && (series.sizeZ > 1 || series.sizeT > 1) && (
                        <div className={`vw-plate vw-plate--bottom ${styles.sliderPlate}`}>
                            {series.sizeZ > 1 && (
                                <>
                                    <span className="vw-plate-dim">{t(series.zLabel === 'bscan' ? 'preview.microscopy.bscan' : 'preview.microscopy.z')}</span>
                                    <input
                                        type="range" min={0} max={series.sizeZ - 1} step={1} value={zIndex}
                                        onChange={(e) => setZ(+e.target.value)} className={styles.planeSlider}
                                        aria-label={t(series.zLabel === 'bscan' ? 'preview.microscopy.bscan' : 'preview.microscopy.z')}
                                    />
                                    <span>{zIndex + 1} / {series.sizeZ}</span>
                                </>
                            )}
                            {series.sizeT > 1 && (
                                <>
                                    <span className="vw-plate-dim">{t('preview.microscopy.time')}</span>
                                    <input
                                        type="range" min={0} max={series.sizeT - 1} step={1} value={tIndex}
                                        onChange={(e) => setTime(+e.target.value)} className={styles.planeSlider}
                                        aria-label={t('preview.microscopy.time')}
                                    />
                                    <span>{tIndex + 1} / {series.sizeT}</span>
                                </>
                            )}
                        </div>
                    )}
                </div>

                {panel.open && file && series && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        {file.series.length > 1 && (
                            <>
                                <div className="vw-section">{t('preview.microscopy.series')}<span className={styles.sectionSpacer} /><span>{file.series.length}</span></div>
                                {file.series.map((s, i) => (
                                    <button key={i} className={`vw-row${i === seriesIndex ? ' is-active' : ''}`} onClick={() => selectSeries(i)}>
                                        <span className="vw-row-name" title={s.name}>{s.name}</span>
                                        <span className="vw-row-count">{s.width}x{s.height}</span>
                                    </button>
                                ))}
                            </>
                        )}
                        <div className="vw-section">{t('preview.microscopy.channels')}</div>
                        {series.channels.map((ch, c) => {
                            const key = winKey(c);
                            const on = !hidden[key];
                            const win = windows[key];
                            const ext = extents[key];
                            return (
                                <React.Fragment key={c}>
                                    <label className={`vw-row ${styles.channelRow}${on ? '' : ' is-off'}`}>
                                        <input
                                            type="checkbox" checked={on} className={styles.channelCheck}
                                            onChange={(e) => setHidden((prev) => ({ ...prev, [key]: !e.target.checked }))}
                                            aria-label={t('preview.microscopy.showChannel', { name: ch.name })}
                                        />
                                        <span className="vw-swatch" style={{ background: tintCss(tintOf(series, c)) }} />
                                        <span className="vw-row-name" title={ch.name}>{ch.name}</span>
                                    </label>
                                    {on && !series.rgb && win && ext && ext.max > ext.min && (
                                        <div className={styles.windowBlock}>
                                            {(['lo', 'hi'] as const).map((edge) => (
                                                <React.Fragment key={edge}>
                                                    <span className="vw-note">{t(edge === 'lo' ? 'preview.microscopy.rangeMin' : 'preview.microscopy.rangeMax')}</span>
                                                    <input
                                                        type="range" min={ext.min} max={ext.max}
                                                        step={Number.isInteger(ext.min) && Number.isInteger(ext.max) && ext.max - ext.min >= 256 ? 1 : (ext.max - ext.min) / 1000}
                                                        value={Math.min(ext.max, Math.max(ext.min, win[edge]))}
                                                        onChange={(e) => setWindow(c, { [edge]: +e.target.value })}
                                                        className={styles.windowSlider}
                                                        aria-label={`${ch.name} ${t(edge === 'lo' ? 'preview.microscopy.rangeMin' : 'preview.microscopy.rangeMax')}`}
                                                    />
                                                    <span className={styles.windowValue}>{fmt(win[edge])}</span>
                                                </React.Fragment>
                                            ))}
                                        </div>
                                    )}
                                </React.Fragment>
                            );
                        })}
                        <div className="vw-section">{t('preview.microscopy.info')}</div>
                        <div className={`vw-kv ${styles.infoList}`}>
                            <span className="vw-kv-key">{t('preview.microscopy.format')}</span>
                            <span className="vw-kv-value">{file.format}</span>
                            <span className="vw-kv-key">{t('preview.microscopy.size')}</span>
                            <span className="vw-kv-value">{dims}</span>
                            {[...file.info, ...series.info].map(([k, v], i) => (
                                <React.Fragment key={`${k}${i}`}>
                                    <span className="vw-kv-key">{infoLabel(k)}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    </ViewerPanel>
                )}
            </div>
        </div>
    );
};

export default MicroscopyPreview;
