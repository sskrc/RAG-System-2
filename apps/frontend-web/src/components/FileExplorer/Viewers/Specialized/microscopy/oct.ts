import { decodeJpeg } from './jpeg';
import { looksLikeFoct } from './sniff';
import { BLUE_TINT, GREEN_TINT, RED_TINT } from './palette';
import { MicroscopyError, checkPlane, samplesOf, u16, u32, viewOf, type ByteSource, type InfoRows, type MicroFile, type MicroSeries } from './types';

// Ophthalmic OCT volumes, read the way OCT-Converter reads them (the layouts
// come from its readers and from the uocte format notes):
//  - Topcon .fda / .fds: `FOCT` + `FDA`/`FDS`/`FAA` + version, then chunks of
//    a name length byte, the name and a u32 size. B-scans are 16-bit (FDS
//    `@IMG_SCAN_03`, FDA `@IMG_MOT_COMP_03`) or JPEGs (FDA `@IMG_JPEG`); the
//    fundus photograph is `@IMG_FUNDUS` (JPEG) or `@IMG_OBS` (raw BGR).
//  - Heidelberg .e2e: a directory of chunks; image chunks (type 0x40000000)
//    hold a 20 byte image header and 16-bit "ufloat16" B-scans (kind 1) or
//    8-bit fundus images (kind 0), grouped by patient / study / series.
// Names and birth dates stored in the file are not shown.

const text = (b: Uint8Array, o: number, n: number) => new TextDecoder('latin1').decode(b.subarray(o, o + n)).replace(/\0.*$/s, '').trim();

interface Chunk { offset: number; size: number }

async function foctChunks(src: ByteSource): Promise<Map<string, Chunk[]>> {
    const chunks = new Map<string, Chunk[]>();
    let at = 15;
    for (let guard = 0; at + 6 <= src.size && guard < 4096; guard++) {
        const h = await src.read(at, Math.min(256, src.size - at));
        const nameLen = h[0];
        if (nameLen === 0 || 1 + nameLen + 4 > h.length) break;
        const name = text(h, 1, nameLen);
        const size = u32(h, 1 + nameLen);
        const offset = at + 1 + nameLen + 4;
        if (offset + size > src.size) break;
        const list = chunks.get(name) ?? [];
        list.push({ offset, size });
        chunks.set(name, list);
        at = offset + size;
    }
    return chunks;
}

/** 16-bit B-scans, `width x height` each, one after the other. */
function rawScans(src: ByteSource, chunk: Chunk, headerBytes: number, width: number, height: number, count: number, rows: InfoRows): MicroSeries {
    const planeBytes = width * height * 2;
    return {
        name: 'OCT B-scans', width, height, sizeC: 1, sizeZ: count, sizeT: 1, channels: [{ name: 'OCT', color: null }], bits: 16, zLabel: 'bscan', info: rows,
        plane: async (_c, z) => {
            checkPlane(width, height, 2);
            if (headerBytes + (z + 1) * planeBytes > chunk.size) throw new MicroscopyError('TRUNCATED', `B-scan ${z}`);
            return { width, height, data: samplesOf(await src.read(chunk.offset + headerBytes + z * planeBytes, planeBytes), width * height, 'u', 2) };
        },
    };
}

function fundusSeries(name: string, width: number, height: number, load: () => Promise<Uint8Array>, rows: InfoRows): MicroSeries {
    let planes: Promise<Uint8Array[]> | null = null;
    const get = () => (planes ??= load().then((rgb) => [0, 1, 2].map((k) => {
        const out = new Uint8Array(width * height);
        for (let i = 0; i < out.length; i++) out[i] = rgb[i * 3 + k];
        return out;
    })));
    return {
        name, width, height, sizeC: 3, sizeZ: 1, sizeT: 1,
        channels: [{ name: 'Red', color: RED_TINT }, { name: 'Green', color: GREEN_TINT }, { name: 'Blue', color: BLUE_TINT }],
        bits: 8, zLabel: 'z', info: rows,
        plane: async (c) => ({ width, height, data: (await get())[c] }),
    };
}

