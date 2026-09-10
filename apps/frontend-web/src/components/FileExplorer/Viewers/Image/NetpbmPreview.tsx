import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../../../lib/api';
import { ZoomIn, ZoomOut, Maximize, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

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
        setLoading(true);
        apiClient.get(contentUrl(fileUuid), { responseType: 'arraybuffer' })
            .then(res => {
                try {
                    const { width, height, canvas, magic } = parseNetpbm(res.data);
                    setDimensions({ width, height });
                    setHeaderInfo(magic);

                    if (canvasRef.current) {
                        const targetCanvas = canvasRef.current;
                        targetCanvas.width = width;
                        targetCanvas.height = height;
                        const ctx = targetCanvas.getContext('2d');
                        if (ctx) {
                            ctx.drawImage(canvas, 0, 0);
                        }
                    }

                    // Initial fit
                    if (containerRef.current) {
                        const cw = containerRef.current.clientWidth;
                        const ch = containerRef.current.clientHeight;
                        const scale = computeAutoZoom(cw, ch, width, height);
                        setZoom(scale > 0 ? scale : 1);
                    }
                    setLoading(false);
                } catch (err: any) {
                    setError(err.message);
                    setLoading(false);
                }
            })
            .catch(() => {
                setError(t('common.errorLoadingFile'));
                setLoading(false);
            });
    }, [fileUuid, t, contentUrl]);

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

    if (loading) return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-muted)' }}>{t('common.loading')}</div>;
    if (error) return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--danger)' }}>{error}</div>;

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#000', position: 'relative' }}>
            <div
                ref={containerRef}
                style={{
                    flex: 1,
                    position: 'relative',
                    overflow: 'hidden',
                    cursor: isDragging ? 'grabbing' : 'grab',
                    background: 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 50% / 20px 20px'
                }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={handleWheel}
            >
                <div style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
                    imageRendering: 'pixelated',
                    transformOrigin: 'center'
                }}>
                    <canvas ref={canvasRef} style={{ display: 'block', boxShadow: '0 0 40px rgba(0,0,0,0.5)' }} />
                </div>
            </div>

            <div style={{
                position: 'absolute',
                bottom: '20px',
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(0,0,0,0.6)',
                backdropFilter: 'blur(10px)',
                borderRadius: '10px',
                padding: '4px',
                display: 'flex',
                gap: '4px',
                border: '1px solid rgba(255,255,255,0.1)',
                zIndex: 10
            }}>
                <button onClick={() => setZoom(z => Math.min(z * 1.2, 100))} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: '8px' }}><ZoomIn size={18} /></button>
                <button onClick={() => setZoom(z => Math.max(z / 1.2, 0.1))} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: '8px' }}><ZoomOut size={18} /></button>
                <button onClick={() => {
                    if (containerRef.current) {
                        const cw = containerRef.current.clientWidth;
                        const ch = containerRef.current.clientHeight;
                        const scale = computeAutoZoom(cw, ch, dimensions.width, dimensions.height);
                        setZoom(scale > 0 ? scale : 1);
                        setOffset({ x: 0, y: 0 });
                    }
                }} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: '8px' }}><Maximize size={18} /></button>
                <button onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: '8px' }}><RotateCcw size={18} /></button>
            </div>

            <div style={{
                position: 'absolute',
                top: '20px',
                right: '20px',
                background: 'rgba(0,0,0,0.6)',
                backdropFilter: 'blur(10px)',
                borderRadius: '8px',
                padding: '8px 12px',
                color: '#fff',
                fontSize: '12px',
                border: '1px solid rgba(255,255,255,0.1)',
                pointerEvents: 'none'
            }}>
                {headerInfo} • {dimensions.width} × {dimensions.height} ({Math.round(zoom * 100)}%)
            </div>
        </div>
    );
};

export default NetpbmPreview;
