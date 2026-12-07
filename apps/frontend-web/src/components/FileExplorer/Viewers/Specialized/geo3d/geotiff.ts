import { fromCustomClient, type GeoTIFFImage } from 'geotiff';
import { crsOf, epsgFromName } from '../geo/crs';
import { emptyExtra, type GeoExtra } from '../geo/types';
import { rampColor } from '../earthSci/palette';
import { lonLatBounds, type TileLayer } from './tileLayer';
import type { ByteSource } from '../microscopy/types';
import { ByteSourceClient } from './tiffClient';

// GeoTIFF: the georeferencing is read from the GeoKeys, a decimated overview
// is decoded (never the full resolution of a large file), and it is warped
// once onto a Web Mercator canvas that the map draws tiles from. Systems that
// geo/crs.ts cannot invert (Lambert, Albers ...) give the facts and a note,
// not a picture in the wrong place.

const MAX_READ_PIXELS = 120_000_000;
const TARGET_SIDE = 1536;
const MAX_WORLD_SIDE = 4096;

interface WorldRaster { canvas: HTMLCanvasElement; fx0: number; fy0: number; scale: number }

const worldFraction = (lon: number, lat: number): [number, number] => {
    const s = Math.sin((Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180);
    return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};

async function rgbaOf(image: GeoTIFFImage, width: number, height: number): Promise<Uint8ClampedArray> {
    const out = new Uint8ClampedArray(width * height * 4);
    const bits = image.getBitsPerSample(0);
    const spp = image.getSamplesPerPixel();
    if (bits === 8 && spp !== 2) {
        const rgb = (await image.readRGB({ width, height, interleave: true, resampleMethod: 'nearest' })) as Uint8Array;
        const ch = rgb.length / (width * height);
        for (let i = 0; i < width * height; i++) {
            out[i * 4] = rgb[i * ch]; out[i * 4 + 1] = rgb[i * ch + (ch > 1 ? 1 : 0)]; out[i * 4 + 2] = rgb[i * ch + (ch > 2 ? 2 : 0)]; out[i * 4 + 3] = 255;
        }
        return out;
    }
    const bands = await image.readRasters({ samples: spp >= 3 ? [0, 1, 2] : [0], width, height, resampleMethod: 'nearest' }) as ArrayLike<number>[];
    const nodata = image.getGDALNoData();
    const stretch = (band: ArrayLike<number>) => {
        const sample: number[] = [];
        const step = Math.max(1, Math.floor(band.length / 20000));
        for (let i = 0; i < band.length; i += step) if (Number.isFinite(band[i]) && band[i] !== nodata) sample.push(band[i]);
        sample.sort((a, b) => a - b);
        const lo = sample[Math.floor(sample.length * 0.02)] ?? 0;
        const hi = sample[Math.floor(sample.length * 0.98)] ?? 1;
        return { lo, span: hi - lo || 1 };
    };
    const ranges = bands.map(stretch);
    for (let i = 0; i < width * height; i++) {
        const v0 = bands[0][i];
        if (!Number.isFinite(v0) || v0 === nodata) continue;
        if (bands.length === 3) {
            for (let k = 0; k < 3; k++) out[i * 4 + k] = ((bands[k][i] - ranges[k].lo) / ranges[k].span) * 255;
        } else {
            const c = rampColor(Math.max(0, Math.min(1, (v0 - ranges[0].lo) / ranges[0].span)));
            out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2];
        }
        out[i * 4 + 3] = 255;
    }
    return out;
}

