import { unzipSync } from 'fflate';
import { rgbCss } from './palette';
import { type EarthDoc, type TreeNode, cut, emptyDoc, latin1, utf8 } from './types';

// GIS project and layer documents, shown as a tree of layers: ArcGIS layer files
// (.lyrx, CIM JSON) and project packages (.aprx, a zip of CIM JSON), and QGIS
// projects (.qgz zip, .qgs), layer definitions (.qlr) and styles (.qml).

const MAX_ENTRY = 64 * 1024 * 1024;

export const looksLikeLyrx = (head: Uint8Array): boolean => /"type"\s*:\s*"CIM(LayerDocument|Layer|MapDocument)/.test(latin1(head.subarray(0, 8192)));
/** `.qml` is also a Qt UI/QML file: a QGIS style starts with a `qgis` element. */
export const looksLikeQgisQml = (head: Uint8Array): boolean => /<!DOCTYPE\s+qgis|<qgis[\s>]/.test(latin1(head.subarray(0, 4096)));

const swatchOf = (rgb: number[] | undefined): string | undefined => (rgb && rgb.length >= 3 && rgb.slice(0, 3).every(Number.isFinite) ? rgbCss(rgb[0], rgb[1], rgb[2]) : undefined);

// ---------------------------------------------------------------- ArcGIS CIM

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function cimColor(v: unknown): string | undefined {
    if (!isObj(v)) return undefined;
    if (str(v.type) === 'CIMRGBColor') return swatchOf(arr(v.values) as number[]);
    return undefined;
}

/** The first fill or stroke colour found in a symbol reference. */
function cimSymbolColor(sym: unknown): string | undefined {
    if (!isObj(sym)) return undefined;
    const inner = isObj(sym.symbol) ? sym.symbol : sym;
    for (const layer of arr(inner.symbolLayers)) {
        if (!isObj(layer)) continue;
        const c = cimColor(layer.color);
        if (c) return c;
    }
    return undefined;
}

function cimRenderer(r: unknown): TreeNode | null {
    if (!isObj(r)) return null;
    const type = str(r.type).replace(/^CIM/, '');
    const field = arr(r.fields).map(str).filter(Boolean).join(', ') || str(r.field);
    const node: TreeNode = { label: type || 'renderer', detail: field, children: [], swatch: cimSymbolColor(r.symbol) ?? cimSymbolColor(r.defaultSymbol) };
    for (const g of arr(r.groups)) {
        if (!isObj(g)) continue;
        for (const c of arr(g.classes)) {
            if (!isObj(c)) continue;
            node.children.push({ label: str(c.label) || arr(c.values).map(v => (isObj(v) ? arr(v.fieldValues).map(str).join(', ') : str(v))).join('; '), swatch: cimSymbolColor(c.symbol), children: [] });
        }
    }
    for (const b of arr(r.breaks)) {
        if (isObj(b)) node.children.push({ label: str(b.label) || `${str(b.upperBound)}`, detail: `<= ${str(b.upperBound)}`, swatch: cimSymbolColor(b.symbol), children: [] });
    }
    if (node.children.length > 300) node.children.length = 300;
    return node;
}

function cimLayerNode(def: Json, byUri: Map<string, Json>, seen: Set<Json>): TreeNode {
    const type = str(def.type).replace(/^CIM/, '');
    const node: TreeNode = { label: str(def.name) || type, detail: [type, def.visibility === false ? 'hidden' : ''].filter(Boolean).join(', '), children: [] };
    if (seen.has(def)) return node;
    seen.add(def);
    const table = isObj(def.featureTable) ? def.featureTable : null;
    const conn = table && isObj(table.dataConnection) ? table.dataConnection : isObj(def.dataConnection) ? def.dataConnection : null;
    if (conn) {
        const src = [str(conn.workspaceFactory), str(conn.dataset) || str(conn.featureClass), str(conn.workspaceConnectionString).replace(/^DATABASE=/i, '')].filter(Boolean).join(' | ');
        if (src) node.children.push({ label: 'source', detail: src, children: [] });
    }
    if (isObj(def.dataConnection) || (def.url && typeof def.url === 'string')) { if (typeof def.url === 'string') node.children.push({ label: 'url', detail: def.url, children: [] }); }
    if (table && str(table.definitionExpression)) node.children.push({ label: 'definitionQuery', detail: str(table.definitionExpression), children: [] });
    if (table && arr(table.fieldDescriptions).length) node.children.push({ label: 'fields', detail: arr(table.fieldDescriptions).map(f => (isObj(f) ? str(f.alias) || str(f.fieldName) : '')).filter(Boolean).slice(0, 40).join(', '), children: [] });
    const renderer = cimRenderer(def.renderer);
    if (renderer) node.children.push(renderer);
    if (def.minScale || def.maxScale) node.children.push({ label: 'scaleRange', detail: `${str(def.maxScale) || 0} - ${str(def.minScale) || 0}`, children: [] });
    const labels = arr(def.labelClasses).filter(isObj);
    if (labels.length) node.children.push({ label: 'labels', detail: labels.map(l => str(l.name) || str(l.expression)).join(', '), children: [] });
    for (const uri of arr(def.layers)) {
        const sub = byUri.get(str(uri).toLowerCase());
        if (sub) node.children.push(cimLayerNode(sub, byUri, seen));
        else if (str(uri)) node.children.push({ label: str(uri), children: [] });
    }
    return node;
}

