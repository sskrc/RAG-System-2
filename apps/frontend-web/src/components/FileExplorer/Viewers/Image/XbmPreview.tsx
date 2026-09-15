import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../../../lib/api';
import { ZoomIn, ZoomOut, RefreshCw, Maximize2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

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

    if (loading) return (
        <div className="status-pane status-pane--filled">
            <RefreshCw className="animate-spin" size={24} />
        </div>
    );

    if (error) return (
        <div className="status-pane status-pane--filled status-pane--error">
            {error}
        </div>
    );

    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', background: '#111', overflow: 'hidden' }}>
            <div
                ref={containerRef}
                style={{
                    flex: 1,
                    position: 'relative',
                    overflow: 'hidden',
                    cursor: isDragging ? 'grabbing' : 'grab',
                    background: whiteBg
                        ? '#ffffff'
                        : 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 50% / 20px 20px'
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
                    <canvas ref={canvasRef} style={{ boxShadow: '0 0 40px rgba(0,0,0,0.5)' }} />
                </div>

                <div style={{
                    position: 'absolute',
                    bottom: '24px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    display: 'flex',
                    gap: 'var(--space-4)',
                    padding: 'var(--space-4)',
                    borderRadius: 'var(--radius-3)',
                    background: 'rgba(0,0,0,0.6)',
                    backdropFilter: 'blur(8px)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    zIndex: 10
                }}>
                    <button onClick={() => handleZoomAction(1.2)} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 'var(--space-4)' }}><ZoomIn size={18} /></button>
                    <button onClick={() => handleZoomAction(1 / 1.2)} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 'var(--space-4)' }}><ZoomOut size={18} /></button>
                    <button
                        onClick={() => setWhiteBg(v => !v)}
                        style={{
                            background: whiteBg ? 'rgba(255,255,255,0.2)' : 'none',
                            border: 'none',
                            color: '#fff',
                            cursor: 'pointer',
                            padding: 'var(--space-4)',
                            borderRadius: 'var(--radius-1)',
                            fontSize: 'var(--text-2)',
                            fontWeight: 'var(--weight-semibold)'
                        }}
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
                    }} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 'var(--space-4)' }}><Maximize2 size={18} /></button>
                    <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: 'var(--text-2)', display: 'flex', alignItems: 'center', padding: '0 var(--space-4)', borderLeft: '1px solid rgba(255,255,255,0.1)' }}>
                        {dimensions.width} x {dimensions.height}
                    </span>
                </div>
            </div>
        </div>
    );
};

export default XbmPreview;
