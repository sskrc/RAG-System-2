import { CHANNEL_TINTS, BLUE_TINT, GREEN_TINT, RED_TINT } from './palette';
import { decodeJpeg } from './jpeg';
import { MicroscopyError, checkPlane, samplesOf, u32, u64, viewOf, type ByteSource, type InfoRows, type MicroChannel, type MicroFile, type MicroPlane, type MicroSeries } from './types';
import { parseXml } from './xml';

// Zeiss .czi (ZISRAW): segments of a 16 byte id, two sizes and their data.
// The file header names the directory (a list of sub-blocks: which channel,
// Z, time, scene and where in the plane each is) and the XML metadata. A
// plane is cut from its sub-blocks; a mosaic scene is stitched from tiles.
// Read: uncompressed and JPEG sub-blocks. LZW, JPEG XR and Zstd are named in
// the error rather than drawn wrongly.

const SEGMENT_HEADER = 32;
const MAX_TILES_PER_PLANE = 256;

const ID = (b: Uint8Array, o: number) => new TextDecoder().decode(b.subarray(o, o + 16)).replace(/\0+$/, '');

const looksLikeCzi = (head: Uint8Array): boolean => head.length >= 10 && new TextDecoder().decode(head.subarray(0, 10)) === 'ZISRAWFILE';

interface Dim { start: number; size: number; stored: number }
interface Entry {
    pixelType: number;
    position: number;
    compression: number;
    pyramid: number;
    dims: Record<string, Dim>;
    /** Bytes of the directory entry as stored (the sub-block repeats it). */
    entryBytes: number;
}

/** Per pixel type: components, bytes per component, sample kind. */
const PIXEL_TYPES: Record<number, { comps: number; bytes: number; kind: 'u' | 'i' | 'f'; bgr: boolean; name: string }> = {
    0: { comps: 1, bytes: 1, kind: 'u', bgr: false, name: 'Gray8' },
    1: { comps: 1, bytes: 2, kind: 'u', bgr: false, name: 'Gray16' },
    2: { comps: 1, bytes: 4, kind: 'f', bgr: false, name: 'Gray32Float' },
    3: { comps: 3, bytes: 1, kind: 'u', bgr: true, name: 'Bgr24' },
    4: { comps: 3, bytes: 2, kind: 'u', bgr: true, name: 'Bgr48' },
    8: { comps: 3, bytes: 4, kind: 'f', bgr: true, name: 'Bgr96Float' },
    12: { comps: 1, bytes: 4, kind: 'i', bgr: false, name: 'Gray32' },
};

const COMPRESSION_NAMES: Record<number, string> = { 1: 'JPEG', 2: 'LZW', 4: 'JPEG XR', 5: 'Zstd', 6: 'Zstd with hi-lo packing' };

async function segment(src: ByteSource, position: number, expected: string): Promise<{ used: number; data: Uint8Array }> {
    const h = await src.read(position, SEGMENT_HEADER);
    if (ID(h, 0) !== expected) throw new MicroscopyError('NOT_FORMAT', `CZI segment ${expected} at ${position}`);
    const used = u64(h, 24) || u64(h, 16);
    if (position + SEGMENT_HEADER + used > src.size) throw new MicroscopyError('TRUNCATED', expected);
    return { used, data: await src.read(position + SEGMENT_HEADER, used) };
}

function parseEntry(d: Uint8Array, at: number): Entry {
    const dv = viewOf(d);
    const dimCount = dv.getInt32(at + 28, true);
    const dims: Record<string, Dim> = {};
    for (let i = 0; i < dimCount; i++) {
        const o = at + 32 + i * 20;
        const key = String.fromCharCode(d[o]);
        dims[key] = { start: dv.getInt32(o + 4, true), size: dv.getInt32(o + 8, true), stored: dv.getInt32(o + 16, true) };
    }
    return {
        pixelType: dv.getInt32(at + 2, true),
        position: u64(d, at + 6),
        compression: dv.getInt32(at + 18, true),
        pyramid: d[at + 22],
        dims,
        entryBytes: 32 + dimCount * 20,
    };
}

const unique = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);