function cimTree(docs: Json[]): TreeNode[] {
    const byUri = new Map<string, Json>();
    const all: Json[] = [];
    for (const d of docs) for (const l of arr(d.layerDefinitions)) if (isObj(l)) { all.push(l); if (l.uRI) byUri.set(str(l.uRI).toLowerCase(), l); }
    const referenced = new Set<Json>();
    for (const l of all) for (const u of arr(l.layers)) { const t = byUri.get(str(u).toLowerCase()); if (t) referenced.add(t); }
    const seen = new Set<Json>();
    return all.filter(l => !referenced.has(l)).map(l => cimLayerNode(l, byUri, seen));
}

export function readLyrx(bytes: Uint8Array): EarthDoc {
    const text = utf8(bytes);
    const json = JSON.parse(text) as unknown;
    if (!isObj(json)) throw new Error('not a CIM document');
    const doc = emptyDoc('ArcGIS LYRX');
    doc.facts.push({ label: 'documentType', value: str(json.type) });
    if (json.version) doc.facts.push({ label: 'version', value: str(json.version) });
    if (json.build) doc.facts.push({ label: 'build', value: str(json.build) });
    doc.tree = cimTree([json]);
    const count = arr(json.layerDefinitions).length;
    doc.facts.push({ label: 'layers', value: String(count) });
    doc.raw = JSON.stringify(json, null, 2).slice(0, 400000);
    return doc;
}

export function readAprx(bytes: Uint8Array): EarthDoc {
    const files = unzipSync(bytes, { filter: f => /\.(json|xml)$/i.test(f.name) && f.originalSize <= 8 * 1024 * 1024 });
    const names = Object.keys(files).sort();
    const doc = emptyDoc('ArcGIS APRX');
    const rows: string[][] = [];
    const docs: Json[] = [];
    const maps: Json[] = [];
    for (const name of names) {
        if (!/\.json$/i.test(name)) { rows.push([name, 'XML', '']); continue; }
        try {
            const j = JSON.parse(utf8(files[name])) as unknown;
            if (!isObj(j)) continue;
            rows.push([name, str(j.type).replace(/^CIM/, ''), str(j.name)]);
            if (str(j.type) === 'CIMMap') maps.push(j);
            if (Array.isArray(j.layerDefinitions)) docs.push(j);
            else if (str(j.type).endsWith('Layer')) docs.push({ layerDefinitions: [j] });
        } catch { rows.push([name, 'JSON (unreadable)', '']); }
    }
    if (rows.length === 0) throw new Error('no CIM documents in the package');
    // every JSON part that is a layer definition, whether it sits in a map or alone
    const mapNodes: TreeNode[] = [];
    for (const m of maps) {
        const layerRefs = arr(m.layers).map(str).filter(Boolean);
        mapNodes.push({ label: str(m.name) || 'map', detail: `Map, ${layerRefs.length} layers`, children: layerRefs.map(r => ({ label: r.replace(/^CIMPATH=/i, ''), children: [] })) });
    }
    const layerTree = cimTree(docs);
    doc.tree = [...mapNodes, ...layerTree];
    doc.facts.push({ label: 'parts', value: String(names.length) });
    doc.facts.push({ label: 'maps', value: String(maps.length) });
    doc.tables.push({ title: 'parts', headers: ['path', 'type', 'name'], rows: cut(rows), total: rows.length });
    doc.raw = names.join('\n');
    return doc;
}

// ---------------------------------------------------------------- QGIS

