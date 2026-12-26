import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Maximize2, Pause, PanelRight, Play, Telescope } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { toScreen, useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import ViewerPanel from '../Common/ViewerPanel';
import { useFileUrls } from '../Common/ShareContext';
import { readRange } from '../../../../lib/rangeBuffer';
import {
    SER_HEADER_BYTES, SerError, debayer, frameOffset, parseSerHeader, parseTrailer, readSamples, trailerRange,
    type SerHeader,
} from './ser/serParser';
import {
    HIST_BINS, autoRange, histogram, maxOf, swapRedBlue, toRgba, valueTop, type StretchMode,
} from './ser/serImage';
import styles from './SerPreview.module.css';

// SER viewer (planetary-imaging video: FireCapture, SharpCap, Lucam-Recorder).
// Only the frame on screen is read: a block of the frames that follow it comes in one Range
// request, so playing does not ask the server for every frame on its own. The black point,
// white point and gamma are the stretch an astro viewer opens with; the histogram shows
// what they cut.

interface SerPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** One request brings in about this many bytes of consecutive frames. */
const BLOCK_BYTES = 8 * 1024 * 1024;
/** The timestamps of this many frames set the playing rate. */
const RATE_SAMPLE = 200;
const DEFAULT_FPS = 10;
const MAX_FPS = 30;

interface Opened {
    key: string;
    header?: SerHeader;
    /** Frames the file really holds (a cut-off recording has fewer than the header says). */
    frames?: number;
    size?: number | null;
    times?: Array<number | null>;
    error?: string;
}

interface Block { key: string; start: number; count: number; bytes: Uint8Array }
interface Decoded { key: string; index: number; samples: Uint16Array }

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const formatDate = (d: Date) =>
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
const formatSeconds = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(Math.floor(s % 60))}` : s >= 60 ? `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}` : `${s.toFixed(s < 10 ? 2 : 1)} s`);
const formatBytes = (n: number) => (n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(2)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

const SerPreview: React.FC<SerPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);

    const [opened, setOpened] = useState<Opened | null>(null);
    const open = opened?.key === loadKey ? opened : null;
    const header = open?.header ?? null;
    const frames = open?.frames ?? 0;

    const [pos, setPos] = useState({ key: loadKey, index: 0 });
    const index = pos.key === loadKey ? Math.min(pos.index, Math.max(0, frames - 1)) : 0;
    const setIndex = (i: number) => setPos({ key: loadKey, index: Math.max(0, Math.min(frames - 1, i)) });
    const [playing, setPlaying] = useState(false);
    const [decoded, setDecoded] = useState<Decoded | null>(null);
    const [frameError, setFrameError] = useState<string | null>(null);
    const [mode, setMode] = useState<StretchMode>('auto');
    const [black, setBlack] = useState(0);
    const [white, setWhite] = useState(1000);
    const [gamma, setGamma] = useState(100);
    const [expand, setExpand] = useState(true);
    const blockRef = useRef<Block | null>(null);

    // ───────── open: the header, the file's size, the timestamp table ─────────
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        blockRef.current = null;
        (async () => {
            try {
                const head = await readRange(contentUrl, 0, SER_HEADER_BYTES, { signal });
                const h = parseSerHeader(head.bytes);
                const size = head.totalBytes;
                const whole = size === null ? h.frameCount : Math.floor((size - SER_HEADER_BYTES) / h.frameBytes);
                const have = Math.min(h.frameCount, whole);
                if (have < 1) throw new SerError('TOO_SMALL');
                let times: Array<number | null> = [];
                const tr = size === null ? null : trailerRange(h, size);
                if (tr) {
                    try {
                        const r = await readRange(contentUrl, tr[0], tr[1], { signal });
                        times = parseTrailer(r.bytes.subarray(tr[0] - r.offset), h.frameCount);
                    } catch { /* the table is optional */ }
                }
                if (signal.aborted) return;
                setOpened({ key: loadKey, header: h, frames: have, size, times });
                setDecoded(null);
            } catch (e) {
                if (signal.aborted) return;
                setOpened({ key: loadKey, error: e instanceof SerError ? e.code : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, loadKey]);

    // ───────── the frame on screen ─────────
    useEffect(() => {
        if (!header) return;
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                let block = blockRef.current;
                if (!block || block.key !== loadKey || index < block.start || index >= block.start + block.count) {
                    const count = Math.max(1, Math.min(frames - index, Math.floor(BLOCK_BYTES / header.frameBytes)));
                    const from = frameOffset(header, index);
                    const read = await readRange(contentUrl, from, from + count * header.frameBytes, { signal });
                    if (signal.aborted) return;
                    const skip = from - read.offset;
                    const bytes = read.bytes.subarray(skip, skip + count * header.frameBytes);
                    const got = Math.floor(bytes.length / header.frameBytes);
                    if (got < 1) throw new SerError('TOO_SMALL');
                    block = { key: loadKey, start: index, count: got, bytes };
                    blockRef.current = block;
                }
                const samples = readSamples(header, block.bytes, (index - block.start) * header.frameBytes);
                if (signal.aborted) return;
                setFrameError(null);
                setDecoded({ key: loadKey, index, samples });
            } catch (e) {
                if (!signal.aborted) setFrameError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [header, index, frames, contentUrl, loadKey]);

    // ───────── playing ─────────
    const fps = useMemo(() => {
        const ts = (open?.times ?? []).slice(0, RATE_SAMPLE).filter((x): x is number => x !== null);
        if (ts.length < 2) return DEFAULT_FPS;
        const dt = (ts[ts.length - 1] - ts[0]) / (ts.length - 1) / 1000;
        return dt > 0 ? Math.min(MAX_FPS, 1 / dt) : DEFAULT_FPS;
    }, [open?.times]);

    const shown = decoded && decoded.key === loadKey && decoded.index === index;
    useEffect(() => {
        if (!playing || !shown) return;
        if (index >= frames - 1) {
            const stop = setTimeout(() => setPlaying(false), 0);
            return () => clearTimeout(stop);
        }
        const timer = setTimeout(() => setPos({ key: loadKey, index: index + 1 }), 1000 / fps);
        return () => clearTimeout(timer);
    }, [playing, shown, index, frames, fps, loadKey]);

    // ───────── pixels: demosaic, histogram, stretch ─────────
    const picture = useMemo(() => {
        if (!header || !decoded || decoded.key !== loadKey) return null;
        let samples = decoded.samples;
        let planes: number = header.planes;
        if (header.planes === 3 && header.bgr) {
            samples = samples.slice();
            swapRedBlue(samples);
        } else if (header.bayer && expand) {
            samples = debayer(samples, header.width, header.height, header.bayer);
            planes = 3;
        }
        const top = valueTop(header.depth, maxOf(samples));
        const bins = histogram(samples, top);
        return { samples, planes, top, bins };
    }, [header, decoded, loadKey, expand]);

    const range = useMemo((): [number, number] | null => {
        if (!picture) return null;
        if (mode === 'full') return [0, picture.top];
        if (mode === 'manual') {
            const lo = (black / 1000) * picture.top;
            return [lo, Math.max(lo + 1, (white / 1000) * picture.top)];
        }
        return autoRange(picture.bins, picture.samples.length, picture.top);
    }, [picture, mode, black, white]);

    const bitmap = useMemo(() => {
        if (!header || !picture || !range) return null;
        const canvas = document.createElement('canvas');
        canvas.width = header.width;
        canvas.height = header.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        const img = ctx.createImageData(header.width, header.height);
        toRgba(picture.samples, picture.planes, range[0], range[1], gamma / 100, picture.top, img.data);
        ctx.putImageData(img, 0, 0);
        return canvas;
    }, [header, picture, range, gamma]);

    const { canvasRef, fit, requestDraw } = useCanvasViewport({
        maxScale: 64,
        draw: (ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            ctx.fillStyle = STAGE.ground;
            ctx.fillRect(0, 0, v.w, v.h);
            if (!bitmap) return;
            const [sx, sy] = toScreen(v, 0, 0);
            const w = bitmap.width * v.k;
            ctx.imageSmoothingEnabled = w < bitmap.width;
            ctx.drawImage(bitmap, sx, sy, w, bitmap.height * v.k);
        },
    });
    const sizeKey = header ? `${loadKey}|${header.width}x${header.height}` : '';
    useEffect(() => {
        if (header) fit([0, 0, header.width, header.height]);
        // Only a new file (or a new size) refits; the header object is stable per file.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sizeKey, fit]);
    useEffect(() => { requestDraw(); }, [bitmap, requestDraw]);

    const errorText = (code: string): string => {
        if (code === 'NOT_SER') return t('preview.ser.notSer');
        if (code === 'BAD_HEADER') return t('preview.ser.badHeader');
        if (code === 'TOO_SMALL') return t('preview.ser.tooSmall');
        return t('preview.ser.failed', { message: code });
    };

    const times = open?.times ?? [];
    const frameTime = times[index] ?? null;
    const firstTime = times.find((x) => x !== null) ?? null;
    const lastTime = [...times].reverse().find((x) => x !== null) ?? null;
    const duration = firstTime !== null && lastTime !== null && lastTime > firstTime ? (lastTime - firstTime) / 1000 : null;
    const modeItems = (['auto', 'manual', 'full'] as const).map((k) => ({ key: k, label: t(`preview.ser.stretch_${k}`) }));
    const mosaicUnsupported = header !== null && header.planes === 1 && header.colorId !== 0 && !header.bayer;
    const histPath = useMemo(() => {
        if (!picture) return '';
        const per = HIST_BINS / 256;
        const sums: number[] = [];
        for (let i = 0; i < 256; i++) {
            let s = 0;
            for (let j = 0; j < per; j++) s += picture.bins[i * per + j];
            sums.push(s);
        }
        // Log scale: the sky is most of the frame and would flatten everything else.
        const peak = Math.log1p(Math.max(...sums, 1));
        return `M0,64 ${sums.map((s, i) => `L${i},${(64 - 62 * (Math.log1p(s) / peak)).toFixed(1)}`).join(' ')} L255,64 Z`;
    }, [picture]);
    const pointX = (v: number) => picture ? Math.max(0, Math.min(255, (v / picture.top) * 255)) : 0;

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Telescope size={15} />
                <span className="vw-bar-title">{filename}</span>
                {header && !narrow && (
                    <span className="vw-bar-note ui-text-ellipsis">
                        {header.width}×{header.height} · {header.colorName} · {header.depth} bit · {t('preview.ser.frameCount', { count: frames })}
                    </span>
                )}
                <div className="vw-bar-actions">
                    {header && (
                        <button type="button" className="ui-tab-btn" onClick={() => fit([0, 0, header.width, header.height])} title={t('preview.fitToScreen')} aria-label={t('preview.fitToScreen')}>
                            <Maximize2 size={13} />
                        </button>
                    )}
                    {header && (
                        <button type="button" onClick={panel.toggle} aria-expanded={panel.open} title={t('preview.ser.togglePanel')} aria-label={t('preview.ser.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    )}
                </div>
            </div>

            <div className={styles.body}>
                <div className="vw-stage">
                    <canvas ref={canvasRef} className={styles.canvas} />
                    {!open && <StatusPane tone="loading" overlay onMedia>{t('preview.ser.loading')}</StatusPane>}
                    {open?.error && <StatusPane tone="error" overlay onMedia>{errorText(open.error)}</StatusPane>}
                    {frameError && <StatusPane tone="error" overlay onMedia>{t('preview.ser.failed', { message: frameError })}</StatusPane>}
                    {mosaicUnsupported && header && (
                        <div className="vw-plate vw-plate--top-left"><span className="vw-plate-warning">{t('preview.ser.mosaicUnsupported', { layout: header.colorName })}</span></div>
                    )}
                    {header && frames > 0 && (
                        <div className="vw-plate vw-plate--bottom">
                            <button type="button" className="vw-media-btn" onClick={() => setIndex(index - 1)} disabled={index === 0} title={t('preview.ser.prevFrame')} aria-label={t('preview.ser.prevFrame')}><ChevronLeft size={14} /></button>
                            <button
                                type="button" className="vw-media-btn"
                                onClick={() => { if (!playing && index >= frames - 1) setIndex(0); setPlaying(!playing); }}
                                title={t(playing ? 'preview.ser.pause' : 'preview.ser.play')} aria-label={t(playing ? 'preview.ser.pause' : 'preview.ser.play')} aria-pressed={playing}
                            >
                                {playing ? <Pause size={14} /> : <Play size={14} />}
                            </button>
                            <button type="button" className="vw-media-btn" onClick={() => setIndex(index + 1)} disabled={index >= frames - 1} title={t('preview.ser.nextFrame')} aria-label={t('preview.ser.nextFrame')}><ChevronRight size={14} /></button>
                            <input
                                type="range" min={0} max={Math.max(0, frames - 1)} step={1} value={index}
                                onChange={(e) => setIndex(+e.target.value)}
                                className={`${styles.slider} ${narrow ? styles.sliderNarrow : styles.sliderWide}`}
                                aria-label={t('preview.ser.frame')}
                            />
                            <span>{index + 1} / {frames}</span>
                        </div>
                    )}
                </div>

                {panel.open && header && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.ser.stretch')}</div>
                        <div className={styles.modes}>
                            <ViewModeTabs active={mode} items={modeItems} onChange={setMode} stretch />
                        </div>
                        {range && picture && (
                            <>
                                <svg className={styles.histogram} viewBox="0 0 256 64" preserveAspectRatio="none" role="img" aria-label={t('preview.ser.histogram')}>
                                    <path d={histPath} className={styles.histogramBars} />
                                    <line x1={pointX(range[0])} x2={pointX(range[0])} y1={0} y2={64} className={styles.histogramPoint} />
                                    <line x1={pointX(range[1])} x2={pointX(range[1])} y1={0} y2={64} className={styles.histogramPoint} />
                                </svg>
                                <div className="vw-note">{t('preview.ser.range', { low: Math.round(range[0]), high: Math.round(range[1]), top: picture.top })}</div>
                            </>
                        )}
                        {mode === 'manual' && (
                            <>
                                <label className={styles.control}>
                                    <span className={styles.controlLabel}>{t('preview.ser.black')}</span>
                                    <input type="range" min={0} max={999} step={1} value={black} className={styles.panelSlider}
                                        onChange={(e) => { const v = +e.target.value; setBlack(v); if (v >= white) setWhite(Math.min(1000, v + 1)); }} />
                                    <span className={styles.controlValue}>{(black / 10).toFixed(1)}%</span>
                                </label>
                                <label className={styles.control}>
                                    <span className={styles.controlLabel}>{t('preview.ser.white')}</span>
                                    <input type="range" min={1} max={1000} step={1} value={white} className={styles.panelSlider}
                                        onChange={(e) => { const v = +e.target.value; setWhite(v); if (v <= black) setBlack(Math.max(0, v - 1)); }} />
                                    <span className={styles.controlValue}>{(white / 10).toFixed(1)}%</span>
                                </label>
                            </>
                        )}
                        <label className={styles.control}>
                            <span className={styles.controlLabel}>{t('preview.ser.gamma')}</span>
                            <input type="range" min={30} max={300} step={5} value={gamma} className={styles.panelSlider} onChange={(e) => setGamma(+e.target.value)} />
                            <span className={styles.controlValue}>{(gamma / 100).toFixed(2)}</span>
                        </label>
                        {header.bayer && (
                            <label className={styles.check}>
                                <input type="checkbox" checked={expand} onChange={(e) => setExpand(e.target.checked)} />
                                <span>{t('preview.ser.debayer', { pattern: header.bayer })}</span>
                            </label>
                        )}

                        <div className="vw-section">{t('preview.ser.info')}</div>
                        <div className="vw-kv">
                            {([
                                ['observer', header.observer],
                                ['instrument', header.instrument],
                                ['telescope', header.telescope],
                                ['startUtc', header.startUtc ? `${formatDate(header.startUtc)} UTC` : ''],
                                ['startLocal', header.startLocal ? formatDate(header.startLocal) : ''],
                                ['duration', duration !== null ? formatSeconds(duration) : ''],
                                ['rate', duration !== null && frames > 1 ? `${((frames - 1) / duration).toFixed(2)} fps` : ''],
                                ['frameTime', frameTime !== null ? `${formatDate(new Date(frameTime))} UTC` : ''],
                                ['size', `${header.width} × ${header.height}`],
                                ['layout', header.colorName],
                                ['depth', `${header.depth} bit`],
                                ['byteOrder', header.bytesPerSample === 1 ? '' : t(header.littleEndian ? 'preview.ser.littleEndian' : 'preview.ser.bigEndian')],
                                ['frames', header.frameCount === frames ? String(frames) : `${frames} / ${header.frameCount}`],
                                ['fileSize', open?.size ? formatBytes(open.size) : ''],
                            ] as const).filter(([, v]) => v !== '').map(([k, v]) => (
                                <React.Fragment key={k}>
                                    <span className="vw-kv-key">{t(`preview.ser.label_${k}`)}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                        {header.frameCount !== frames && <div className="vw-note">{t('preview.ser.truncated')}</div>}
                    </ViewerPanel>
                )}
            </div>
        </div>
    );
};

export default SerPreview;
