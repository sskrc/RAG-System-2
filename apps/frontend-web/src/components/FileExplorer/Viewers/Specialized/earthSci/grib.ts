import { unzlibSync } from 'fflate';
import { type EarthDoc, type Grid, type GridLayer, MAX_ROWS, emptyDoc, fmtNum, gridRange } from './types';

// GRIB edition 1 and 2: every message is listed (what, level, time, grid) and
// its field is decoded as a picture. Packing: simple (5.0 / GRIB1), complex with
// and without spatial differencing (5.2, 5.3), PNG (5.41) and JPEG 2000 (5.40,
// through the openjpeg codec the app already carries). Other packings are
// listed and say so.

export const isGrib = (head: Uint8Array): boolean => head.length >= 8 && head[0] === 0x47 && head[1] === 0x52 && head[2] === 0x49 && head[3] === 0x42 && (head[7] === 1 || head[7] === 2);

const MAX_MESSAGES = 20000;
const MAX_POINTS = 40_000_000;

interface GribField {
    edition: 1 | 2;
    offset: number;
    length: number;
    center: number;
    refTime: string;
    discipline: number;
    category: number;
    number: number;
    paramName: string;
    level: string;
    forecast: string;
    gridTemplate: number;
    ni: number;
    nj: number;
    lat1: number; lon1: number; lat2: number; lon2: number;
    scan: number;
    packing: string;
    packingId: number;
    /** Decodes the values (before the bitmap), count = points with a value. */
    decode: () => Promise<Float64Array>;
    bitmap: Uint8Array | null;
    nPoints: number;
}

const be = (b: Uint8Array, o: number, n: number): number => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; };
/** GRIB integers are sign-magnitude. */
const sm = (b: Uint8Array, o: number, n: number): number => {
    const top = b[o] & 0x80;
    let v = b[o] & 0x7f;
    for (let i = 1; i < n; i++) v = v * 256 + b[o + i];
    return top ? -v : v;
};
const f32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0);
const ibm32 = (b: Uint8Array, o: number): number => {
    const s = b[o] & 0x80 ? -1 : 1;
    const e = b[o] & 0x7f;
    const m = be(b, o + 1, 3);
    return m === 0 ? 0 : s * (m / 16777216) * 16 ** (e - 64);
};

const pad2 = (n: number) => String(n).padStart(2, '0');

class Bits {
    private pos = 0;
    constructor(private readonly b: Uint8Array, start: number) { this.pos = start * 8; }
    read(n: number): number {
        let v = 0;
        let left = n;
        while (left > 0) {
            const byte = this.b[this.pos >> 3] ?? 0;
            const avail = 8 - (this.pos & 7);
            const take = Math.min(avail, left);
            v = v * (2 ** take) + ((byte >> (avail - take)) & ((1 << take) - 1));
            this.pos += take;
            left -= take;
        }
        return v;
    }
    align() { this.pos = (this.pos + 7) & ~7; }
    get byte() { return this.pos >> 3; }
}

const GRIB1_PARAMS: Record<number, string> = {
    1: 'Pressure', 2: 'Pressure reduced to MSL', 6: 'Geopotential', 7: 'Geopotential height', 11: 'Temperature', 17: 'Dew point temperature',
    33: 'U component of wind', 34: 'V component of wind', 39: 'Vertical velocity', 41: 'Absolute vorticity', 51: 'Specific humidity',
    52: 'Relative humidity', 54: 'Precipitable water', 61: 'Total precipitation', 71: 'Total cloud cover', 73: 'Low cloud cover',
    129: 'Geopotential (ECMWF)', 130: 'Temperature (ECMWF)', 131: 'U wind (ECMWF)', 132: 'V wind (ECMWF)', 133: 'Specific humidity (ECMWF)',
    151: 'Mean sea level pressure (ECMWF)', 164: 'Total cloud cover (ECMWF)', 165: '10 m U wind (ECMWF)', 166: '10 m V wind (ECMWF)',
    167: '2 m temperature (ECMWF)', 168: '2 m dewpoint (ECMWF)', 228: 'Total precipitation (ECMWF)',
};
const GRIB1_LEVEL: Record<number, string> = { 1: 'surface', 2: 'cloud base', 3: 'cloud top', 4: '0 C isotherm', 6: 'max wind', 7: 'tropopause', 8: 'top of atmosphere', 100: 'isobaric hPa', 101: 'isobaric layer', 102: 'mean sea level', 103: 'height m above MSL', 105: 'height m above ground', 107: 'sigma', 109: 'hybrid', 111: 'depth cm below ground', 200: 'entire atmosphere', 201: 'entire ocean' };

