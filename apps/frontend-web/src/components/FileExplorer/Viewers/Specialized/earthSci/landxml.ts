import { type GeoExtra, type GeoFeat, type GeoPt, emptyExtra, utf8 } from '../geo/types';

// LandXML: surface points and faces, alignments (lines, curves, spirals,
// irregular lines), parcels and CgPoints. Coordinates are northing/easting in
// the file's own grid (metres or feet), so the result is a plan with no map.

export const looksLikeLandXml = (head: Uint8Array): boolean => /<LandXML\b/.test(new TextDecoder('latin1').decode(head.subarray(0, 8192)));

const MAX_FACES = 2500;

const nums = (s: string | null | undefined): number[] => (s ?? '').trim().split(/\s+/).filter(Boolean).map(Number);
const kids = (el: Element, name: string): Element[] => Array.from(el.children).filter(c => c.localName === name);
const kid = (el: Element, name: string): Element | null => kids(el, name)[0] ?? null;
/** "northing easting [z]" -> a plan point (lat holds y = northing, lon holds x = easting). */
const ne = (s: string | null | undefined): GeoPt | null => { const v = nums(s); return v.length >= 2 && Number.isFinite(v[0] + v[1]) ? { lat: v[0], lon: v[1], alt: v[2] ?? null } : null; };
const pointOf = (el: Element | null): GeoPt | null => (el ? ne(el.textContent) : null);

function arc(start: GeoPt, centre: GeoPt, end: GeoPt, clockwise: boolean): GeoPt[] {
    const a0 = Math.atan2(start.lat - centre.lat, start.lon - centre.lon);
    let a1 = Math.atan2(end.lat - centre.lat, end.lon - centre.lon);
    if (clockwise) { while (a1 > a0) a1 -= 2 * Math.PI; } else { while (a1 < a0) a1 += 2 * Math.PI; }
    const r = Math.hypot(start.lat - centre.lat, start.lon - centre.lon);
    const n = Math.max(4, Math.min(64, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 24))));
    const pts: GeoPt[] = [];
    for (let k = 0; k <= n; k++) { const a = a0 + ((a1 - a0) * k) / n; pts.push({ lat: centre.lat + r * Math.sin(a), lon: centre.lon + r * Math.cos(a) }); }
    return pts;
}

function coordGeom(cg: Element): GeoPt[] {
    const pts: GeoPt[] = [];
    const push = (p: GeoPt | null) => { if (p) pts.push(p); };
    for (const seg of Array.from(cg.children)) {
        const name = seg.localName;
        const s = pointOf(kid(seg, 'Start')); const e = pointOf(kid(seg, 'End'));
        if (name === 'Line') { push(s); push(e); }
        else if (name === 'Curve') {
            const c = pointOf(kid(seg, 'Center'));
            if (s && e && c) pts.push(...arc(s, c, e, seg.getAttribute('rot') === 'cw')); else { push(s); push(e); }
        } else if (name === 'Spiral') { push(s); push(pointOf(kid(seg, 'PI'))); push(e); }
        else if (name === 'IrregularLine') {
            const list = nums(kid(seg, 'PntList2D')?.textContent ?? kid(seg, 'PntList3D')?.textContent);
            const step = kid(seg, 'PntList3D') && !kid(seg, 'PntList2D') ? 3 : 2;
            for (let k = 0; k + 1 < list.length; k += step) pts.push({ lat: list[k], lon: list[k + 1] });
        }
    }
    return pts;
}

