import type { GeoExtra } from '../geo/types';
import type { TileLayer } from './tileLayer';
import { readMvtFile } from './mvt';
import { openByteSource, readWhole } from './source';
import { SQLITE_LIMIT } from './sqlite';

// GeoMap's entry for the formats that are a layer of tiles or a raster rather
// than a list of features. Each reader is imported when its format is opened.

type LayerKind = 'pmtiles' | 'mbtiles' | 'mvt' | 'geotiff';

export const layerKindOf = (filename: string): LayerKind | null => {
    const ext = filename.toLowerCase().slice(filename.lastIndexOf('.') + 1);
    if (ext === 'pmtiles') return 'pmtiles';
    if (ext === 'mbtiles') return 'mbtiles';
    if (ext === 'mvt' || ext === 'pbf') return 'mvt';
    if (ext === 'tif' || ext === 'tiff' || ext === 'geotiff' || ext === 'cog') return 'geotiff';
    return null;
};

interface OpenedLayer { layer: TileLayer | null; extra: GeoExtra }

/** `url` is the file on the server; `bytes` the file in hand (then nothing is fetched). */
export async function openLayer(kind: LayerKind, filename: string, url: string, bytes: Uint8Array | undefined, signal?: AbortSignal): Promise<OpenedLayer> {
    if (kind === 'pmtiles') {
        const { openPmtiles } = await import('./pmtiles');
        const layer = await openPmtiles(url, filename, signal, bytes);
        return { layer, extra: layer.extra };
    }
    const src = await openByteSource(url, signal, bytes);
    if (kind === 'geotiff') {
        const { openGeoTiff } = await import('./geotiff');
        return openGeoTiff(src);
    }
    if (kind === 'mbtiles') {
        const { openMbtiles } = await import('./mbtiles');
        const layer = await openMbtiles(await readWhole(src, SQLITE_LIMIT));
        return { layer, extra: layer.extra };
    }
    return { layer: null, extra: readMvtFile(await readWhole(src, 64 * 1024 * 1024), filename) };
}