const GRIB2_NAMES: Record<string, string> = {
    '0.0.0': 'Temperature', '0.0.6': 'Dew point temperature', '0.0.4': 'Maximum temperature', '0.0.5': 'Minimum temperature', '0.0.10': 'Latent heat flux', '0.0.11': 'Sensible heat flux',
    '0.1.0': 'Specific humidity', '0.1.1': 'Relative humidity', '0.1.3': 'Precipitable water', '0.1.8': 'Total precipitation', '0.1.11': 'Snow depth', '0.1.7': 'Precipitation rate',
    '0.2.0': 'Wind direction', '0.2.1': 'Wind speed', '0.2.2': 'U component of wind', '0.2.3': 'V component of wind', '0.2.8': 'Vertical velocity (pressure)', '0.2.10': 'Absolute vorticity',
    '0.3.0': 'Pressure', '0.3.1': 'Pressure reduced to MSL', '0.3.5': 'Geopotential height', '0.3.4': 'Geopotential',
    '0.4.7': 'Downward short-wave radiation flux', '0.5.5': 'Upward long-wave radiation flux', '0.6.1': 'Total cloud cover', '0.6.3': 'Low cloud cover', '0.6.4': 'Medium cloud cover', '0.6.5': 'High cloud cover',
    '0.7.6': 'CAPE', '0.7.7': 'CIN', '0.19.0': 'Visibility', '0.14.0': 'Total ozone',
    '10.0.3': 'Significant height of combined wind waves and swell', '10.0.5': 'Wind wave height', '10.0.10': 'Primary wave mean period', '10.0.4': 'Wind wave direction', '10.3.0': 'Water temperature', '10.2.0': 'Ice cover',
    '10.1.2': 'U component of current', '10.1.3': 'V component of current', '209.0.6': 'Echo top height (MRMS)',
};
const DISCIPLINE = ['Meteorological', 'Hydrological', 'Land surface', 'Satellite remote sensing (deprecated)', 'Space weather', '', '', '', '', '', 'Oceanographic'];
const SURFACE: Record<number, string> = { 1: 'surface', 2: 'cloud base', 3: 'cloud top', 4: '0 C isotherm', 6: 'max wind', 7: 'tropopause', 8: 'top of atmosphere', 10: 'entire atmosphere', 20: 'isothermal K', 100: 'isobaric Pa', 101: 'mean sea level', 102: 'height m above MSL', 103: 'height m above ground', 104: 'sigma', 105: 'hybrid', 106: 'depth m below ground', 160: 'depth m below sea level', 200: 'entire atmosphere (one layer)', 255: '' };
const TIME_UNIT = ['min', 'h', 'd', 'month', 'year', 'decade', 'normal', 'century', '', '', '3 h', '6 h', '12 h', 's'];
const PACKING_NAMES: Record<number, string> = { 0: 'simple', 1: 'matrix', 2: 'complex', 3: 'complex + spatial differencing', 4: 'IEEE float', 40: 'JPEG 2000', 41: 'PNG', 42: 'CCSDS (AEC)', 50: 'spectral simple', 51: 'spectral complex', 61: 'simple + log pre-processing', 200: 'run length' };

