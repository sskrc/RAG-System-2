import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../../../lib/api';
import { ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';

interface XbmPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

export const XbmPreview: React.FC<XbmPreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [viewState, setViewState] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
    const [whiteBg, setWhiteBg] = useState(false);

    const computeAutoZoom = (cw: number, ch: number, iw: number, ih: number) => {
        if (!iw || !ih) return 1;
        const padding = 80;
        const fit = Math.min((cw - padding) / iw, (ch - padding) / ih);
        if (fit <= 1) return Math.max(0.1, fit);
        return Math.min(12, Math.max(1, Math.floor(fit)));
    };

    const parseXbm = (text: string) => {
        const parseNum = (raw: string) => {
            const v = raw.trim().toLowerCase();
            if (v.startsWith('0x')) return parseInt(v, 16);
            return parseInt(v, 10);
        };

        const widthMatch =
            text.match(/#define\s+[^\s]*_width\s+([0-9]+|0x[0-9a-fA-F]+)/) ||
            text.match(/#define\s+width\s+([0-9]+|0x[0-9a-fA-F]+)/);
        const heightMatch =
            text.match(/#define\s+[^\s]*_height\s+([0-9]+|0x[0-9a-fA-F]+)/) ||
            text.match(/#define\s+height\s+([0-9]+|0x[0-9a-fA-F]+)/);
        if (!widthMatch || !heightMatch) {
            throw new Error('Invalid XBM format: Missing dimensions');
        }

        const width = parseNum(widthMatch[1]);
        const height = parseNum(heightMatch[1]);

        // Accept common XBM declarations:
        // static unsigned char name_bits[] = {...}
        // static const unsigned char name_bits[] = {...}
        // static char name_bits[] = {...}
        // static unsigned short name_bits[] = {...}
        const bitsMatch = text.match(/static\s+(?:const\s+)?(?:unsigned\s+)?(?:char|short|int)\s+[^\s[]*_bits\s*\[\]\s*=\s*\{([\s\S]*?)\}\s*;/m);
        if (!bitsMatch) {
            throw new Error('Invalid XBM format: Missing bits data');
        }

        const cleanedBits = bitsMatch[1]
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/\/\/.*$/gm, ' ')
            .replace(/\s+/g, ' ');
        const byteStrings = cleanedBits.split(',').map(s => s.trim()).filter(s => s.length > 0);
        const bytes = byteStrings.map(s => parseNum(s));

        return { width, height, bytes };
    };

    useEffect(() => {
        const fetchXbm = async () => {
            setLoading(true);
            try {
                const response = await apiClient.get(contentUrl(fileUuid), {
                    responseType: 'text'
                });

                const { width, height, bytes } = parseXbm(response.data);
                setDimensions({ width, height });

                if (!canvasRef.current) return;
                const canvas = canvasRef.current;
                const ctx = canvas.getContext('2d');
                if (!ctx) return;

                canvas.width = width;
                canvas.height = height;
                ctx.clearRect(0, 0, width, height);

                const imageData = ctx.createImageData(width, height);
                const data = imageData.data;

                const bytesPerRow = Math.ceil(width / 8);

                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const byteIdx = y * bytesPerRow + Math.floor(x / 8);
                        const bitIdx = x % 8;
                        const byte = bytes[byteIdx];
                        const isSet = (byte & (1 << bitIdx)) !== 0;

                        const pixelIdx = (y * width + x) * 4;
                        if (isSet) {
                            // Foreground color (Black)
                            data[pixelIdx] = 0;
                            data[pixelIdx + 1] = 0;
                            data[pixelIdx + 2] = 0;
                            data[pixelIdx + 3] = 255;
                        } else {
                            // Background color (Transparent or White)
                            // Using transparent for now
                            data[pixelIdx] = 0;
                            data[pixelIdx + 1] = 0;
                            data[pixelIdx + 2] = 0;
                            data[pixelIdx + 3] = 0;
                        }
                    }
                }

                ctx.putImageData(imageData, 0, 0);

                // Initial fit to screen
                if (containerRef.current) {
                    const cw = containerRef.current.clientWidth;
                    const ch = containerRef.current.clientHeight;
                    const scale = computeAutoZoom(cw, ch, width, height);
                    setViewState({ zoom: scale, pan: { x: 0, y: 0 } });
                }

            } catch (err: any) {
                console.error('Failed to load XBM:', err);
                setError(err.message || t('preview.contentLoadFailed'));
            } finally {
                setLoading(false);
            }
        };

        fetchXbm();
    }, [fileUuid, t, contentUrl]);

    const handleMouseDown = (e: React.MouseEvent) => {
        if (e.button === 0) {
            setIsDragging(true);
            setDragStart({ x: e.clientX - viewState.pan.x, y: e.clientY - viewState.pan.y });
        }
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (isDragging) {
            setViewState(prev => ({
                ...prev,
                pan: {
                    x: e.clientX - dragStart.x,
                    y: e.clientY - dragStart.y
                }
            }));
        }
    };

    const handleMouseUp = () => setIsDragging(false);

    const handleZoomAction = (factor: number) => {
        setViewState(prev => {
            const nextZoom = Math.max(0.1, Math.min(100, prev.zoom * factor));
            return {
                ...prev,
                zoom: nextZoom
            };
        });
    };

    if (loading) return <StatusPane tone="loading" />;

    if (error) return <StatusPane tone="error">{error}</StatusPane>;

    return (
        // A bitmap is judged against a constant ground, so the stage and the
        // plate floating on it come from the `--on-media-*` family and do not
        // move with the theme. `.vw-stage--grab` owns the grab/grabbing cursor,
        // which is why no `cursor` is passed in - an inline one would beat the
        // class's own `:active` rule.
        <div className="vw-shell">
            <div
                ref={containerRef}
                className={`vw-stage vw-stage--grab${whiteBg ? '' : ' vw-stage--checker'}`}
                style={{
                    // CONTENT, not chrome: an XBM is a 1-bit stencil drawn in
                    // black, and the white toggle is the sheet it is judged
                    // against. It stays white in the light theme too rather
                    // than following --bg-elevated. Off, the checker class
                    // shows the transparent half instead.
                    background: whiteBg ? '#ffffff' : undefined
                }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
            >
                <div style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    transform: `translate(calc(-50% + ${viewState.pan.x}px), calc(-50% + ${viewState.pan.y}px)) scale(${viewState.zoom})`,
                    imageRendering: 'pixelated'
                }}>
                    <canvas ref={canvasRef} style={{ boxShadow: 'var(--shadow-ambient)' }} />
                </div>

                <div className="vw-plate vw-plate--bottom" style={{ zIndex: 10 }}>
                    <button onClick={() => handleZoomAction(1.2)} className="vw-media-btn"><ZoomIn size={18} /></button>
                    <button onClick={() => handleZoomAction(1 / 1.2)} className="vw-media-btn"><ZoomOut size={18} /></button>
                    <button
                        onClick={() => setWhiteBg(v => !v)}
                        className={`vw-media-btn${whiteBg ? ' is-active' : ''}`}
                        style={{ fontWeight: 'var(--weight-semibold)' }}
                        title={whiteBg ? 'Use checker background' : 'Use white background'}
                    >
                        BG
                    </button>
                    <button onClick={() => {
                        if (containerRef.current) {
                            const cw = containerRef.current.clientWidth;
                            const ch = containerRef.current.clientHeight;
                            const scale = computeAutoZoom(cw, ch, dimensions.width, dimensions.height);
                            setViewState({ zoom: scale, pan: { x: 0, y: 0 } });
                        }
                    }} className="vw-media-btn"><Maximize2 size={18} /></button>
                    <span
                        className="vw-plate-dim"
                        style={{ display: 'flex', alignItems: 'center', padding: '0 var(--space-4)', borderLeft: '1px solid var(--on-media-border)' }}
                    >
                        {dimensions.width} x {dimensions.height}
                    </span>
                </div>
            </div>
        </div>
    );
};

export default XbmPreview;