const kids = (el: Element, name: string): Element[] => Array.from(el.children).filter(c => c.localName === name);
const kid = (el: Element, name: string): Element | null => kids(el, name)[0] ?? null;

function parseXml(text: string): Element {
    const dom = new DOMParser().parseFromString(text, 'application/xml');
    if (dom.getElementsByTagName('parsererror').length) throw new Error('not well-formed XML');
    return dom.documentElement;
}

/** `r,g,b,a` from the first colour option or property under `el`. */
function qgisColor(el: Element): string | undefined {
    const opts = Array.from(el.getElementsByTagName('Option')).filter(o => o.getAttribute('name') === 'color' || o.getAttribute('name') === 'outline_color').concat(Array.from(el.getElementsByTagName('prop')).filter(o => o.getAttribute('k') === 'color'));
    for (const o of opts) {
        const v = (o.getAttribute('value') ?? o.getAttribute('v') ?? '').split(',').map(Number);
        const c = swatchOf(v);
        if (c) return c;
    }
    return undefined;
}

function qgisRenderer(layer: Element): TreeNode | null {
    const r = kid(layer, 'renderer-v2');
    if (!r) {
        const rr = kid(layer, 'pipe') && kid(kid(layer, 'pipe')!, 'rasterrenderer');
        return rr ? { label: rr.getAttribute('type') ?? 'raster', detail: `band ${rr.getAttribute('band') ?? rr.getAttribute('grayBand') ?? ''}, opacity ${rr.getAttribute('opacity') ?? 1}`, children: [] } : null;
    }
    return qgisRendererNode(r);
}

function qgisRendererNode(r: Element): TreeNode {
    const symbols = new Map<string, Element>();
    const symEl = kid(r, 'symbols');
    for (const s of symEl ? kids(symEl, 'symbol') : []) symbols.set(s.getAttribute('name') ?? '', s);
    const colorOf = (key: string | null) => { const s = key !== null ? symbols.get(key) : undefined; return s ? qgisColor(s) : undefined; };
    const type = r.getAttribute('type') ?? 'renderer';
    const node: TreeNode = { label: type, detail: r.getAttribute('attr') ?? '', children: [] };
    if (type === 'singleSymbol') node.swatch = colorOf('0');
    const cats = kid(r, 'categories');
    for (const c of cats ? kids(cats, 'category') : []) node.children.push({ label: c.getAttribute('label') || c.getAttribute('value') || '', swatch: colorOf(c.getAttribute('symbol')), children: [] });
    const ranges = kid(r, 'ranges');
    for (const g of ranges ? kids(ranges, 'range') : []) node.children.push({ label: g.getAttribute('label') ?? '', detail: `${g.getAttribute('lower')} - ${g.getAttribute('upper')}`, swatch: colorOf(g.getAttribute('symbol')), children: [] });
    const walkRules = (parent: Element, into: TreeNode[]) => {
        for (const rule of kids(parent, 'rule')) {
            const n: TreeNode = { label: rule.getAttribute('label') || rule.getAttribute('filter') || 'rule', detail: rule.getAttribute('filter') ?? '', swatch: colorOf(rule.getAttribute('symbol')), children: [] };
            walkRules(rule, n.children);
            into.push(n);
        }
    };
    const rules = kid(r, 'rules');
    if (rules) walkRules(rules, node.children);
    // an inverted-polygon or embedded renderer wraps the one that draws
    const inner = kid(r, 'renderer-v2');
    if (inner) node.children.push(qgisRendererNode(inner));
    if (node.children.length > 300) node.children.length = 300;
    return node;
}

function qgisLayerNode(layer: Element | undefined, fallback: { name: string; source: string; provider: string; checked: boolean }): TreeNode {
    const name = (layer && kid(layer, 'layername')?.textContent) || fallback.name;
    const provider = (layer && kid(layer, 'provider')?.textContent) || fallback.provider;
    const node: TreeNode = { label: name, detail: [layer?.getAttribute('type') ?? '', layer?.getAttribute('geometry') ?? '', fallback.checked ? '' : 'hidden'].filter(Boolean).join(', '), children: [] };
    const source = (layer && kid(layer, 'datasource')?.textContent) || fallback.source;
    if (source || provider) node.children.push({ label: 'source', detail: [provider, source].filter(Boolean).join(' | '), children: [] });
    const crs = layer && kid(kid(layer, 'srs') ?? layer, 'spatialrefsys')?.querySelector('authid')?.textContent;
    if (crs) node.children.push({ label: 'crs', detail: crs, children: [] });
    if (layer) {
        const r = qgisRenderer(layer);
        if (r) node.children.push(r);
        const lab = kid(layer, 'labeling');
        if (lab) node.children.push({ label: 'labels', detail: lab.getAttribute('type') ?? '', children: [] });
    }
    return node;
}

