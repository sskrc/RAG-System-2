import React, { useEffect, useRef, useState } from 'react';
import type { TileLayer } from './tileLayer';
import styles from './TileLayerCanvas.module.css';

// Draws a TileLayer over GeoMap's basemap. GeoMap owns the view: `topLeft` is
// the world pixel (at `tileZoom`, 256-pixel tiles) of the canvas's corner and
// `zoomScale` the stretch from tile zoom to the zoom shown. Past the layer's
// zoom range the tiles of its nearest zoom are stretched (or, below it, drawn
// smaller).

interface Props {
    layer: TileLayer;
    tileZoom: number;
    zoomScale: number;
    topLeft: { x: number; y: number };
    width: number;
    height: number;
}

const MAX_TILES = 256;

const TileLayerCanvas: React.FC<Props> = ({ layer, tileZoom, zoomScale, topLeft, width, height }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // One cache per layer: the parent gives each layer its own `key`.
    const [cache] = useState(() => new Map<string, CanvasImageSource | null>());
    const [version, setVersion] = useState(0);

    const zs = Math.max(layer.minZoom, Math.min(layer.maxZoom, tileZoom));
    const f = 2 ** (zs - tileZoom);
    const side = 2 ** zs;
    const x0 = Math.max(0, Math.floor((topLeft.x * f) / 256)); const x1 = Math.min(side - 1, Math.floor(((topLeft.x + width / zoomScale) * f) / 256));
    const y0 = Math.max(0, Math.floor((topLeft.y * f) / 256)); const y1 = Math.min(side - 1, Math.floor(((topLeft.y + height / zoomScale) * f) / 256));

    useEffect(() => {
        let cancelled = false;
        let asked = 0;
        for (let ty = y0; ty <= y1 && asked < MAX_TILES; ty++) for (let tx = x0; tx <= x1 && asked < MAX_TILES; tx++) {
            const key = `${zs}/${tx}/${ty}`;
            asked += 1;
            if (cache.has(key)) continue;
            cache.set(key, null);
            layer.tile(zs, tx, ty).then((img) => { cache.set(key, img); if (!cancelled) setVersion((v) => v + 1); }, () => undefined);
        }
        return () => { cancelled = true; };
    }, [layer, cache, zs, x0, x1, y0, y1]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const size = (256 / f) * zoomScale;
        for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
            const img = cache.get(`${zs}/${tx}/${ty}`);
            if (img) ctx.drawImage(img, ((tx * 256) / f - topLeft.x) * zoomScale, ((ty * 256) / f - topLeft.y) * zoomScale, size, size);
        }
    }, [cache, version, zs, f, x0, x1, y0, y1, topLeft.x, topLeft.y, zoomScale, width, height]);

    return <canvas ref={canvasRef} width={Math.max(1, Math.round(width))} height={Math.max(1, Math.round(height))} className={styles.canvas} />;
};

export default TileLayerCanvas;
