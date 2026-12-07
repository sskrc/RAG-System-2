import { crsOf, makeConverter } from '../geo/crs';
import type { GeoFeat } from '../geo/types';
import { gdbEpsg, gdbIsProjected, type GdbGeometry, type GdbRow, type GdbTableInfo } from './gdb';

// Rows of a geodatabase layer as what the map viewers take: GeoJSON bytes for
// the map (when the spatial reference is degrees or one the geo readers can
// invert), or plan features (metres of a system this viewer cannot place).

export type MapKind = 'map' | 'plan' | 'none';

export interface LayerMap {
    kind: MapKind;
    /** GeoJSON text, for `kind` 'map'. */
    geojson: string;
    /** Features for the plan drawing, for `kind` 'plan'. */
    plan: GeoFeat[];
    /** How many rows had a geometry. */
    drawn: number;
}

type Position = [number, number];
type Convert = (x: number, y: number) => Position | null;

/** Clockwise in a y-up plane: an outer ring in the geodatabase (holes run the other way). */
const isOuter = (ring: { x: number; y: number }[]): boolean => {
    let sum = 0;
    for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i]; const b = ring[(i + 1) % ring.length];
        sum += (b.x - a.x) * (b.y + a.y);
    }
    return sum >= 0;
};

function geometryOf(g: GdbGeometry, tableType: number, convert: Convert): { type: string; coordinates: unknown } | null {
    const part = (pts: { x: number; y: number }[]): Position[] => pts.flatMap((p) => { const c = convert(p.x, p.y); return c ? [c] : []; });
    if (tableType === 1) {
        const c = g.parts[0]?.[0] && convert(g.parts[0][0].x, g.parts[0][0].y);
        return c ? { type: 'Point', coordinates: c } : null;
    }
    if (tableType === 2) {
        const pts = g.parts.flatMap((p) => part(p));
        return pts.length ? { type: 'MultiPoint', coordinates: pts } : null;
    }
    if (tableType === 3) {
        const lines = g.parts.map(part).filter((l) => l.length >= 2);
        return lines.length ? { type: 'MultiLineString', coordinates: lines } : null;
    }
    if (tableType === 4) {
        const polygons: Position[][][] = [];
        for (const ring of g.parts) {
            const converted = part(ring);
            if (converted.length < 4) continue;
            if (isOuter(ring) || polygons.length === 0) polygons.push([converted]);
            else polygons[polygons.length - 1].push(converted);
        }
        return polygons.length ? { type: 'MultiPolygon', coordinates: polygons } : null;
    }
    return null;
}

export function layerMap(table: GdbTableInfo, rows: GdbRow[]): LayerMap {
    const none: LayerMap = { kind: 'none', geojson: '', plan: [], drawn: 0 };
    const geoField = table.fields.find((f) => f.geometry);
    if (!geoField?.geometry || ![1, 2, 3, 4].includes(table.geometryType)) return none;
    const wkt = geoField.geometry.wkt;
    let convert: Convert;
    let kind: MapKind = 'map';
    if (!gdbIsProjected(wkt)) {
        convert = (x, y) => (Math.abs(y) <= 90 && Math.abs(x) <= 360 ? [x, y] : null);
    } else {
        const epsg = gdbEpsg(wkt);
        const crs = epsg ? crsOf(epsg) : null;
        if (crs) {
            const to = makeConverter(crs);
            convert = (x, y) => { const r = to(x, y); return r ? [r.lon, r.lat] : null; };
        } else {
            kind = 'plan';
            convert = (x, y) => [x, y];
        }
    }
    const nameIndex = table.fields.findIndex((f) => f.type === 4);
    const features: unknown[] = [];
    const plan: GeoFeat[] = [];
    for (const row of rows) {
        if (!row.geometry) continue;
        const geometry = geometryOf(row.geometry, table.geometryType, convert);
        if (!geometry) continue;
        const name = nameIndex >= 0 && row.values[nameIndex] ? String(row.values[nameIndex]) : `#${row.objectId}`;
        if (kind === 'map') features.push({ type: 'Feature', properties: { name }, geometry });
        else {
            const id = `gdb-${row.objectId}`;
            const asPlan = (pts: [number, number][], featKind: GeoFeat['kind']) => plan.push({ id: `${id}-${plan.length}`, kind: featKind, name, points: pts.map(([lon, lat]) => ({ lat, lon })) });
            const coordinates = geometry.coordinates as never;
            if (geometry.type === 'Point') asPlan([coordinates as Position], 'point');
            else if (geometry.type === 'MultiPoint') (coordinates as Position[]).forEach((p) => asPlan([p], 'point'));
            else if (geometry.type === 'MultiLineString') (coordinates as Position[][]).forEach((l) => asPlan(l, 'line'));
            else (coordinates as Position[][][]).forEach((poly) => poly.forEach((ring) => asPlan(ring, 'polygon')));
        }
    }
    const drawn = kind === 'map' ? features.length : new Set(plan.map((f) => f.id.replace(/-\d+$/, ''))).size;
    if (drawn === 0) return none;
    return { kind, geojson: kind === 'map' ? JSON.stringify({ type: 'FeatureCollection', features }) : '', plan, drawn };
}
