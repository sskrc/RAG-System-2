/**
 * An SVGA file as the player library takes it. The library's own loader decodes the protobuf with
 * protobufjs, which builds its decoder with `new Function` and so fails under the page's CSP; this reads
 * the same bytes by hand (the wire format of svga.proto, version 2.x) or, for 1.x, from the zip's
 * `movie.spec`. The result is what the library's loader hands to its `VideoEntity`.
 */
import { strFromU8, unzipSync, unzlibSync } from 'fflate';

export class SvgaError extends Error {}

/** What a decoded file may expand to. */
const MAX_INFLATED_BYTES = 96 * 1024 * 1024;
const MAX_SPRITES = 20000;
const MAX_FRAME_ENTRIES = 1_000_000;

class Reader {
    pos = 0;
    private readonly view: DataView;
    constructor(private readonly buf: Uint8Array) {
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    get done(): boolean {
        return this.pos >= this.buf.length;
    }
    varint(): number {
        let result = 0;
        let scale = 1;
        for (let i = 0; i < 10; i++) {
            if (this.pos >= this.buf.length) throw new SvgaError('cut');
            const b = this.buf[this.pos++];
            result += (b & 0x7f) * scale;
            if ((b & 0x80) === 0) return result;
            scale *= 128;
        }
        throw new SvgaError('varint');
    }
    float(): number {
        if (this.pos + 4 > this.buf.length) throw new SvgaError('cut');
        const v = this.view.getFloat32(this.pos, true);
        this.pos += 4;
        return v;
    }
    bytes(): Uint8Array {
        const n = this.varint();
        if (this.pos + n > this.buf.length) throw new SvgaError('cut');
        const out = this.buf.subarray(this.pos, this.pos + n);
        this.pos += n;
        return out;
    }
    sub(): Reader {
        return new Reader(this.bytes());
    }
    text(): string {
        return strFromU8(this.bytes());
    }
    skip(wire: number): void {
        if (wire === 0) this.varint();
        else if (wire === 1) this.pos += 8;
        else if (wire === 2) this.bytes();
        else if (wire === 5) this.pos += 4;
        else throw new SvgaError('wire');
        if (this.pos > this.buf.length) throw new SvgaError('cut');
    }
}

/** Calls `field(number, wireType)` for each field; it returns true when it read the value, else the value is skipped. */
function eachField(r: Reader, field: (id: number, wire: number) => boolean): void {
    while (!r.done) {
        const tag = r.varint();
        const wire = tag % 8;
        if (!field(Math.floor(tag / 8), wire)) r.skip(wire);
    }
}

/** A message of floats numbered from 1, under the names given. */
function floats<K extends string>(r: Reader, names: readonly K[]): Record<K, number> {
    const out = {} as Record<K, number>;
    for (const n of names) out[n] = 0;
    eachField(r, (id, wire) => {
        if (wire !== 5 || id < 1 || id > names.length) return false;
        out[names[id - 1]] = r.float();
        return true;
    });
    return out;
}

const RGBA = ['r', 'g', 'b', 'a'] as const;
const TRANSFORM = ['a', 'b', 'c', 'd', 'tx', 'ty'] as const;
const LAYOUT = ['x', 'y', 'width', 'height'] as const;
const RECT = ['x', 'y', 'width', 'height', 'cornerRadius'] as const;
const ELLIPSE = ['x', 'y', 'radiusX', 'radiusY'] as const;

function style(r: Reader): Record<string, unknown> {
    const s: Record<string, unknown> = {};
    eachField(r, (id, wire) => {
        if (id === 1 && wire === 2) s.fill = floats(r.sub(), RGBA);
        else if (id === 2 && wire === 2) s.stroke = floats(r.sub(), RGBA);
        else if (wire === 5 && id >= 3 && id <= 9) {
            s[['strokeWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashI', 'lineDashII', 'lineDashIII'][id - 3]] = r.float();
        } else if (wire === 0 && (id === 4 || id === 5)) s[id === 4 ? 'lineCap' : 'lineJoin'] = r.varint();
        else return false;
        return true;
    });
    return s;
}

function shape(r: Reader): Record<string, unknown> {
    const s: Record<string, unknown> = { type: 0 };
    eachField(r, (id, wire) => {
        if (id === 1 && wire === 0) s.type = r.varint();
        else if (id === 2 && wire === 2) {
            const sub = r.sub();
            let d = '';
            eachField(sub, (i, w) => (i === 1 && w === 2 ? ((d = sub.text()), true) : false));
            s.shape = { d };
        } else if (id === 3 && wire === 2) s.rect = floats(r.sub(), RECT);
        else if (id === 4 && wire === 2) s.ellipse = floats(r.sub(), ELLIPSE);
        else if (id === 10 && wire === 2) s.styles = style(r.sub());
        else if (id === 11 && wire === 2) s.transform = floats(r.sub(), TRANSFORM);
        else return false;
        return true;
    });
    return s;
}

function frame(r: Reader): Record<string, unknown> {
    const f: Record<string, unknown> = { alpha: 0, shapes: [] as unknown[] };
    eachField(r, (id, wire) => {
        if (id === 1 && wire === 5) f.alpha = r.float();
        else if (id === 2 && wire === 2) f.layout = floats(r.sub(), LAYOUT);
        else if (id === 3 && wire === 2) f.transform = floats(r.sub(), TRANSFORM);
        else if (id === 4 && wire === 2) f.clipPath = r.text();
        else if (id === 5 && wire === 2) (f.shapes as unknown[]).push(shape(r.sub()));
        else return false;
        return true;
    });
    return f;
}

const toBase64 = (bytes: Uint8Array): string => {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
};

/** What `SVGA.Parser.load` takes in place of a URL in the vendored copy of the library (public/libs/svga/README.md). */
export interface SvgaMovie {
    ver: string;
    movie: Record<string, unknown>;
    images: Record<string, string>;
}

function decodeMovie(raw: Uint8Array): SvgaMovie {
    const root = new Reader(raw);
    const sprites: Record<string, unknown>[] = [];
    const images: Record<string, string> = {};
    const params = { viewBoxWidth: 0, viewBoxHeight: 0, fps: 20, frames: 0 };
    let frameEntries = 0;
    eachField(root, (id, wire) => {
        if (wire !== 2) return false;
        if (id === 2) {
            const r = root.sub();
            eachField(r, (i, w) => {
                if (i === 1 && w === 5) params.viewBoxWidth = r.float();
                else if (i === 2 && w === 5) params.viewBoxHeight = r.float();
                else if (i === 3 && w === 0) params.fps = r.varint();
                else if (i === 4 && w === 0) params.frames = r.varint();
                else return false;
                return true;
            });
        } else if (id === 3) {
            const r = root.sub();
            let key = '';
            let value: Uint8Array = new Uint8Array(0);
            eachField(r, (i, w) => {
                if (w !== 2) return false;
                if (i === 1) key = r.text();
                else if (i === 2) value = r.bytes();
                else return false;
                return true;
            });
            images[key] = toBase64(value);
        } else if (id === 4) {
            if (sprites.length >= MAX_SPRITES) throw new SvgaError('large');
            const r = root.sub();
            const sprite: Record<string, unknown> = { imageKey: '', matteKey: '', frames: [] as unknown[] };
            eachField(r, (i, w) => {
                if (w !== 2) return false;
                if (i === 1) sprite.imageKey = r.text();
                else if (i === 3) sprite.matteKey = r.text();
                else if (i === 2) {
                    if (++frameEntries > MAX_FRAME_ENTRIES) throw new SvgaError('large');
                    (sprite.frames as unknown[]).push(frame(r.sub()));
                } else return false;
                return true;
            });
            sprites.push(sprite);
        } else return false;
        return true;
    });
    if (params.viewBoxWidth <= 0 || params.viewBoxHeight <= 0 || params.frames <= 0) throw new SvgaError('params');
    return {
        ver: '2.0',
        images,
        movie: {
            movie: { viewBox: { width: params.viewBoxWidth, height: params.viewBoxHeight }, fps: params.fps, frames: params.frames },
            sprites,
        },
    };
}

/** SVGA 1.x is a zip of `movie.spec` (JSON) and one PNG per image key. */
function decodeZip(bytes: Uint8Array): SvgaMovie {
    const files = unzipSync(bytes, { filter: (f) => f.originalSize <= MAX_INFLATED_BYTES && /^(movie\.spec|.*\.png)$/.test(f.name) });
    const spec = files['movie.spec'];
    if (!spec) throw new SvgaError('zip');
    const parsed = JSON.parse(strFromU8(spec)) as { images?: Record<string, string>; movie?: unknown };
    if (typeof parsed !== 'object' || parsed === null || !parsed.movie) throw new SvgaError('zip');
    const images: Record<string, string> = {};
    for (const [key, name] of Object.entries(parsed.images ?? {})) {
        const png = files[`${name}.png`];
        if (png) images[key] = toBase64(png);
    }
    return { ver: '1.0', movie: parsed as Record<string, unknown>, images };
}

/** Decodes the bytes of an `.svga` file. Throws `SvgaError` (message: why) when they are not one. */
export function decodeSvga(bytes: Uint8Array): SvgaMovie {
    try {
        if (bytes[0] === 0x50 && bytes[1] === 0x4b) return decodeZip(bytes);
        // Room for one byte over the limit: the call returns what fits without saying that more came.
        const inflated = unzlibSync(bytes, { out: new Uint8Array(MAX_INFLATED_BYTES + 1) });
        if (inflated.length > MAX_INFLATED_BYTES) throw new SvgaError('large');
        return decodeMovie(inflated);
    } catch (e) {
        throw e instanceof SvgaError ? e : new SvgaError('format');
    }
}

export interface SvgaInfo {
    width: number;
    height: number;
    fps: number;
    frames: number;
    sprites: number;
    images: number;
    version: string;
}

/** What the viewer's panel says of a decoded file, read the way the player library reads it. */
export function svgaInfo(m: SvgaMovie): SvgaInfo {
    const head = (m.movie.movie ?? {}) as { viewBox?: { width?: unknown; height?: unknown }; fps?: unknown; frames?: unknown };
    const num = (v: unknown): number => parseFloat(String(v)) || 0;
    return {
        width: num(head.viewBox?.width),
        height: num(head.viewBox?.height),
        fps: Math.round(num(head.fps)) || 20,
        frames: Math.round(num(head.frames)),
        sprites: Array.isArray(m.movie.sprites) ? m.movie.sprites.length : 0,
        images: Object.keys(m.images).length,
        version: m.ver,
    };
}
