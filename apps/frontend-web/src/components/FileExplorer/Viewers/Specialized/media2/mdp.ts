import { unzlibSync } from 'fflate';
import { parseXml, find, attr } from '../projectTimeline/xml';

// MediBang Paint / FireAlpaca / mdiapp+ document (.mdp, "mdipack"): a 20-byte
// header, an XML part (canvas and layers) and a binary part of `PAC ` blocks,
// one per layer. A layer's block lists the 128 x 128 tiles that hold paint,
// each compressed with zlib, Snappy or FastLZ.

const TILE = 128;
const MAX_TILES = 40_000;
const MAX_TILE_BYTES = 1 << 20;

export type MdpLayerType = '32bpp' | '8bpp' | '1bpp' | 'folder';

interface MdpTile { col: number; row: number; method: number; data: Uint8Array }

export interface MdpLayer {
    id: string;
    parentId: string;
    name: string;
    type: MdpLayerType;
    visible: boolean;
    /** 0..255 */
    alpha: number;
    mode: string;
    clipping: boolean;
    locked: boolean;
    ofsx: number;
    ofsy: number;
    width: number;
    height: number;
    /** Ink colour of an 8- or 1-bit layer: red, green, blue. */
    color: [number, number, number];
    tiles: MdpTile[];
}

export interface MdpDoc {
    width: number;
    height: number;
    dpi: number;
    created: string;
    updated: string;
    background: [number, number, number] | null;
    layers: MdpLayer[];
    thumb: { width: number; height: number; rgba: Uint8ClampedArray } | null;
    /** Layers whose paint was not read (a tile format or a count that is out of range). */
    unreadable: number;
}

const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function snappyDecompress(src: Uint8Array, expected: number): Uint8Array {
    let p = 0;
    let len = 0;
    for (let shift = 0; p < src.length; shift += 7) {
        const c = src[p++];
        len |= (c & 0x7f) << shift;
        if (!(c & 0x80)) break;
    }
    if (len > MAX_TILE_BYTES || (expected && len !== expected)) throw new Error('snappy: bad length');
    const out = new Uint8Array(len);
    let o = 0;
    while (p < src.length && o < len) {
        const tag = src[p++];
        const kind = tag & 3;
        if (kind === 0) {
            let n = tag >> 2;
            if (n >= 60) {
                const extra = n - 59;
                n = 0;
                for (let i = 0; i < extra; i++) n |= src[p++] << (8 * i);
            }
            n += 1;
            if (p + n > src.length || o + n > len) throw new Error('snappy: literal overruns');
            out.set(src.subarray(p, p + n), o);
            p += n;
            o += n;
        } else {
            let n: number;
            let off: number;
            if (kind === 1) {
                n = 4 + ((tag >> 2) & 7);
                off = ((tag >> 5) << 8) | src[p++];
            } else if (kind === 2) {
                n = 1 + (tag >> 2);
                off = src[p] | (src[p + 1] << 8);
                p += 2;
            } else {
                n = 1 + (tag >> 2);
                off = le32(src, p);
                p += 4;
            }
            if (off === 0 || off > o || o + n > len) throw new Error('snappy: bad copy');
            for (let i = 0; i < n; i++, o++) out[o] = out[o - off];
        }
    }
    return out;
}

