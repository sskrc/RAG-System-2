import { type GeoExtra, emptyExtra } from '../geo/types';
import { type RawFeat, placeFeatures } from '../geo/place';
import { MAX_FEATURES } from '../geo/limits';
import { SQLITE_LIMIT, openSqlite, rowsOf } from './sqlite';

// GeoPackage (.gpkg): SQLite with gpkg_contents listing the layers. A feature
// row's geometry is a GeoPackage binary: a small header (flags, SRS id,
// optional envelope) and then WKB. Raster tile tables are listed, not drawn.

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Pushes the lines, polygons and points of one WKB geometry; returns where it ended. */
function readWkb(dv: DataView, start: number, push: (kind: RawFeat['kind'], coords: number[][]) => void): number {
    let p = start;
    const le = dv.getUint8(p) === 1;
    p += 1;
    const raw = dv.getUint32(p, le);
    p += 4;
    let type = raw & 0xffff;
    let z = (raw & 0x80000000) !== 0;
    let m = (raw & 0x40000000) !== 0;
    if (raw & 0x20000000) p += 4;
    const iso = Math.floor(type / 1000);
    if (iso === 1) z = true; else if (iso === 2) m = true; else if (iso === 3) { z = true; m = true; }
    type %= 1000;
    const dim = 2 + (z ? 1 : 0) + (m ? 1 : 0);
    const coord = (): number[] => {
        const c: number[] = [];
        for (let k = 0; k < dim; k++) { c.push(dv.getFloat64(p, le)); p += 8; }
        return c.slice(0, z ? 3 : 2);
    };
    const count = () => {
        const n = dv.getUint32(p, le);
        p += 4;
        if (n > (dv.byteLength - p) / 8) throw new Error('WKB: count past the end');
        return n;
    };
    const ring = () => { const n = count(); const r: number[][] = []; for (let k = 0; k < n; k++) r.push(coord()); return r; };
    switch (type) {
        case 1: { const c = coord(); if (!Number.isNaN(c[0])) push('point', [c]); return p; }
        case 2: { const r = ring(); if (r.length) push('line', r); return p; }
        case 3: { const n = count(); for (let k = 0; k < n; k++) { const r = ring(); if (r.length) push('polygon', r); } return p; }
        case 4: case 5: case 6: case 7: { const n = count(); for (let k = 0; k < n; k++) p = readWkb(dv, p, push); return p; }
        default: throw new Error(`WKB: unsupported geometry type ${raw}`);
    }
}

/** The geometry of a GeoPackage blob: the SRS id it states and the pieces. */
function readGpb(blob: Uint8Array, push: (kind: RawFeat['kind'], coords: number[][]) => void): void {
    if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error('not a GeoPackage geometry');
    const flags = blob[3];
    if (flags & 0x10) return; // empty
    const envelope = [0, 32, 48, 48, 64][(flags >> 1) & 7] ?? 0;
    const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    readWkb(dv, 8 + envelope, push);
}

export async function readGpkg(bytes: Uint8Array): Promise<GeoExtra> {
    if (bytes.length > SQLITE_LIMIT) throw new Error(`TOO_LARGE: ${bytes.length} > ${SQLITE_LIMIT}`);
    const db = await openSqlite(bytes);
    const out = emptyExtra('GeoPackage', '');
    const contents = rowsOf(db, 'SELECT table_name, data_type, identifier, srs_id FROM gpkg_contents');
    const geomCols = new Map(rowsOf(db, 'SELECT table_name, column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns').map((r) => [String(r[0]), r]));
    const epsgOf = new Map<number, number>();
    try { for (const r of rowsOf(db, 'SELECT srs_id, organization, organization_coordsys_id FROM gpkg_spatial_ref_sys')) epsgOf.set(Number(r[0]), String(r[1]).toUpperCase() === 'EPSG' ? Number(r[2]) : -1); } catch { /* none */ }
    const rows: string[][] = [];
    const raw: RawFeat[] = [];
    let epsg: number | null = null;
    let tileTables = 0;
    for (const [table, type, ident, srs] of contents) {
        const name = String(table);
        let n = 0;
        try { n = Number(rowsOf(db, `SELECT count(*) FROM ${quote(name)}`)[0]?.[0] ?? 0); } catch { /* a view that fails */ }
        const g = geomCols.get(name);
        rows.push([name, String(type), String(ident ?? ''), g ? String(g[2]) : '', `${String(srs)}`, String(n)]);
        if (String(type) === 'tiles') tileTables += 1;
        if (String(type) !== 'features' || !g) continue;
        const code = epsgOf.get(Number(g[3])) ?? -1;
        if (epsg == null && code > 0) epsg = code;
        const col = quote(String(g[1]));
        const left = MAX_FEATURES - raw.length;
        if (left <= 0) continue;
        const res = db.exec(`SELECT rowid, ${col} FROM ${quote(name)} WHERE ${col} IS NOT NULL LIMIT ${left}`);
        for (const [rid, blob] of res[0]?.values ?? []) {
            try {
                readGpb(blob as Uint8Array, (kind, coords) => raw.push({ id: `gpkg-${raw.length}`, kind, name: `${name} #${rid}`, coords }));
            } catch { /* one unreadable geometry does not stop the layer */ }
            if (raw.length >= MAX_FEATURES) break;
        }
    }
    const placed = placeFeatures(raw, epsg);
    out.features = placed.features;
    out.planar = placed.planar;
    if (placed.planar) out.notes.push(placed.unsupportedCrs ? 'unsupportedCrs' : 'planar');
    if (tileTables) out.notes.push('gpkgTiles');
    if (raw.length >= MAX_FEATURES) out.notes.push('truncated');
    out.facts.push({ labelKey: 'layers', value: String(contents.length) });
    if (epsg != null) out.facts.push({ labelKey: 'srid', value: `EPSG:${epsg}` });
    out.facts.push({ labelKey: 'features', value: raw.length.toLocaleString() });
    out.tables.push({ titleKey: 'gpkgLayers', headers: ['table', 'type', 'identifier', 'geometry', 'srs', 'rows'], rows: rows.slice(0, 200), totalRows: rows.length });
    out.rawText = rows.map((r) => r.join('\t')).join('\n');
    return out;
}