export async function openCzi(src: ByteSource): Promise<MicroFile> {
    const head = await src.read(0, SEGMENT_HEADER + 80);
    if (!looksLikeCzi(head)) throw new MicroscopyError('NOT_FORMAT', 'CZI');
    const dirPos = u64(head, SEGMENT_HEADER + 52);
    const metaPos = u64(head, SEGMENT_HEADER + 60);
    const major = u32(head, SEGMENT_HEADER);

    const dir = await segment(src, dirPos, 'ZISRAWDIRECTORY');
    const count = u32(dir.data, 0);
    const entries: Entry[] = [];
    for (let at = 128; entries.length < count && at + 32 <= dir.data.length;) {
        const e = parseEntry(dir.data, at);
        entries.push(e);
        at += e.entryBytes;
    }
    const base = entries.filter((e) => e.pyramid === 0 && e.dims.X && e.dims.Y);
    if (base.length === 0) throw new MicroscopyError('UNSUPPORTED', 'no image sub-blocks in this CZI');
    const type = PIXEL_TYPES[base[0].pixelType];
    if (!type) throw new MicroscopyError('UNSUPPORTED', `pixel type ${base[0].pixelType}`);

    // Metadata: channel names and colours, pixel size.
    const rows: InfoRows = [['Version', `ZISRAW ${major}`]];
    let channelDocs: { name: string; color: number | null }[] = [];
    try {
        const meta = await segment(src, metaPos, 'ZISRAWMETADATA');
        const xmlSize = u32(meta.data, 0);
        const doc = parseXml(new TextDecoder().decode(meta.data.subarray(256, 256 + xmlSize)));
        const text = (sel: string) => doc.querySelector(sel)?.textContent?.trim() ?? '';
        const scale = (axis: string) => Number(doc.querySelector(`Scaling > Items > Distance[Id="${axis}"] > Value`)?.textContent ?? '0');
        const sx = scale('X'), sy = scale('Y'), sz = scale('Z');
        if (sx > 0) rows.push(['Pixel size', `${(sx * 1e6).toPrecision(4)} x ${(sy * 1e6).toPrecision(4)}${sz > 0 ? ` x ${(sz * 1e6).toPrecision(4)}` : ''} um`]);
        const objective = text('Objectives Objective ObjectiveName') || doc.querySelector('Objectives Objective')?.getAttribute('Name') || '';
        if (objective) rows.push(['Objective', objective]);
        const when = text('Image > AcquisitionDateAndTime') || text('Information > Document > CreationDate');
        if (when) rows.push(['Acquired', when]);
        const author = text('Information > User > UserName');
        if (author) rows.push(['User', author]);
        const app = text('Information > Application > Name');
        if (app) rows.push(['Software', `${app} ${text('Information > Application > Version')}`.trim()]);
        channelDocs = Array.from(doc.querySelectorAll('Dimensions > Channels > Channel')).map((c) => {
            const color = c.querySelector('Color')?.textContent?.trim() ?? '';
            const rgb = /^#?[0-9a-f]{6,8}$/i.test(color) ? parseInt(color.replace('#', '').slice(-6), 16) : null;
            return { name: c.getAttribute('Name') ?? c.querySelector('Fluor')?.textContent ?? '', color: rgb };
        });
    } catch {
        // The pixels are readable without the metadata.
    }

    const cValues = unique(base.map((e) => e.dims.C?.start ?? 0));
    const zValues = unique(base.map((e) => e.dims.Z?.start ?? 0));
    const tValues = unique(base.map((e) => e.dims.T?.start ?? 0));
    const sValues = unique(base.map((e) => e.dims.S?.start ?? 0));
    const rgbNames = ['Red', 'Green', 'Blue'];
    const rgbTints = [RED_TINT, GREEN_TINT, BLUE_TINT];
    const channels: MicroChannel[] = type.comps === 3
        ? cValues.flatMap((_, i) => rgbNames.map((n, k) => ({ name: cValues.length > 1 ? `${channelDocs[i]?.name || `C${i + 1}`} ${n}` : n, color: rgbTints[k] })))
        : cValues.map((_, i) => ({ name: channelDocs[i]?.name || `C${i + 1}`, color: channelDocs[i]?.color ?? (cValues.length === 1 ? null : CHANNEL_TINTS[i % CHANNEL_TINTS.length]) }));
    const bits = type.bytes * 8;

    const series: MicroSeries[] = sValues.map((sv) => {
        const inScene = base.filter((e) => (e.dims.S?.start ?? 0) === sv);
        const x0 = Math.min(...inScene.map((e) => e.dims.X.start)), y0 = Math.min(...inScene.map((e) => e.dims.Y.start));
        const width = Math.max(...inScene.map((e) => e.dims.X.start + e.dims.X.size)) - x0;
        const height = Math.max(...inScene.map((e) => e.dims.Y.start + e.dims.Y.size)) - y0;
        const sceneRows: InfoRows = [];
        const tiles = inScene.length / Math.max(1, cValues.length * zValues.length * tValues.length);
        if (tiles > 1.5) sceneRows.push(['Tiles', `${Math.round(tiles)} per plane, stitched`]);
        return {
            name: sValues.length > 1 ? `Scene ${sv + 1}` : 'CZI',
            width, height, sizeC: channels.length, sizeZ: zValues.length, sizeT: tValues.length, channels, bits, zLabel: 'z' as const,
            info: sv === sValues[0] ? [...rows, ...sceneRows] : sceneRows,
            plane: async (c, z, t) => {
                checkPlane(width, height, type.bytes);
                const ci = type.comps === 3 ? Math.floor(c / 3) : c;
                const comp = type.comps === 3 ? c % 3 : 0;
                const wanted = inScene.filter((e) => (e.dims.C?.start ?? 0) === cValues[ci] && (e.dims.Z?.start ?? 0) === zValues[z] && (e.dims.T?.start ?? 0) === tValues[t]);
                if (wanted.length === 0) throw new MicroscopyError('TRUNCATED', `plane ${c}/${z}/${t}`);
                if (wanted.length > MAX_TILES_PER_PLANE) throw new MicroscopyError('TOO_LARGE', `${wanted.length} tiles in one plane`);
                const out = type.kind === 'f' ? new Float32Array(width * height) : type.kind === 'i' ? new Int32Array(width * height) : type.bytes === 2 ? new Uint16Array(width * height) : new Uint8Array(width * height);
                for (let i = 0; i < wanted.length; i += 8) {
                    const tiles = await Promise.all(wanted.slice(i, i + 8).map((e) => readTile(src, e, comp)));
                    tiles.forEach((tile, k) => {
                        const e = wanted[i + k];
                        const dx = e.dims.X.start - x0, dy = e.dims.Y.start - y0;
                        for (let row = 0; row < tile.height && dy + row < height; row++) {
                            if (dy + row < 0) continue;
                            const from = row * tile.width;
                            const n = Math.min(tile.width, width - dx);
                            if (n > 0 && dx >= 0) out.set(tile.data.subarray(from, from + n), (dy + row) * width + dx);
                        }
                    });
                }
                return { width, height, data: out };
            },
        };
    });
    return { format: 'Zeiss CZI', info: [], series };
}

