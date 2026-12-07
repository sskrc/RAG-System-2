import { emptyExtra } from '../geo/types';
import { drawableTile, lonLatBounds, type TileLayer } from './tileLayer';
import { SQLITE_LIMIT, openSqlite, rowsOf } from './sqlite';

// MBTiles: a SQLite file with a `metadata` table and a `tiles` table whose
// rows count from the south (TMS), so y is flipped. The file is held whole
// (sql.js), up to SQLITE_LIMIT.

export async function openMbtiles(bytes: Uint8Array): Promise<TileLayer> {
    if (bytes.length > SQLITE_LIMIT) throw new Error(`TOO_LARGE: ${bytes.length} > ${SQLITE_LIMIT}`);
    const db = await openSqlite(bytes);
    const meta = new Map<string, string>();
    for (const [k, v] of rowsOf(db, 'SELECT name, value FROM metadata')) meta.set(String(k), String(v));
    const range = rowsOf(db, 'SELECT min(zoom_level), max(zoom_level), count(*) FROM tiles')[0] ?? [];
    const minZoom = Number(meta.get('minzoom') ?? range[0] ?? 0);
    const maxZoom = Number(meta.get('maxzoom') ?? range[1] ?? 0);
    const bb = (meta.get('bounds') ?? '').split(',').map(Number);
    const extra = emptyExtra('MBTiles', [...meta].map(([k, v]) => `${k}: ${v.length > 300 ? `${v.slice(0, 300)}...` : v}`).join('\n'));
    extra.facts.push({ labelKey: 'tileType', value: (meta.get('format') ?? '').toUpperCase() });
    extra.facts.push({ labelKey: 'zoomRange', value: `${range[0] ?? minZoom} - ${range[1] ?? maxZoom}` });
    extra.facts.push({ labelKey: 'tiles', value: Number(range[2] ?? 0).toLocaleString() });
    for (const k of ['name', 'description', 'attribution', 'version', 'type']) { const v = meta.get(k); if (v) extra.facts.push({ labelKey: k, value: v.slice(0, 300) }); }
    try {
        const layers = (JSON.parse(meta.get('json') ?? '{}') as { vector_layers?: { id?: string; fields?: Record<string, string> }[] }).vector_layers ?? [];
        if (layers.length) extra.tables.push({ titleKey: 'mvtLayers', headers: ['layer', 'fields'], rows: layers.slice(0, 200).map((l) => [String(l.id ?? ''), Object.keys(l.fields ?? {}).join(', ')]), totalRows: layers.length });
    } catch { /* the json entry is optional */ }
    const stmt = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?');
    return {
        extra,
        bounds: bb.length === 4 ? lonLatBounds(bb[0], bb[1], bb[2], bb[3]) : null,
        minZoom: Number.isFinite(minZoom) ? minZoom : 0,
        maxZoom: Number.isFinite(maxZoom) ? maxZoom : 22,
        tile: async (z, x, y) => {
            stmt.bind([z, x, 2 ** z - 1 - y]);
            const data = stmt.step() ? (stmt.get()[0] as Uint8Array | null) : null;
            stmt.reset();
            return data ? drawableTile(data) : null;
        },
    };
}
