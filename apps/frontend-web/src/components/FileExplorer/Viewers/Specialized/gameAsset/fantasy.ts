// Fantasy consoles: PICO-8 cartridges (.p8 text, .p8.png picture) and TIC-80
// cartridges (.tic).
// https://pico-8.fandom.com/wiki/P8FileFormat  https://pico-8.fandom.com/wiki/P8PNGFileFormat

import { fail, inflateCapped, hex, view } from './binary';
import { unzlibSync } from 'fflate';

export interface Sheet { width: number; height: number; /** One palette index per pixel. */ pixels: Uint8Array }

export interface Cart {
    system: 'PICO-8' | 'TIC-80';
    version: string;
    code: string;
    sheet: Sheet | null;
    /** TIC-80: the second sheet (sprites; the first is the background tiles). */
    sprites: Sheet | null;
    map: { width: number; height: number; tiles: Uint8Array } | null;
    /** Palette as `#rrggbb`, when the cartridge carries its own. */
    palette: string[] | null;
    /** PICO-8 label picture (.p8 `__label__`). */
    label: Sheet | null;
    info: [string, string][];
    /** The cartridge was packed and the code could not be unpacked. */
    packed: string | null;
}

// ───────────────────────── PICO-8 text ─────────────────────────

const hexDigit = (c: string): number => parseInt(c, 16) || 0;

function gfxFromRows(rows: string[], width: number): Sheet {
    const height = rows.length;
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width && x < rows[y].length; x++) pixels[y * width + x] = hexDigit(rows[y][x]);
    return { width, height, pixels };
}

export function parseP8(text: string): Cart {
    if (!/^pico-8 cartridge/i.test(text)) fail('not a PICO-8 cartridge (no "pico-8 cartridge" line)');
    const lines = text.split(/\r\n|\r|\n/);
    const sections = new Map<string, string[]>();
    let cur: string[] | null = null;
    let version = '';
    for (const line of lines) {
        const m = /^__(\w+)__$/.exec(line);
        if (m) { cur = []; sections.set(m[1], cur); continue; }
        if (!cur) { const v = /^version (\d+)/.exec(line); if (v) version = v[1]; continue; }
        cur.push(line);
    }
    const gfx = (sections.get('gfx') ?? []).filter(Boolean);
    const mapRows = (sections.get('map') ?? []).filter(Boolean);
    const label = (sections.get('label') ?? []).filter(Boolean);
    const mapTiles = new Uint8Array(128 * mapRows.length);
    mapRows.forEach((r, y) => { for (let x = 0; x < 128; x++) mapTiles[y * 128 + x] = parseInt(r.substr(x * 2, 2), 16) || 0; });
    const code = (sections.get('lua') ?? []).join('\n');
    return {
        system: 'PICO-8', version, code,
        sheet: gfx.length ? gfxFromRows(gfx, 128) : null, sprites: null,
        map: mapRows.length ? { width: 128, height: mapRows.length, tiles: mapTiles } : null,
        palette: null, label: label.length ? gfxFromRows(label, 128) : null,
        info: [['code', `${code.length} characters`], ['sprite rows', String(gfx.length)], ['map rows', String(mapRows.length)], ['sfx', String((sections.get('sfx') ?? []).filter(Boolean).length)], ['music', String((sections.get('music') ?? []).filter(Boolean).length)]],
        packed: null,
    };
}

// ───────────────────────── PICO-8 PNG ─────────────────────────

/** RGBA pixels of an 8-bit RGBA / RGB, non-interlaced PNG. */
function decodePng(b: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
    if (b.length < 33 || b[0] !== 0x89 || b[1] !== 0x50) fail('not a PNG');
    const v = view(b);
    let p = 8;
    let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
    const idat: Uint8Array[] = [];
    while (p + 8 <= b.length) {
        const len = v.getUint32(p, false);
        const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
        const body = b.subarray(p + 8, p + 8 + len);
        if (type === 'IHDR') { width = v.getUint32(p + 8, false); height = v.getUint32(p + 12, false); depth = b[p + 16]; colorType = b[p + 17]; interlace = b[p + 20]; }
        else if (type === 'IDAT') idat.push(body);
        else if (type === 'IEND') break;
        p += 12 + len;
    }
    if (depth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) fail('only 8-bit non-interlaced RGB(A) PNGs are read');
    if (width < 1 || height < 1 || width * height > MAX_PNG_PIXELS) fail('bad PNG size');
    const joined = new Uint8Array(idat.reduce((n, x) => n + x.length, 0));
    let at = 0;
    for (const x of idat) { joined.set(x, at); at += x.length; }
    const bpp = colorType === 6 ? 4 : 3;
    const raw = unzlibSync(joined, { out: new Uint8Array(height * (width * bpp + 1)) });
    const stride = width * bpp;
    const out = new Uint8Array(width * height * 4);
    const prev = new Uint8Array(stride);
    const row = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)];
        const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let i = 0; i < stride; i++) {
            const a = i >= bpp ? row[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
            let x = src[i];
            if (f === 1) x += a;
            else if (f === 2) x += up;
            else if (f === 3) x += (a + up) >> 1;
            else if (f === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); x += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
            row[i] = x & 255;
        }
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            out[o] = row[x * bpp]; out[o + 1] = row[x * bpp + 1]; out[o + 2] = row[x * bpp + 2]; out[o + 3] = bpp === 4 ? row[x * bpp + 3] : 255;
        }
        prev.set(row);
    }
    return { width, height, rgba: out };
}