function pngSamples(png: Uint8Array): Uint8Array {
    if (png[1] !== 0x50) throw new Error('not a PNG');
    let p = 8;
    let width = 0; let height = 0; let depth = 8; let colorType = 0;
    const idat: Uint8Array[] = [];
    while (p + 8 <= png.length) {
        const len = be(png, p, 4);
        const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
        const body = png.subarray(p + 8, p + 8 + len);
        if (type === 'IHDR') { width = be(body, 0, 4); height = be(body, 4, 4); depth = body[8]; colorType = body[9]; }
        else if (type === 'IDAT') idat.push(body);
        else if (type === 'IEND') break;
        p += 12 + len;
    }
    const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 4 ? 2 : 1;
    const bpp = Math.max(1, (channels * depth) >> 3);
    const stride = (width * channels * depth + 7) >> 3;
    if (width * height > MAX_POINTS) throw new Error('PNG too large');
    const total = idat.reduce((n, c) => n + c.length, 0);
    const joined = new Uint8Array(total);
    let o = 0;
    for (const c of idat) { joined.set(c, o); o += c.length; }
    const raw = unzlibSync(joined);
    const out = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)];
        const src = y * (stride + 1) + 1;
        for (let x = 0; x < stride; x++) {
            const cur = raw[src + x];
            const left = x >= bpp ? out[y * stride + x - bpp] : 0;
            const up = y > 0 ? out[(y - 1) * stride + x] : 0;
            const ul = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
            let v: number;
            if (f === 0) v = cur;
            else if (f === 1) v = cur + left;
            else if (f === 2) v = cur + up;
            else if (f === 3) v = cur + ((left + up) >> 1);
            else {
                const pp = left + up - ul;
                const pa = Math.abs(pp - left); const pb = Math.abs(pp - up); const pc = Math.abs(pp - ul);
                v = cur + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
            }
            out[y * stride + x] = v & 255;
        }
    }
    return out;
}

async function jpeg2000Samples(data: Uint8Array): Promise<{ bytes: Uint8Array; bits: number }> {
    interface J2k { getEncodedBuffer(n: number): Uint8Array; decode(): void; getDecodedBuffer(): Uint8Array; getFrameInfo(): { bitsPerSample: number; width: number; height: number; componentCount: number } }
    const mod = (await import('@cornerstonejs/codec-openjpeg')).default as unknown as (() => Promise<{ J2KDecoder: new () => J2k }>) & { J2KDecoder?: new () => J2k };
    const lib = typeof mod === 'function' ? await mod() : (mod as unknown as { J2KDecoder: new () => J2k });
    const dec = new lib.J2KDecoder();
    dec.getEncodedBuffer(data.length).set(data);
    dec.decode();
    const info = dec.getFrameInfo();
    const out = dec.getDecodedBuffer();
    return { bytes: new Uint8Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)), bits: info.bitsPerSample };
}

interface Packing { ref: number; e: number; d: number; bits: number; n: number }

const scaleOf = (p: Packing) => (x: number) => (p.ref + x * 2 ** p.e) / 10 ** p.d;

function decodeSimple(b: Uint8Array, start: number, p: Packing): Float64Array {
    const out = new Float64Array(p.n);
    const f = scaleOf(p);
    if (p.bits === 0) { out.fill(p.ref / 10 ** p.d); return out; }
    if (p.bits > 52) throw new Error('bits per value');
    const r = new Bits(b, start);
    for (let i = 0; i < p.n; i++) out[i] = f(r.read(p.bits));
    return out;
}

