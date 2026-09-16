import React, { useEffect, useRef, useState, useCallback } from 'react';
import { apiClient } from '../../../../lib/api';
import { ZoomIn, ZoomOut, Maximize, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';

interface XpmPreviewProps {
    fileUuid: string;
    shareToken?: string;
}

export const XpmPreview: React.FC<XpmPreviewProps> = ({ fileUuid, shareToken }) => {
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
    const [whiteBg, setWhiteBg] = useState(false);
    const [xpmData, setXpmData] = useState<{ width: number, height: number, pixels: string[][] } | null>(null);

    // Reset the loading flag during render when the requested URL changes, so
    // the placeholder shows before the effect below starts fetching it
    // (render-time reset, no extra effect commit).
    const url = contentUrl(fileUuid);
    const [prevUrl, setPrevUrl] = useState(url);
    if (prevUrl !== url) {
        setPrevUrl(url);
        setLoading(true);
    }

    const computeAutoZoom = (cw: number, ch: number, iw: number, ih: number) => {
        if (!iw || !ih) return 1;
        const padding = 48;
        const fit = Math.min((cw - padding) / iw, (ch - padding) / ih);
        if (fit <= 1) return Math.max(0.1, fit);
        // Pixel art friendly: upscale by integer steps, but avoid extreme giant zoom.
        return Math.min(12, Math.max(1, Math.floor(fit)));
    };

    const parseXpm = (text: string) => {
        const unescapeCString = (s: string) =>
            s
                .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
                .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
                .replace(/\\n/g, '\n')
                .replace(/\\r/g, '\r')
                .replace(/\\t/g, '\t')
                .replace(/\\"/g, '"')
                .replace(/\\\\/g, '\\');

        // Extract the array body if possible, but tolerate various declaration styles.
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        const target = (start >= 0 && end > start) ? text.slice(start + 1, end) : text;

        // Extract all C string literals in order.
        const stringRegex = /"((?:\\.|[^"\\])*)"/g;
        const lines: string[] = [];
        let m: RegExpExecArray | null = null;
        while ((m = stringRegex.exec(target)) !== null) {
            lines.push(unescapeCString(m[1]));
        }

        if (lines.length === 0) {
            throw new Error('Invalid XPM format: Missing array data');
        }

        if (lines.length < 1) {
            throw new Error('Invalid XPM format: Empty data');
        }

        // Parse header: width height ncolors cpp
        const header = lines[0].split(/\s+/).filter(s => s.length > 0);
        if (header.length < 4) {
            throw new Error('Invalid XPM format: Invalid header');
        }

        const width = parseInt(header[0], 10);
        const height = parseInt(header[1], 10);
        const ncolors = parseInt(header[2], 10);
        const cpp = parseInt(header[3], 10);

        if (isNaN(width) || isNaN(height) || isNaN(ncolors) || isNaN(cpp)) {
            throw new Error('Invalid XPM format: Header values are not numbers');
        }

        // Parse colors
        const colors: Record<string, string> = {};
        for (let i = 1; i <= ncolors; i++) {
            const line = lines[i];
            if (!line) continue;
            const key = line.substring(0, cpp);
            // Look for "c #RRGGBB" or "c colorname" or "c None"
            const colorMatch = line.substring(cpp).match(/(?:^|\s)c\s+(\S+)/i);
            if (colorMatch) {
                let color = colorMatch[1];
                if (color.toLowerCase() === 'none') {
                    color = 'transparent';
                }
                colors[key] = color;
            }
        }

        // Parse pixels
        const pixels: string[][] = [];
        for (let y = 0; y < height; y++) {
            const line = lines[ncolors + 1 + y];
            if (!line) break;
            const row: string[] = [];
            for (let x = 0; x < width; x++) {
                const key = line.substring(x * cpp, (x + 1) * cpp);
                row.push(colors[key] || 'transparent');
            }
            pixels.push(row);
        }

        return { width, height, pixels, colors };
    };

    const renderXpm = useCallback(() => {
        if (!canvasRef.current || !xpmData) return;
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = xpmData.width;
        canvas.height = xpmData.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const imageData = ctx.createImageData(xpmData.width, xpmData.height);
        const data = imageData.data;

        for (let y = 0; y < xpmData.height; y++) {
            for (let x = 0; x < xpmData.width; x++) {
                const color = xpmData.pixels[y][x];
                const idx = (y * xpmData.width + x) * 4;

                if (color === 'transparent') {
                    data[idx] = 0;
                    data[idx + 1] = 0;
                    data[idx + 2] = 0;
                    data[idx + 3] = 0;
                } else {
                    // Simple color parser for hex
                    if (color.startsWith('#')) {
                        const r = parseInt(color.slice(1, 3), 16);
                        const g = parseInt(color.slice(3, 5), 16);
                        const b = parseInt(color.slice(5, 7), 16);
                        data[idx] = r;
                        data[idx + 1] = g;
                        data[idx + 2] = b;
                        data[idx + 3] = 255;
                    } else {
                        // For named colors, we could use a giant map, but let's try setting it directly via ctx
                        // Actually, for simplicity in ImageData, let's just support hex for now or use ctx.fillRect
                        // Let's use fillRect for named colors to be safe
                    }
                }
            }
        }

        ctx.putImageData(imageData, 0, 0);

        // Fill named colors that might have been skipped (not starting with #)
        for (let y = 0; y < xpmData.height; y++) {
            for (let x = 0; x < xpmData.width; x++) {
                const color = xpmData.pixels[y][x];
                if (color !== 'transparent' && !color.startsWith('#')) {
                    ctx.fillStyle = color;
                    ctx.fillRect(x, y, 1, 1);
                }
            }
        }
    }, [xpmData]);

    useEffect(() => {
        apiClient.get(url, { responseType: 'text' })
            .then(res => {
                try {
                    const parsed = parseXpm(res.data);
                    setXpmData(parsed);
                    setDimensions({ width: parsed.width, height: parsed.height });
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
    }, [url, t]);

    useEffect(() => {
        if (xpmData) {
            renderXpm();
            if (containerRef.current) {
                const cw = containerRef.current.clientWidth;
                const ch = containerRef.current.clientHeight;
                const scale = computeAutoZoom(cw, ch, xpmData.width, xpmData.height);
                // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-fit needs the container's committed clientWidth/clientHeight; the container is unmounted while loading, so the size cannot be read or derived during render
                setZoom(scale > 0 ? scale : 1);
            }
        }
    }, [xpmData, renderXpm]);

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
        setZoom(prev => Math.min(Math.max(prev * delta, 0.1), 50));
    };

    const handleZoomAction = (factor: number) => {
        setZoom(prev => Math.min(Math.max(prev * factor, 0.1), 50));
    };

    if (loading) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (error) return <StatusPane tone="error">{error}</StatusPane>;

    return (
        // The pixmap is judged against a constant ground, so the stage and the
        // plates floating on it come from the `--on-media-*` family and do not
        // move with the theme. `.vw-stage--grab` owns the grab/grabbing cursor,
        // which is why no `cursor` is passed in - an inline one would beat the
        // class's own `:active` rule.
        <div className="vw-shell">
            <div
                ref={containerRef}
                className={`vw-stage vw-stage--grab${whiteBg ? '' : ' vw-stage--checker'}`}
                style={{
                    // CONTENT, not chrome: the white toggle is a judging surface
                    // for the artwork (an icon drawn for a light desktop), so it
                    // stays white in the light theme too rather than following
                    // --bg-elevated. Off, the checker class shows the alpha
                    // instead.
                    background: whiteBg ? '#ffffff' : undefined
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
                    <canvas ref={canvasRef} style={{ display: 'block' }} />
                </div>
            </div>

            <div className="vw-plate vw-plate--bottom" style={{ zIndex: 10 }}>
                <button onClick={() => handleZoomAction(1.2)} className="vw-media-btn" title={t('preview.zoomIn')}><ZoomIn size={18} /></button>
                <button onClick={() => handleZoomAction(1 / 1.2)} className="vw-media-btn" title={t('preview.zoomOut')}><ZoomOut size={18} /></button>
                <button
                    onClick={() => setWhiteBg(v => !v)}
                    className={`vw-media-btn${whiteBg ? ' is-active' : ''}`}
                    style={{ fontWeight: 'var(--weight-semibold)' }}
                    title={whiteBg ? 'Use checker background' : 'Use white background'}
                >
                    BG
                </button>
                <button onClick={() => {
                    if (containerRef.current && xpmData) {
                        const cw = containerRef.current.clientWidth;
                        const ch = containerRef.current.clientHeight;
                        const scale = computeAutoZoom(cw, ch, xpmData.width, xpmData.height);
                        setZoom(scale > 0 ? scale : 1);
                        setOffset({ x: 0, y: 0 });
                    }
                }} className="vw-media-btn" title={t('preview.fitToScreen')}><Maximize size={18} /></button>
                <button onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }} className="vw-media-btn" title={t('preview.reset')}><RotateCcw size={18} /></button>
            </div>

            <div className="vw-plate vw-plate--top-right" style={{ pointerEvents: 'none' }}>
                {dimensions.width} × {dimensions.height} ({Math.round(zoom * 100)}%)
            </div>
        </div>
    );
};

export default XpmPreview;
