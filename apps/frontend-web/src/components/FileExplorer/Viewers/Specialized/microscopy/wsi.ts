import { fromCustomClient, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { ByteSourceClient } from '../geo3d/tiffClient';
import { MicroscopyError, type ByteSource, type InfoRows, type MicroChannel, type MicroFile, type MicroPlane, type MicroSeries, type PixelArray } from './types';

// Whole-slide images (Aperio SVS, Hamamatsu NDPI, Leica SCN: a TIFF whose
// directories are the pyramid levels, a label and a macro picture) and the
// Zeiss LSM (a TIFF of Z/T pages, with its own header tag). geotiff reads the
// directories and decodes tiles by byte ranges; each pyramid level that fits
// the viewer is one series, so the reader picks a level the way it picks a
// series. Levels past MAX_LEVEL_PIXELS are listed in the info, not opened.

const MAX_LEVEL_PIXELS = 48_000_000;
const CZ_LSMINFO = 34412;
const RGB_TINTS = [0xff0000, 0x00ff00, 0x0000ff];

interface Page { index: number; image: GeoTIFFImage; width: number; height: number; spp: number; bits: number; subfile: number; description: string }

async function listPages(tiff: GeoTIFF): Promise<Page[]> {
    const n = await tiff.getImageCount();
    const pages: Page[] = [];
    for (let i = 0; i < n; i++) {
        const image = await tiff.getImage(i);
        const fd = image.fileDirectory;
        const description = String((await fd.loadValue('ImageDescription').catch(() => '')) ?? '');
        const subfile = Number((await fd.loadValue('NewSubfileType').catch(() => 0)) ?? 0);
        pages.push({ index: i, image, width: image.getWidth(), height: image.getHeight(), spp: image.getSamplesPerPixel(), bits: image.getBitsPerSample(0), subfile, description });
    }
    return pages;
}

const unsupported = (e: unknown): never => {
    const message = e instanceof Error ? e.message : String(e);
    if (/compression|decoder|Unknown/i.test(message)) throw new MicroscopyError('UNSUPPORTED', message);
    throw e;
};

/** One page as a series: gray (one channel) or RGB (three tinted channels, decoded once and shared; `rgb` tells the viewer to draw them untouched). */
function seriesOf(name: string, page: Page, info: InfoRows): MicroSeries {
    const rgb = page.spp >= 3;
    const channels: MicroChannel[] = rgb
        ? ['R', 'G', 'B'].map((n, i) => ({ name: n, color: RGB_TINTS[i] }))
        : Array.from({ length: Math.max(1, page.spp) }, (_, i) => ({ name: `Channel ${i + 1}`, color: null }));
    let decoded: Promise<Uint8Array> | null = null;
    return {
        name, width: page.width, height: page.height, sizeC: channels.length, sizeZ: 1, sizeT: 1, channels, bits: page.bits, rgb: rgb && page.bits === 8, zLabel: 'z', info,
        async plane(c): Promise<MicroPlane> {
            try {
                if (rgb) {
                    decoded ??= page.image.readRGB({ interleave: true }).then((a) => a as Uint8Array);
                    const all = await decoded;
                    const px = page.width * page.height;
                    const out = new Uint8Array(px);
                    for (let i = 0; i < px; i++) out[i] = all[i * 3 + c];
                    return { width: page.width, height: page.height, data: out };
                }
                const r = await page.image.readRasters({ samples: [c], interleave: false }) as unknown as PixelArray[];
                return { width: page.width, height: page.height, data: r[0] };
            } catch (e) { return unsupported(e); }
        },
    };
}

const micronsPerPixel = (description: string): string | null => /\bMPP\s*=\s*([\d.]+)/.exec(description)?.[1] ?? null;

async function openSlide(tiff: GeoTIFF, format: string): Promise<MicroFile> {
    const pages = await listPages(tiff);
    const kindOf = (p: Page) => /\blabel\b/i.test(p.description) ? 'Label' : /\bmacro\b/i.test(p.description) ? 'Macro' : null;
    // The pyramid: the pages that share the biggest page's shape, finest first.
    const lead = pages.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    const sameShape = (p: Page) => !kindOf(p) && Math.abs(p.width / p.height - lead.width / lead.height) < 0.03;
    const levels = pages.filter(sameShape).sort((a, b) => b.width - a.width);
    const others = pages.filter((p) => !sameShape(p));
    const fits = (p: Page) => p.width * p.height <= MAX_LEVEL_PIXELS;
    const info: InfoRows = [];
    const mpp = micronsPerPixel(lead.description);
    if (mpp) info.push(['Microns per pixel', mpp]);
    const mag = /\bAppMag\s*=\s*([\d.]+)/.exec(lead.description)?.[1];
    if (mag) info.push(['Magnification', `${mag}x`]);
    info.push(['Levels', levels.map((l) => `${l.width}x${l.height}${fits(l) ? '' : '*'}`).join(', ')]);
    if (levels.some((l) => !fits(l))) info.push(['Not opened', `* over ${MAX_LEVEL_PIXELS.toLocaleString()} pixels`]);
    const series: MicroSeries[] = [];
    levels.filter(fits).forEach((l) => series.push(seriesOf(`Level ${levels.indexOf(l)} (${l.width} x ${l.height})`, l, [['Scale', `1/${Math.round(lead.width / l.width)}`]])));
    for (const p of others) {
        if (!fits(p)) continue;
        series.push(seriesOf(`${kindOf(p) ?? (p.subfile & 1 ? 'Thumbnail' : 'Image')} (${p.width} x ${p.height})`, p, []));
    }
    if (series.length === 0) throw new MicroscopyError('TOO_LARGE', `${lead.width}x${lead.height}, no smaller level`);
    return { format, info, series };
}

async function lsmColors(src: ByteSource, offset: number): Promise<(number | null)[]> {
    try {
        const head = await src.read(offset, 24);
        const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
        const n = dv.getUint32(4, true);
        const at = dv.getUint32(12, true);
        if (n === 0 || n > 64) return [];
        const raw = await src.read(offset + at, n * 4);
        return Array.from({ length: n }, (_, i) => {
            const rgb = (raw[i * 4] << 16) | (raw[i * 4 + 1] << 8) | raw[i * 4 + 2];
            return rgb === 0 ? null : rgb;
        });
    } catch { return []; }
}

async function openLsm(tiff: GeoTIFF, src: ByteSource): Promise<MicroFile> {
    const pages = await listPages(tiff);
    const first = pages[0];
    if (!first.image.fileDirectory.hasTag(CZ_LSMINFO)) throw new MicroscopyError('NOT_FORMAT', 'no CZ_LSMINFO tag');
    const raw = (await first.image.fileDirectory.loadValue(CZ_LSMINFO)) as ArrayLike<number>;
    const bytes = Uint8Array.from(raw);
    const dv = new DataView(bytes.buffer);
    const sizeX = dv.getInt32(8, true), sizeY = dv.getInt32(12, true);
    const sizeZ = Math.max(1, dv.getInt32(16, true)), sizeC = Math.max(1, dv.getInt32(20, true)), sizeT = Math.max(1, dv.getInt32(24, true));
    const voxel = [dv.getFloat64(40, true), dv.getFloat64(48, true), dv.getFloat64(56, true)];
    const full = pages.filter((p) => !(p.subfile & 1) && p.width === sizeX && p.height === sizeY);
    if (full.length < sizeZ * sizeT) throw new MicroscopyError('TRUNCATED', `${full.length} pages for ${sizeZ} x ${sizeT}`);
    const colors = await lsmColors(src, dv.getUint32(108, true));
    const channels: MicroChannel[] = Array.from({ length: sizeC }, (_, c) => ({ name: `Channel ${c + 1}`, color: colors[c] ?? null }));
    const info: InfoRows = [];
    if (voxel[0] > 0) info.push(['Pixel size', `${(voxel[0] * 1e6).toPrecision(4)} x ${(voxel[1] * 1e6).toPrecision(4)}${voxel[2] > 0 ? ` x ${(voxel[2] * 1e6).toPrecision(4)}` : ''} um`]);
    const series: MicroSeries = {
        name: 'LSM', width: sizeX, height: sizeY, sizeC, sizeZ, sizeT, channels, bits: first.bits, zLabel: 'z', info: [],
        async plane(c, z, t): Promise<MicroPlane> {
            const page = full[t * sizeZ + z];
            try {
                const r = await page.image.readRasters({ samples: [Math.min(c, page.spp - 1)], interleave: false }) as unknown as PixelArray[];
                return { width: page.width, height: page.height, data: r[0] };
            } catch (e) { return unsupported(e); }
        },
    };
    return { format: 'Zeiss LSM', info, series: [series] };
}

export async function openWsi(src: ByteSource, ext: string): Promise<MicroFile> {
    // blockSize / cacheSize reach the BlockedSource at run time; the typings of the custom-client path leave them out.
    const options = { blockSize: 128 * 1024, cacheSize: 256, allowFullFile: false } as Parameters<typeof fromCustomClient>[1];
    let tiff: GeoTIFF;
    try { tiff = await fromCustomClient(new ByteSourceClient(src), options); } catch (e) {
        throw new MicroscopyError('NOT_FORMAT', e instanceof Error ? e.message : 'not a TIFF');
    }
    if (ext === 'lsm') return openLsm(tiff, src);
    return openSlide(tiff, { svs: 'Aperio SVS', ndpi: 'Hamamatsu NDPI', scn: 'Leica SCN', bif: 'Ventana BIF' }[ext] ?? 'TIFF whole-slide image');
}