function decodeComplex(sec5: Uint8Array, sec7: Uint8Array, p: Packing, spatial: boolean): Float64Array {
    const missingMode = sec5[22];
    const ng = be(sec5, 31, 4);
    const refW = sec5[35];
    const bitsW = sec5[36];
    const refL = be(sec5, 37, 4);
    const incL = sec5[41];
    const lastL = be(sec5, 42, 4);
    const bitsL = sec5[46];
    const order = spatial ? sec5[47] : 0;
    const extra = spatial ? sec5[48] : 0;
    if (ng > p.n + 1 || ng > 10_000_000) throw new Error('group count');
    let pos = 5;
    const init: number[] = [];
    let hmin = 0;
    if (spatial && order > 0) {
        for (let i = 0; i < order; i++) { init.push(sm(sec7, pos, extra)); pos += extra; }
        hmin = sm(sec7, pos, extra); pos += extra;
    }
    const r = new Bits(sec7, pos);
    const refs = new Float64Array(ng);
    for (let i = 0; i < ng; i++) refs[i] = r.read(p.bits);
    r.align();
    const widths = new Uint8Array(ng);
    for (let i = 0; i < ng; i++) widths[i] = (bitsW ? r.read(bitsW) : 0) + refW;
    r.align();
    const lens = new Float64Array(ng);
    for (let i = 0; i < ng; i++) lens[i] = refL + (bitsL ? r.read(bitsL) : 0) * incL;
    if (ng > 0) lens[ng - 1] = lastL;
    r.align();
    const x = new Float64Array(p.n);
    const missing = new Uint8Array(p.n);
    let k = 0;
    for (let g = 0; g < ng; g++) {
        const w = widths[g];
        const allOnes = w === 0 ? -1 : 2 ** w - 1;
        const refAllOnes = 2 ** p.bits - 1;
        for (let j = 0; j < lens[g] && k < p.n; j++, k++) {
            const raw = w === 0 ? 0 : r.read(w);
            if (missingMode > 0 && ((w === 0 && refs[g] === refAllOnes) || (w > 0 && raw === allOnes) || (missingMode === 2 && w > 0 && raw === allOnes - 1))) { missing[k] = 1; continue; }
            x[k] = raw + refs[g];
        }
    }
    if (spatial && order > 0) {
        const o = Math.min(order, p.n);
        for (let i = 0; i < o; i++) x[i] = init[i];
        let last1 = 0; let last2 = 0; let seen = 0;
        for (let i = 0; i < p.n; i++) {
            if (missing[i]) continue;
            let v: number;
            if (seen < order) v = init[seen];
            else if (order === 1) v = x[i] + hmin + last1;
            else v = x[i] + hmin + 2 * last1 - last2;
            last2 = last1; last1 = v; seen++;
            x[i] = v;
        }
    }
    const f = scaleOf(p);
    const out = new Float64Array(p.n);
    for (let i = 0; i < p.n; i++) out[i] = missing[i] ? NaN : f(x[i]);
    return out;
}

const gridText = (t: number) => (t === 0 ? 'lat/lon' : t === 1 ? 'rotated lat/lon' : t === 10 ? 'Mercator' : t === 20 ? 'polar stereographic' : t === 30 ? 'Lambert conformal' : t === 40 ? 'Gaussian lat/lon' : t === 50 ? 'spherical harmonics' : t === 90 ? 'space view' : `template 3.${t}`);

