import { decompressSync } from 'fflate';
import type { GeoExtra } from '../geo/types';
import { decodeMvt, drawMvt } from './mvt';

/** A map layer read from a file: tiles by z/x/y (XYZ scheme, y down), drawn over GeoMap's basemap. */
export interface TileLayer {
    extra: GeoExtra;
    bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number } | null;
    minZoom: number;
    maxZoom: number;
    /** The tile as something a canvas can draw, or null where the archive has none. Covers 256 world pixels. */
    tile(z: number, x: number, y: number): Promise<CanvasImageSource | null>;
}

const VECTOR_PIXELS = 512;

/** gzip / zlib wrapped tile bytes are opened; anything else is returned as it is. */
const inflateIfNeeded = (bytes: Uint8Array): Uint8Array =>
    (bytes[0] === 0x1f && bytes[1] === 0x8b) || (bytes[0] === 0x78 && (bytes[1] === 0x01 || bytes[1] === 0x9c || bytes[1] === 0xda)) ? decompressSync(bytes) : bytes;

/** One tile's bytes (PNG, JPEG, WebP, AVIF or a vector tile) as a drawable image. */
export async function drawableTile(bytes: Uint8Array): Promise<CanvasImageSource | null> {
    const raw = inflateIfNeeded(bytes);
    if (raw.length === 0) return null;
    const isRaster = (raw[0] === 0x89 && raw[1] === 0x50) || (raw[0] === 0xff && raw[1] === 0xd8) || (raw[0] === 0x52 && raw[1] === 0x49) || (raw[4] === 0x66 && raw[5] === 0x74);
    if (isRaster) return createImageBitmap(new Blob([raw.slice()]));
    const canvas = document.createElement('canvas');
    canvas.width = VECTOR_PIXELS;
    canvas.height = VECTOR_PIXELS;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    drawMvt(ctx, decodeMvt(raw), VECTOR_PIXELS);
    return canvas;
}

export const lonLatBounds = (minLon: number, minLat: number, maxLon: number, maxLat: number) =>
    Number.isFinite(minLon + minLat + maxLon + maxLat) && maxLon > minLon && maxLat > minLat ? { minLat, maxLat, minLon, maxLon } : null;