function qgisGroup(group: Element, layers: Map<string, Element>): TreeNode {
    const node: TreeNode = { label: group.getAttribute('name') ?? '', detail: group.getAttribute('checked') === 'Qt::Unchecked' ? 'hidden' : '', children: [] };
    for (const c of Array.from(group.children)) {
        if (c.localName === 'layer-tree-group') node.children.push(qgisGroup(c, layers));
        else if (c.localName === 'layer-tree-layer') {
            node.children.push(qgisLayerNode(layers.get(c.getAttribute('id') ?? ''), {
                name: c.getAttribute('name') ?? '', source: c.getAttribute('source') ?? '', provider: c.getAttribute('providerKey') ?? '', checked: c.getAttribute('checked') !== 'Qt::Unchecked',
            }));
        }
    }
    return node;
}

function qgisDoc(text: string, label: string): EarthDoc {
    const root = parseXml(text);
    const doc = emptyDoc(label);
    doc.raw = text.slice(0, 400000);
    if (root.getAttribute('version')) doc.facts.push({ label: 'qgisVersion', value: root.getAttribute('version') ?? '' });
    if (root.getAttribute('projectname')) doc.facts.push({ label: 'projectName', value: root.getAttribute('projectname') ?? '' });
    const title = kid(root, 'title')?.textContent?.trim();
    if (title) doc.facts.push({ label: 'title', value: title });
    const pcrs = kid(root, 'projectCrs');
    const crs = pcrs?.querySelector('description')?.textContent;
    if (crs) doc.facts.push({ label: 'crs', value: `${crs} (${pcrs?.querySelector('authid')?.textContent ?? ''})` });
    const layers = new Map<string, Element>();
    const holders = [kid(root, 'projectlayers'), kid(root, 'maplayers')];
    const mapLayers: Element[] = [];
    for (const h of holders) if (h) for (const ml of kids(h, 'maplayer')) { mapLayers.push(ml); layers.set(kid(ml, 'id')?.textContent ?? '', ml); }
    const tree = kid(root, 'layer-tree-group');
    if (tree) {
        const g = qgisGroup(tree, layers);
        doc.tree = g.children.length ? g.children : [];
    } else if (mapLayers.length) {
        doc.tree = mapLayers.map(ml => qgisLayerNode(ml, { name: '', source: '', provider: '', checked: true }));
    } else if (root.localName === 'qgis' && kid(root, 'renderer-v2')) {
        // a style (.qml): the renderer is the document
        doc.tree = [qgisLayerNode(root, { name: 'style', source: '', provider: '', checked: true })];
        doc.tree[0].detail = '';
    } else if (kid(root, 'pipe')) {
        doc.tree = [qgisLayerNode(root, { name: 'style', source: '', provider: '', checked: true })];
    }
    doc.facts.push({ label: 'layers', value: String(mapLayers.length || doc.tree.length) });
    const rows = mapLayers.map(ml => [kid(ml, 'layername')?.textContent ?? '', ml.getAttribute('type') ?? '', kid(ml, 'provider')?.textContent ?? '', (kid(ml, 'datasource')?.textContent ?? '').slice(0, 200)]);
    if (rows.length) doc.tables.push({ title: 'dataSources', headers: ['name', 'type', 'provider', 'source'], rows: cut(rows), total: rows.length });
    return doc;
}

export function readQgs(bytes: Uint8Array): EarthDoc { return qgisDoc(utf8(bytes), 'QGIS QGS'); }
export function readQlr(bytes: Uint8Array): EarthDoc { return qgisDoc(utf8(bytes), 'QGIS QLR'); }
export function readQml(bytes: Uint8Array): EarthDoc { return qgisDoc(utf8(bytes), 'QGIS QML'); }

export function readQgz(bytes: Uint8Array): EarthDoc {
    const files = unzipSync(bytes, { filter: f => /\.qgs$/i.test(f.name) && f.originalSize <= MAX_ENTRY });
    const name = Object.keys(files)[0];
    if (!name) throw new Error('no .qgs project in the package');
    const doc = qgisDoc(utf8(files[name]), 'QGIS QGZ');
    doc.facts.unshift({ label: 'projectFile', value: name });
    return doc;
}