function scanGrib2(b: Uint8Array, start: number, length: number, offset: number): GribField[] {
    const discipline = b[start + 6];
    const fields: GribField[] = [];
    let p = start + 16;
    const end = Math.min(b.length, start + length);
    let refTime = ''; let center = 0;
    let grid = { t: 0, ni: 0, nj: 0, lat1: 0, lon1: 0, lat2: 0, lon2: 0, scan: 0, n: 0 };
    let cat = 0; let num = 0; let level = ''; let forecast = '';
    let sec5: Uint8Array | null = null; let bitmap: Uint8Array | null = null;
    let last: Uint8Array | null = null;
    while (p + 5 <= end) {
        if (b[p] === 0x37 && b[p + 1] === 0x37 && b[p + 2] === 0x37 && b[p + 3] === 0x37) break;
        const len = be(b, p, 4);
        const sec = b[p + 4];
        if (len < 5 || p + len > end) break;
        const s = b.subarray(p, p + len);
        if (sec === 1) {
            center = be(s, 5, 2);
            refTime = `${be(s, 12, 2)}-${pad2(s[14])}-${pad2(s[15])} ${pad2(s[16])}:${pad2(s[17])}Z`;
        } else if (sec === 3) {
            const t = be(s, 12, 2);
            grid = { t, ni: 0, nj: 0, lat1: 0, lon1: 0, lat2: 0, lon2: 0, scan: 0, n: be(s, 6, 4) };
            if ((t === 0 || t === 40 || t === 1) && len >= 72) {
                grid.ni = be(s, 30, 4); grid.nj = be(s, 34, 4);
                grid.lat1 = sm(s, 46, 4) / 1e6; grid.lon1 = sm(s, 50, 4) / 1e6; grid.lat2 = sm(s, 55, 4) / 1e6; grid.lon2 = sm(s, 59, 4) / 1e6;
                grid.scan = s[71];
            } else if (len >= 38 && [10, 20, 30, 90, 12, 31, 32, 110].includes(t)) {
                grid.ni = be(s, 30, 4); grid.nj = be(s, 34, 4);
                if (t === 10 || t === 20 || t === 30) { grid.lat1 = sm(s, 38, 4) / 1e6; grid.lon1 = sm(s, 42, 4) / 1e6; }
                grid.scan = t === 10 ? s[59] : t === 20 ? s[64] : t === 30 ? s[64] : 0;
            }
        } else if (sec === 4) {
            const tpl = be(s, 7, 2);
            cat = s[9]; num = s[10];
            const unit = s[17]; const ft = be(s, 18, 4);
            forecast = `${ft} ${TIME_UNIT[unit] ?? `unit ${unit}`}`;
            if (tpl <= 15 || tpl === 40 || tpl === 48) {
                const st = s[22]; const scale = s[23]; const sv = be(s, 24, 4);
                const v = sv / 10 ** scale;
                level = st === 255 ? '' : `${SURFACE[st] ?? `surface type ${st}`}${st === 100 || st === 102 || st === 103 || st === 104 || st === 105 || st === 106 || st === 20 || st === 160 ? ` ${fmtNum(st === 100 ? v / 100 : v)}` : ''}`;
            }
        } else if (sec === 5) {
            sec5 = s;
        } else if (sec === 6) {
            if (s[5] === 0) bitmap = s.subarray(6);
            else if (s[5] === 255) bitmap = null;
            else bitmap = last; // 254: the one before
            last = bitmap;
        } else if (sec === 7 && sec5) {
            const s5 = sec5; const s7 = s; const bm = bitmap;
            const tpl = be(s5, 9, 2);
            const pk: Packing = { ref: f32(s5, 11), e: sm(s5, 15, 2), d: sm(s5, 17, 2), bits: s5[19], n: be(s5, 5, 4) };
            const decode = async (): Promise<Float64Array> => {
                if (pk.n > MAX_POINTS) throw new Error('too many points');
                if (tpl === 0) return decodeSimple(s7, 5, pk);
                if (tpl === 2) return decodeComplex(s5, s7, pk, false);
                if (tpl === 3) return decodeComplex(s5, s7, pk, true);
                if (pk.bits === 0 && (tpl === 41 || tpl === 40)) {
                    const out = new Float64Array(pk.n);
                    out.fill(pk.ref / 10 ** pk.d);
                    return out;
                }
                if (tpl === 41) {
                    const raw = pngSamples(s7.subarray(5));
                    const nb = Math.max(1, pk.bits >> 3);
                    const out = new Float64Array(pk.n);
                    const f = scaleOf(pk);
                    if (pk.bits === 0) { out.fill(pk.ref / 10 ** pk.d); return out; }
                    for (let i = 0; i < pk.n; i++) out[i] = f(be(raw, i * nb, nb));
                    return out;
                }
                if (tpl === 40) {
                    const f = scaleOf(pk);
                    const out = new Float64Array(pk.n);
                    if (pk.bits === 0) { out.fill(pk.ref / 10 ** pk.d); return out; }
                    const dec = await jpeg2000Samples(s7.subarray(5));
                    const nb = dec.bits > 8 ? 2 : 1;
                    for (let i = 0; i < pk.n; i++) {
                        const v = nb === 2 ? dec.bytes[i * 2] | (dec.bytes[i * 2 + 1] << 8) : dec.bytes[i];
                        out[i] = f(v);
                    }
                    return out;
                }
                if (tpl === 4) {
                    const dv = new DataView(s7.buffer, s7.byteOffset + 5, s7.length - 5);
                    const wide = s5[11] === 2;
                    if (s5[11] !== 1 && !wide) throw new Error('IEEE precision');
                    const out = new Float64Array(Math.min(pk.n, Math.floor(dv.byteLength / (wide ? 8 : 4))));
                    for (let i = 0; i < out.length; i++) out[i] = wide ? dv.getFloat64(i * 8) : dv.getFloat32(i * 4);
                    return out;
                }
                throw new Error(`packing 5.${tpl} not supported`);
            };
            const key = `${discipline}.${cat}.${num}`;
            fields.push({
                edition: 2, offset, length, center, refTime, discipline, category: cat, number: num,
                paramName: GRIB2_NAMES[key] ?? `${DISCIPLINE[discipline] ?? `discipline ${discipline}`} ${cat}.${num}`,
                level, forecast, gridTemplate: grid.t, ni: grid.ni, nj: grid.nj, lat1: grid.lat1, lon1: grid.lon1, lat2: grid.lat2, lon2: grid.lon2,
                scan: grid.scan, packing: PACKING_NAMES[tpl] ?? `5.${tpl}`, packingId: tpl, decode, bitmap: bm, nPoints: grid.n,
            });
        }
        p += len;
    }
    return fields;
}