function fastlzDecompress(src: Uint8Array, expected: number): Uint8Array {
    const level = (src[0] >> 5) + 1;
    if (level !== 1 && level !== 2) throw new Error('fastlz: unknown level');
    const out = new Uint8Array(expected);
    let ip = 0;
    let op = 0;
    let ctrl = src[ip++] & 31;
    for (;;) {
        if (ctrl >= 32) {
            let len = (ctrl >> 5) - 1;
            let ref = op - ((ctrl & 31) << 8) - 1;
            if (level === 1) {
                if (len === 6) len += src[ip++];
                ref -= src[ip++];
            } else {
                if (len === 6) {
                    let code: number;
                    do { code = src[ip++]; len += code; } while (code === 255 && ip < src.length);
                }
                const code = src[ip++];
                ref -= code;
                if (code === 255 && (ctrl & 31) === 31) {
                    const ofs = (src[ip] << 8) + src[ip + 1];
                    ip += 2;
                    ref = op - ofs - 8191 - 1;
                }
            }
            len += 3;
            if (ref < 0 || op + len > expected) throw new Error('fastlz: bad match');
            for (let i = 0; i < len; i++) out[op++] = out[ref++];
        } else {
            const n = ctrl + 1;
            if (op + n > expected || ip + n > src.length) throw new Error('fastlz: literal overruns');
            out.set(src.subarray(ip, ip + n), op);
            ip += n;
            op += n;
        }
        if (ip >= src.length) break;
        ctrl = src[ip++];
    }
    return out;
}

const hexColor = (s: string): [number, number, number] => {
    const v = Number.parseInt(s || 'FF000000', 16);
    return Number.isFinite(v) ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [0, 0, 0];
};

export function parseMdp(b: Uint8Array): MdpDoc {
    const sig = String.fromCharCode(...b.subarray(0, 7));
    if (sig !== 'mdipack') throw new Error('not an MDP file');
    const mdiSize = le32(b, 12);
    const binSize = le32(b, 16);
    if (20 + mdiSize > b.length) throw new Error('MDP: the XML part is cut short');
    const root = parseXml(new TextDecoder('utf-8').decode(b.subarray(20, 20 + mdiSize)));
    const binStart = 20 + mdiSize;
    const binEnd = Math.min(b.length, binStart + binSize);
    // Every PAC block, by name.
    const blocks = new Map<string, { method: number; outSize: number; at: number; size: number }>();
    for (let p = binStart; p + 132 <= binEnd;) {
        if (String.fromCharCode(...b.subarray(p, p + 4)) !== 'PAC ') break;
        const method = le32(b, p + 8);
        const size = le32(b, p + 12);
        const outSize = le32(b, p + 16);
        let name = '';
        for (let i = p + 68; i < p + 132 && b[i] !== 0; i++) name += String.fromCharCode(b[i]);
        blocks.set(name, { method, outSize, at: p + 132, size });
        p += 132 + size;
    }
    const width = Number.parseInt(attr(root, 'width'), 10) || 0;
    const height = Number.parseInt(attr(root, 'height'), 10) || 0;
    if (width < 1 || height < 1) throw new Error('MDP: the canvas size is missing');
    const block = (name: string): Uint8Array | null => {
        const e = blocks.get(name);
        if (!e || e.at + e.size > b.length) return null;
        const data = b.subarray(e.at, e.at + e.size);
        return e.method === 1 ? unzlibSync(data, { out: new Uint8Array(e.outSize) }) : data;
    };

    let unreadable = 0;
    let totalTiles = 0;
    const layers: MdpLayer[] = [];
    for (const n of find(find(root, 'Layers', false)[0], 'Layer', false)) {
        const type = attr(n, 'type') as MdpLayerType;
        const layer: MdpLayer = {
            id: attr(n, 'id'), parentId: attr(n, 'parentId') || '-1', name: attr(n, 'name'), type,
            visible: attr(n, 'visible') !== 'false', alpha: Number.parseInt(attr(n, 'alpha') || '255', 10),
            mode: attr(n, 'mode') || 'normal', clipping: attr(n, 'clipping') === 'true', locked: attr(n, 'locked') === 'true',
            ofsx: Number.parseInt(attr(n, 'ofsx') || '0', 10), ofsy: Number.parseInt(attr(n, 'ofsy') || '0', 10),
            width: Number.parseInt(attr(n, 'width') || '0', 10), height: Number.parseInt(attr(n, 'height') || '0', 10),
            color: hexColor(attr(n, 'color')), tiles: [],
        };
        if (type !== 'folder') {
            try {
                const data = block(attr(n, 'bin'));
                if (data && data.length >= 4) {
                    const count = le32(data, 0);
                    const dim = count > 0 ? le32(data, 4) : TILE;
                    if (dim !== TILE || count > MAX_TILES) throw new Error('tile layout');
                    let p = 8;
                    for (let i = 0; i < count && p + 16 <= data.length; i++) {
                        const size = le32(data, p + 12);
                        if (p + 16 + size > data.length) break;
                        layer.tiles.push({ col: le32(data, p), row: le32(data, p + 4), method: le32(data, p + 8), data: data.subarray(p + 16, p + 16 + size) });
                        p += 16 + size + ((4 - (size % 4)) % 4);
                    }
                    totalTiles += layer.tiles.length;
                    if (totalTiles > MAX_TILES) throw new Error('too many tiles');
                }
            } catch {
                unreadable++;
                layer.tiles = [];
            }
        }
        layers.push(layer);
    }

    let thumb: MdpDoc['thumb'] = null;
    const th = find(root, 'Thumb', false)[0];
    const thumbData = th ? block(attr(th, 'bin') || 'thumb') : null;
    if (th && thumbData) {
        const tw = Number.parseInt(attr(th, 'width'), 10);
        const thh = Number.parseInt(attr(th, 'height'), 10);
        if (tw > 0 && thh > 0 && thumbData.length >= tw * thh * 4) {
            const rgba = new Uint8ClampedArray(tw * thh * 4);
            for (let i = 0; i < tw * thh; i++) {
                rgba[i * 4] = thumbData[i * 4 + 2];
                rgba[i * 4 + 1] = thumbData[i * 4 + 1];
                rgba[i * 4 + 2] = thumbData[i * 4];
                rgba[i * 4 + 3] = thumbData[i * 4 + 3];
            }
            thumb = { width: tw, height: thh, rgba };
        }
    }
    const bgR = attr(root, 'bgColorR');
    const created = find(root, 'CreateTime', false)[0];
    const updated = find(root, 'UpdateTime', false)[0];
    return {
        width, height, dpi: Number.parseInt(attr(root, 'dpi'), 10) || 0,
        created: attr(created, 'timeString'), updated: attr(updated, 'timeString'),
        background: bgR ? [Number(bgR), Number(attr(root, 'bgColorG')), Number(attr(root, 'bgColorB'))] : null,
        layers, thumb, unreadable,
    };
}

