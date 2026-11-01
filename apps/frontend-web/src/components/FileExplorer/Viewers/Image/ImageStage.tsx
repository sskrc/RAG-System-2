import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useStagePanZoom } from '@rag-system/ui-kit/hooks/useStagePanZoom';
import styles from './ImageStage.module.css';

interface ImageStageProps {
    /**
     * The decoded picture (a canvas at its pixel size), a frame the viewer
     * hands in one at a time (an animated cursor's), or an image the server drew.
     */
    source: { canvas: HTMLCanvasElement } | { frame: ImageBitmap } | { src: string };
    width: number;
    height: number;
    alt: string;
    /** Pixel art (XPM, XBM, Netpbm): drawn without smoothing, and fitted by whole steps up to 12×. */
    pixelArt?: boolean;
    /** What the badge says besides the size (a format, a bit depth). */
    info?: string;
}

/**
 * The stage for a picture a viewer decodes itself (architecture-review-stage-hooks-2026-10-18.md):
 * pan and zoom through `useStagePanZoom` (wheel, pinch, drag, double-click),
 * fit and actual-size buttons, a checker or white backdrop, and the size and
 * zoom in a badge. XPM, XBM and Netpbm each wrote this frame by hand (XBM
 * without the wheel), and DDS and TGA had no zoom at all.
 */
const ImageStage: React.FC<ImageStageProps> = ({ source, width, height, alt, pixelArt = false, info }) => {
    const { t } = useTranslation();
    const [whiteBackdrop, setWhiteBackdrop] = useState(false);
    const [zoom, setZoom] = useState(1);
    const { stageRef, contentRef, fit, zoomBy, actualSize } = useStagePanZoom({
        contentSize: width > 0 && height > 0 ? { width, height } : null,
        maxZoom: 50,
        maxFitZoom: pixelArt ? 12 : 1,
        wholeSteps: pixelArt,
        onZoom: setZoom,
    });
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const canvas = 'canvas' in source ? source.canvas : 'frame' in source ? source.frame : null;
    useEffect(() => {
        const target = canvasRef.current;
        if (!target || !canvas) return;
        // Setting the size clears the canvas, so a transparent frame does not keep the last one.
        target.width = canvas.width;
        target.height = canvas.height;
        target.getContext('2d')?.drawImage(canvas, 0, 0);
    }, [canvas]);

    return (
        <div className="vw-shell">
            <div
                ref={stageRef}
                className={`vw-stage vw-stage--grab vw-stage--gesture${whiteBackdrop ? ` ${styles.whiteBackdrop}` : ' vw-stage--checker'}`}
            >
                <div ref={contentRef} className={`${styles.content}${pixelArt ? ` ${styles.pixelated}` : ''}`}>
                    {'src' in source
                        ? <img src={source.src} alt={alt} width={width} height={height} className={styles.picture} draggable={false} />
                        : <canvas ref={canvasRef} className={styles.picture} aria-label={alt} role="img" />}
                </div>
            </div>
            <div className={`vw-plate vw-plate--bottom ${styles.zoomControls}`}>
                <button type="button" onClick={() => zoomBy(1.2)} className="vw-media-btn" aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')}><ZoomIn size={18} /></button>
                <button type="button" onClick={() => zoomBy(1 / 1.2)} className="vw-media-btn" aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')}><ZoomOut size={18} /></button>
                <button
                    type="button"
                    onClick={() => setWhiteBackdrop((v) => !v)}
                    aria-pressed={whiteBackdrop}
                    className={`vw-media-btn${whiteBackdrop ? ' is-active' : ''} ${styles.backgroundToggle}`}
                    aria-label={t('preview.image.whiteBackdrop')}
                    title={t('preview.image.whiteBackdrop')}
                >
                    BG
                </button>
                <button type="button" onClick={() => fit()} className="vw-media-btn" aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><Maximize size={18} /></button>
                <button type="button" onClick={() => actualSize()} className="vw-media-btn" aria-label={t('preview.reset')} title={t('preview.reset')}><RotateCcw size={18} /></button>
            </div>
            <div className={`vw-plate vw-plate--top-right ${styles.infoBadge}`}>
                {width} × {height}{info ? ` · ${info}` : ''} ({Math.round(zoom * 100)}%)
            </div>
        </div>
    );
};

export default ImageStage;