function scanGrib1(b: Uint8Array, start: number, length: number, offset: number): GribField[] {
    let p = start + 8;
    const end = Math.min(b.length, start + length);
    const pdsLen = be(b, p, 3);
    const pds = b.subarray(p, p + pdsLen);
    p += pdsLen;
    let gds: Uint8Array | null = null; let bms: Uint8Array | null = null;
    if (pds[7] & 0x80) { const l = be(b, p, 3); gds = b.subarray(p, p + l); p += l; }
    if (pds[7] & 0x40) { const l = be(b, p, 3); bms = b.subarray(p, p + l); p += l; }
    if (p + 11 > end + 4) return [];
    const bdsLen = be(b, p, 3);
    const bds = b.subarray(p, p + bdsLen);
    const century = pds.length > 24 ? pds[24] : 21;
    const year = (century - 1) * 100 + pds[12];
    const dscale = sm(pds, 26, 2);
    const esc = sm(bds, 4, 2);
    const pk: Packing = { ref: ibm32(bds, 6), e: esc, d: dscale, bits: bds[10], n: 0 };
    let ni = 0; let nj = 0; let lat1 = 0; let lon1 = 0; let lat2 = 0; let lon2 = 0; let scan = 0; let gt = -1;
    if (gds && gds.length >= 28) {
        gt = gds[5];
        ni = be(gds, 6, 2); nj = be(gds, 8, 2);
        if (gt === 0 || gt === 4 || gt === 10) {
            lat1 = sm(gds, 10, 3) / 1000; lon1 = sm(gds, 13, 3) / 1000; lat2 = sm(gds, 17, 3) / 1000; lon2 = sm(gds, 20, 3) / 1000; scan = gds[27];
        }
    }
    const total = ni * nj;
    const bitmap = bms && be(bms, 4, 2) === 0 ? bms.subarray(6) : null;
    pk.n = bitmap ? total : total;
    const flags = bds[3];
    const decode = async (): Promise<Float64Array> => {
        if (flags & 0x80) throw new Error('spherical harmonics');
        if (flags & 0x40) throw new Error('complex packing (GRIB1)');
        const count = bitmap ? (() => { let c = 0; for (let i = 0; i < total; i++) if (bitmap[i >> 3] & (0x80 >> (i & 7))) c++; return c; })() : total;
        return decodeSimple(bds, 11, { ...pk, n: count });
    };
    const lt = pds[9];
    const lv = lt === 100 || lt === 103 || lt === 105 || lt === 107 || lt === 109 || lt === 111 ? be(pds, 10, 2) : lt === 101 ? `${pds[10]}-${pds[11]}` : '';
    const unit = pds[17];
    const parameterId = pds[8];
    return [{
        edition: 1, offset, length, center: pds[4], refTime: `${year}-${pad2(pds[13])}-${pad2(pds[14])} ${pad2(pds[15])}:${pad2(pds[16])}Z`,
        discipline: 0, category: 0, number: parameterId, paramName: GRIB1_PARAMS[parameterId] ?? `parameter ${parameterId} (table ${pds[3]})`,
        level: `${GRIB1_LEVEL[lt] ?? `level type ${lt}`}${lv === '' ? '' : ` ${lv}`}`,
        forecast: `${pds[18]} ${TIME_UNIT[unit] ?? `unit ${unit}`}`, gridTemplate: gt, ni, nj, lat1, lon1, lat2, lon2, scan,
        packing: flags & 0x40 ? 'complex' : flags & 0x80 ? 'spherical harmonics' : 'simple', packingId: flags & 0xc0 ? 2 : 0, decode, bitmap, nPoints: total,
    }];
}

