import { cmykToRgb, hsbToRgb, labToRgb, type Rgb } from './color';

// Colour palettes: Photoshop swatches (.aco), GIMP palette (.gpl), Adobe colour table (.act),
// Adobe Swatch Exchange (.ase), RIFF PAL and JASC-PAL (.pal).

export type SwatchModel = 'RGB' | 'CMYK' | 'Lab' | 'Gray' | 'HSB';

export interface Swatch {
    name: string;
    rgb: Rgb;
    model: SwatchModel;
    /** The components as the file stores them, in the model's own units. */
    values: number[];
}

export interface SwatchGroup { name: string; swatches: Swatch[] }

export interface PaletteFile {
    format: string;
    name: string;
    groups: SwatchGroup[];
    columns: number;
    /** Entries beyond MAX_SWATCHES were not read. */
    truncated: boolean;
}

const MAX_SWATCHES = 8192;

export const isRiffPal = (b: Uint8Array): boolean =>
    b.length >= 24 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x50 && b[9] === 0x41 && b[10] === 0x4c && b[11] === 0x20;

export const isJascPal = (b: Uint8Array): boolean => new TextDecoder('latin1').decode(b.subarray(0, 8)) === 'JASC-PAL';

const rgbSwatch = (rgb: Rgb, name = ''): Swatch => ({ name, rgb, model: 'RGB', values: rgb });

const make = (format: string, swatches: Swatch[], extra: Partial<PaletteFile> = {}): PaletteFile => ({
    format, name: '', groups: [{ name: '', swatches }], columns: 0, truncated: false, ...extra,
});

const utf16be = (dv: DataView, off: number, chars: number): string => {
    let s = '';
    for (let i = 0; i < chars && off + i * 2 + 2 <= dv.byteLength; i++) {
        const c = dv.getUint16(off + i * 2, false);
        if (c) s += String.fromCharCode(c);
    }
    return s;
};

const parseAco = (bytes: Uint8Array): PaletteFile => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const section = (start: number, withNames: boolean): { swatches: Swatch[]; end: number } | null => {
        if (start + 4 > bytes.length) return null;
        const count = dv.getUint16(start + 2, false);
        let p = start + 4;
        const swatches: Swatch[] = [];
        for (let i = 0; i < count; i++) {
            if (p + 10 > bytes.length) return null;
            const space = dv.getUint16(p, false);
            const w = dv.getUint16(p + 2, false), x = dv.getUint16(p + 4, false), y = dv.getUint16(p + 6, false), z = dv.getUint16(p + 8, false);
            p += 10;
            let name = '';
            if (withNames) {
                if (p + 4 > bytes.length) return null;
                const len = dv.getUint16(p + 2, false);
                name = utf16be(dv, p + 4, len);
                p += 4 + len * 2;
            }
            let swatch: Swatch | null = null;
            if (space === 0) swatch = { name, model: 'RGB', rgb: [w >> 8, x >> 8, y >> 8], values: [w >> 8, x >> 8, y >> 8] };
            else if (space === 1) swatch = { name, model: 'HSB', rgb: hsbToRgb((w / 65535) * 360, x / 65535, y / 65535), values: [(w / 65535) * 360, (x / 65535) * 100, (y / 65535) * 100] };
            else if (space === 2) {
                const c = 1 - w / 65535, m = 1 - x / 65535, ye = 1 - y / 65535, k = 1 - z / 65535;
                swatch = { name, model: 'CMYK', rgb: cmykToRgb(c, m, ye, k), values: [c * 100, m * 100, ye * 100, k * 100] };
            } else if (space === 7) {
                const L = w / 100, a = (x << 16 >> 16) / 100, b = (y << 16 >> 16) / 100;
                swatch = { name, model: 'Lab', rgb: labToRgb(L, a, b), values: [L, a, b] };
            } else if (space === 8) {
                const g = Math.round((w / 10000) * 255);
                swatch = { name, model: 'Gray', rgb: [g, g, g], values: [w / 100] };
            }
            if (swatch && swatches.length < MAX_SWATCHES) swatches.push(swatch);
        }
        return { swatches, end: p };
    };
    const v1 = section(0, false);
    if (!v1) throw new Error('ACO is cut short');
    const v2 = dv.getUint16(0, false) === 1 && v1.end + 4 <= bytes.length && dv.getUint16(v1.end, false) === 2 ? section(v1.end, true) : null;
    const used = v2 ?? v1;
    return make(v2 ? 'ACO v2' : 'ACO v1', used.swatches);
};

