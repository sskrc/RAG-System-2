// Digital elevation models: SRTM .hgt, ESRI .bil / .flt (with the .hdr beside
// them) and ESRI ASCII Grid (.asc).
import { latin1 } from './types';

export interface DemGrid {
    width: number;
    height: number;
    /** Row 0 is the north edge. NaN is a void. */
    values: Float32Array;
    min: number;
    max: number;
    voids: number;
    /** Where the grid sits, when the file or its name says. Degrees when `geographic`, else the CRS's metres. */
    extent: { west: number; south: number; east: number; north: number } | null;
    geographic: boolean;
    /** Metres per cell, east-west and north-south (an estimate for degrees). */
    cellX: number;
    cellY: number;
    format: string;
    /** key/value lines for the facts table */
    facts: [string, string][];
}

const MAX_CELLS = 40_000_000;

export const finish = (partial: Omit<DemGrid, 'min' | 'max' | 'voids'>): DemGrid => {
    let min = Infinity;
    let max = -Infinity;
    let voids = 0;
    const v = partial.values;
    for (let i = 0; i < v.length; i += 1) {
        const x = v[i];
        if (Number.isNaN(x)) { voids += 1; continue; }
        if (x < min) min = x;
        if (x > max) max = x;
    }
    return { ...partial, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0, voids };
};

export const degreeCells = (extent: { west: number; south: number; east: number; north: number }, w: number, h: number) => {
    const midLat = (extent.north + extent.south) / 2;
    return {
        cellX: ((extent.east - extent.west) / w) * 111_320 * Math.cos((midLat * Math.PI) / 180),
        cellY: ((extent.north - extent.south) / h) * 110_540,
    };
};

// --- SRTM .hgt -------------------------------------------------------------

const HGT_SIZES = new Map<number, number>([[2884802, 1201], [25934402, 3601], [1442401, 849]]);

const hgtOrigin = (filename: string): { lat: number; lon: number } | null => {
    const m = /([NS])(\d{2})([EW])(\d{3})/i.exec(filename);
    if (!m) return null;
    return { lat: (m[1].toUpperCase() === 'S' ? -1 : 1) * Number(m[2]), lon: (m[3].toUpperCase() === 'W' ? -1 : 1) * Number(m[4]) };
};

export const readHgt = (bytes: Uint8Array, filename: string): DemGrid => {
    const n = HGT_SIZES.get(bytes.byteLength) ?? Math.round(Math.sqrt(bytes.byteLength / 2));
    if (n < 2 || n * n * 2 !== bytes.byteLength) throw new Error('HGT: the size is not a square of 16-bit samples');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const values = new Float32Array(n * n);
    for (let i = 0; i < n * n; i += 1) {
        const v = dv.getInt16(i * 2, false);
        values[i] = v === -32768 ? NaN : v;
    }
    const o = hgtOrigin(filename);
    const extent = o ? { west: o.lon, south: o.lat, east: o.lon + 1, north: o.lat + 1 } : null;
    const cells = extent ? degreeCells(extent, n - 1, n - 1) : { cellX: n === 1201 ? 90 : 30, cellY: n === 1201 ? 90 : 30 };
    return finish({
        width: n, height: n, values, extent, geographic: true, ...cells, format: 'SRTM HGT',
        facts: [['resolution', n === 3601 ? '1 arc-second' : n === 1201 ? '3 arc-second' : `${n} x ${n}`]],
    });
};

// --- .hdr ------------------------------------------------------------------

const parseHdr = (text: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
        const m = /^\s*([A-Za-z_][\w ]*?)\s*[=\s]\s*(.+?)\s*$/.exec(line);
        if (m) out.set(m[1].toLowerCase().replace(/\s+/g, '_'), m[2]);
    }
    return out;
};

/** The EPSG code or UTM zone a .prj names, when it names one. */
export const epsgFromPrj = (prj: string | null): number | null => {
    if (!prj) return null;
    const auth = [...prj.matchAll(/AUTHORITY\["EPSG","(\d+)"\]/gi)].pop();
    if (auth) return Number(auth[1]);
    const utm = /UTM[_ ]zone[_ ](\d{1,2})([NS])/i.exec(prj);
    if (utm) return (utm[2].toUpperCase() === 'N' ? 32600 : 32700) + Number(utm[1]);
    if (/PROJCS/i.test(prj)) return null;
    return /GEOGCS/i.test(prj) ? 4326 : null;
};

// --- .bil / .flt -----------------------------------------------------------

