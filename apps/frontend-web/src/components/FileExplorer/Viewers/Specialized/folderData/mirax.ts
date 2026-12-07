import type { FolderReader } from '../../Common/useFolderReader';
import { MicroscopyError, type InfoRows, type MicroFile, type MicroSeries } from '../microscopy/types';
import { tintCss } from '../microscopy/palette';
import { decodeFitting, jpegSize, num, parseIni, pictureSeries, type Decoded, type Ini } from './slide';

// A 3DHISTECH MIRAX slide: `x.mrxs` is a small marker file and the slide is the
// folder `x/` beside it. `Slidedat.ini` describes the zoom levels and names the
// index and the data files; `Index.dat` is a table of pointers, one per
// (zoom level, filter, ...), each to a chain of pages of tile records
// (index, offset, length, data file number). A tile's index is x + y * the
// number of level-0 positions across, and a tile at zoom level z sits on
// multiples of 2^z. The tiles are JPEG (or PNG) in the `Data*.dat` files. A
// level is stitched on the grid with each tile's overlap left unblended (the overlap is often a fraction of a pixel at the coarse levels). The
// first filter's tiles are drawn; the slide's thumbnail, preview and
// barcode pictures follow as series of their own.

const INDEX_BYTES_MAX = 128 * 1024 * 1024;
const TILES_PER_LEVEL_MAX = 160;
const PIXELS_PER_LEVEL_MAX = 36_000_000;
const NEIGHBOURS_AT_ONCE = 6;
const PICTURE_SIDE = 2048;

const i32 = (view: DataView, o: number) => view.getInt32(o, true);

interface Tile { index: number; offset: number; length: number; file: number }

/** The tile records in the chain a hierarchy pointer starts: [0, page], pages of count, next, records. */
function tileChain(view: DataView, pointer: number): Tile[] {
    const out: Tile[] = [];
    if (pointer <= 0 || pointer + 8 > view.byteLength || i32(view, pointer) !== 0) return out;
    let page = i32(view, pointer + 4);
    for (let guard = 0; page > 0 && page + 8 <= view.byteLength && guard < 100_000; guard += 1) {
        const count = i32(view, page);
        const next = i32(view, page + 4);
        if (count < 0 || page + 8 + count * 16 > view.byteLength) break;
        for (let k = 0; k < count; k += 1) {
            const o = page + 8 + k * 16;
            out.push({ index: i32(view, o), offset: i32(view, o + 4), length: i32(view, o + 8), file: i32(view, o + 12) });
        }
        page = next;
    }
    return out;
}

/** One picture of the slide that is not part of the tile pyramid: pointer -> [0, page]; page: count, next, 0, 0, offset, length, file. */
function pictureRecord(view: DataView, pointer: number): Tile | null {
    if (pointer <= 0 || pointer + 8 > view.byteLength || i32(view, pointer) !== 0) return null;
    const page = i32(view, pointer + 4);
    if (page <= 0 || page + 28 > view.byteLength || i32(view, page) < 1) return null;
    return { index: 0, offset: i32(view, page + 16), length: i32(view, page + 20), file: i32(view, page + 24) };
}

interface Hierarchy { name: string; count: number }

const hierarchiesOf = (hier: Record<string, string>, prefix: 'HIER' | 'NONHIER'): Hierarchy[] => {
    const n = num(hier[`${prefix}_COUNT`]);
    return Array.from({ length: Number.isFinite(n) ? n : 0 }, (_, k) => ({ name: hier[`${prefix}_${k}_NAME`] ?? '', count: num(hier[`${prefix}_${k}_COUNT`]) || 0 }));
};

interface LevelGeometry { tileW: number; tileH: number; overlapX: number; overlapY: number; micronsPerPixel: number }

function levelGeometry(ini: Ini, hier: Record<string, string>, z: number, previous: LevelGeometry | null, first: LevelGeometry | null): LevelGeometry {
    const section = ini[hier[`HIER_0_VAL_${z}_SECTION`] ?? ''] ?? {};
    const tileW = num(section.DIGITIZER_WIDTH);
    const tileH = num(section.DIGITIZER_HEIGHT);
    const overlapX = num(section.OVERLAP_X);
    const overlapY = num(section.OVERLAP_Y);
    const mpp = num(section.MICROMETER_PER_PIXEL_X);
    // Deeper levels leave out what halves each level: the tile stays the camera's size and the overlap and pixel size follow the level before.
    return {
        tileW: Number.isFinite(tileW) ? tileW : previous?.tileW ?? 256,
        tileH: Number.isFinite(tileH) ? tileH : previous?.tileH ?? 256,
        overlapX: Number.isFinite(overlapX) ? overlapX : (previous?.overlapX ?? 0) / 2,
        overlapY: Number.isFinite(overlapY) ? overlapY : (previous?.overlapY ?? 0) / 2,
        micronsPerPixel: Number.isFinite(mpp) ? mpp : (previous?.micronsPerPixel ?? first?.micronsPerPixel ?? 0) * 2,
    };
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        for (;;) {
            const k = next++;
            if (k >= items.length) return;
            out[k] = await fn(items[k]);
        }
    }));
    return out;
}