const parseGpl = (bytes: Uint8Array): PaletteFile => {
    const lines = new TextDecoder('utf-8').decode(bytes).split(/\r?\n/);
    if (!/^GIMP Palette/.test(lines[0] ?? '')) throw new Error('not a GIMP palette');
    let name = '', columns = 0;
    const swatches: Swatch[] = [];
    let truncated = false;
    for (const raw of lines.slice(1)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const meta = /^(Name|Columns)\s*:\s*(.*)$/i.exec(line);
        if (meta) {
            if (meta[1].toLowerCase() === 'name') name = meta[2]; else columns = Number.parseInt(meta[2], 10) || 0;
            continue;
        }
        const m = /^(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/.exec(line);
        if (!m) continue;
        if (swatches.length >= MAX_SWATCHES) { truncated = true; break; }
        swatches.push(rgbSwatch([+m[1], +m[2], +m[3]], m[4]));
    }
    return make('GIMP Palette', swatches, { name, columns, truncated });
};

const parseAct = (bytes: Uint8Array): PaletteFile => {
    if (bytes.length !== 768 && bytes.length !== 772) throw new Error('ACT is 768 or 772 bytes');
    let count = 256;
    if (bytes.length === 772) {
        const n = (bytes[768] << 8) | bytes[769];
        if (n > 0 && n <= 256) count = n;
    }
    const swatches: Swatch[] = [];
    for (let i = 0; i < count; i++) swatches.push(rgbSwatch([bytes[i * 3], bytes[i * 3 + 1], bytes[i * 3 + 2]], String(i)));
    return make('ACT', swatches, { columns: 16 });
};

const parseAse = (bytes: Uint8Array): PaletteFile => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12 || dv.getUint32(0, false) !== 0x41534546) throw new Error('not an Adobe Swatch Exchange file');
    const blocks = dv.getUint32(8, false);
    const groups: SwatchGroup[] = [];
    let current: SwatchGroup = { name: '', swatches: [] };
    let total = 0;
    let truncated = false;
    let p = 12;
    const flush = () => { if (current.swatches.length || current.name) groups.push(current); };
    for (let i = 0; i < blocks && p + 6 <= bytes.length; i++) {
        const type = dv.getUint16(p, false), len = dv.getUint32(p + 2, false);
        const body = p + 6;
        if (body + len > bytes.length) break;
        if (type === 0xc001) {
            flush();
            current = { name: utf16be(dv, body + 2, dv.getUint16(body, false)), swatches: [] };
        } else if (type === 0xc002) {
            flush();
            current = { name: '', swatches: [] };
        } else if (type === 0x0001 && body + 2 <= bytes.length) {
            const nameLen = dv.getUint16(body, false);
            const name = utf16be(dv, body + 2, nameLen);
            const m = body + 2 + nameLen * 2;
            const model = new TextDecoder('latin1').decode(bytes.subarray(m, m + 4));
            const f = (k: number) => dv.getFloat32(m + 4 + k * 4, false);
            let s: Swatch | null = null;
            if (model === 'RGB ') s = { name, model: 'RGB', rgb: [f(0) * 255, f(1) * 255, f(2) * 255], values: [f(0) * 255, f(1) * 255, f(2) * 255] };
            else if (model === 'CMYK') s = { name, model: 'CMYK', rgb: cmykToRgb(f(0), f(1), f(2), f(3)), values: [f(0) * 100, f(1) * 100, f(2) * 100, f(3) * 100] };
            else if (model === 'LAB ') { const L = f(0) * 100; s = { name, model: 'Lab', rgb: labToRgb(L, f(1), f(2)), values: [L, f(1), f(2)] }; }
            else if (model === 'Gray') { const g = f(0) * 255; s = { name, model: 'Gray', rgb: [g, g, g], values: [f(0) * 100] }; }
            if (s) {
                if (total < MAX_SWATCHES) { current.swatches.push(s); total++; } else truncated = true;
            }
        }
        p = body + len;
    }
    flush();
    return { format: 'ASE', name: '', groups, columns: 0, truncated };
};

const parsePal = (bytes: Uint8Array): PaletteFile => {
    if (isRiffPal(bytes)) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        // RIFF 'PAL ' > 'data': LOGPALETTE { version, count, entries[r g b flags] }
        let p = 12;
        while (p + 8 <= bytes.length) {
            const id = new TextDecoder('latin1').decode(bytes.subarray(p, p + 4)), size = dv.getUint32(p + 4, true);
            if (id === 'data' && p + 16 <= bytes.length) {
                const count = Math.min(dv.getUint16(p + 10, true), MAX_SWATCHES, Math.floor((bytes.length - p - 12) / 4));
                const swatches: Swatch[] = [];
                for (let i = 0; i < count; i++) {
                    const o = p + 12 + i * 4;
                    swatches.push(rgbSwatch([bytes[o], bytes[o + 1], bytes[o + 2]], String(i)));
                }
                return make('RIFF PAL', swatches, { columns: 16 });
            }
            p += 8 + size + (size & 1);
        }
        throw new Error('RIFF PAL has no data chunk');
    }
    if (isJascPal(bytes)) {
        const lines = new TextDecoder('latin1').decode(bytes).split(/\r?\n/);
        const count = Number.parseInt(lines[2] ?? '', 10) || 0;
        const swatches: Swatch[] = [];
        for (let i = 0; i < Math.min(count, MAX_SWATCHES); i++) {
            const m = /^\s*(\d+)\s+(\d+)\s+(\d+)/.exec(lines[3 + i] ?? '');
            if (m) swatches.push(rgbSwatch([+m[1], +m[2], +m[3]], String(i)));
        }
        return make('JASC-PAL', swatches, { columns: 16 });
    }
    throw new Error('not a RIFF PAL or JASC-PAL file');
};

export const parsePalette = (bytes: Uint8Array, filename: string): PaletteFile => {
    const ext = filename.toLowerCase().split('.').pop();
    if (ext === 'aco') return parseAco(bytes);
    if (ext === 'gpl') return parseGpl(bytes);
    if (ext === 'act') return parseAct(bytes);
    if (ext === 'ase') return parseAse(bytes);
    return parsePal(bytes);
};
