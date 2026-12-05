import { unzipSync, strFromU8 } from 'fflate';
import { checkSize, decodeWithBrowser, fail, MAX_FRAMES, newRgba, type Decoded } from './types';

const PNG = 'image/png';
const MAX_ENTRY = 64 * 1024 * 1024;

/** Straight-alpha "source over" of `src` onto `dst` (same size) at `opacity` 0..1. */
const composite = (dst: Uint8ClampedArray, src: Uint8ClampedArray, opacity: number): void => {
    for (let o = 0; o < dst.length; o += 4) {
        const a = src[o + 3] * opacity;
        if (a === 0) continue;
        const da = dst[o + 3];
        const outA = a + (da * (255 - a)) / 255;
        for (let c = 0; c < 3; c++) dst[o + c] = (src[o + c] * a + (dst[o + c] * da * (255 - a)) / 255) / outA;
        dst[o + 3] = outA;
    }
};

/** A PNG placed at (0, 0) of a `width` × `height` canvas (cropped or left transparent where it does not reach). */
const fitPng = async (png: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray> => {
    const img = await decodeWithBrowser(png, PNG);
    const out = newRgba(width, height);
    const w = Math.min(width, img.width);
    for (let y = 0; y < Math.min(height, img.height); y++) {
        out.set(img.rgba.subarray(y * img.width * 4, (y * img.width + w) * 4), y * width * 4);
    }
    return out;
};

/**
 * Piskel (.piskel): JSON whose layers are JSON strings too, each holding
 * chunks of base64 PNG sprite sheets (a row of frames), `layout` naming
 * which frames a chunk holds.
 */
export const decodePiskel = async (bytes: Uint8Array): Promise<Decoded> => {
    let doc: { piskel?: { width?: number; height?: number; fps?: number; layers?: string[] } };
    try {
        doc = JSON.parse(strFromU8(bytes));
    } catch {
        return fail('not a Piskel file');
    }
    const piskel = doc.piskel;
    if (!piskel || !Array.isArray(piskel.layers)) return fail('not a Piskel file');
    const width = Number(piskel.width);
    const height = Number(piskel.height);
    checkSize(width, height);
    const fps = piskel.fps && piskel.fps > 0 ? piskel.fps : 12;
    // layer order: the first layer is the bottom one
    const frames: Uint8ClampedArray[] = [];
    for (const raw of piskel.layers) {
        const layer = JSON.parse(raw) as { opacity?: number; frameCount?: number; chunks?: { layout: number[][]; base64PNG: string }[] };
        const opacity = layer.opacity ?? 1;
        const count = Math.min(layer.frameCount ?? 1, MAX_FRAMES);
        for (const chunk of layer.chunks ?? []) {
            const b64 = chunk.base64PNG.replace(/^data:image\/png;base64,/, '');
            const bin = atob(b64);
            const png = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
            const sheet = await decodeWithBrowser(png, PNG);
            // layout is one array of frame indexes per chunk, laid out left to right
            const order = chunk.layout.flat();
            for (let k = 0; k < order.length; k++) {
                const index = order[k];
                if (index >= count) continue;
                const frame = newRgba(width, height);
                for (let y = 0; y < Math.min(height, sheet.height); y++) {
                    const from = (y * sheet.width + k * width) * 4;
                    if (from + width * 4 <= sheet.rgba.length) frame.set(sheet.rgba.subarray(from, from + width * 4), y * width * 4);
                }
                frames[index] ??= new Uint8ClampedArray(width * height * 4);
                composite(frames[index], frame, opacity);
            }
        }
    }
    const shown = frames.filter(Boolean);
    if (shown.length === 0) return fail('Piskel has no frame');
    return {
        width, height, rgba: shown[0], format: `Piskel · ${piskel.layers.length} layers`, bits: 'RGBA 32-bit',
        ...(shown.length > 1 ? { frames: shown, durationsMs: shown.map(() => Math.round(1000 / fps)) } : {}),
    };
};

/**
 * Pyxel Edit (.pyxel): a zip of docData.json and one `layerN.png` per layer
 * (the whole canvas of that layer). Layer 0 is the top layer; the file's
 * `alpha` (0..255) and `hidden` are honoured.
 */
export const decodePyxel = async (bytes: Uint8Array): Promise<Decoded> => {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, { filter: (f) => f.originalSize <= MAX_ENTRY && (f.name === 'docData.json' || /^layer\d+\.png$/.test(f.name)) });
    } catch {
        return fail('not a Pyxel Edit file');
    }
    if (!files['docData.json']) return fail('not a Pyxel Edit file');
    const doc = JSON.parse(strFromU8(files['docData.json'])) as {
        canvas?: { width?: number; height?: number; layers?: { name?: string; alpha?: number; hidden?: boolean }[] };
        width?: number; height?: number;
    };
    const canvas = doc.canvas ?? {};
    const layers = canvas.layers ?? [];
    const width = Number(canvas.width ?? doc.width);
    const height = Number(canvas.height ?? doc.height);
    checkSize(width, height);
    const out = newRgba(width, height);
    let drawn = 0;
    for (let i = (layers.length || 8) - 1; i >= 0; i--) {
        const png = files[`layer${i}.png`];
        if (!png) continue;
        const meta = layers[i] ?? {};
        if (meta.hidden) continue;
        composite(out, await fitPng(png, width, height), (meta.alpha ?? 255) / 255);
        drawn++;
    }
    if (drawn === 0) return fail('Pyxel Edit file has no layer image');
    return { width, height, rgba: out, format: `Pyxel Edit · ${layers.length || drawn} layers`, bits: 'RGBA 32-bit' };
};