export function readLandXml(bytes: Uint8Array): GeoExtra {
    const text = utf8(bytes);
    const dom = new DOMParser().parseFromString(text, 'application/xml');
    if (dom.getElementsByTagName('parsererror').length) throw new Error('LandXML is not well-formed XML');
    const root = dom.documentElement;
    if (root.localName !== 'LandXML') throw new Error('not LandXML');
    const out = emptyExtra('LandXML', text.slice(0, 400000));
    out.planar = true;
    const features: GeoFeat[] = [];
    const units = kid(root, 'Units');
    const unit = units && units.firstElementChild;
    const project = kid(root, 'Project');
    const app = kid(root, 'Application');
    out.facts.push({ labelKey: 'version', value: root.getAttribute('version') ?? '' });
    if (project?.getAttribute('name')) out.facts.push({ labelKey: 'title', value: project.getAttribute('name') ?? '' });
    if (app?.getAttribute('name')) out.facts.push({ labelKey: 'program', value: `${app.getAttribute('name')} ${app.getAttribute('version') ?? ''}`.trim() });
    if (unit) out.facts.push({ labelKey: 'units', value: `${unit.localName}: ${unit.getAttribute('linearUnit') ?? ''}` });
    const tableRows: string[][] = [];
    const cg = kid(root, 'CgPoints');
    const cgPoints = cg ? kids(cg, 'CgPoint') : [];
    for (const p of cgPoints.slice(0, 3000)) {
        const pt = ne(p.textContent);
        if (pt) features.push({ id: `cg${features.length}`, kind: 'point', name: p.getAttribute('name'), points: [pt] });
    }
    if (cgPoints.length) tableRows.push(['CgPoints', String(cgPoints.length)]);
    const surfaces = kid(root, 'Surfaces');
    for (const s of surfaces ? kids(surfaces, 'Surface') : []) {
        const def = kid(s, 'Definition');
        if (!def) continue;
        const pnts = kid(def, 'Pnts');
        const faces = kid(def, 'Faces');
        const byId = new Map<string, GeoPt>();
        for (const p of pnts ? kids(pnts, 'P') : []) { const pt = ne(p.textContent); if (pt) byId.set(p.getAttribute('id') ?? '', pt); }
        const fl = faces ? kids(faces, 'F') : [];
        const step = Math.max(1, Math.ceil(fl.length / MAX_FACES));
        for (let k = 0; k < fl.length; k += step) {
            const ids = (fl[k].textContent ?? '').trim().split(/\s+/);
            const pts = ids.slice(0, 3).map(id => byId.get(id)).filter((p): p is GeoPt => !!p);
            if (pts.length === 3) features.push({ id: `s${features.length}`, kind: 'polygon', closed: true, name: null, points: pts });
        }
        if (step > 1) out.notes.push('truncated');
        if (byId.size && fl.length === 0) for (const p of Array.from(byId.values()).slice(0, 3000)) features.push({ id: `sp${features.length}`, kind: 'point', points: [p] });
        tableRows.push([`${s.getAttribute('name') ?? 'surface'} (${def.getAttribute('surfType') ?? ''})`, `${byId.size} points, ${fl.length} faces`]);
    }
    const aligns = kid(root, 'Alignments');
    for (const grp of aligns ? [aligns] : []) {
        for (const a of kids(grp, 'Alignment')) {
            const g = kid(a, 'CoordGeom');
            const pts = g ? coordGeom(g) : [];
            if (pts.length >= 2) features.push({ id: `a${features.length}`, kind: 'route', name: a.getAttribute('name'), points: pts });
            tableRows.push([`${a.getAttribute('name') ?? 'alignment'}`, `alignment, start station ${a.getAttribute('staStart') ?? '?'}, length ${a.getAttribute('length') ?? '?'}`]);
        }
    }
    const parcels = kid(root, 'Parcels');
    for (const par of parcels ? kids(parcels, 'Parcel') : []) {
        const g = kid(par, 'CoordGeom');
        const pts = g ? coordGeom(g) : [];
        if (pts.length >= 3) features.push({ id: `p${features.length}`, kind: 'polygon', closed: true, name: par.getAttribute('name'), points: pts });
        tableRows.push([`${par.getAttribute('name') ?? 'parcel'}`, `parcel, area ${par.getAttribute('area') ?? '?'}`]);
    }
    const plan = kid(root, 'PlanFeatures');
    for (const pf of plan ? kids(plan, 'PlanFeature') : []) {
        const g = kid(pf, 'CoordGeom');
        const pts = g ? coordGeom(g) : [];
        if (pts.length >= 2) features.push({ id: `pf${features.length}`, kind: 'line', name: pf.getAttribute('name'), points: pts });
    }
    out.features = features;
    if (tableRows.length) out.tables.push({ titleKey: 'landxmlContent', headers: ['name', 'content'], rows: tableRows.slice(0, 300) });
    if (features.length === 0) out.notes.push('noPosition');
    return out;
}