export async function openGeoTiff(src: ByteSource): Promise<{ layer: TileLayer | null; extra: GeoExtra }> {
    const tiff = await fromCustomClient(new ByteSourceClient(src), // blockSize / cacheSize reach the BlockedSource at run time; the typings of the custom-client path leave them out.
        { blockSize: 64 * 1024, cacheSize: 128, allowFullFile: false } as Parameters<typeof fromCustomClient>[1]);
    const count = await tiff.getImageCount();
    const base = await tiff.getImage(0);
    const extra = emptyExtra('GeoTIFF', '');
    const keys = (base.getGeoKeys() ?? {}) as Record<string, unknown>;
    const projected = Number(keys.ProjectedCSTypeGeoKey);
    const geographic = Number(keys.GeographicTypeGeoKey);
    const epsg = Number.isFinite(projected) && projected > 0 && projected !== 32767 ? projected
        : Number.isFinite(geographic) && geographic > 0 && geographic !== 32767 ? geographic
            : epsgFromName(String(keys.GTCitationGeoKey ?? ''));
    extra.facts.push({ labelKey: 'size', value: `${base.getWidth()} x ${base.getHeight()}` });
    extra.facts.push({ labelKey: 'bands', value: `${base.getSamplesPerPixel()} x ${base.getBitsPerSample(0)} bit` });
    extra.facts.push({ labelKey: 'srid', value: epsg ? `EPSG:${epsg}` : '-' });
    if (keys.GTCitationGeoKey) extra.facts.push({ labelKey: 'citation', value: String(keys.GTCitationGeoKey) });
    if (count > 1) extra.facts.push({ labelKey: 'overviews', value: String(count - 1) });
    const nodata = base.getGDALNoData();
    if (nodata != null) extra.facts.push({ labelKey: 'noData', value: String(nodata) });
    let bbox: number[] | null = null;
    try { bbox = base.getBoundingBox(); } catch { /* no affine transformation */ }
    if (bbox) {
        extra.facts.push({ labelKey: 'extent', value: bbox.map((v) => Number(v.toPrecision(8))).join(', ') });
        extra.facts.push({ labelKey: 'resolution', value: `${((bbox[2] - bbox[0]) / base.getWidth()).toPrecision(5)} x ${((bbox[3] - bbox[1]) / base.getHeight()).toPrecision(5)}` });
    }
    extra.rawText = JSON.stringify(keys, null, 2);
    const crs = epsg ? crsOf(epsg) : null;
    if (!bbox || !crs) {
        extra.notes.push(bbox ? 'geotiffCrs' : 'geotiffNoTransform');
        return { layer: null, extra };
    }

    // The image to decode: the smallest overview with a long side of at least TARGET_SIDE/1.5, else the base.
    let pick = base;
    let pickSide = Math.max(base.getWidth(), base.getHeight());
    for (let i = 1; i < count; i++) {
        const im = await tiff.getImage(i);
        const side = Math.max(im.getWidth(), im.getHeight());
        const sameShape = Math.abs(im.getWidth() / im.getHeight() - base.getWidth() / base.getHeight()) < 0.02;
        if (sameShape && side < pickSide && side >= TARGET_SIDE / 1.5) { pick = im; pickSide = side; }
    }
    let w = pick.getWidth(); let h = pick.getHeight();
    if (Math.max(w, h) > MAX_WORLD_SIDE) {
        const k = MAX_WORLD_SIDE / Math.max(w, h);
        if (w * h > MAX_READ_PIXELS) throw new Error(`TOO_LARGE: ${w} x ${h} with no overview`);
        w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    }
    const rgba = await rgbaOf(pick, w, h);
    const [minX, minY, maxX, maxY] = bbox;
    const at = (i: number, j: number) => crs.toLonLat(minX + ((i + 0.5) / w) * (maxX - minX), maxY - ((j + 0.5) / h) * (maxY - minY));

    // Extent on the sphere from the edge samples, then the canvas that holds it at about the image's own resolution.
    let fx0 = Infinity; let fx1 = -Infinity; let fy0 = Infinity; let fy1 = -Infinity;
    let lon0 = Infinity; let lon1 = -Infinity; let lat0 = Infinity; let lat1 = -Infinity;
    for (let a = 0; a <= 16; a++) for (let b = 0; b <= 16; b++) {
        const p = at(Math.min(w - 1, (a / 16) * w), Math.min(h - 1, (b / 16) * h));
        if (!p || !Number.isFinite(p.lat + p.lon)) continue;
        const [fx, fy] = worldFraction(p.lon, p.lat);
        fx0 = Math.min(fx0, fx); fx1 = Math.max(fx1, fx); fy0 = Math.min(fy0, fy); fy1 = Math.max(fy1, fy);
        lon0 = Math.min(lon0, p.lon); lon1 = Math.max(lon1, p.lon); lat0 = Math.min(lat0, p.lat); lat1 = Math.max(lat1, p.lat);
    }
    if (!(fx1 > fx0 && fy1 > fy0)) { extra.notes.push('geotiffCrs'); return { layer: null, extra }; }
    const scale = Math.min(MAX_WORLD_SIDE / (fx1 - fx0), MAX_WORLD_SIDE / (fy1 - fy0), (w * 1.1) / (fx1 - fx0));
    const cw = Math.max(2, Math.ceil((fx1 - fx0) * scale) + 2);
    const chh = Math.max(2, Math.ceil((fy1 - fy0) * scale) + 2);
    const world = new Uint32Array(cw * chh);
    const px = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length / 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const v = px[j * w + i];
        if ((v >>> 24) === 0) continue;
        const p = at(i, j);
        if (!p) continue;
        const [fx, fy] = worldFraction(p.lon, p.lat);
        const dx = Math.floor((fx - fx0) * scale); const dy = Math.floor((fy - fy0) * scale);
        for (let oy = 0; oy < 2; oy++) for (let ox = 0; ox < 2; ox++) {
            const x = dx + ox; const y = dy + oy;
            if (x >= 0 && y >= 0 && x < cw && y < chh) world[y * cw + x] = v;
        }
    }
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = chh;
    canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(world.buffer), cw, chh), 0, 0);
    const raster: WorldRaster = { canvas, fx0, fy0, scale };
    extra.facts.push({ labelKey: 'shown', value: `${w} x ${h}` });
    return {
        extra,
        layer: {
            extra,
            bounds: lonLatBounds(lon0, lat0, lon1, lat1),
            minZoom: 0,
            maxZoom: 24,
            tile: async (z, x, y) => {
                const n = 2 ** z;
                // The tile's world rectangle in canvas pixels; the part inside the canvas lands in the same part of the tile.
                const sx = (x / n - raster.fx0) * raster.scale; const sy = (y / n - raster.fy0) * raster.scale;
                const sw = raster.scale / n; const sh = raster.scale / n;
                const ix0 = Math.max(0, sx); const iy0 = Math.max(0, sy);
                const ix1 = Math.min(raster.canvas.width, sx + sw); const iy1 = Math.min(raster.canvas.height, sy + sh);
                if (ix1 <= ix0 || iy1 <= iy0) return null;
                const out = document.createElement('canvas');
                out.width = 256; out.height = 256;
                const ctx = out.getContext('2d');
                if (!ctx) return null;
                ctx.imageSmoothingEnabled = sw < 256;
                ctx.drawImage(raster.canvas, ix0, iy0, ix1 - ix0, iy1 - iy0, ((ix0 - sx) / sw) * 256, ((iy0 - sy) / sh) * 256, ((ix1 - ix0) / sw) * 256, ((iy1 - iy0) / sh) * 256);
                return out;
            },
        },
    };
}