function toGrid(f: GribField, vals: Float64Array): Grid {
    const w = f.ni; const h = f.nj;
    if (!w || !h || w === 0xffffffff || h === 0xffffffff) throw new Error('the grid has no regular rows and columns');
    const total = w * h;
    const full = new Float32Array(total);
    if (f.bitmap) {
        let k = 0;
        for (let i = 0; i < total; i++) full[i] = f.bitmap[i >> 3] & (0x80 >> (i & 7)) ? (vals[k++] ?? NaN) : NaN;
    } else {
        for (let i = 0; i < total; i++) full[i] = vals[i] ?? NaN;
    }
    // scan mode: bit 1 = points run west to east when clear; bit 2 set = south to north; bit 3 = j fastest
    const out = new Float32Array(total);
    const iNeg = (f.scan & 0x80) !== 0; const jPos = (f.scan & 0x40) !== 0; const jFast = (f.scan & 0x20) !== 0;
    for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
            const src = jFast ? i * h + j : j * w + i;
            const col = iNeg ? w - 1 - i : i;
            const row = jPos ? h - 1 - j : j;
            out[row * w + col] = full[src];
        }
    }
    const r = gridRange(out);
    return { width: w, height: h, values: out, min: r.min, max: r.max };
}

export function readGrib(bytes: Uint8Array, truncated: boolean): EarthDoc {
    const doc = emptyDoc('GRIB');
    const fields: GribField[] = [];
    let p = 0;
    let messages = 0;
    while (p + 16 <= bytes.length && messages < MAX_MESSAGES) {
        if (!(bytes[p] === 0x47 && bytes[p + 1] === 0x52 && bytes[p + 2] === 0x49 && bytes[p + 3] === 0x42)) {
            // junk between messages (a record header, padding): look for the next mark
            let q = p + 1;
            while (q + 4 <= bytes.length && !(bytes[q] === 0x47 && bytes[q + 1] === 0x52 && bytes[q + 2] === 0x49 && bytes[q + 3] === 0x42)) q++;
            p = q;
            continue;
        }
        const ed = bytes[7];
        const length = ed === 2 ? be(bytes, 8, 8) : be(bytes, 4, 3);
        if (length < 8) break;
        const stop = Math.min(bytes.length, p + length);
        try {
            if (ed === 2) fields.push(...scanGrib2(bytes, p, stop - p, p));
            else if (ed === 1) fields.push(...scanGrib1(bytes, p, stop - p, p));
        } catch { /* a damaged message is skipped; the rest is listed */ }
        messages++;
        p += length;
    }
    const edition = fields[0]?.edition ?? bytes[7];
    doc.label = `GRIB${edition}`;
    doc.facts.push({ label: 'messages', value: String(messages) });
    doc.facts.push({ label: 'fields', value: String(fields.length) });
    if (fields[0]) {
        doc.facts.push({ label: 'center', value: String(fields[0].center) });
        doc.facts.push({ label: 'referenceTime', value: fields[0].refTime });
    }
    if (truncated) doc.notes.push('partial');
    const rows = fields.map((f, i) => [String(i + 1), f.paramName, f.level, f.forecast, f.refTime, f.ni && f.nj ? `${f.ni} x ${f.nj}` : String(f.nPoints), gridText(f.gridTemplate), f.packing]);
    doc.tables.push({ title: 'messages', headers: ['no', 'parameter', 'level', 'forecast', 'refTime', 'grid', 'gridType', 'packing'], rows: rows.slice(0, MAX_ROWS), total: rows.length });
    fields.slice(0, 2000).forEach((f, i) => {
        const layer: GridLayer = {
            id: String(i), label: `${i + 1}. ${f.paramName}`, unit: '', detail: [f.level, f.forecast, gridText(f.gridTemplate)].filter(Boolean).join(', '),
            dimLabels: [], dimSizes: [],
            load: async () => toGrid(f, await f.decode()),
        };
        doc.layers.push(layer);
    });
    if (fields.length === 0) doc.notes.push('noMessages');
    doc.raw = doc.facts.map(f => `${f.label}: ${f.value}`).join('\n');
    return doc;
}