export async function openFoct(src: ByteSource): Promise<MicroFile> {
    const head = await src.read(0, 15);
    if (!looksLikeFoct(head)) throw new MicroscopyError('NOT_FORMAT', 'FOCT');
    const kind = text(head, 4, 3);
    const chunks = await foctChunks(src);
    const first = (name: string) => chunks.get(name)?.[0];
    const read = async (c: Chunk, from: number, n: number) => src.read(c.offset + from, Math.min(n, c.size - from));

    const rows: InfoRows = [['Type', `Topcon ${kind}`]];
    const cap = first('@CAPTURE_INFO_02') ?? first('@CAPTURE_INFO');
    if (cap) {
        const d = await read(cap, 0, 120);
        rows.push(['Eye', d[0] === 0 ? 'right' : d[0] === 1 ? 'left' : String(d[0])]);
        const dateAt = first('@CAPTURE_INFO_02') ? 106 : 1;
        const [y, mo, da, h, mi, s] = Array.from({ length: 6 }, (_, i) => u16(d, dateAt + i * 2));
        if (y > 1990 && y < 2200) rows.push(['Captured', `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`]);
    }
    const hw = first('@HW_INFO_03');
    if (hw) rows.push(['Device', text(await read(hw, 0, 16), 0, 16)]);

    const series: MicroSeries[] = [];
    const scan = first('@PARAM_SCAN_04');
    let spacing: InfoRows = [];
    let wide = 0, high = 0, slices = 0;

    const mot = first('@IMG_MOT_COMP_03') ?? first('@IMG_SCAN_03');
    const jpeg = first('@IMG_JPEG');
    if (mot) {
        const h = await read(mot, 0, 22);
        const v = viewOf(h);
        wide = v.getUint32(1, true); high = v.getUint32(5, true); slices = v.getUint32(13, true);
        if (!(wide > 0 && high > 0 && slices > 0) || v.getUint32(9, true) !== 16) throw new MicroscopyError('UNSUPPORTED', `${v.getUint32(9, true)} bit OCT data`);
    } else if (jpeg) {
        const h = await read(jpeg, 0, 25);
        const v = viewOf(h);
        wide = v.getUint32(9, true); high = v.getUint32(13, true); slices = v.getUint32(17, true);
    }
    if (scan && wide > 0) {
        const d = viewOf(await read(scan, 0, 48));
        const x = d.getFloat64(12, true), y = d.getFloat64(20, true), z = d.getFloat64(28, true);
        if (x > 0) spacing = [['Scan size', `${x.toFixed(2)} x ${y.toFixed(2)} mm`], ['Axial step', `${z.toFixed(2)} um`]];
    }
    if (mot && wide > 0) {
        series.push(rawScans(src, mot, 22, wide, high, slices, [...rows, ['B-scans', `${slices} of ${wide} x ${high}`], ...spacing]));
    } else if (jpeg && wide > 0) {
        let all: Promise<Uint8Array> | null = null;
        let index: { at: number; size: number }[] | null = null;
        series.push({
            name: 'OCT B-scans', width: wide, height: high, sizeC: 1, sizeZ: slices, sizeT: 1, channels: [{ name: 'OCT', color: null }], bits: 8, zLabel: 'bscan',
            info: [...rows, ['B-scans', `${slices} of ${wide} x ${high} (JPEG)`], ...spacing],
            plane: async (_c, z) => {
                all ??= src.read(jpeg.offset, jpeg.size);
                const bytes = await all;
                if (!index) {
                    index = [];
                    for (let at = 25, i = 0; i < slices && at + 4 <= bytes.length; i++) {
                        const size = u32(bytes, at);
                        index.push({ at: at + 4, size });
                        at += 4 + size;
                    }
                }
                const e = index[z];
                if (!e || e.at + e.size > bytes.length) throw new MicroscopyError('TRUNCATED', `B-scan ${z}`);
                const img = await decodeJpeg(bytes.subarray(e.at, e.at + e.size));
                const out = new Uint8Array(img.width * img.height);
                for (let i = 0; i < out.length; i++) out[i] = img.rgba[i * 4];
                return { width: img.width, height: img.height, data: out };
            },
        });
    }

    const fundus = first('@IMG_FUNDUS');
    const obs = first('@IMG_OBS');
    if (fundus) {
        const v = viewOf(await read(fundus, 0, 24));
        const w = v.getUint32(0, true), h = v.getUint32(4, true), size = v.getUint32(20, true);
        if (w > 0 && h > 0) {
            series.push(fundusSeries('Fundus', w, h, async () => {
                const img = await decodeJpeg(await src.read(fundus.offset + 24, size));
                const rgb = new Uint8Array(img.width * img.height * 3);
                for (let i = 0; i < img.width * img.height; i++) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = img.rgba[i * 4 + k];
                return rgb;
            }, [['Fundus photograph', `${w} x ${h}`]]));
        }
    } else if (obs) {
        const v = viewOf(await read(obs, 0, 21));
        const w = v.getUint32(0, true), h = v.getUint32(4, true);
        checkPlane(w, h, 3);
        // stored blue, green, red
        series.push(fundusSeries('Fundus', w, h, async () => {
            const bgr = await src.read(obs.offset + 21, w * h * 3);
            const rgb = new Uint8Array(w * h * 3);
            for (let i = 0; i < w * h; i++) { rgb[i * 3] = bgr[i * 3 + 2]; rgb[i * 3 + 1] = bgr[i * 3 + 1]; rgb[i * 3 + 2] = bgr[i * 3]; }
            return rgb;
        }, [['Fundus photograph', `${w} x ${h}`]]));
    }
    if (series.length === 0) throw new MicroscopyError('UNSUPPORTED', `no OCT or fundus image in this ${kind} (chunks: ${[...chunks.keys()].slice(0, 8).join(', ')})`);
    return { format: `Topcon ${kind} OCT`, info: [], series };
}

