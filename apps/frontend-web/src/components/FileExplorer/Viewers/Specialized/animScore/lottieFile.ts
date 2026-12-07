import { gunzipSync, strFromU8, unzipSync, type Unzipped } from 'fflate';

export interface LottieInfo {
    width: number;
    height: number;
    fps: number;
    /** Frames from the in point to the out point. */
    frames: number;
    layers: number;
    assets: number;
    version: string;
    name: string;
}

export interface LottieAnimation {
    id: string;
    data: Record<string, unknown>;
    info: LottieInfo;
}

export class LottieError extends Error {}

/** A dotLottie may hold many animations and their images; this is the most it may unpack to. */
const MAX_UNZIPPED_BYTES = 128 * 1024 * 1024;
const MAX_SIDE = 16384;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/** The facts of a parsed Lottie object, or null when it is not one (the numbers have to make an animation). */
function describe(data: Record<string, unknown>): LottieInfo | null {
    const fps = num(data.fr);
    const ip = num(data.ip);
    const op = num(data.op);
    const width = num(data.w);
    const height = num(data.h);
    if (!Array.isArray(data.layers)) return null;
    if (![fps, ip, op, width, height].every(Number.isFinite)) return null;
    if (fps <= 0 || op <= ip || width <= 0 || height <= 0 || width > MAX_SIDE || height > MAX_SIDE) return null;
    return {
        width,
        height,
        fps,
        frames: op - ip,
        layers: data.layers.length,
        assets: Array.isArray(data.assets) ? data.assets.length : 0,
        version: typeof data.v === 'string' ? data.v : '',
        name: typeof data.nm === 'string' ? data.nm : '',
    };
}

function parseAnimation(id: string, text: string): LottieAnimation {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new LottieError('json');
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new LottieError('shape');
    const record = data as Record<string, unknown>;
    const info = describe(record);
    if (!info) throw new LottieError('shape');
    return { id, data: record, info };
}

const IMAGE_MIME: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
};

function toDataUri(bytes: Uint8Array, mime: string): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(binary)}`;
}

/** An image file of a dotLottie is looked up by its name in `images/` (v1) or `i/` (v2), and embedded into the animation that points at it. */
function embedImages(data: Record<string, unknown>, files: Unzipped): void {
    if (!Array.isArray(data.assets)) return;
    for (const asset of data.assets) {
        if (typeof asset !== 'object' || asset === null) continue;
        const a = asset as Record<string, unknown>;
        if (typeof a.p !== 'string' || a.e === 1) continue;
        const file = a.p.split('/').pop() ?? '';
        const bytes = files[`images/${file}`] ?? files[`i/${file}`];
        if (!bytes) continue;
        const mime = IMAGE_MIME[file.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/png';
        a.u = '';
        a.p = toDataUri(bytes, mime);
        a.e = 1;
    }
}

/** The animations of a `.lottie` (a zip with `manifest.json`, `animations/<id>.json` or v2's `a/<id>.json`, and images). */
function readDotLottie(bytes: Uint8Array): LottieAnimation[] {
    let total = 0;
    let files: Unzipped;
    try {
        files = unzipSync(bytes, {
            filter: (file) => {
                total += file.originalSize;
                if (total > MAX_UNZIPPED_BYTES) throw new LottieError('large');
                return /\.(json|png|jpe?g|webp|gif|svg)$/i.test(file.name);
            },
        });
    } catch (e) {
        throw e instanceof LottieError ? e : new LottieError('zip');
    }
    const ids: string[] = [];
    if (files['manifest.json']) {
        try {
            const manifest = JSON.parse(strFromU8(files['manifest.json'])) as { animations?: { id?: unknown }[] };
            for (const a of manifest.animations ?? []) if (typeof a.id === 'string') ids.push(a.id);
        } catch {
            // A damaged manifest only loses the order; the animation files are found by their folder.
        }
    }
    for (const name of Object.keys(files).sort()) {
        const m = /^(?:animations|a)\/([^/]+)\.json$/.exec(name);
        if (m && !ids.includes(m[1])) ids.push(m[1]);
    }
    const out: LottieAnimation[] = [];
    for (const id of ids) {
        const raw = files[`animations/${id}.json`] ?? files[`a/${id}.json`];
        if (!raw) continue;
        try {
            const animation = parseAnimation(id, strFromU8(raw));
            embedImages(animation.data, files);
            out.push(animation);
        } catch {
            // One damaged animation does not hide the others.
        }
    }
    if (out.length === 0) throw new LottieError('empty');
    return out;
}

/** A Telegram sticker (`.tgs`) is a Lottie JSON under gzip; the gzip trailer's own size says what it unpacks to, so a bomb is refused before it is inflated. */
function gunzipSticker(bytes: Uint8Array): Uint8Array {
    if (bytes.length < 18) throw new LottieError('shape');
    const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    if (size > MAX_UNZIPPED_BYTES) throw new LottieError('large');
    try {
        return gunzipSync(bytes);
    } catch {
        throw new LottieError('shape');
    }
}

/** The animations in a `.json` (one), a `.tgs` (gzip, told by its 1f 8b head) or a `.lottie` file. Throws `LottieError` whose message says why not. */
export function readLottie(bytes: Uint8Array, dotLottie: boolean): LottieAnimation[] {
    if (dotLottie) return readDotLottie(bytes);
    const json = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSticker(bytes) : bytes;
    return [parseAnimation('', new TextDecoder('utf-8').decode(json))];
}