const CART_PIXELS = 0x8001;
const MAX_PNG_PIXELS = 16_000_000;
const OLD_CHARS = '\n 0123456789abcdefghijklmnopqrstuvwxyz!#%(){}[]<>+=/*:;.,~_';

/** The `:c:` compression of PICO-8 0.1.x: literals, a 59-character table, and back-references. */
function unpackOld(data: Uint8Array): string {
    const length = (data[4] << 8) | data[5];
    const out: number[] = [];
    let p = 8;
    while (out.length < length && p < data.length) {
        const c = data[p++];
        if (c === 0) out.push(data[p++]);
        else if (c <= 0x3b) out.push(OLD_CHARS.charCodeAt(c - 1));
        else {
            const d = data[p++];
            const offset = (c - 0x3c) * 16 + (d & 15);
            const len = (d >> 4) + 2;
            for (let i = 0; i < len; i++) out.push(out[out.length - offset] ?? 0);
        }
    }
    return new TextDecoder('latin1').decode(Uint8Array.from(out));
}

/** The `\0pxa` compression of PICO-8 0.2: a bit stream (low bit first) of move-to-front literals, raw runs and back-references. */
function unpackPxa(data: Uint8Array): string {
    const length = (data[4] << 8) | data[5];
    const compressed = (data[6] << 8) | data[7];
    const end = Math.min(data.length, compressed > 8 ? compressed : data.length);
    let p = 8;
    let bits = 0;
    let have = 0;
    const read = (n: number): number => {
        while (have < n) {
            if (p >= end) throw new Error('the compressed code ends early');
            bits |= data[p++] << have;
            have += 8;
        }
        const v = bits & ((1 << n) - 1);
        bits >>>= n;
        have -= n;
        return v;
    };
    const mtf = Array.from({ length: 256 }, (_, i) => i);
    const out: number[] = [];
    while (out.length < length) {
        if (read(1)) {
            let extra = 0;
            while (read(1) && extra < 8) extra++;
            const idx = read(4 + extra) + (((1 << extra) - 1) << 4);
            if (idx > 255) throw new Error('bad move-to-front index');
            const ch = mtf[idx];
            mtf.splice(idx, 1);
            mtf.unshift(ch);
            out.push(ch);
        } else {
            const offBits = read(1) ? (read(1) ? 5 : 10) : 15;
            const offset = read(offBits) + 1;
            if (offset === 1 && offBits !== 5) {
                for (let ch = read(8); ch !== 0 && out.length < length; ch = read(8)) out.push(ch);
            } else {
                let count = 3;
                for (let part = 7; part === 7;) { part = read(3); count += part; }
                if (offset > out.length) throw new Error('a back-reference points before the start');
                for (let i = 0; i < count && out.length < length; i++) out.push(out[out.length - offset]);
            }
        }
    }
    return new TextDecoder('latin1').decode(Uint8Array.from(out));
}

export function parseP8Png(png: Uint8Array): { cart: Cart; picture: { width: number; height: number; rgba: Uint8Array } } {
    const img = decodePng(png);
    if (img.width * img.height < CART_PIXELS) fail('too small to carry a cartridge (160 x 205 expected)');
    const rom = new Uint8Array(0x8001);
    for (let i = 0; i < rom.length; i++) {
        const o = i * 4;
        rom[i] = ((img.rgba[o + 3] & 3) << 6) | ((img.rgba[o] & 3) << 4) | ((img.rgba[o + 1] & 3) << 2) | (img.rgba[o + 2] & 3);
    }
    // Sprite sheet: 128 x 128, two pixels per byte, the low nibble first.
    const pixels = new Uint8Array(128 * 128);
    for (let i = 0; i < 0x2000; i++) { pixels[i * 2] = rom[i] & 15; pixels[i * 2 + 1] = rom[i] >> 4; }
    const mapTiles = rom.slice(0x2000, 0x3000);
    const codeBytes = rom.subarray(0x4300, 0x8000);
    let code = '';
    let packed: string | null = null;
    if (codeBytes[0] === 0x3a && codeBytes[1] === 0x63 && codeBytes[2] === 0x3a && codeBytes[3] === 0) code = unpackOld(codeBytes);
    else if (codeBytes[0] === 0 && codeBytes[1] === 0x70 && codeBytes[2] === 0x78 && codeBytes[3] === 0x61) {
        try { code = unpackPxa(codeBytes); } catch { packed = 'pxa'; }
    }
    else { let e = 0; while (e < codeBytes.length && codeBytes[e] !== 0) e++; code = new TextDecoder('latin1').decode(codeBytes.subarray(0, e)); }
    return {
        picture: { width: img.width, height: img.height, rgba: img.rgba },
        cart: {
            system: 'PICO-8', version: String(rom[0x8000]), code,
            sheet: { width: 128, height: 128, pixels }, sprites: null,
            map: { width: 128, height: 32, tiles: mapTiles }, palette: null, label: null,
            info: [['version byte', String(rom[0x8000])], ['code format', codeBytes[0] === 0 && codeBytes[1] === 0x70 ? 'pxa (compressed)' : codeBytes[0] === 0x3a ? ':c: (compressed)' : 'plain text'], ['code', `${code.length} characters`]],
            packed,
        },
    };
}

