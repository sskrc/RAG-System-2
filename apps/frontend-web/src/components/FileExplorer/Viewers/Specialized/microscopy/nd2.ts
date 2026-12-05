import { unzlibSync } from 'fflate';
import { CHANNEL_TINTS } from './palette';
import { MicroscopyError, checkPlane, samplesOf, u32, u64, viewOf, type ByteSource, type InfoRows, type MicroChannel, type MicroFile, type MicroSeries } from './types';

// Nikon .nd2 (version 3): a file of chunks, `0x0ABECEDA` + name length + data
// length + name + data, with a map of every chunk's place at the end (the last
// 40 bytes: `ND2 CHUNK MAP SIGNATURE 0000001!` and where the map is). The
// settings are "LV" records (type, name, value; a level holds counted items
// and a table of their places), the frames are `ImageDataSeq|N!` chunks.
// The first loop of an experiment varies slowest.

const CHUNK_MAGIC = 0x0abeceda;
const MAP_SIGNATURE = 'ND2 CHUNK MAP SIGNATURE 0000001!';

type LvValue = number | string | Uint8Array | LvObject;
interface LvObject { [name: string]: LvValue }

const utf16 = (b: Uint8Array, from: number, chars: number) => new TextDecoder('utf-16le').decode(b.subarray(from, from + chars * 2)).replace(/\0+$/, '');

/** Items of an LV level: `count` of them from `pos`, none read past `end`. */
function lvItems(d: Uint8Array, pos: number, end: number, count: number): LvObject {
    const dv = viewOf(d);
    const out: LvObject = {};
    for (let i = 0; i < count && pos + 2 <= end; i++) {
        const start = pos;
        const type = d[pos];
        const nameChars = d[pos + 1];
        pos += 2;
        const name = utf16(d, pos, nameChars);
        pos += nameChars * 2;
        let value: LvValue;
        switch (type) {
            case 1: value = d[pos]; pos += 1; break;
            case 2: value = dv.getInt32(pos, true); pos += 4; break;
            case 3: value = dv.getUint32(pos, true); pos += 4; break;
            case 4: value = Number(dv.getBigInt64(pos, true)); pos += 8; break;
            case 5: case 7: value = Number(dv.getBigUint64(pos, true)); pos += 8; break;
            case 6: value = dv.getFloat64(pos, true); pos += 8; break;
            case 8: {
                let e = pos;
                while (e + 1 < end && (d[e] !== 0 || d[e + 1] !== 0)) e += 2;
                value = utf16(d, pos, (e - pos) / 2);
                pos = e + 2;
                break;
            }
            case 9: {
                const n = Number(dv.getBigUint64(pos, true));
                value = d.subarray(pos + 8, pos + 8 + n);
                pos += 8 + n;
                break;
            }
            case 11: {
                const n = dv.getUint32(pos, true);
                const len = Number(dv.getBigUint64(pos + 4, true));
                value = lvItems(d, pos + 12, Math.min(end, start + len), n);
                pos = start + len + n * 8;
                break;
            }
            default: return out;
        }
        out[name] = value;
    }
    return out;
}

const asObject = (v: LvValue | undefined): LvObject | null => (v && typeof v === 'object' && !(v instanceof Uint8Array) ? v : null);
const num = (v: LvValue | undefined, fallback = 0) => (typeof v === 'number' ? v : fallback);

/** The first value named `name`, searching down through the levels. */
function findKey(o: LvObject, name: string, depth = 0): LvValue | undefined {
    if (name in o) return o[name];
    if (depth > 8) return undefined;
    for (const v of Object.values(o)) {
        const child = asObject(v);
        const hit = child ? findKey(child, name, depth + 1) : undefined;
        if (hit !== undefined) return hit;
    }
    return undefined;
}

async function readChunk(src: ByteSource, offset: number): Promise<{ name: string; data: Uint8Array }> {
    const h = await src.read(offset, 16);
    if (u32(h, 0) !== CHUNK_MAGIC) throw new MicroscopyError('NOT_FORMAT', 'ND2 chunk');
    const nameLen = u32(h, 4);
    const dataLen = u64(h, 8);
    if (nameLen > 4096 || offset + 16 + nameLen + dataLen > src.size) throw new MicroscopyError('TRUNCATED', 'ND2 chunk');
    const body = await src.read(offset + 16, nameLen + dataLen);
    return { name: new TextDecoder().decode(body.subarray(0, nameLen)).replace(/\0+$/, ''), data: body.subarray(nameLen) };
}