export async function openMirax(reader: FolderReader, mrxsName: string, signal: AbortSignal): Promise<MicroFile> {
    const base = mrxsName.replace(/\.[^.]*$/, '');
    const iniText = await reader.readText(`${base}/Slidedat.ini`, { signal, maxBytes: 8 * 1024 * 1024 });
    if (!iniText) throw new MicroscopyError('NOT_FORMAT', `no ${base}/Slidedat.ini beside the file`);
    const ini = parseIni(iniText);
    const general = ini.GENERAL ?? {};
    const hier = ini.HIERARCHICAL ?? {};
    const cellsX = num(general.IMAGENUMBER_X);
    const cellsY = num(general.IMAGENUMBER_Y);
    if (!(cellsX > 0 && cellsY > 0) || !hier.HIER_0_COUNT) throw new MicroscopyError('NOT_FORMAT', 'Slidedat.ini is not a MIRAX slide description');

    const dataFiles = Array.from({ length: num(ini.DATAFILE?.FILE_COUNT) || 0 }, (_, k) => ini.DATAFILE[`FILE_${k}`] ?? '');
    const indexName = hier.INDEXFILE || 'Index.dat';
    const indexBytes = await reader.readBytes(`${base}/${indexName}`, { signal, maxBytes: INDEX_BYTES_MAX });
    if (!indexBytes) throw new MicroscopyError('NOT_FORMAT', `no ${base}/${indexName}`);
    const view = new DataView(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength);
    // Version text (5 bytes), the slide id (as long as SLIDE_ID), then the two roots.
    const headerAt = 5 + (general.SLIDE_ID?.length ?? 32);
    if (headerAt + 8 > indexBytes.length) throw new MicroscopyError('TRUNCATED', indexName);
    const hierRoot = i32(view, headerAt);
    const nonhierRoot = i32(view, headerAt + 4);

    const hierarchies = hierarchiesOf(hier, 'HIER');
    const zoomAt = Math.max(0, hierarchies.findIndex((h) => /zoom/i.test(h.name)));
    const filterAt = hierarchies.findIndex((h) => /filter/i.test(h.name));
    const strideOf = (k: number) => hierarchies.slice(0, k).reduce((n, h) => n * Math.max(1, h.count), 1);
    const zoomCount = hierarchies[zoomAt]?.count ?? 0;
    const pointerAt = (z: number, filter: number) => {
        const flat = z * strideOf(zoomAt) + (filterAt >= 0 ? filter * strideOf(filterAt) : 0);
        const o = hierRoot + flat * 4;
        return o + 4 <= indexBytes.length ? i32(view, o) : 0;
    };
    const filterCount = filterAt >= 0 ? hierarchies[filterAt].count : 1;
    // The first filter with tiles at the finest level is the one drawn.
    let filter = 0;
    while (filter < filterCount - 1 && tileChain(view, pointerAt(0, filter)).length === 0) filter += 1;
    const filterSection = ini[hier[`HIER_${filterAt}_VAL_${filter}_SECTION`] ?? ''] ?? {};

    const tileFile = (t: Tile) => dataFiles[t.file] ?? `Data${String(t.file).padStart(4, '0')}.dat`;
    const readTile = (t: Tile) => reader.readBytes(`${base}/${tileFile(t)}`, { signal, range: { start: t.offset, end: t.offset + t.length - 1 } });
    const fill = num(ini[hier[`HIER_0_VAL_0_SECTION`] ?? '']?.IMAGE_FILL_COLOR_BGR);
    const fillBgr = Number.isFinite(fill) ? fill : 0xffffff;
    const fillCss = tintCss(((fillBgr & 255) << 16) | (fillBgr & 0xff00) | ((fillBgr >> 16) & 255));

    const levels: { z: number; tiles: Tile[]; geometry: LevelGeometry; cols: number; rows: number; minCol: number; minRow: number; width: number; height: number }[] = [];
    let previous: LevelGeometry | null = null;
    let firstGeometry: LevelGeometry | null = null;
    for (let z = 0; z < zoomCount; z += 1) {
        const geometry = levelGeometry(ini, hier, z, previous, firstGeometry);
        previous = geometry;
        firstGeometry ??= geometry;
        const tiles = tileChain(view, pointerAt(z, filter));
        if (tiles.length === 0) continue;
        const span = 2 ** z;
        const cols = tiles.map((t) => Math.floor((t.index % cellsX) / span));
        const rows = tiles.map((t) => Math.floor(Math.floor(t.index / cellsX) / span));
        const minCol = Math.min(...cols); const minRow = Math.min(...rows);
        const stepX = geometry.tileW - geometry.overlapX; const stepY = geometry.tileH - geometry.overlapY;
        const width = Math.ceil((Math.max(...cols) - minCol) * stepX + geometry.tileW);
        const height = Math.ceil((Math.max(...rows) - minRow) * stepY + geometry.tileH);
        levels.push({ z, tiles, geometry, cols: Math.max(...cols) - minCol + 1, rows: Math.max(...rows) - minRow + 1, minCol, minRow, width, height });
    }
    if (levels.length === 0) throw new MicroscopyError('TRUNCATED', 'no tiles in the index');

    const finest = levels[0];
    const info: InfoRows = [];
    const add = (label: string, value: string | undefined) => { if (value) info.push([label, value]); };
    add('Slide name', general.SLIDE_NAME);
    add('Slide type', general.SLIDE_TYPE?.replace(/^SLIDE_TYPE_/, '').toLowerCase());
    add('Created', general.SLIDE_CREATIONDATETIME);
    add('Objective', general.OBJECTIVE_MAGNIFICATION ? `${general.OBJECTIVE_MAGNIFICATION}x ${general.OBJECTIVE_NAME ?? ''}`.trim() : undefined);
    add('Camera', general.CAMERA_TYPE);
    if (finest.geometry.micronsPerPixel) add('Microns per pixel', String(finest.geometry.micronsPerPixel));
    info.push(['Tile grid', `${cellsX} x ${cellsY}`]);
    add('Tiles at full resolution', String(finest.tiles.length));
    add('Scanner', ini.NONHIERLAYER_0_SECTION?.SCANNER_SOFTWARE_VERSION);
    add('Filter', filterSection.FILTER_NAME);
    info.push(['Zoom levels', levels.map((l) => `${l.z}:${l.tiles.length}`).join(', ')]);

    const stitch = (level: (typeof levels)[number]) => async (): Promise<Decoded> => {
        const { geometry } = level;
        const canvas = document.createElement('canvas');
        canvas.width = level.width;
        canvas.height = level.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new MicroscopyError('UNSUPPORTED', 'no 2D canvas');
        ctx.fillStyle = fillCss;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const span = 2 ** level.z;
        await mapLimited(level.tiles, NEIGHBOURS_AT_ONCE, async (t) => {
            const bytes = await readTile(t);
            if (!bytes) return;
            let bitmap: ImageBitmap;
            try {
                bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg' }));
            } catch {
                return;
            }
            const col = Math.floor((t.index % cellsX) / span) - level.minCol;
            const row = Math.floor(Math.floor(t.index / cellsX) / span) - level.minRow;
            ctx.drawImage(bitmap, Math.round(col * (geometry.tileW - geometry.overlapX)), Math.round(row * (geometry.tileH - geometry.overlapY)));
            bitmap.close();
        });
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return { width: canvas.width, height: canvas.height, rgba: image.data };
    };

    // The finest level that is light enough to stitch comes first, then the coarser ones, then any finer ones that still fit.
    const usable = levels.filter((l) => l.tiles.length <= TILES_PER_LEVEL_MAX && l.width * l.height <= PIXELS_PER_LEVEL_MAX);
    // A level of up to 64 tiles opens quickly; a slide with only finer levels opens its coarsest usable one.
    const lead = usable.find((l) => l.tiles.length <= 64) ?? usable[usable.length - 1];
    const ordered = lead ? [lead, ...usable.filter((l) => l.z > lead.z), ...usable.filter((l) => l.z < lead.z).reverse()] : [];
    const series: MicroSeries[] = ordered.map((level) => pictureSeries(
        `Zoom level ${level.z} (${level.width} x ${level.height})`, level.width, level.height,
        [['Scale', `1/${2 ** level.z}`], ['Tiles', String(level.tiles.length)]], stitch(level),
    ));

    // Thumbnail, barcode and preview pictures: the non-hierarchical layers.
    const nonhier = hierarchiesOf(hier, 'NONHIER');
    const picture = async (label: string, flat: number) => {
        const o = nonhierRoot + flat * 4;
        if (o + 4 > indexBytes.length) return;
        const record = pictureRecord(view, i32(view, o));
        if (!record || record.length < 100) return;
        const bytes = await readTile(record);
        if (!bytes || (bytes[0] !== 0xff && bytes[0] !== 0x89)) return;
        const size = jpegSize(bytes.subarray(0, 65536));
        const scale = size ? Math.min(1, PICTURE_SIDE / Math.max(size.width, size.height)) : 1;
        const w = size ? Math.round(size.width * scale) : 0;
        const h = size ? Math.round(size.height * scale) : 0;
        series.push(pictureSeries(label, w, h, size ? [['Original size', `${size.width} x ${size.height}`]] : [], () => decodeFitting(bytes, PICTURE_SIDE, size ?? undefined)));
    };
    const layer0 = nonhier[0];
    if (layer0) {
        for (let k = 0; k < layer0.count; k += 1) {
            const name = hier[`NONHIER_0_VAL_${k}`] ?? '';
            const label = /thumbnail/i.test(name) ? 'Thumbnail' : /preview/i.test(name) ? 'Preview' : /barcode|label/i.test(name) ? 'Barcode' : '';
            if (label) await picture(label, k);
        }
    }
    return { format: 'MIRAX', info, series };
}
