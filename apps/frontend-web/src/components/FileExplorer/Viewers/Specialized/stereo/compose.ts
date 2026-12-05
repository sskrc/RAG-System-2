// The two eyes of a stereo pair, each a canvas, put together for viewing.

export type StereoMode = 'parallel' | 'cross' | 'anaglyph' | 'left' | 'right';

const MAX_EYE_SIDE = 1800;

const newCanvas = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, w);
    c.height = Math.max(1, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas unavailable');
    return [c, ctx];
};

/** One eye: the image (or a part of it) drawn at no more than MAX_EYE_SIDE. */
export const eyeFrom = (img: CanvasImageSource & { width: number; height: number }, sx: number, sy: number, sw: number, sh: number): HTMLCanvasElement => {
    const k = Math.min(1, MAX_EYE_SIDE / Math.max(sw, sh, 1));
    const [c, ctx] = newCanvas(Math.round(sw * k), Math.round(sh * k));
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
};

export const composeStereo = (mode: StereoMode, left: HTMLCanvasElement, right: HTMLCanvasElement): HTMLCanvasElement => {
    if (mode === 'left') return left;
    if (mode === 'right') return right;
    if (mode === 'parallel' || mode === 'cross') {
        const [a, b] = mode === 'parallel' ? [left, right] : [right, left];
        const [c, ctx] = newCanvas(a.width + b.width, Math.max(a.height, b.height));
        ctx.drawImage(a, 0, 0);
        ctx.drawImage(b, a.width, 0);
        return c;
    }
    // Red-cyan: the left eye's luminance in red, the right eye's green and blue.
    const [c, ctx] = newCanvas(left.width, left.height);
    const [r, rctx] = newCanvas(left.width, left.height);
    rctx.drawImage(right, 0, 0, left.width, left.height);
    ctx.drawImage(left, 0, 0);
    const l = ctx.getImageData(0, 0, c.width, c.height);
    const rr = rctx.getImageData(0, 0, r.width, r.height);
    for (let i = 0; i < l.data.length; i += 4) {
        const red = 0.7 * l.data[i + 1] + 0.3 * l.data[i + 2];
        l.data[i] = red;
        l.data[i + 1] = rr.data[i + 1];
        l.data[i + 2] = rr.data[i + 2];
    }
    ctx.putImageData(l, 0, 0);
    return c;
};
