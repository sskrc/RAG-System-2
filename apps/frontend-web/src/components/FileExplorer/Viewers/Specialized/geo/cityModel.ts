// CityJSON (.city.json) and CityGML / GML (.citygml, .gml): building footprints.
// A footprint is the building's ground surface; a building with none gets the
// bounding box of its vertices. Coordinates go on the map when the CRS is one
// crs.ts inverts, and otherwise stay a plan in metres.
import { type GeoExtra, emptyExtra, utf8 } from './types';
import { type RawFeat, placeFeatures } from './place';
import { crsOf, epsgFromName } from './crs';
import { MAX_FEATURES } from './limits';

interface Obj {
    id: string;
    type: string;
    name: string;
    height: string;
    rings: number[][][];
}

const bboxRing = (pts: number[][]): number[][] => {
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
};

/** GML CRS URNs for geographic systems are lat-lon; the readers want lon-lat. */
const orderFor = (srsName: string | null, epsg: number | null, rings: number[][][]): number[][][] => {
    const crs = epsg != null ? crsOf(epsg) : null;
    if (crs?.geographic && srsName && /urn:ogc:def:crs|opengis\.net\/def\/crs/i.test(srsName)) {
        return rings.map(r => r.map(c => [c[1], c[0], ...c.slice(2)]));
    }
    return rings;
};

const buildResult = (label: string, rawText: string, objs: Obj[], srsName: string | null): GeoExtra => {
    const out = emptyExtra(label, rawText);
    const epsg = epsgFromName(srsName);
    const raw: RawFeat[] = [];
    let skipped = 0;
    for (const o of objs) {
        const rings = orderFor(srsName, epsg, o.rings);
        rings.forEach((ring, i) => {
            if (raw.length >= MAX_FEATURES) { skipped += 1; return; }
            raw.push({ id: `${o.id}-${i}`, kind: 'polygon', name: o.name || o.id, coords: ring });
        });
    }
    const placed = placeFeatures(raw, epsg);
    out.features = placed.features;
    out.planar = placed.planar;
    if (placed.planar) out.notes.push(placed.unsupportedCrs ? 'unsupportedCrs' : epsg == null ? 'noCrs' : 'planar');
    if (skipped > 0) out.notes.push('truncated');
    if (srsName) out.facts.push({ labelKey: 'crs', value: epsg != null ? `EPSG:${epsg}` : srsName });
    out.facts.push({ labelKey: 'objects', value: String(objs.length) });
    const types = new Map<string, number>();
    objs.forEach(o => types.set(o.type, (types.get(o.type) ?? 0) + 1));
    out.tables.push({ titleKey: 'objectTypes', headers: ['type', 'count'], rows: [...types].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)]) });
    out.tables.push({
        titleKey: 'buildings',
        headers: ['id', 'name', 'type', 'height'],
        rows: objs.slice(0, 200).map(o => [o.id, o.name, o.type, o.height]),
        totalRows: objs.length,
    });
    return out;
};

// --- CityJSON --------------------------------------------------------------

type Json = Record<string, unknown>;

export const readCityJson = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const doc = JSON.parse(text) as Json;
    if (doc.type !== 'CityJSON') throw new Error('not CityJSON');
    const tr = doc.transform as { scale?: number[]; translate?: number[] } | undefined;
    const scale = tr?.scale ?? [1, 1, 1];
    const translate = tr?.translate ?? [0, 0, 0];
    const verts = (Array.isArray(doc.vertices) ? doc.vertices : []) as number[][];
    const vertex = (i: number): number[] => {
        const v = verts[i];
        if (!v) return [NaN, NaN, NaN];
        return [v[0] * scale[0] + translate[0], v[1] * scale[1] + translate[1], v[2] * scale[2] + translate[2]];
    };
    const meta = doc.metadata as Json | undefined;
    const srsName = typeof meta?.referenceSystem === 'string' ? meta.referenceSystem : null;
    const objects = (doc.CityObjects ?? {}) as Record<string, Json>;
    const objs: Obj[] = [];
    for (const [id, o] of Object.entries(objects)) {
        const type = String(o.type ?? '');
        const attrs = (o.attributes ?? {}) as Json;
        const geometry = Array.isArray(o.geometry) ? (o.geometry as Json[]) : [];
        const ground: number[][][] = [];
        const allPts: number[][] = [];
        let lowest: { z: number; ring: number[][] }[] = [];
        for (const g of geometry) {
            // Flatten boundaries to surfaces: a surface is a list of rings of vertex indices.
            const surfaces: number[][][] = [];
            const depth = g.type === 'Solid' ? 2 : g.type === 'CompositeSolid' || g.type === 'MultiSolid' ? 3 : g.type === 'MultiSurface' || g.type === 'CompositeSurface' ? 1 : -1;
            if (depth < 0) continue;
            const collect = (b: unknown, d: number) => {
                if (!Array.isArray(b)) return;
                if (d === 0) { surfaces.push(b as number[][]); return; }
                b.forEach(x => collect(x, d - 1));
            };
            collect(g.boundaries, depth);
            const sem = g.semantics as { surfaces?: Json[]; values?: unknown } | undefined;
            const values = Array.isArray(sem?.values) ? (sem?.values as unknown[]).flat(2) as (number | null)[] : [];
            surfaces.forEach((surf, i) => {
                const ring = (surf[0] ?? []).map(vertex);
                if (ring.length < 3) return;
                allPts.push(...ring);
                const semType = sem?.surfaces && values[i] != null ? String(sem.surfaces[values[i] as number]?.type ?? '') : '';
                if (semType === 'GroundSurface') ground.push(ring);
                else if (!semType) lowest.push({ z: ring.reduce((s, p) => s + p[2], 0) / ring.length, ring });
            });
        }
        let rings = ground;
        if (rings.length === 0 && lowest.length > 0) {
            const zMin = Math.min(...lowest.map(l => l.z));
            lowest = lowest.filter(l => l.z <= zMin + 0.3);
            // Only flat surfaces: a roof of a single-surface geometry is not a footprint.
            rings = lowest.filter(l => Math.max(...l.ring.map(p => p[2])) - Math.min(...l.ring.map(p => p[2])) < 0.3).map(l => l.ring);
        }
        if (rings.length === 0 && allPts.length > 0) rings = [bboxRing(allPts)];
        if (rings.length === 0) continue;
        const h = attrs.measuredHeight ?? attrs.height ?? attrs['bldg:measuredHeight'];
        objs.push({
            id,
            type,
            name: String(attrs.name ?? attrs['gml:name'] ?? ''),
            height: h != null ? String(h) : '',
            rings: rings.map(r => r.map(p => [p[0], p[1], p[2]])),
        });
    }
    const out = buildResult('CityJSON', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text, objs, srsName);
    if (typeof doc.version === 'string') out.facts.unshift({ labelKey: 'version', value: `CityJSON ${doc.version}` });
    return out;
};

