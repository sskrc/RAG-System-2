import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../../../lib/api';
import { ZoomIn, ZoomOut, Maximize, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import styles from './NetpbmPreview.module.css';

interface NetpbmPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

export const NetpbmPreview: React.FC<NetpbmPreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [zoom, setZoom] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
    const [headerInfo, setHeaderInfo] = useState<string>('');
    // The decoded bitmap, held until the visible canvas exists to take it.
    const [decoded, setDecoded] = useState<HTMLCanvasElement | null>(null);

    const computeAutoZoom = (cw: number, ch: number, iw: number, ih: number) => {
        if (!iw || !ih) return 1;
        const padding = 48;
        const fit = Math.min((cw - padding) / iw, (ch - padding) / ih);
        if (fit <= 1) return Math.max(0.1, fit);
        return Math.min(12, Math.max(1, Math.floor(fit)));
    };

    const parseNetpbm = (buffer: ArrayBuffer) => {
        const view = new Uint8Array(buffer);
        let pos = 0;

        const skipWhitespace = () => {
            while (pos < view.length) {
                const char = view[pos];
                if (char === 35) { // # (comment)
                    while (pos < view.length && view[pos] !== 10 && view[pos] !== 13) pos++;
                } else if (char <= 32) { // whitespace
                    pos++;
                } else {
                    break;
                }
            }
        };

        const readToken = () => {
            skipWhitespace();
            const start = pos;
            while (pos < view.length && view[pos] > 32) pos++;
            return new TextDecoder().decode(view.slice(start, pos));
        };

        const readInt = () => {
            const token = readToken();
            return parseInt(token, 10);
        };

        const magic = readToken();
        if (!magic.startsWith('P') || magic.length !== 2) {
            throw new Error('Invalid Netpbm magic: ' + magic);
        }

        const width = readInt();
        const height = readInt();

        // P1 & P4 don't have max value
        let maxValue = 1;
        if (magic !== 'P1' && magic !== 'P4') {
            maxValue = readInt();
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Failed to get canvas context');

        const imageData = ctx.createImageData(width, height);
        const data = imageData.data;

        // Skip exactly one whitespace character after header for binary formats
        if (['P4', 'P5', 'P6'].includes(magic)) {
            if (pos < view.length && (view[pos] === 10 || view[pos] === 13 || view[pos] === 32 || view[pos] === 9)) {
                pos++;
            }
        }

        if (magic === 'P1') { // ASCII B&W
            for (let i = 0; i < width * height; i++) {
                const val = readInt();
                const pixelIdx = i * 4;
                const color = val === 1 ? 0 : 255;
                data[pixelIdx] = color;
                data[pixelIdx + 1] = color;
                data[pixelIdx + 2] = color;
                data[pixelIdx + 3] = 255;
            }
        } else if (magic === 'P2') { // ASCII Grayscale
            for (let i = 0; i < width * height; i++) {
                const val = readInt();
                const v = (val / maxValue) * 255;
                const pixelIdx = i * 4;
                data[pixelIdx] = v;
                data[pixelIdx + 1] = v;
                data[pixelIdx + 2] = v;
                data[pixelIdx + 3] = 255;
            }
        } else if (magic === 'P3') { // ASCII RGB
            for (let i = 0; i < width * height; i++) {
                const r = readInt();
                const g = readInt();
                const b = readInt();
                const pixelIdx = i * 4;
                data[pixelIdx] = (r / maxValue) * 255;
                data[pixelIdx + 1] = (g / maxValue) * 255;
                data[pixelIdx + 2] = (b / maxValue) * 255;
                data[pixelIdx + 3] = 255;
            }
        } else if (magic === 'P4') { // Binary B&W
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const byteIdx = pos + y * Math.ceil(width / 8) + Math.floor(x / 8);
                    const bitIdx = 7 - (x % 8);
                    const isSet = (view[byteIdx] & (1 << bitIdx)) !== 0;
                    const pixelIdx = (y * width + x) * 4;
                    const color = isSet ? 0 : 255;
                    data[pixelIdx] = color;
                    data[pixelIdx + 1] = color;
                    data[pixelIdx + 2] = color;
                    data[pixelIdx + 3] = 255;
                }
            }
        } else if (magic === 'P5') { // Binary Grayscale
            for (let i = 0; i < width * height; i++) {
                const val = pos + i < view.length ? view[pos + i] : 0;
                const v = (val / maxValue) * 255;
                const pixelIdx = i * 4;
                data[pixelIdx] = v;
                data[pixelIdx + 1] = v;
                data[pixelIdx + 2] = v;
                data[pixelIdx + 3] = 255;
            }
        } else if (magic === 'P6') { // Binary RGB
            for (let i = 0; i < width * height; i++) {
                const r = pos + i * 3 < view.length ? view[pos + i * 3] : 0;
                const g = pos + i * 3 + 1 < view.length ? view[pos + i * 3 + 1] : 0;
                const b = pos + i * 3 + 2 < view.length ? view[pos + i * 3 + 2] : 0;
                const pixelIdx = i * 4;
                data[pixelIdx] = (r / maxValue) * 255;
                data[pixelIdx + 1] = (g / maxValue) * 255;
                data[pixelIdx + 2] = (b / maxValue) * 255;
                data[pixelIdx + 3] = 255;
            }
        } else {
            throw new Error('Unsupported Netpbm format: ' + magic);
        }

        ctx.putImageData(imageData, 0, 0);
        return { width, height, canvas, magic };
    };

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        apiClient.get(contentUrl(fileUuid), { responseType: 'arraybuffer' })
            .then(res => {
                if (cancelled) return;
                try {
                    const { width, height, canvas, magic } = parseNetpbm(res.data);
                    setDimensions({ width, height });
                    setHeaderInfo(magic);
                    setDecoded(canvas);
                    setLoading(false);
                } catch (err: any) {
                    setError(err.message);
                    setLoading(false);
                }
            })
            .catch(() => {
                if (cancelled) return;
                setError(t('common.errorLoadingFile'));
                setLoading(false);
            });
        return () => { cancelled = true; };
    }, [fileUuid, t, contentUrl]);

    // Painted here rather than where the file is decoded: while `loading` is
    // true this component returns the status pane, so the <canvas> does not
    // exist yet and `canvasRef.current` is null. Drawing at decode time drew
    // into nothing, and every image showed as an empty 300x150 box (PA-219).
    useEffect(() => {
        const target = canvasRef.current;
        if (!decoded || !target) return;
        target.width = decoded.width;
        target.height = decoded.height;
        target.getContext('2d')?.drawImage(decoded, 0, 0);
        if (containerRef.current) {
            const cw = containerRef.current.clientWidth;
            const ch = containerRef.current.clientHeight;
            const scale = computeAutoZoom(cw, ch, decoded.width, decoded.height);
            setZoom(scale > 0 ? scale : 1);
        }
        // `loading` because the canvas mounts when it turns false.
    }, [decoded, loading]);

    const handleMouseDown = (e: React.MouseEvent) => {
        setIsDragging(true);
        setDragStart({ x: e.clientX - offset.x, y: e.clientY - offset.y });
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isDragging) return;
        setOffset({
            x: e.clientX - dragStart.x,
            y: e.clientY - dragStart.y
        });
    };

    const handleMouseUp = () => setIsDragging(false);

    const handleWheel = (e: React.WheelEvent) => {
        const delta = e.deltaY > 0 ? 0.9 : 1.1;
        setZoom(prev => Math.min(Math.max(prev * delta, 0.1), 100));
    };

    if (loading) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (error) return <StatusPane tone="error">{error}</StatusPane>;

    return (
        // The bitmap is judged against a constant ground, so the stage and the
        // plates floating on it come from the `--on-media-*` family and do not
        // move with the theme. `.vw-stage--grab` owns the grab/grabbing cursor,
        // which is why no `cursor` is passed in - an inline one would beat the
        // class's own `:active` rule.
        <div className="vw-shell">
            <div
                ref={containerRef}
                className="vw-stage vw-stage--checker vw-stage--grab"
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={handleWheel}
            >
                <div className={styles.bitmapTransform} style={{
                    transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${zoom})`
                }}>
                    <canvas ref={canvasRef} className={styles.bitmapCanvas} />
                </div>
            </div>

            <div className={`vw-plate vw-plate--bottom ${styles.zoomControls}`}>
                <button type="button" onClick={() => setZoom(z => Math.min(z * 1.2, 100))} aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')} className="vw-media-btn"><ZoomIn size={18} /></button>
                <button type="button" onClick={() => setZoom(z => Math.max(z / 1.2, 0.1))} aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')} className="vw-media-btn"><ZoomOut size={18} /></button>
                <button type="button" onClick={() => {
                    if (containerRef.current) {
                        const cw = containerRef.current.clientWidth;
                        const ch = containerRef.current.clientHeight;
                        const scale = computeAutoZoom(cw, ch, dimensions.width, dimensions.height);
                        setZoom(scale > 0 ? scale : 1);
                        setOffset({ x: 0, y: 0 });
                    }
                }} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')} className="vw-media-btn"><Maximize size={18} /></button>
                <button type="button" onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }} aria-label={t('preview.specialized.resetView')} title={t('preview.specialized.resetView')} className="vw-media-btn"><RotateCcw size={18} /></button>
            </div>

            <div className={`vw-plate vw-plate--top-right ${styles.imageInfo}`}>
                {headerInfo} • {dimensions.width} × {dimensions.height} ({Math.round(zoom * 100)}%)
            </div>
        </div>
    );
};

export default NetpbmPreview;
