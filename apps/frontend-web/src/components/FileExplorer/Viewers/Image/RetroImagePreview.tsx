import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';
import FramePlaybackControls from './FramePlaybackControls';
import { useFramePlayback } from './useFramePlayback';
import { RETRO_MAX_BYTES, retroDecoderFor } from './retro';
import { autoExposure, renderHdr } from './retro/tonemap';
import type { Decoded } from './retro/types';
import styles from './RetroImagePreview.module.css';

interface RetroImagePreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

/** Up to this many pixels on the long side, an image is drawn without smoothing. */
const PIXEL_ART_SIDE = 1024;

const toCanvas = (rgba: Uint8ClampedArray, width: number, height: number): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    return canvas;
};

/** The body, read until it passes `max` (a response that says less than it sends is not read to its end). */
const readCapped = async (response: Response, max: number): Promise<Uint8Array> => {
    if (Number(response.headers.get('content-length') ?? 0) > max) throw new Error('too large');
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array(await response.arrayBuffer());
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            void reader.cancel();
            throw new Error('too large');
        }
        parts.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
        bytes.set(part, at);
        at += part.byteLength;
    }
    return bytes;
};

const Picture: React.FC<{ decoded: Decoded; alt: string }> = ({ decoded, alt }) => {
    const { t } = useTranslation();
    const { width, height, hdr, frames } = decoded;
    const durations = useMemo(() => decoded.durationsMs ?? [], [decoded]);
    const playback = useFramePlayback(durations);
    const frame = frames ? playback.index : 0;
    const [exposure, setExposure] = useState(() => (hdr ? autoExposure(hdr) : 0));
    const [toneMap, setToneMap] = useState(true);
    const [display, setDisplay] = useState(false);
    const canvas = useMemo(() => {
        if (hdr) return toCanvas(renderHdr({ ...hdr, linear: hdr.linear && !display }, width, height, exposure, toneMap), width, height);
        return toCanvas(frames ? frames[frame] : decoded.rgba, width, height);
    }, [hdr, frames, frame, decoded, width, height, exposure, toneMap, display]);

    const detail = decoded.colors ? t('preview.retroImage.colors', { count: decoded.colors }) : decoded.bits;
    const info = [decoded.format, detail].filter(Boolean).join(' · ');
    const exposureLabel = t('preview.retroImage.exposure');
    return (
        <div className="vw-shell">
            <div className={styles.stage}>
                <ImageStage
                    source={{ canvas }}
                    width={width}
                    height={height}
                    alt={alt}
                    info={info}
                    pixelArt={!hdr && Math.max(width, height) <= PIXEL_ART_SIDE}
                />
            </div>
            {frames && (
                <FramePlaybackControls
                    step={frame}
                    steps={frames.length}
                    frame={frame}
                    frames={frames.length}
                    playing={playback.playing}
                    speed={playback.speed}
                    onTogglePlaying={playback.togglePlaying}
                    onStep={playback.step}
                    onCycleSpeed={playback.cycleSpeed}
                />
            )}
            {hdr && (
                <div className="vw-bar vw-bar--bottom vw-bar--wrap">
                    <label className={styles.slider}>
                        <span>{exposureLabel}</span>
                        <input
                            type="range"
                            min={-8}
                            max={8}
                            step={0.25}
                            value={exposure}
                            aria-label={exposureLabel}
                            onChange={(e) => setExposure(parseFloat(e.target.value))}
                            className={styles.range}
                        />
                        <span className="vw-bar-note">{t('preview.retroImage.stops', { value: exposure.toFixed(2) })}</span>
                    </label>
                    <button type="button" className={`ui-icon-button ${styles.toggle}`} aria-pressed={toneMap} onClick={() => setToneMap((v) => !v)} aria-label={t('preview.retroImage.toneMap')} title={t('preview.retroImage.toneMap')}>
                        {t('preview.retroImage.toneMapShort')}
                    </button>
                    {hdr.linear && (
                        <button type="button" className={`ui-icon-button ${styles.toggle}`} aria-pressed={display} onClick={() => setDisplay((v) => !v)} aria-label={t('preview.retroImage.displayValues')} title={t('preview.retroImage.displayValues')}>
                            {t('preview.retroImage.displayValuesShort')}
                        </button>
                    )}
                    <button type="button" className={`ui-icon-button ${styles.toggle}`} onClick={() => setExposure(autoExposure(hdr))} aria-label={t('preview.retroImage.autoExposure')} title={t('preview.retroImage.autoExposure')}>
                        {t('preview.retroImage.autoExposureShort')}
                    </button>
                </div>
            )}
        </div>
    );
};

/**
 * Old and unusual raster formats decoded in the browser (QOI, PCX, SGI, Sun
 * raster, PICT, IFF, the PC-98 formats, farbfeld, PFM, Cineon, DPX, Aseprite,
 * Pyxel Edit, Piskel): one decoder per format under `retro/`, chosen by the
 * extension, the picture on the shared image stage. Pixel art is not smoothed;
 * the HDR formats get an exposure slider and a tone map; animations get a
 * frame bar.
 */
const RetroImagePreview: React.FC<RetroImagePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const url = urls.contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; decoded?: Decoded; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const decode = retroDecoderFor(filename ?? '');
                if (!decode) throw new Error('unsupported extension');
                const bytes = await readCapped(await apiFetch(url, { signal }), RETRO_MAX_BYTES);
                const decoded = await decode(bytes);
                if (!signal.aborted) setResult({ url, decoded });
            } catch (error) {
                if (!signal.aborted) setResult({ url, error: error instanceof Error ? error.message : String(error) });
            }
        })();
        return () => controller.abort();
    }, [url, filename]);

    const current = result?.url === url ? result : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (!current.decoded) return <StatusPane tone="error">{t('preview.retroImage.cannotDecode', { reason: current.error })}</StatusPane>;
    return <Picture key={url} decoded={current.decoded} alt={filename || t('preview.retroImage.alt')} />;
};

export default RetroImagePreview;
