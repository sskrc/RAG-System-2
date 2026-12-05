import { parseIvf } from './ivf';
import { parseMng, type MngImage } from './mng';

// Animation frames as bitmaps: MNG/JNG objects through the browser's PNG and JPEG
// decoders, IVF streams through WebCodecs.

export interface Frames {
    bitmaps: ImageBitmap[];
    /** Milliseconds each frame lasts. */
    delays: number[];
    width: number;
    height: number;
    info: [string, string][];
    /** What was not applied or not decodable. */
    notes: string[];
}

const MAX_IVF_FRAMES = 300;
const MAX_IVF_PIXELS = 400_000_000;

const bitmapOf = (data: Uint8Array, type: string) => createImageBitmap(new Blob([data.slice()], { type }));

async function jngBitmap(jng: NonNullable<MngImage['jng']>): Promise<ImageBitmap> {
    const color = await bitmapOf(jng.jpeg, 'image/jpeg');
    const alpha = jng.alphaPng ? await bitmapOf(jng.alphaPng, 'image/png') : jng.alphaJpeg ? await bitmapOf(jng.alphaJpeg, 'image/jpeg') : null;
    if (!alpha) return color;
    const canvas = new OffscreenCanvas(color.width, color.height);
    const ctx = canvas.getContext('2d');
    const actx = new OffscreenCanvas(color.width, color.height).getContext('2d');
    if (!ctx || !actx) return color;
    ctx.drawImage(color, 0, 0);
    actx.drawImage(alpha, 0, 0, color.width, color.height);
    const pixels = ctx.getImageData(0, 0, color.width, color.height);
    const mask = actx.getImageData(0, 0, color.width, color.height);
    for (let i = 0; i < pixels.data.length; i += 4) pixels.data[i + 3] = mask.data[i];
    ctx.putImageData(pixels, 0, 0);
    return canvas.transferToImageBitmap();
}

export async function decodeMng(b: Uint8Array): Promise<Frames> {
    const file = parseMng(b);
    const bitmaps: ImageBitmap[] = [];
    const delays: number[] = [];
    let width = file.width;
    let height = file.height;
    for (const img of file.images) {
        const bm = img.kind === 'png' && img.png ? await bitmapOf(img.png, 'image/png') : img.jng ? await jngBitmap(img.jng) : null;
        if (!bm) continue;
        width = Math.max(width, img.x + bm.width);
        height = Math.max(height, img.y + bm.height);
        bitmaps.push(bm);
        delays.push(Math.max(20, img.delayMs));
    }
    // Place each object on a canvas of the movie's size.
    const placed: ImageBitmap[] = [];
    for (let i = 0; i < bitmaps.length; i++) {
        const canvas = new OffscreenCanvas(width || bitmaps[i].width, height || bitmaps[i].height);
        canvas.getContext('2d')?.drawImage(bitmaps[i], file.images[i].x, file.images[i].y);
        placed.push(canvas.transferToImageBitmap());
    }
    return {
        bitmaps: placed, delays, width: width || placed[0]?.width || 0, height: height || placed[0]?.height || 0,
        info: [['Format', file.format], ...file.info],
        notes: file.unapplied.map(([k, n]) => `${k} ×${n}`),
    };
}

export async function decodeIvf(b: Uint8Array): Promise<Frames> {
    const ivf = parseIvf(b);
    const info: [string, string][] = [
        ['FourCC', ivf.fourcc], ['Size', `${ivf.width} × ${ivf.height}`], ['Frames', String(ivf.frames.length)],
        ['Time base', `${ivf.timebaseNum}/${ivf.timebaseDen}`],
    ];
    if (!ivf.codec) return { bitmaps: [], delays: [], width: ivf.width, height: ivf.height, info, notes: [ivf.fourcc] };
    if (typeof VideoDecoder === 'undefined') return { bitmaps: [], delays: [], width: ivf.width, height: ivf.height, info, notes: ['WebCodecs'] };
    const config = { codec: ivf.codec, codedWidth: ivf.width, codedHeight: ivf.height };
    const support = await VideoDecoder.isConfigSupported(config).catch(() => null);
    if (!support?.supported) return { bitmaps: [], delays: [], width: ivf.width, height: ivf.height, info, notes: [ivf.codec] };
    const limit = Math.min(ivf.frames.length, MAX_IVF_FRAMES, Math.floor(MAX_IVF_PIXELS / Math.max(1, ivf.width * ivf.height)));
    const bitmaps: ImageBitmap[] = [];
    const pending: Promise<void>[] = [];
    const decoder = new VideoDecoder({
        output: (frame) => { pending.push(createImageBitmap(frame).then((bm) => { bitmaps.push(bm); }).finally(() => frame.close())); },
        error: () => undefined,
    });
    decoder.configure(config);
    for (let i = 0; i < limit; i++) {
        const f = ivf.frames[i];
        decoder.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: f.pts * 1000, data: b.subarray(f.offset, f.offset + f.size) }));
    }
    await decoder.flush().catch(() => undefined);
    await Promise.all(pending);
    decoder.close();
    return {
        bitmaps, delays: bitmaps.map(() => Math.max(10, ivf.frameSeconds * 1000)), width: ivf.width, height: ivf.height, info,
        notes: ivf.frames.length > limit ? [`${ivf.frames.length - limit}`] : [],
    };
}