// --- CityGML / GML ---------------------------------------------------------

export const looksLikeCityGml = (head: Uint8Array): boolean => {
    const text = utf8(head.subarray(0, 8192));
    return /^\s*</.test(text) && /opengis\.net\/(?:citygml|gml)|<(?:\w+:)?CityModel\b/.test(text);
};

const gmlAll = (root: Document | Element, name: string): Element[] => Array.from(root.getElementsByTagNameNS('*', name));

const numbers = (s: string): number[] => s.trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite);

const ringOf = (poly: Element, dimDefault: number): number[][] => {
    const exterior = gmlAll(poly, 'exterior')[0] ?? poly;
    const posList = gmlAll(exterior, 'posList')[0];
    if (posList?.textContent) {
        const dim = Number(posList.getAttribute('srsDimension')) || Number(exterior.closest('[srsDimension]')?.getAttribute('srsDimension')) || dimDefault;
        const n = numbers(posList.textContent);
        const out: number[][] = [];
        for (let i = 0; i + dim <= n.length; i += dim) out.push(n.slice(i, i + dim));
        return out;
    }
    const poses = gmlAll(exterior, 'pos');
    if (poses.length > 0) return poses.map(p => numbers(p.textContent ?? ''));
    const coords = gmlAll(exterior, 'coordinates')[0];
    if (coords?.textContent) return coords.textContent.trim().split(/\s+/).map(numbers);
    return [];
};

export const readCityGml = (bytes: Uint8Array, label: 'CityGML' | 'GML'): GeoExtra => {
    const text = utf8(bytes);
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror')[0]) throw new Error('Invalid XML document');
    const srsName = doc.querySelector('[srsName]')?.getAttribute('srsName') ?? null;
    const dimDefault = 3;
    const objs: Obj[] = [];
    const buildings = [...gmlAll(doc, 'Building'), ...gmlAll(doc, 'BuildingPart')];
    const nameOf = (el: Element) => gmlAll(el, 'name')[0]?.textContent?.trim() || '';
    const attr = (el: Element, n: string) => gmlAll(el, n)[0]?.textContent?.trim() || '';
    // A building part is inside its building; take the outermost only.
    const top = buildings.filter(b => !buildings.some(o => o !== b && o.contains(b)));
    for (const b of top) {
        const id = b.getAttribute('gml:id') ?? b.getAttributeNS('http://www.opengis.net/gml', 'id') ?? b.getAttribute('id') ?? `b${objs.length}`;
        const grounds = gmlAll(b, 'GroundSurface');
        let polys = grounds.flatMap(g => gmlAll(g, 'Polygon'));
        if (polys.length === 0) polys = gmlAll(b, 'lod0FootPrint').concat(gmlAll(b, 'lod0RoofEdge')).flatMap(g => gmlAll(g, 'Polygon'));
        let rings = polys.map(p => ringOf(p, dimDefault)).filter(r => r.length >= 3);
        if (rings.length === 0) {
            const all = gmlAll(b, 'Polygon').flatMap(p => ringOf(p, dimDefault));
            if (all.length > 0) rings = [bboxRing(all)];
        }
        if (rings.length === 0) continue;
        objs.push({ id, type: b.localName, name: nameOf(b), height: attr(b, 'measuredHeight') || attr(b, 'height'), rings });
        if (objs.length >= MAX_FEATURES) break;
    }
    // Plain GML (or a CityModel with other objects): its polygons, as they are.
    if (objs.length === 0) {
        gmlAll(doc, 'Polygon').slice(0, MAX_FEATURES).forEach((p, i) => {
            const r = ringOf(p, 2);
            if (r.length >= 3) objs.push({ id: `polygon-${i}`, type: 'Polygon', name: '', height: '', rings: [r] });
        });
    }
    return buildResult(label, text.length > 2_000_000 ? text.slice(0, 2_000_000) : text, objs, srsName);
};
