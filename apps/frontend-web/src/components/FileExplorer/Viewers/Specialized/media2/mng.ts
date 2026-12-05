import { crc32 } from '../gameAsset/binary';

// MNG (`.mng`) and JNG (`.jng`): chunk streams like PNG. Each image object in the
// stream (a PNG from IHDR to IEND, or a JNG from JHDR to IEND) is handed back as
// bytes the browser can decode; the animation is the objects in order, with the
// delay of the FRAM chunk in force. Delta images (DHDR), clones, moves and loops
// are counted, not applied.

export interface MngImage {
    kind: 'png' | 'jng';
    /** A standalone PNG (kind 'png'). */
    png?: Uint8Array;
    /** A JNG's parts (kind 'jng'). */
    jng?: { width: number; height: number; colorType: number; sampleDepth: number; jpeg: Uint8Array; alphaPng?: Uint8Array; alphaJpeg?: Uint8Array };
    x: number;
    y: number;
    delayMs: number;
}

export interface MngFile {
    format: 'MNG' | 'JNG';
    width: number;
    height: number;
    ticksPerSecond: number;
    images: MngImage[];
    /** Chunk types seen that this reader does not apply, with counts. */
    unapplied: [string, number][];
    info: [string, string][];
}

const MAX_IMAGES = 500;
/** A frame's delay when the file does not give a tick rate. */
const DEFAULT_DELAY_MS = 100;
const MAX_CHUNKS = 200_000;

const SIGNATURE_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const type4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

interface Chunk { type: string; start: number; end: number; data: Uint8Array }

function chunks(b: Uint8Array): Chunk[] {
    const out: Chunk[] = [];
    let p = 8;
    while (p + 12 <= b.length && out.length < MAX_CHUNKS) {
        const len = be32(b, p);
        if (len > 0x7fffffff || p + 12 + len > b.length) break;
        out.push({ type: type4(b, p + 4), start: p, end: p + 12 + len, data: b.subarray(p + 8, p + 8 + len) });
        p += 12 + len;
    }
    return out;
}

const concat = (parts: Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((a, c) => a + c.length, 0));
    let o = 0;
    for (const c of parts) { out.set(c, o); o += c.length; }
    return out;
};

function chunkBytes(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

const standalonePng = (list: Chunk[], b: Uint8Array): Uint8Array =>
    concat([Uint8Array.from(SIGNATURE_PNG), ...list.map((c) => b.subarray(c.start, c.end))]);

export function parseMng(b: Uint8Array): MngFile {
    const jngOnly = b[1] === 0x4a;
    if (b.length < 20 || (b[0] !== 0x8a && b[0] !== 0x8b) || b[1] !== (jngOnly ? 0x4a : 0x4d) || b[2] !== (jngOnly ? 0x4e : 0x4e)) throw new Error('not an MNG or JNG file');
    const list = chunks(b);
    const unapplied = new Map<string, number>();
    const images: MngImage[] = [];
    let width = 0;
    let height = 0;
    let ticks = 0;
    let delayTicks = 1;
    let pending: { x: number; y: number } = { x: 0, y: 0 };
    const info: [string, string][] = [];
    for (let i = 0; i < list.length && images.length < MAX_IMAGES; i++) {
        const c = list[i];
        const d = c.data;
        if (c.type === 'MHDR' && d.length >= 28) {
            width = be32(d, 0);
            height = be32(d, 4);
            ticks = be32(d, 8);
            info.push(['Layers', String(be32(d, 12))], ['Frames', String(be32(d, 16))], ['Play time (ticks)', String(be32(d, 20))], ['Profile', `0x${be32(d, 24).toString(16)}`]);
        } else if (c.type === 'FRAM') {
            // frame_mode, name (NUL), then four change flags and the values they announce.
            let q = 1;
            while (q < d.length && d[q] !== 0) q++;
            q++;
            if (q + 4 <= d.length && d[q] > 0 && q + 4 + 4 <= d.length) delayTicks = be32(d, q + 4);
        } else if (c.type === 'DEFI' && d.length >= 12) {
            pending = { x: be32(d, 4) | 0, y: be32(d, 8) | 0 };
        } else if (c.type === 'IHDR' || c.type === 'JHDR') {
            let j = i;
            while (j < list.length && list[j].type !== 'IEND') j++;
            const object = list.slice(i, j + 1);
            if (c.type === 'IHDR') {
                if (!width) { width = be32(d, 0); height = be32(d, 4); }
                images.push({ kind: 'png', png: standalonePng(object, b), ...pending, delayMs: ticks ? (delayTicks * 1000) / ticks : DEFAULT_DELAY_MS });
            } else {
                const jw = be32(d, 0);
                const jh = be32(d, 4);
                const colorType = d[8];
                const sampleDepth = d[9];
                const alphaDepth = d[12];
                const alphaMethod = d[13];
                if (!width) { width = jw; height = jh; }
                const jpeg = concat(object.filter((o) => o.type === 'JDAT').map((o) => o.data));
                const idats = object.filter((o) => o.type === 'IDAT');
                const jdaa = object.filter((o) => o.type === 'JDAA');
                const jng: NonNullable<MngImage['jng']> = { width: jw, height: jh, colorType, sampleDepth, jpeg };
                if (colorType >= 12 && alphaMethod === 0 && idats.length) {
                    const ihdr = new Uint8Array(13);
                    const dv = new DataView(ihdr.buffer);
                    dv.setUint32(0, jw);
                    dv.setUint32(4, jh);
                    ihdr[8] = alphaDepth;
                    ihdr[9] = 0;
                    ihdr[12] = d[15];
                    jng.alphaPng = concat([Uint8Array.from(SIGNATURE_PNG), chunkBytes('IHDR', ihdr), ...idats.map((o) => b.subarray(o.start, o.end)), chunkBytes('IEND', new Uint8Array(0))]);
                } else if (colorType >= 12 && alphaMethod === 8 && jdaa.length) {
                    jng.alphaJpeg = concat(jdaa.map((o) => o.data));
                }
                images.push({ kind: 'jng', jng, ...pending, delayMs: ticks ? (delayTicks * 1000) / ticks : DEFAULT_DELAY_MS });
            }
            pending = { x: 0, y: 0 };
            i = j;
        } else if (['DHDR', 'CLON', 'MOVE', 'LOOP', 'ENDL', 'PAST', 'DISC', 'DROP', 'SAVE', 'SEEK', 'BACK', 'SHOW', 'TERM', 'PROM', 'FPRI', 'PPLT', 'MAGN', 'CLIP'].includes(c.type)) {
            unapplied.set(c.type, (unapplied.get(c.type) ?? 0) + 1);
        }
    }
    if (images.length === 0) throw new Error('no image in the file');
    if (!width) { width = 1; height = 1; }
    return { format: jngOnly ? 'JNG' : 'MNG', width, height, ticksPerSecond: ticks, images, unapplied: [...unapplied], info };
}