/** One component of one sub-block as a plane of its own size. */
async function readTile(src: ByteSource, e: Entry, comp: number): Promise<MicroPlane> {
    const type = PIXEL_TYPES[e.pixelType];
    if (!type) throw new MicroscopyError('UNSUPPORTED', `pixel type ${e.pixelType}`);
    const w = e.dims.X.stored || e.dims.X.size, h = e.dims.Y.stored || e.dims.Y.size;
    checkPlane(w, h, type.bytes * type.comps);
    const header = await src.read(e.position, SEGMENT_HEADER + 16);
    const metadataSize = u32(header, SEGMENT_HEADER);
    const dataSize = u64(header, SEGMENT_HEADER + 8);
    const dataAt = e.position + SEGMENT_HEADER + Math.max(256, 16 + e.entryBytes) + metadataSize;
    if (dataAt + dataSize > src.size) throw new MicroscopyError('TRUNCATED', 'CZI sub-block');
    const data = await src.read(dataAt, dataSize);
    if (e.compression === 1) {
        const img = await decodeJpeg(data);
        const out = new Uint8Array(img.width * img.height);
        const channel = type.comps === 3 ? 2 - comp : 0;
        for (let i = 0; i < out.length; i++) out[i] = img.rgba[i * 4 + channel];
        return { width: img.width, height: img.height, data: out };
    }
    if (e.compression !== 0) throw new MicroscopyError('UNSUPPORTED', `${COMPRESSION_NAMES[e.compression] ?? `compression ${e.compression}`} sub-blocks`);
    if (data.length < w * h * type.comps * type.bytes) throw new MicroscopyError('TRUNCATED', 'CZI pixel data');
    const all = samplesOf(data, w * h * type.comps, type.kind, type.bytes);
    if (type.comps === 1) return { width: w, height: h, data: all };
    const pick = type.bgr ? 2 - comp : comp;
    const one = new (all.constructor as new (n: number) => typeof all)(w * h);
    for (let i = 0; i < w * h; i++) one[i] = all[i * type.comps + pick];
    return { width: w, height: h, data: one };
}