// ───────────────────────── TIC-80 ─────────────────────────

// ChunkType of TIC-80's src/cart.c (7, 8 and 11 are temporary slots).
const TIC_CHUNKS: Record<number, string> = { 1: 'tiles', 2: 'sprites', 3: 'cover', 4: 'map', 5: 'code', 6: 'flags', 9: 'samples', 10: 'waveform', 12: 'palette', 13: 'patterns (old)', 14: 'music', 15: 'patterns', 16: 'code (zip)', 17: 'default', 18: 'screen', 19: 'binary', 20: 'language' };

export interface TicChunk { type: number; name: string; bank: number; size: number }

const hexColor = (r: number, g: number, b: number) => `#${hex(r, 2)}${hex(g, 2)}${hex(b, 2)}`.toLowerCase();

function ticSheet(data: Uint8Array): Sheet {
    const count = Math.min(256, Math.floor(data.length / 32));
    const pixels = new Uint8Array(128 * 128);
    for (let t = 0; t < count; t++) {
        const tx = (t % 16) * 8, ty = Math.floor(t / 16) * 8;
        for (let i = 0; i < 32; i++) {
            const x = (i % 4) * 2, y = Math.floor(i / 4);
            pixels[(ty + y) * 128 + tx + x] = data[t * 32 + i] & 15;
            pixels[(ty + y) * 128 + tx + x + 1] = data[t * 32 + i] >> 4;
        }
    }
    return { width: 128, height: 128, pixels };
}

export function parseTic(b: Uint8Array): { cart: Cart; chunks: TicChunk[] } {
    const chunks: TicChunk[] = [];
    let cart: Cart = { system: 'TIC-80', version: '', code: '', sheet: null, sprites: null, map: null, palette: null, label: null, info: [], packed: null };
    let p = 0;
    let codeParts = 0;
    while (p + 4 <= b.length && chunks.length < 4096) {
        const type = b[p] & 31, bank = b[p] >> 5;
        // A code or binary chunk of size 0 holds a whole 64 KiB bank.
        const size = (b[p + 1] | (b[p + 2] << 8)) || (type === 5 || type === 19 ? 0x10000 : 0);
        const data = b.subarray(p + 4, Math.min(b.length, p + 4 + size));
        chunks.push({ type, name: TIC_CHUNKS[type] ?? `type ${type}`, bank, size });
        if (bank === 0) {
            if (type === 5) { cart = { ...cart, code: cart.code + new TextDecoder().decode(data) }; codeParts++; }
            else if (type === 16) { try { cart = { ...cart, code: cart.code + new TextDecoder().decode(unzlibSync(data)) }; codeParts++; } catch { try { cart = { ...cart, code: cart.code + new TextDecoder().decode(inflateCapped(data, 'deflate', 4 << 20)) }; codeParts++; } catch { cart.packed = 'zip'; } } }
            else if (type === 1) cart = { ...cart, sheet: ticSheet(data) };
            else if (type === 2) cart = { ...cart, sprites: ticSheet(data) };
            else if (type === 4) cart = { ...cart, map: { width: 240, height: 136, tiles: Uint8Array.from(data.subarray(0, 240 * 136)) } };
            else if (type === 12 && data.length >= 48) cart = { ...cart, palette: Array.from({ length: 16 }, (_, i) => hexColor(data[i * 3], data[i * 3 + 1], data[i * 3 + 2])) };
        }
        p += 4 + size;
    }
    if (!chunks.length) fail('not a TIC-80 cartridge');
    cart.info = [['chunks', String(chunks.length)], ['code chunks', String(codeParts)], ['code', `${cart.code.length} characters`]];
    return { cart, chunks };
}