type Axis = 'T' | 'P' | 'Z';

/** Which axes the experiment loops run over, slowest first, when their counts add up to the frames there are. */
function loopAxes(meta: LvObject | null, frames: number): { axis: Axis; n: number }[] {
    const loops: { axis: Axis; n: number }[] = [];
    let level = asObject(meta?.SLxExperiment);
    for (let depth = 0; level && depth < 8; depth++) {
        const type = num(level.eType, -1);
        const axis: Axis | null = type === 1 || type === 8 ? 'T' : type === 2 ? 'P' : type === 4 ? 'Z' : null;
        const n = num(asObject(level.uLoopPars)?.uiCount);
        if (!axis || n < 1) return [{ axis: 'T', n: frames }];
        loops.push({ axis, n });
        const next = asObject(level.ppNextLevelEx);
        level = next ? asObject(Object.values(next)[0]) : null;
    }
    const product = loops.reduce((a, l) => a * l.n, 1);
    return loops.length > 0 && product === frames ? loops : [{ axis: 'T', n: frames }];
}

export async function openNd2(src: ByteSource): Promise<MicroFile> {
    if (src.size < 100) throw new MicroscopyError('NOT_FORMAT', 'ND2');
    const head = await src.read(0, 16);
    if (u32(head, 0) !== CHUNK_MAGIC) {
        throw new MicroscopyError('UNSUPPORTED', 'this ND2 is the older JPEG 2000 form (version 1); only version 3 files are read');
    }
    const tail = await src.read(src.size - 40, 40);
    if (new TextDecoder().decode(tail.subarray(0, 32)) !== MAP_SIGNATURE) throw new MicroscopyError('UNSUPPORTED', 'this ND2 has no chunk map (an older version)');
    const map = await readChunk(src, u64(tail, 32));

    const chunks = new Map<string, { offset: number; size: number }>();
    for (let i = 0; i < map.data.length;) {
        let j = i;
        while (j < map.data.length && map.data[j] !== 0x21) j++;
        const name = new TextDecoder().decode(map.data.subarray(i, j + 1));
        if (j + 17 > map.data.length || name.startsWith('ND2 CHUNK MAP SIGNATURE')) break;
        chunks.set(name, { offset: u64(map.data, j + 1), size: u64(map.data, j + 9) });
        i = j + 17;
    }

    const attrChunk = chunks.get('ImageAttributesLV!');
    if (!attrChunk) throw new MicroscopyError('UNSUPPORTED', 'no ImageAttributesLV! (this ND2 is the older form)');
    const attrs = asObject(lvItems((await readChunk(src, attrChunk.offset)).data, 0, Infinity, 1).SLxImageAttributes);
    if (!attrs) throw new MicroscopyError('NOT_FORMAT', 'ND2 attributes');
    const width = num(attrs.uiWidth), height = num(attrs.uiHeight), comp = Math.max(1, num(attrs.uiComp, 1));
    const bits = num(attrs.uiBpcInMemory, 16);
    const widthBytes = num(attrs.uiWidthBytes);
    const compression = num(attrs.eCompression, 2);
    const float = num(attrs.ePixelType) === 2;
    const bytesPer = bits / 8;
    if (![1, 2, 4].includes(bytesPer) || (float && bytesPer !== 4)) throw new MicroscopyError('UNSUPPORTED', `${bits} bit samples`);
    const frames = Math.max(1, num(attrs.uiSequenceCount, 1));

    const metaChunk = chunks.get('ImageMetadataLV!');
    const meta = metaChunk ? asObject(lvItems((await readChunk(src, metaChunk.offset)).data, 0, Infinity, 1) as LvValue) : null;
    // Planes are named in the picture metadata (of the whole file, else of the first frame).
    let described: LvObject | null = meta;
    if (!findKey(meta ?? {}, 'sPlaneNew')) {
        const first = chunks.get('ImageMetadataSeqLV|0!');
        described = first ? lvItems((await readChunk(src, first.offset)).data, 0, Infinity, 1) : null;
    }
    const planes = asObject(findKey(described ?? {}, 'sPlaneNew'));
    const planeList = planes ? Object.entries(planes).map(([, v]) => asObject(v)).filter((v): v is LvObject => v !== null) : [];
    const channels: MicroChannel[] = Array.from({ length: comp }, (_, c) => {
        const p = planeList[c];
        const name = p && typeof p.sDescription === 'string' && p.sDescription ? p.sDescription : `C${c + 1}`;
        const rgb = p ? num(p.uiColor, -1) : -1;
        // uiColor is 0x00BBGGRR
        const color = rgb >= 0 && rgb !== 0xffffff ? ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff) : comp === 1 ? null : CHANNEL_TINTS[c % CHANNEL_TINTS.length];
        return { name, color };
    });

    const loops = loopAxes(meta, frames);
    const size = { T: 1, P: 1, Z: 1 };
    for (const l of loops) size[l.axis] *= l.n;
    const frameIndex = (p: number, z: number, t: number) => {
        const at = { T: t, P: p, Z: z };
        let seq = 0;
        for (const l of loops) seq = seq * l.n + at[l.axis];
        return seq;
    };

    const info: InfoRows = [['Frames', String(frames)], ['Compression', compression === 2 ? 'none' : compression === 0 ? 'lossless (zlib)' : 'lossy (JPEG 2000)']];
    const cal = findKey(described ?? {}, 'dCalibration');
    if (typeof cal === 'number' && cal > 0) info.push(['Pixel size', `${cal.toPrecision(4)} um`]);
    const objective = findKey(described ?? {}, 'wsObjectiveName');
    if (typeof objective === 'string' && objective) info.push(['Objective', objective]);
    const magnification = findKey(described ?? {}, 'dObjectiveMag');
    if (typeof magnification === 'number' && magnification > 0) info.push(['Magnification', String(magnification)]);
    if (loops.length > 0 && loops[0].n !== frames) info.push(['Loops', loops.map((l) => `${l.axis} ${l.n}`).join(' x ')]);
    else if (loops.length > 1) info.push(['Loops', loops.map((l) => `${l.axis} ${l.n}`).join(' x ')]);

    let cached: { seq: number; pixels: Promise<Uint8Array> } | null = null;
    const framePixels = (seq: number): Promise<Uint8Array> => {
        if (cached?.seq === seq) return cached.pixels;
        const pixels = (async () => {
            const chunk = chunks.get(`ImageDataSeq|${seq}!`);
            if (!chunk) throw new MicroscopyError('TRUNCATED', `frame ${seq}`);
            const { data } = await readChunk(src, chunk.offset);
            if (compression === 1) throw new MicroscopyError('UNSUPPORTED', 'lossy (JPEG 2000) ND2 frames');
            const raw = data.subarray(8);
            return compression === 0 ? unzlibSync(raw) : raw;
        })();
        cached = { seq, pixels };
        return pixels;
    };

    const series: MicroSeries[] = Array.from({ length: size.P }, (_, p) => ({
        name: size.P > 1 ? `Position ${p + 1}` : 'ND2',
        width, height, sizeC: comp, sizeZ: size.Z, sizeT: size.T, channels, bits, zLabel: 'z' as const,
        info: p === 0 ? info : [],
        plane: async (c: number, z: number, t: number) => {
            checkPlane(width, height, bytesPer * comp);
            const pixels = await framePixels(frameIndex(p, z, t));
            const stride = widthBytes || width * comp * bytesPer;
            if (pixels.length < stride * (height - 1) + width * comp * bytesPer) throw new MicroscopyError('TRUNCATED', 'frame data');
            const out = new Uint8Array(width * height * bytesPer);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const from = y * stride + (x * comp + c) * bytesPer;
                    const to = (y * width + x) * bytesPer;
                    for (let k = 0; k < bytesPer; k++) out[to + k] = pixels[from + k];
                }
            }
            return { width, height, data: samplesOf(out, width * height, float ? 'f' : 'u', bytesPer) };
        },
    }));
    return { format: 'Nikon ND2', info: [], series };
}