export const readBilFlt = (bytes: Uint8Array, hdrText: string | null, isFlt: boolean): DemGrid => {
    if (!hdrText) throw new Error('hdr-missing');
    const h = parseHdr(hdrText);
    const get = (...keys: string[]) => { for (const k of keys) { const v = h.get(k); if (v != null) return v; } return undefined; };
    const cols = Number(get('ncols', 'samples'));
    const rows = Number(get('nrows', 'lines'));
    const bands = Number(get('nbands', 'bands') ?? 1) || 1;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols * rows > MAX_CELLS) throw new Error('hdr-invalid');
    const order = (get('byteorder', 'byte_order') ?? '').toLowerCase();
    const little = isFlt ? !/msb|^m$|^1$/.test(order) : !(/msb|^m$/.test(order) || order === '1');
    let bits = Number(get('nbits') ?? (isFlt ? 32 : 16));
    let kind = (get('pixeltype') ?? '').toUpperCase();
    const envi = Number(get('data_type'));
    if (envi) {
        const t: Record<number, [number, string]> = { 1: [8, 'UNSIGNEDINT'], 2: [16, 'SIGNEDINT'], 3: [32, 'SIGNEDINT'], 4: [32, 'FLOAT'], 5: [64, 'FLOAT'], 12: [16, 'UNSIGNEDINT'], 13: [32, 'UNSIGNEDINT'] };
        const e = t[envi];
        if (e) { bits = e[0]; kind = e[1]; }
    }
    if (isFlt) { bits = 32; kind = 'FLOAT'; }
    if (!kind) kind = 'SIGNEDINT';
    const skip = Number(get('skipbytes') ?? 0) || 0;
    const bytesPer = bits / 8;
    if (![1, 2, 4, 8].includes(bytesPer)) throw new Error('hdr-invalid');
    const need = skip + cols * rows * bytesPer * (isFlt ? 1 : bands);
    if (bytes.byteLength < need) throw new Error('hdr-short');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nodata = Number(get('nodata_value', 'nodata', 'data_ignore_value'));
    const values = new Float32Array(cols * rows);
    const stride = isFlt ? 1 : bands; // BIL interleaves bands by row; only the first band is shown
    for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
            const off = skip + (r * stride * cols + c) * bytesPer;
            let v: number;
            if (kind === 'FLOAT') v = bytesPer === 4 ? dv.getFloat32(off, little) : dv.getFloat64(off, little);
            else if (kind.startsWith('UNSIGNED')) v = bytesPer === 1 ? dv.getUint8(off) : bytesPer === 2 ? dv.getUint16(off, little) : dv.getUint32(off, little);
            else v = bytesPer === 1 ? dv.getInt8(off) : bytesPer === 2 ? dv.getInt16(off, little) : dv.getInt32(off, little);
            values[r * cols + c] = Number.isFinite(v) && !(Number.isFinite(nodata) && v === nodata) && Math.abs(v) < 1e30 ? v : NaN;
        }
    }
    const cs = Number(get('cellsize', 'xdim'));
    const csY = Number(get('cellsize', 'ydim')) || cs;
    let extent: DemGrid['extent'] = null;
    const xll = Number(get('xllcorner', 'xllcenter'));
    const yll = Number(get('yllcorner', 'yllcenter'));
    const ulx = Number(get('ulxmap'));
    const uly = Number(get('ulymap'));
    if (Number.isFinite(cs) && cs > 0) {
        if (Number.isFinite(xll) && Number.isFinite(yll)) {
            const half = h.has('xllcenter') ? cs / 2 : 0;
            extent = { west: xll - half, south: yll - half, east: xll - half + cs * cols, north: yll - half + csY * rows };
        } else if (Number.isFinite(ulx) && Number.isFinite(uly)) {
            extent = { west: ulx - cs / 2, north: uly + csY / 2, east: ulx - cs / 2 + cs * cols, south: uly + csY / 2 - csY * rows };
        }
    }
    const geographic = extent != null && Math.abs(extent.west) <= 180 && Math.abs(extent.east) <= 180 && Math.abs(extent.north) <= 90 && Math.abs(extent.south) <= 90 && cs < 1;
    const cells = extent && geographic ? degreeCells(extent, cols, rows) : { cellX: cs > 0 ? cs : 1, cellY: csY > 0 ? csY : 1 };
    return finish({
        width: cols, height: rows, values, extent, geographic, ...cells, format: isFlt ? 'ESRI FLT' : 'ESRI BIL',
        facts: [['dataType', `${bits}-bit ${kind.toLowerCase()}`], ['byteOrder', little ? 'little-endian' : 'big-endian'], ...(bands > 1 && !isFlt ? [['bands', String(bands)] as [string, string]] : [])],
    });
};

// --- ESRI ASCII grid -------------------------------------------------------

export const looksLikeAsciiGrid = (head: Uint8Array): boolean => /^\s*ncols\s/i.test(latin1(head.subarray(0, 256)));

