import { unzlibSync } from 'fflate';
import { at, checkSize, fail, MAX_FRAMES, u16le, u32le, type Decoded } from './types';

export const ASE_MAGIC = 0xa5e0;

const s16 = (b: Uint8Array, o: number): number => (u16le(b, o) << 16) >> 16;

interface Layer {
    visible: boolean;
    group: boolean;
    level: number;
    opacity: number;
    background: boolean;
    parentVisible: boolean;
}

interface Cel {
    layer: number;
    x: number;
    y: number;
    opacity: number;
    z: number;
    /** Pixels in the file's colour depth, or a link to the same layer's cel in an earlier frame. */
    w: number;
    h: number;
    pixels?: Uint8Array;
    link?: number;
}

/** Normal-mode "source over" of one straight-alpha pixel onto the canvas. */
const over = (dst: Uint8ClampedArray, o: number, r: number, g: number, b: number, a: number): void => {
    if (a === 0) return;
    const da = dst[o + 3];
    const outA = a + (da * (255 - a)) / 255;
    if (outA === 0) return;
    dst[o] = (r * a + (dst[o] * da * (255 - a)) / 255) / outA;
    dst[o + 1] = (g * a + (dst[o + 1] * da * (255 - a)) / 255) / outA;
    dst[o + 2] = (b * a + (dst[o + 2] * da * (255 - a)) / 255) / outA;
    dst[o + 3] = outA;
};

/**
 * Aseprite (.ase .aseprite): the layers, frames and cels read, each frame
 * composited in normal blend mode with layer and cel opacity (the other
 * blend modes are drawn as normal). Tilemap layers are skipped.
 */
