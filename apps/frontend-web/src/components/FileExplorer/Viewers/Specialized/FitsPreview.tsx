import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Maximize2, PanelRight, RotateCcw, Telescope } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { toScreen, useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import { apiFetch } from '../../../../lib/api';
import { FitsError, defaultHdu, imageShape, parseFits, type FitsFile, type FitsHdu } from './fits/fitsParser';
import { decodePlane, readPixel, type DecodedPlane } from './fits/fitsImage';
import {
    CLIP_MODES, STRETCH_MODES, clipRange, histogram, renderRGBA, stretchTable,
    type ClipMode, type StretchMode,
} from './fits/fitsStretch';
import { formatDegrees, formatHours, parseTanWcs, pixToWorld, type TanWcs } from './fits/fitsWcs';
import { parseTable, readRows } from './fits/fitsTable';
import { COLORMAPS, colormapGradient, colormapLut, type ColormapId } from './fits/palette';
import { arrayMax } from '../../../../utils/arrayExtent';

// FITS viewer (astronomy images, cubes and tables).
//
// Image tab: the selected HDU's plane on a pan/zoom canvas, y axis up (FITS
// row 0 is the bottom), scaled by clip -> stretch -> colormap, with the exact
// pixel value and TAN-projection RA/Dec under the cursor. Header tab: every
// card of the HDU, searchable. Table tab: BINTABLE / ASCII TABLE rows, paged.

interface FitsPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Tab = 'image' | 'header' | 'table';

/** Refuse before downloading: a multi-GB cube would not fit in the tab's memory anyway. */
const MAX_FILE_BYTES = 1536 * 1024 * 1024;
const PAGE_ROWS = 200;
const MAX_COLUMNS = 200;
const MAX_HEADER_ROWS = 3000;

interface Loaded {
    key: string;
    buf?: ArrayBuffer;
    file?: FitsFile;
    error?: string;
}

const formatBytes = (n: number) =>
    n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;

function formatValue(v: number): string {
    if (Number.isNaN(v)) return 'NaN';
    if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '-Inf';
    if (Number.isInteger(v) && Math.abs(v) < 1e12) return String(v);
    const a = Math.abs(v);
    return a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(4) : String(Number(v.toPrecision(6)));
}

const isTable = (h: FitsHdu) => (h.kind === 'bintable' && !h.compressedImage) || h.kind === 'table';

interface Readout {
    x: number;
    y: number;
    value: number;
    world: [number, number] | null;
}

const FitsPreview: React.FC<FitsPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const current = loaded && loaded.key === loadKey ? loaded : null;
    const loading = !current;
    const fits = current?.file ?? null;
    const buf = current?.buf ?? null;

    const [sel, setSel] = useState<{ key: string; hdu: number } | null>(null);
    const [tab, setTab] = useState<Tab>('image');
    const [plane, setPlane] = useState(0);
    const [stretch, setStretch] = useState<StretchMode>('linear');
    const [clip, setClip] = useState<ClipMode>('zscale');
    const [cmap, setCmap] = useState<ColormapId>('grayscale');
    const [invert, setInvert] = useState(false);
    const [readout, setReadout] = useState<Readout | null>(null);
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(0);

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const len = Number(res.headers.get('content-length') ?? 0);
                if (len > MAX_FILE_BYTES) throw new Error(`TOO_LARGE:${len}`);
                const data = await res.arrayBuffer();
                if (cancelled) return;
                if (data.byteLength > MAX_FILE_BYTES) throw new Error(`TOO_LARGE:${data.byteLength}`);
                const file = parseFits(data);
                setLoaded({ key: loadKey, buf: data, file });
            } catch (e) {
                if (cancelled) return;
                const msg = e instanceof FitsError ? e.code : e instanceof Error ? e.message : String(e);
                setLoaded({ key: loadKey, error: msg });
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, loadKey]);

    const hduIndex = fits ? (sel && sel.key === loadKey ? sel.hdu : defaultHdu(fits)) : 0;
    const hdu: FitsHdu | null = fits?.hdus[hduIndex] ?? null;

    const tabs: Tab[] = [];
    if (hdu?.kind === 'image') tabs.push('image');
    if (hdu && isTable(hdu)) tabs.push('table');
    tabs.push('header');
    const activeTab: Tab = tabs.includes(tab) ? tab : tabs[0];

    const shape = hdu && hdu.kind === 'image' ? imageShape(hdu) : null;
    const planeIndex = shape ? Math.min(plane, shape.planes - 1) : 0;

    const decoded = useMemo((): { plane?: DecodedPlane; error?: string } | null => {
        if (!buf || !hdu || hdu.kind !== 'image') return null;
        try {
            return { plane: decodePlane(buf, hdu, planeIndex) };
        } catch {
            return { error: 'BITPIX' };
        }
    }, [buf, hdu, planeIndex]);
    const dp = decoded?.plane ?? null;

    const range = useMemo(() => (dp ? clipRange(dp, clip) : null), [dp, clip]);
    const table = useMemo(
        () => (dp && range ? stretchTable(stretch, dp.sample, range[0], range[1]) : null),
        [dp, range, stretch],
    );

    // The picture at display resolution, painted once per setting change;
    // the viewport only scales it.
    const bitmap = useMemo(() => {
        if (!dp || !range || !table || dp.dw === 0 || dp.dh === 0) return null;
        const canvas = document.createElement('canvas');
        canvas.width = dp.dw;
        canvas.height = dp.dh;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        const img = ctx.createImageData(dp.dw, dp.dh);
        renderRGBA(dp, range[0], range[1], table, colormapLut(cmap), invert, img.data);
        ctx.putImageData(img, 0, 0);
        return canvas;
    }, [dp, range, table, cmap, invert]);

    const wcs: TanWcs | null = useMemo(() => (hdu && hdu.kind === 'image' ? parseTanWcs(hdu) : null), [hdu]);
    const hist = useMemo(() => (dp ? histogram(dp.sample, 96) : null), [dp]);

    // The last readout stays up when the pointer leaves: a tap on a touch
    // screen is followed by a pointerleave, which would otherwise erase it.
    const probe = (world: [number, number] | null) => {
        if (!world || !buf || !hdu || !shape) return;
        const x = Math.floor(world[0]);
        const y = Math.floor(world[1]);
        if (x < 0 || y < 0 || x >= shape.width || y >= shape.height) { setReadout(r => (r ? null : r)); return; }
        const value = readPixel(buf, hdu, x, y, planeIndex);
        setReadout({ x, y, value, world: wcs ? pixToWorld(wcs, x + 1, y + 1) : null });
    };

    const { canvasRef, viewRef, fit, requestDraw, zoomCenter } = useCanvasViewport({
        yUp: true,
        maxScale: 64,
        draw: (ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            ctx.fillStyle = STAGE.ground;
            ctx.fillRect(0, 0, v.w, v.h);
            if (!bitmap || !shape) return;
            const [sx, sy] = toScreen(v, 0, shape.height);
            const w = shape.width * v.k;
            const h = shape.height * v.k;
            // Nearest-neighbour once a data pixel is bigger than a screen pixel,
            // so individual pixels stay readable; smooth when minified.
            ctx.imageSmoothingEnabled = w < bitmap.width;
            ctx.drawImage(bitmap, sx, sy, w, h);
        },
        onHover: (world) => probe(world),
        onClick: (world) => probe(world),
    });

    // Frame the image when a different HDU (or file) comes up.
    const frameKey = shape ? `${loadKey}|${hduIndex}|${shape.width}x${shape.height}` : '';
    useEffect(() => {
        if (!frameKey || !shape) return;
        viewRef.current.touched = false;
        fit([0, 0, shape.width, shape.height]);
        // Only a new frame refits; the shape object itself is rebuilt every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frameKey, fit, viewRef]);

    useEffect(() => { requestDraw(); }, [bitmap, activeTab, requestDraw]);

    const selectHdu = (i: number) => {
        setSel({ key: loadKey, hdu: i });
        setPlane(0);
        setPage(0);
        setReadout(null);
        if (narrow) panel.close();
    };

    const fitImage = () => {
        if (!shape) return;
        viewRef.current.touched = false;
        fit([0, 0, shape.width, shape.height]);
    };

    // ── table rows (only the visible page is read) ──
    const tableInfo = useMemo(() => (hdu && isTable(hdu) ? parseTable(hdu) : null), [hdu]);
    const totalPages = tableInfo ? Math.max(1, Math.ceil(tableInfo.rows / PAGE_ROWS)) : 1;
    const pageIndex = Math.min(page, totalPages - 1);
    const rows = useMemo(
        () => (buf && hdu && tableInfo && activeTab === 'table' ? readRows(buf, hdu, tableInfo, pageIndex * PAGE_ROWS, (pageIndex + 1) * PAGE_ROWS) : []),
        [buf, hdu, tableInfo, activeTab, pageIndex],
    );

    // ── header cards ──
    const cards = useMemo(() => {
        if (!hdu) return [];
        const q = query.trim().toLowerCase();
        if (!q) return hdu.cards;
        return hdu.cards.filter(c =>
            c.key.toLowerCase().includes(q) || String(c.value ?? '').toLowerCase().includes(q) || c.comment.toLowerCase().includes(q));
    }, [hdu, query]);

    const errorText = (code: string): string => {
        if (code === 'NOT_FITS') return t('preview.fits.notFits');
        if (code === 'BAD_HEADER') return t('preview.fits.badHeader');
        if (code.startsWith('TOO_LARGE:')) return t('preview.fits.tooLarge', { size: formatBytes(+code.slice(10)), limit: formatBytes(MAX_FILE_BYTES) });
        return code;
    };

    const hduLabel = (h: FitsHdu): string => {
        if (h.kind === 'image') {
            const s = imageShape(h);
            return `${s.width}×${s.height}${s.planes > 1 ? `×${s.planes}` : ''}`;
        }
        if (h.compressedImage) return t('preview.fits.compressed');
        if (h.kind === 'bintable' || h.kind === 'table') return t('preview.fits.rowCount', { count: h.naxis[1] ?? 0 });
        return t('preview.fits.noDataShort');
    };

    const tabItems = tabs.map(k => ({ key: k, label: t(`preview.fits.tab_${k}`) }));

    const worldText = (r: Readout, w: TanWcs): [string, string] => {
        if (!r.world) return ['', ''];
        if (w.lonName === 'RA') return [`RA ${formatHours(r.world[0])}`, `Dec ${formatDegrees(r.world[1])}`];
        return [`${w.lonName} ${r.world[0].toFixed(5)}°`, `${w.latName} ${r.world[1].toFixed(5)}°`];
    };

    const errorMsg = current?.error ? errorText(current.error) : null;
    const imageError = decoded?.error ? t('preview.fits.unsupportedBitpix', { bitpix: hdu?.bitpix }) : null;

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <Telescope size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {hdu && !narrow && (
                        <span className="vw-bar-note ui-text-ellipsis">
                            HDU {hdu.index}{hdu.name ? ` ${hdu.name}` : ''} · {hduLabel(hdu)}
                            {hdu.kind === 'image' ? ` · BITPIX ${hdu.bitpix}` : ''}
                        </span>
                    )}
                    {fits && tabs.length > 1 && (
                        <div className="vw-bar-tabs">
                            <ViewModeTabs active={activeTab} items={tabItems} onChange={setTab} stretch={narrow} />
                        </div>
                    )}
                    <div className="vw-bar-actions">
                        {activeTab === 'table' && tableInfo && totalPages > 1 && (
                            <>
                                <button className="ui-icon-button" onClick={() => setPage(pageIndex - 1)} disabled={pageIndex === 0} title={t('preview.fits.prevPage')}>
                                    <ChevronLeft size={14} />
                                </button>
                                <span className="vw-bar-note">{pageIndex + 1} / {totalPages}</span>
                                <button className="ui-icon-button" onClick={() => setPage(pageIndex + 1)} disabled={pageIndex >= totalPages - 1} title={t('preview.fits.nextPage')}>
                                    <ChevronRight size={14} />
                                </button>
                            </>
                        )}
                        {activeTab === 'image' && shape && (
                            <button onClick={fitImage} title={t('preview.fitToScreen')} className="ui-tab-btn">
                                <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                            </button>
                        )}
                        {fits && (
                            <button onClick={panel.toggle} title={t('preview.fits.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                                <PanelRight size={13} />
                            </button>
                        )}
                    </div>
                </div>
            )}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                {/* The image tab is a media stage (fixed ground, on-media plates);
                    the header and table tabs are ordinary themed content. */}
                <div className="vw-stage" style={{ display: activeTab === 'image' || !fits ? undefined : 'none' }}>
                    <canvas
                        ref={canvasRef}
                        style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab', touchAction: 'none' }}
                    />
                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.fits.parsing')}</StatusPane>}
                    {errorMsg && <StatusPane tone="error" overlay onMedia>{errorMsg}</StatusPane>}
                    {imageError && <StatusPane tone="error" overlay onMedia>{imageError}</StatusPane>}

                    {readout && !compact && (
                        <div className="vw-plate vw-plate--top-left vw-plate--block" style={{ pointerEvents: 'none' }}>
                            <div>
                                <span className="vw-plate-dim">{t('preview.fits.pixel')} </span>
                                {readout.x + 1}, {readout.y + 1}
                                <span className="vw-plate-dim"> · {t('preview.fits.value')} </span>
                                {Number.isNaN(readout.value) ? <span className="vw-plate-dim">{t('preview.fits.blank')}</span> : formatValue(readout.value)}
                                {hdu && hduUnit(hdu) && <span className="vw-plate-dim"> {hduUnit(hdu)}</span>}
                            </div>
                            {wcs && readout.world && (
                                <div>{worldText(readout, wcs).join('  ')}</div>
                            )}
                        </div>
                    )}
                    {hdu?.truncated && activeTab === 'image' && !compact && (
                        <div className="vw-plate vw-plate--top-right">
                            <span className="vw-plate-warning">{t('preview.fits.truncated')}</span>
                        </div>
                    )}
                    {shape && shape.planes > 1 && !compact && (
                        <div className="vw-plate vw-plate--bottom">
                            <span className="vw-plate-dim">{t('preview.fits.plane')}</span>
                            <input
                                type="range" min={0} max={shape.planes - 1} step={1} value={planeIndex}
                                onChange={e => { setPlane(+e.target.value); setReadout(null); }}
                                style={{ width: narrow ? '120px' : '220px', accentColor: 'var(--on-media-accent)' }}
                                aria-label={t('preview.fits.plane')}
                            />
                            <span>{planeIndex + 1} / {shape.planes}</span>
                        </div>
                    )}
                    {bitmap && !narrow && !compact && !(shape && shape.planes > 1) && (
                        <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.fits.panZoomHint')}</div>
                    )}
                    {bitmap && !compact && (
                        <div className="vw-plate" style={{ position: 'absolute', bottom: shape && shape.planes > 1 ? '56px' : '40px', right: '12px', flexDirection: 'column', padding: 'var(--space-2)' }}>
                            <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>+</button>
                            <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>−</button>
                        </div>
                    )}
                    {bitmap && compact && (
                        <div className="vw-plate" style={{ position: 'absolute', top: '10px', right: '10px', padding: 'var(--space-2)' }}>
                            <button onClick={fitImage} title={t('preview.fitToScreen')} className="vw-media-btn">
                                <RotateCcw size={13} />
                            </button>
                        </div>
                    )}
                </div>

                {fits && hdu && activeTab === 'header' && (
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="vw-note vw-note--ruled" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                            <input
                                type="search" value={query} onChange={e => setQuery(e.target.value)}
                                placeholder={t('preview.fits.search')} className="vw-field" style={{ flex: '1 1 200px', minWidth: 0, maxWidth: '360px' }}
                                aria-label={t('preview.fits.search')}
                            />
                            <span>{t('preview.fits.cardCount', { count: cards.length })}</span>
                        </div>
                        {hdu.compressedImage && <div className="vw-note vw-note--ruled">{t('preview.fits.compressedNote')}</div>}
                        {hdu.randomGroups && <div className="vw-note vw-note--ruled">{t('preview.fits.randomGroupsNote')}</div>}
                        <div className="vw-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                            {cards.length === 0 ? (
                                <StatusPane filled={false}>{t('preview.fits.noMatch')}</StatusPane>
                            ) : (
                                <table className="vw-table vw-table--numeric">
                                    <thead>
                                        <tr>
                                            <th>{t('preview.fits.keyword')}</th>
                                            <th>{t('preview.fits.valueColumn')}</th>
                                            <th>{t('preview.fits.comment')}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {cards.slice(0, MAX_HEADER_ROWS).map((c, i) => (
                                            <tr key={i}>
                                                <td className="vw-code vw-syn-key" style={{ whiteSpace: 'nowrap' }}>{c.key}</td>
                                                <td className={`vw-code ${c.isString ? 'vw-syn-string' : 'vw-syn-number'}`} style={{ overflowWrap: 'anywhere' }}>
                                                    {c.value === null ? '' : c.isString ? `'${c.value}'` : c.raw}
                                                </td>
                                                <td style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>{c.comment}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                            {cards.length > MAX_HEADER_ROWS && (
                                <div className="vw-note">{t('preview.fits.headerCapped', { count: MAX_HEADER_ROWS })}</div>
                            )}
                        </div>
                    </div>
                )}

                {fits && hdu && tableInfo && activeTab === 'table' && (
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="vw-note vw-note--ruled">
                            {t('preview.fits.rowsRange', {
                                from: tableInfo.rows ? pageIndex * PAGE_ROWS + 1 : 0,
                                to: Math.min(tableInfo.rows, (pageIndex + 1) * PAGE_ROWS),
                                total: tableInfo.rows,
                            })}
                            {' · '}{t('preview.fits.columnCount', { count: tableInfo.columns.length })}
                            {tableInfo.columns.length > MAX_COLUMNS && <> · {t('preview.fits.columnsCapped', { count: MAX_COLUMNS })}</>}
                            {hdu.truncated && <> · {t('preview.fits.truncated')}</>}
                        </div>
                        <div className="vw-scroll" style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                            <table className="vw-table vw-table--numeric vw-table--grid" style={{ width: 'auto', minWidth: '100%' }}>
                                <thead>
                                    <tr>
                                        <th style={{ textAlign: 'right' }}>#</th>
                                        {tableInfo.columns.slice(0, MAX_COLUMNS).map((c, i) => (
                                            <th key={i} title={c.tform}>
                                                {c.name}
                                                {c.unit && <span style={{ color: 'var(--text-muted)', fontWeight: 'normal' }}> [{c.unit}]</span>}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row, r) => (
                                        <tr key={r}>
                                            <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{pageIndex * PAGE_ROWS + r + 1}</td>
                                            {row.slice(0, MAX_COLUMNS).map((cell, j) => (
                                                <td key={j} className="ui-text-ellipsis" style={{ maxWidth: '360px' }} title={cell.length > 40 ? cell : undefined}>{cell}</td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {tableInfo.columns.some(c => !c.supported) && (
                                <div className="vw-note">{t('preview.fits.unsupportedColumn')}</div>
                            )}
                        </div>
                    </div>
                )}

                {panel.open && fits && hdu && (
                    <>
                        {narrow && <div className="vw-scrim" onClick={panel.close} />}
                        <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                            <div className="vw-section">HDU<span style={{ flex: 1 }} /><span>{fits.hdus.length}</span></div>
                            {fits.hdus.map(h => (
                                <button key={h.index} className={`vw-row${h.index === hduIndex ? ' is-active' : ''}`} onClick={() => selectHdu(h.index)}>
                                    <span className="vw-row-count">{h.index}</span>
                                    <span className="vw-row-name" title={`${h.xtension} ${h.name}`}>
                                        {h.name || h.xtension}
                                        {h.name && h.name !== h.xtension && <span style={{ color: 'var(--text-muted)' }}> {h.xtension}</span>}
                                    </span>
                                    <span className="vw-row-count">{hduLabel(h)}</span>
                                </button>
                            ))}
                            {fits.stoppedEarly && <div className="vw-note">{t('preview.fits.stoppedEarly')}</div>}

                            {activeTab === 'image' && dp && range && (
                                <>
                                    <div className="vw-section">{t('preview.fits.clip')}</div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', padding: '0 var(--space-2)' }}>
                                        {CLIP_MODES.map(m => (
                                            <button key={m} className={`ui-tab-btn${clip === m ? ' is-active' : ''}`} onClick={() => setClip(m)}>{t(`preview.fits.clip_${m}`)}</button>
                                        ))}
                                    </div>
                                    <div className="vw-section">{t('preview.fits.stretch')}</div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', padding: '0 var(--space-2)' }}>
                                        {STRETCH_MODES.map(m => (
                                            <button key={m} className={`ui-tab-btn${stretch === m ? ' is-active' : ''}`} onClick={() => setStretch(m)}>{t(`preview.fits.stretch_${m}`)}</button>
                                        ))}
                                    </div>
                                    <div className="vw-section">{t('preview.fits.colormap')}</div>
                                    {COLORMAPS.map(id => (
                                        <button key={id} className={`vw-row${cmap === id ? ' is-active' : ''}`} onClick={() => setCmap(id)}>
                                            {/* The colormap's own ramp, as the image is painted. */}
                                            <span className="vw-swatch" style={{ width: '56px', background: colormapGradient(id, invert) }} />
                                            <span className="vw-row-name">{t(`preview.fits.cmap_${id}`)}</span>
                                        </button>
                                    ))}
                                    <label className="vw-row">
                                        <input type="checkbox" checked={invert} onChange={e => setInvert(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                        {t('preview.fits.invert')}
                                    </label>

                                    {hist && (
                                        <>
                                            <div className="vw-section">{t('preview.fits.histogram')}</div>
                                            <Histogram counts={hist.counts} min={hist.min} max={hist.max} lo={range[0]} hi={range[1]} />
                                        </>
                                    )}

                                    <div className="vw-section">{t('preview.fits.info')}</div>
                                    <div className="vw-kv" style={{ padding: '0 var(--space-3)' }}>
                                        <span className="vw-kv-key">{t('preview.fits.size')}</span>
                                        <span className="vw-kv-value">{hduLabel(hdu)}</span>
                                        <span className="vw-kv-key">BITPIX</span>
                                        <span className="vw-kv-value">{hdu.bitpix}</span>
                                        {(hdu.values.has('BSCALE') || hdu.values.has('BZERO')) && (
                                            <>
                                                <span className="vw-kv-key">BSCALE / BZERO</span>
                                                <span className="vw-kv-value">{String(hdu.values.get('BSCALE') ?? 1)} / {String(hdu.values.get('BZERO') ?? 0)}</span>
                                            </>
                                        )}
                                        <span className="vw-kv-key">{t('preview.fits.dataRange')}</span>
                                        <span className="vw-kv-value">{formatValue(dp.min)} … {formatValue(dp.max)}</span>
                                        <span className="vw-kv-key">{t('preview.fits.displayRange')}</span>
                                        <span className="vw-kv-value">{formatValue(range[0])} … {formatValue(range[1])}</span>
                                        <span className="vw-kv-key">{t('preview.fits.wcs')}</span>
                                        <span className="vw-kv-value">
                                            {wcs ? `${wcs.lonName}/${wcs.latName} TAN${wcs.radesys ? ` (${wcs.radesys})` : ''}` : t('preview.fits.wcsNone')}
                                        </span>
                                    </div>
                                    {wcs?.distortion && <div className="vw-note">{t('preview.fits.wcsDistortion', { name: wcs.distortion })}</div>}
                                    {dp.stride > 1 && <div className="vw-note">{t('preview.fits.strided', { stride: dp.stride })}</div>}
                                    {dp.finite < dp.data.length && (
                                        <div className="vw-note">{t('preview.fits.blankCount', { count: dp.data.length - dp.finite })}</div>
                                    )}
                                </>
                            )}
                        </aside>
                    </>
                )}
            </div>
        </div>
    );
};

function hduUnit(h: FitsHdu): string {
    const v = h.values.get('BUNIT');
    return typeof v === 'string' ? v.trim() : '';
}

/**
 * Sample histogram on a log count axis, with the display range marked. It
 * sits in the themed panel, so it is drawn in chrome tokens.
 */
const Histogram: React.FC<{ counts: Float64Array; min: number; max: number; lo: number; hi: number }> = ({ counts, min, max, lo, hi }) => {
    const W = 220, H = 64;
    const peak = Math.max(1, arrayMax(counts));
    const logPeak = Math.log1p(peak);
    const bw = W / counts.length;
    let d = '';
    counts.forEach((c, i) => {
        if (c <= 0) return;
        const h = (Math.log1p(c) / logPeak) * (H - 2);
        d += `M${(i * bw).toFixed(2)} ${H}v${(-h).toFixed(2)}h${bw.toFixed(2)}v${h.toFixed(2)}z`;
    });
    const xOf = (v: number) => Math.max(0, Math.min(W, ((v - min) / (max - min)) * W));
    return (
        <div className="vw-card" style={{ margin: '0 var(--space-2)', padding: 'var(--space-3)' }}>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" style={{ display: 'block' }}>
                <path d={d} style={{ fill: 'var(--text-muted)', opacity: 0.6 }} />
                <rect x={xOf(lo)} y={0} width={Math.max(0.5, xOf(hi) - xOf(lo))} height={H} style={{ fill: 'var(--accent-soft)' }} />
                <line x1={xOf(lo)} x2={xOf(lo)} y1={0} y2={H} style={{ stroke: 'var(--accent-primary)', strokeWidth: 1.5 }} vectorEffect="non-scaling-stroke" />
                <line x1={xOf(hi)} x2={xOf(hi)} y1={0} y2={H} style={{ stroke: 'var(--accent-primary)', strokeWidth: 1.5 }} vectorEffect="non-scaling-stroke" />
            </svg>
        </div>
    );
};

export default FitsPreview;