export const readAsciiGrid = (bytes: Uint8Array): DemGrid => {
    const text = latin1(bytes);
    const h = new Map<string, number>();
    let pos = 0;
    // Header: up to 6-7 "key value" lines; the data starts at the first line that is not one.
    for (let k = 0; k < 10; k += 1) {
        const nl = text.indexOf('\n', pos);
        const line = text.slice(pos, nl < 0 ? text.length : nl);
        const m = /^\s*([A-Za-z_]+)\s+(\S+)\s*$/.exec(line);
        if (!m) break;
        h.set(m[1].toLowerCase(), Number(m[2]));
        pos = nl < 0 ? text.length : nl + 1;
    }
    const cols = h.get('ncols');
    const rows = h.get('nrows');
    if (!cols || !rows || !Number.isInteger(cols) || !Number.isInteger(rows) || cols * rows > MAX_CELLS) throw new Error('ASC: bad header');
    const nodata = h.get('nodata_value') ?? -9999;
    const values = new Float32Array(cols * rows).fill(NaN);
    let idx = 0;
    const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
    re.lastIndex = pos;
    for (let m = re.exec(text); m && idx < values.length; m = re.exec(text)) {
        const v = Number(m[0]);
        values[idx++] = v === nodata ? NaN : v;
    }
    const cs = h.get('cellsize') ?? h.get('dx') ?? NaN;
    const csY = h.get('cellsize') ?? h.get('dy') ?? cs;
    let extent: DemGrid['extent'] = null;
    const xll = h.get('xllcorner') ?? (h.has('xllcenter') ? (h.get('xllcenter') as number) - cs / 2 : NaN);
    const yll = h.get('yllcorner') ?? (h.has('yllcenter') ? (h.get('yllcenter') as number) - csY / 2 : NaN);
    if (Number.isFinite(cs) && Number.isFinite(xll) && Number.isFinite(yll)) {
        extent = { west: xll, south: yll, east: xll + cs * cols, north: yll + csY * rows };
    }
    const geographic = extent != null && cs < 1 && Math.abs(extent.west) <= 180 && Math.abs(extent.east) <= 180 && Math.abs(extent.north) <= 90 && Math.abs(extent.south) <= 90;
    const cells = extent && geographic ? degreeCells(extent, cols, rows) : { cellX: cs > 0 ? cs : 1, cellY: csY > 0 ? csY : 1 };
    return finish({
        width: cols, height: rows, values, extent, geographic, ...cells, format: 'ESRI ASCII Grid',
        facts: [['noData', String(nodata)], ...(idx < values.length ? [['missingCells', String(values.length - idx)] as [string, string]] : [])],
    });
};

// --- rendering -------------------------------------------------------------

/** RGB stops of the hypsometric tint, low to high (0 to 1). */
export type ColorStop = readonly [number, number, number, number];

const demRamp = (stops: readonly ColorStop[], t: number): [number, number, number] => {
    const x = Math.max(0, Math.min(1, t));
    for (let i = 1; i < stops.length; i += 1) {
        if (x <= stops[i][0]) {
            const a = stops[i - 1];
            const b = stops[i];
            const f = (x - a[0]) / Math.max(1e-9, b[0] - a[0]);
            return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
        }
    }
    const last = stops[stops.length - 1];
    return [last[1], last[2], last[3]];
};

/** Hillshaded, tinted RGBA of the grid, decimated to at most `maxSide` cells on a side. */
export const renderDem = (g: DemGrid, stops: readonly ColorStop[], maxSide = 2048, azimuthDeg = 315, altitudeDeg = 45, exaggeration = 1): { width: number; height: number; rgba: Uint8ClampedArray } => {
    const step = Math.max(1, Math.ceil(Math.max(g.width, g.height) / maxSide));
    const w = Math.floor(g.width / step);
    const h = Math.floor(g.height / step);
    const rgba = new Uint8ClampedArray(w * h * 4);
    const az = ((360 - azimuthDeg + 90) * Math.PI) / 180; // compass azimuth to the math angle ESRI's formula takes
    const alt = (altitudeDeg * Math.PI) / 180;
    const range = g.max - g.min || 1;
    const at = (x: number, y: number) => {
        const v = g.values[Math.min(g.height - 1, y * step) * g.width + Math.min(g.width - 1, x * step)];
        return v;
    };
    for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
            const z = at(x, y);
            const o = (y * w + x) * 4;
            if (Number.isNaN(z)) { rgba[o + 3] = 0; continue; }
            const get = (xx: number, yy: number) => { const v = at(Math.max(0, Math.min(w - 1, xx)), Math.max(0, Math.min(h - 1, yy))); return Number.isNaN(v) ? z : v; };
            const dzdx = ((get(x + 1, y - 1) + 2 * get(x + 1, y) + get(x + 1, y + 1)) - (get(x - 1, y - 1) + 2 * get(x - 1, y) + get(x - 1, y + 1))) / (8 * g.cellX * step) * exaggeration;
            const dzdy = ((get(x - 1, y + 1) + 2 * get(x, y + 1) + get(x + 1, y + 1)) - (get(x - 1, y - 1) + 2 * get(x, y - 1) + get(x + 1, y - 1))) / (8 * g.cellY * step) * exaggeration;
            const slope = Math.atan(Math.hypot(dzdx, dzdy));
            const aspect = Math.atan2(dzdy, -dzdx);
            const shade = Math.max(0, Math.cos(Math.PI / 2 - alt) * Math.cos(slope) + Math.sin(Math.PI / 2 - alt) * Math.sin(slope) * Math.cos(az - aspect));
            const [r, gg, b] = demRamp(stops, (z - g.min) / range);
            const k = 0.35 + 0.65 * shade;
            rgba[o] = r * k;
            rgba[o + 1] = gg * k;
            rgba[o + 2] = b * k;
            rgba[o + 3] = 255;
        }
    }
    return { width: w, height: h, rgba };
};
