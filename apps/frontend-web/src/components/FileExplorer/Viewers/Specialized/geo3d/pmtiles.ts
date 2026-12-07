import { PMTiles, TileType } from 'pmtiles';
import { emptyExtra } from '../geo/types';
import { drawableTile, lonLatBounds, type TileLayer } from './tileLayer';
import { openByteSource, pmtilesSource } from './source';

// PMTiles v3: one file of tiles with a directory, read by byte ranges (the
// header and directories first, then a tile at a time).

const TYPE_NAMES: Record<number, string> = { 0: 'unknown', 1: 'MVT', 2: 'PNG', 3: 'JPEG', 4: 'WebP', 5: 'AVIF', 6: 'MLT' };

export async function openPmtiles(url: string, key: string, signal?: AbortSignal, bytes?: Uint8Array): Promise<TileLayer> {
    const src = await openByteSource(url, signal, bytes);
    const archive = new PMTiles(pmtilesSource(src, key));
    const h = await archive.getHeader();
    if (h.tileType === TileType.Mlt) throw new Error('UNSUPPORTED: MapLibre Tile (MLT) archives are not read.');
    let metadata: unknown = null;
    try { metadata = await archive.getMetadata(); } catch { /* the archive has none */ }
    const meta = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
    const extra = emptyExtra('PMTiles', JSON.stringify(metadata ?? {}, null, 2));
    extra.facts.push({ labelKey: 'tileType', value: TYPE_NAMES[h.tileType] ?? String(h.tileType) });
    extra.facts.push({ labelKey: 'zoomRange', value: `${h.minZoom} - ${h.maxZoom}` });
    extra.facts.push({ labelKey: 'tiles', value: h.numAddressedTiles.toLocaleString() });
    extra.facts.push({ labelKey: 'size', value: `${src.size.toLocaleString()} B` });
    for (const k of ['name', 'description', 'attribution', 'version']) if (typeof meta[k] === 'string' && meta[k]) extra.facts.push({ labelKey: k, value: String(meta[k]) });
    const layers = Array.isArray(meta.vector_layers) ? (meta.vector_layers as { id?: string; fields?: Record<string, string> }[]) : [];
    if (layers.length) {
        extra.tables.push({ titleKey: 'mvtLayers', headers: ['layer', 'fields'], rows: layers.slice(0, 200).map((l) => [String(l.id ?? ''), Object.keys(l.fields ?? {}).join(', ')]), totalRows: layers.length });
    }
    return {
        extra,
        bounds: lonLatBounds(h.minLon, h.minLat, h.maxLon, h.maxLat),
        minZoom: h.minZoom,
        maxZoom: h.maxZoom,
        tile: async (z, x, y) => {
            const res = await archive.getZxy(z, x, y);
            return res ? drawableTile(new Uint8Array(res.data)) : null;
        },
    };
}