// ───────────────────────────── Heidelberg E2E ─────────────────────────────

const E2E_IMAGE = 0x40000000;

/** The 16-bit "ufloat16" of E2E (6 bit exponent, 10 bit mantissa, no sign), then the log scale Heidelberg's own tools use, as 0..1. */
function e2eIntensity(raw: Uint16Array): Float32Array {
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
        const v = raw[i];
        const value = (1 + (v & 0x3ff) / 1024) * Math.pow(2, (v >> 10) - 63);
        const scaled = value <= 1 ? (Math.log(value + 2.44e-4) + 8.3) / 8.285 : 1;
        out[i] = scaled < 0 ? 0 : scaled > 1 ? 1 : scaled;
    }
    return out;
}

interface E2eImage { slice: number; kind: number; offset: number; width: number; height: number }

export async function openE2e(src: ByteSource): Promise<MicroFile> {
    const start = await src.read(0, 21);
    const skip = new TextDecoder().decode(start) === 'E2EMultipleVolumeFile' ? 64 : 0;
    if (src.size < skip + 88) throw new MicroscopyError('NOT_FORMAT', 'E2E');
    const main = await src.read(skip + 36, 52);
    // Image chunks by volume: patient / study / series.
    const volumes = new Map<string, E2eImage[]>();
    const jobs: { slice: number; start: number; key: string }[] = [];
    let dirAt = u32(main, 40);
    for (let guard = 0; dirAt !== 0 && guard < 4096; guard++) {
        if (skip + dirAt + 52 > src.size) break;
        const h = await src.read(skip + dirAt, 52);
        const entries = u32(h, 36);
        if (entries > 1 << 20) throw new MicroscopyError('TRUNCATED', 'E2E directory');
        const body = await src.read(skip + dirAt + 52, Math.min(entries * 44, src.size - (skip + dirAt + 52)));
        for (let i = 0; i + 44 <= body.length; i += 44) {
            const pos = u32(body, i), chunkStart = u32(body, i + 4);
            if (chunkStart <= pos || u32(body, i + 36) !== E2E_IMAGE) continue;
            jobs.push({ start: chunkStart, slice: viewOf(body).getInt32(i + 28, true), key: `${u32(body, i + 16)}_${u32(body, i + 20)}_${u32(body, i + 24)}` });
        }
        dirAt = u32(h, 40 + 4);
    }
    for (let i = 0; i < jobs.length; i += 16) {
        await Promise.all(jobs.slice(i, i + 16).map(async (job) => {
            if (skip + job.start + 80 > src.size) return;
            const c = await src.read(skip + job.start, 80);
            if (u32(c, 52) !== E2E_IMAGE) return;
            const height = u32(c, 60 + 12), width = u32(c, 60 + 16);
            if (!(width > 0 && height > 0)) return;
            const list = volumes.get(job.key) ?? [];
            list.push({ slice: Math.floor(job.slice / 2), kind: u16(c, 48), offset: skip + job.start + 80, width, height });
            volumes.set(job.key, list);
        }));
    }

    const series: MicroSeries[] = [];
    let n = 0;
    for (const images of volumes.values()) {
        const kinds = new Set(images.map((i) => i.kind));
        for (const kind of kinds) {
            if (kind !== 0 && kind !== 1) continue;
            const group = new Map<number, E2eImage>();
            for (const im of images.filter((i) => i.kind === kind)) group.set(im.slice, im);
            const sorted = [...group.keys()].sort((a, b) => a - b).map((k) => group.get(k)!);
            const { width, height } = sorted[0];
            n++;
            series.push(kind === 1
                ? {
                    name: `OCT volume ${n}`, width, height, sizeC: 1, sizeZ: sorted.length, sizeT: 1, channels: [{ name: 'OCT', color: null }], bits: 16, zLabel: 'bscan',
                    info: [['B-scans', `${sorted.length} of ${width} x ${height}`]],
                    plane: async (_c, z) => {
                        const im = sorted[z];
                        checkPlane(im.width, im.height, 2);
                        const data = await src.read(im.offset, im.width * im.height * 2);
                        return { width: im.width, height: im.height, data: e2eIntensity(samplesOf(data, im.width * im.height, 'u', 2) as Uint16Array) };
                    },
                }
                : {
                    name: `Fundus ${n}`, width, height, sizeC: 1, sizeZ: 1, sizeT: 1, channels: [{ name: 'IR', color: null }], bits: 8, zLabel: 'z',
                    info: [['Fundus (infrared) image', `${width} x ${height}`]],
                    plane: async () => {
                        checkPlane(width, height, 1);
                        return { width, height, data: (await src.read(sorted[0].offset, width * height)).slice() };
                    },
                });
        }
    }
    if (series.length === 0) throw new MicroscopyError('UNSUPPORTED', 'no OCT or fundus images found in this E2E file');
    return { format: 'Heidelberg E2E OCT', info: [['Volumes', String(series.length)]], series };
}