/** One tile as 128 x 128 RGBA (not premultiplied), or null when its data does not decode. */
export function decodeMdpTile(layer: MdpLayer, tile: MdpTile): Uint8ClampedArray | null {
    const bpp = layer.type === '32bpp' ? 4 : layer.type === '8bpp' ? 1 : 0;
    const expected = bpp > 0 ? TILE * TILE * bpp : (TILE * TILE) / 8;
    let raw: Uint8Array;
    try {
        if (tile.method === 0) raw = unzlibSync(tile.data, { out: new Uint8Array(expected) });
        else if (tile.method === 1) raw = snappyDecompress(tile.data, expected);
        else if (tile.method === 2) raw = fastlzDecompress(tile.data, expected);
        else return null;
    } catch {
        return null;
    }
    if (raw.length < expected) return null;
    const out = new Uint8ClampedArray(TILE * TILE * 4);
    const [r, g, bl] = layer.color;
    for (let i = 0; i < TILE * TILE; i++) {
        if (bpp === 4) {
            out[i * 4] = raw[i * 4 + 2];
            out[i * 4 + 1] = raw[i * 4 + 1];
            out[i * 4 + 2] = raw[i * 4];
            out[i * 4 + 3] = raw[i * 4 + 3];
        } else {
            out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = bl;
            out[i * 4 + 3] = bpp === 1 ? raw[i] : (raw[i >> 3] >> (7 - (i & 7))) & 1 ? 255 : 0;
        }
    }
    return out;
}

export const MDP_TILE = TILE;