export const decodeAseprite = (b: Uint8Array): Decoded => {
    if (b.length < 128 || u16le(b, 4) !== ASE_MAGIC) return fail('not an Aseprite file');
    const frameCount = u16le(b, 6);
    const width = u16le(b, 8);
    const height = u16le(b, 10);
    const depth = u16le(b, 12);
    const transparentIndex = b[28];
    checkSize(width, height);
    if (depth !== 32 && depth !== 16 && depth !== 8) return fail('unsupported Aseprite colour depth');
    const bytesPer = depth / 8;
    const frames = Math.min(frameCount, MAX_FRAMES);
    if (frames < 1) return fail('Aseprite file has no frame');
    const layers: Layer[] = [];
    let palette = new Uint8Array(256 * 4);
    const celsByFrame: Cel[][] = [];
    const durations: number[] = [];
    let pos = 128;
    for (let f = 0; f < frameCount && pos + 16 <= b.length; f++) {
        const frameSize = u32le(b, pos);
        if (u16le(b, pos + 4) !== 0xf1fa) return fail('bad Aseprite frame');
        const oldChunks = u16le(b, pos + 6);
        const duration = u16le(b, pos + 8);
        const newChunks = u32le(b, pos + 12);
        const chunkCount = newChunks === 0 ? oldChunks : newChunks;
        const frameEnd = Math.min(b.length, pos + frameSize);
        let c = pos + 16;
        const cels: Cel[] = [];
        for (let k = 0; k < chunkCount && c + 6 <= frameEnd; k++) {
            const size = u32le(b, c);
            const type = u16le(b, c + 4);
            const d = c + 6;
            const end = Math.min(frameEnd, c + size);
            if (size < 6) break;
            if (type === 0x2004) {
                const flags = u16le(b, d);
                const kind = u16le(b, d + 2);
                const level = u16le(b, d + 4);
                const isGroup = kind === 1;
                layers.push({
                    visible: (flags & 1) !== 0, group: isGroup, level, opacity: b[d + 12] / 255,
                    background: (flags & 8) !== 0,
                    parentVisible: true,
                });
                if (kind === 2) layers[layers.length - 1].visible = false; // a tilemap layer is not drawn
            } else if (type === 0x2005) {
                const celType = u16le(b, d + 7);
                const cel: Cel = { layer: u16le(b, d), x: s16(b, d + 2), y: s16(b, d + 4), opacity: b[d + 6], z: s16(b, d + 9), w: 0, h: 0 };
                const body = d + 16;
                if (celType === 1) {
                    cel.link = u16le(b, body);
                    cels.push(cel);
                } else if (celType === 0 || celType === 2) {
                    cel.w = u16le(b, body);
                    cel.h = u16le(b, body + 2);
                    const need = cel.w * cel.h * bytesPer;
                    if (cel.w * cel.h <= 0x4000000) {
                        if (celType === 0) {
                            cel.pixels = b.subarray(body + 4, Math.min(end, body + 4 + need));
                        } else {
                            try {
                                cel.pixels = unzlibSync(b.subarray(body + 4, end), { out: new Uint8Array(need) });
                            } catch {
                                cel.pixels = undefined;
                            }
                        }
                        if (cel.pixels) cels.push(cel);
                    }
                }
            } else if (type === 0x2019) {
                const first = u32le(b, d + 4);
                const last = u32le(b, d + 8);
                const n = Math.min(256, u32le(b, d));
                if (palette.length < n * 4) palette = new Uint8Array(n * 4);
                let e = d + 20;
                for (let i = first; i <= last && i < 256 && e + 6 <= end; i++) {
                    const ef = u16le(b, e);
                    palette[i * 4] = b[e + 2]; palette[i * 4 + 1] = b[e + 3]; palette[i * 4 + 2] = b[e + 4]; palette[i * 4 + 3] = b[e + 5];
                    e += 6 + (ef & 1 ? 2 + u16le(b, e + 6) : 0);
                }
            } else if (type === 0x0004 || type === 0x0011) {
                const packets = u16le(b, d);
                let e = d + 2;
                let index = 0;
                for (let i = 0; i < packets && e + 2 <= end; i++) {
                    index += b[e];
                    const n = b[e + 1] === 0 ? 256 : b[e + 1];
                    e += 2;
                    for (let j = 0; j < n && index < 256 && e + 3 <= end; j++, index++, e += 3) {
                        const scale = type === 0x0011 ? 255 / 63 : 1;
                        palette[index * 4] = b[e] * scale; palette[index * 4 + 1] = b[e + 1] * scale; palette[index * 4 + 2] = b[e + 2] * scale; palette[index * 4 + 3] = 255;
                    }
                }
            }
            c += size;
        }
        celsByFrame.push(cels);
        durations.push(duration || 100);
        pos += frameSize;
        if (frameSize < 16) break;
    }
    // a layer shows only when every group around it does
    const stack: boolean[] = [];
    for (const layer of layers) {
        stack.length = layer.level;
        layer.parentVisible = stack.every(Boolean);
        stack[layer.level] = layer.visible;
    }
    const lastCel = new Map<number, Cel>();
    const out: Uint8ClampedArray[] = [];
    const used = Math.min(frames, celsByFrame.length);
    for (let f = 0; f < used; f++) {
        const frame = new Uint8ClampedArray(width * height * 4);
        const resolved: Cel[] = [];
        for (const cel of celsByFrame[f]) {
            let r: Cel | undefined = cel;
            if (cel.link !== undefined) {
                const base = lastCel.get(cel.layer * 100000 + cel.link);
                r = base ? { ...cel, w: base.w, h: base.h, pixels: base.pixels } : undefined;
            }
            if (!r) continue;
            resolved.push(r);
            lastCel.set(cel.layer * 100000 + f, r);
        }
        resolved.sort((p, q) => p.layer + p.z - (q.layer + q.z));
        for (const cel of resolved) {
            const layer = layers[cel.layer];
            if (!layer || layer.group || !layer.visible || !layer.parentVisible || !cel.pixels) continue;
            const opacity = (layer.opacity * cel.opacity) / 255;
            for (let y = 0; y < cel.h; y++) {
                const dy = y + cel.y;
                if (dy < 0 || dy >= height) continue;
                for (let x = 0; x < cel.w; x++) {
                    const dx = x + cel.x;
                    if (dx < 0 || dx >= width) continue;
                    const s = (y * cel.w + x) * bytesPer;
                    let r: number; let g: number; let bl: number; let a: number;
                    if (depth === 32) {
                        r = at(cel.pixels, s); g = at(cel.pixels, s + 1); bl = at(cel.pixels, s + 2); a = at(cel.pixels, s + 3);
                    } else if (depth === 16) {
                        r = g = bl = at(cel.pixels, s); a = at(cel.pixels, s + 1);
                    } else {
                        const i = at(cel.pixels, s);
                        if (i === transparentIndex && !layer.background) continue;
                        r = palette[i * 4]; g = palette[i * 4 + 1]; bl = palette[i * 4 + 2]; a = palette[i * 4 + 3];
                    }
                    over(frame, (dy * width + dx) * 4, r, g, bl, a * opacity);
                }
            }
        }
        out.push(frame);
    }
    if (out.length === 0) return fail('Aseprite file has no readable frame');
    const visibleLayers = layers.filter((l) => !l.group).length;
    return {
        width, height, rgba: out[0], format: `Aseprite · ${visibleLayers} layers`,
        ...(depth === 8 ? { colors: u16le(b, 32) || 256 } : { bits: depth === 32 ? 'RGBA 32-bit' : 'Grey 16-bit' }),
        ...(out.length > 1 ? { frames: out, durationsMs: durations.slice(0, out.length) } : {}),
    };
};
