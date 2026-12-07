/**
 * Power BI files (`.pbix`, `.pbit`): a zip whose report part says which pages
 * there are and where each visual sits, either as the older single
 * `Report/Layout` (UTF-16 JSON) or as the enhanced `Report/definition/` folder
 * of small JSON files. A template (`.pbit`) also carries `DataModelSchema`
 * with the tables, columns and measures. The `DataModel` of a `.pbix` (the
 * data itself, compressed with XPress9) is not read.
 */

import { unzipSync } from 'fflate';

export interface PbiVisual {
    id: string;
    type: string;
    x: number;
    y: number;
    z: number;
    w: number;
    h: number;
    title: string;
    text: string;
    fields: string[];
    hidden: boolean;
}

export interface PbiPage {
    id: string;
    name: string;
    width: number;
    height: number;
    visuals: PbiVisual[];
}

export interface PbiTable {
    name: string;
    hidden: boolean;
    columns: { name: string; dataType: string; expression: string }[];
    measures: { name: string; expression: string }[];
}

export interface PbiFile {
    pages: PbiPage[];
    tables: PbiTable[];
    relationships: string[];
    /** Whether the compressed `DataModel` part is present (the data, not shown). */
    hasDataModel: boolean;
    files: { name: string; size: number }[];
    layout: 'layout' | 'definition' | 'none';
    version: string;
}

const MAX_JSON = 64 * 1024 * 1024;

const WANTED = /^(?:Version|Report\/Layout|DataModelSchema|Report\/definition\/.+\.json)$/;

function decodeText(b: Uint8Array): string {
    let s: string;
    if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b.length > 3 && b[1] === 0 && b[3] === 0))) s = new TextDecoder('utf-16le').decode(b);
    else s = new TextDecoder('utf-8').decode(b);
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const numOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function parseJson(b: Uint8Array | undefined): Json | null {
    if (!b) return null;
    try {
        return obj(JSON.parse(decodeText(b)));
    } catch {
        return null;
    }
}

/** `'Sales by year'` (a DAX literal) to `Sales by year`. */
const literal = (v: unknown): string => {
    const s = str(obj(obj(obj(v).expr).Literal).Value);
    return s.replace(/^'(.*)'$/s, '$1').replace(/''/g, "'");
};

function paragraphs(v: unknown): string {
    return arr(v).map(p => arr(obj(p).textRuns).map(r => str(obj(r).value)).join('')).filter(Boolean).join('\n');
}

function projections(p: unknown): string[] {
    const out: string[] = [];
    for (const role of Object.values(obj(p))) {
        for (const item of arr(role)) {
            const ref = str(obj(item).queryRef);
            if (ref) out.push(ref);
        }
    }
    return out;
}

/** The first property of an object group such as `title` / `general`. */
const prop = (group: unknown, name: string): unknown => obj(obj(arr(group)[0]).properties)[name];

function legacyVisual(c: Json, cfg: Json, i: number): PbiVisual {
    const sv = obj(cfg.singleVisual);
    const layout = obj(arr(cfg.layouts)[0]);
    const pos = obj(layout.position);
    const objects = obj(sv.objects);
    return {
        id: str(cfg.name) || `v${i}`,
        type: str(sv.visualType) || 'visual',
        x: numOf(c.x ?? pos.x), y: numOf(c.y ?? pos.y), z: numOf(c.z ?? pos.z),
        w: numOf(c.width ?? pos.width), h: numOf(c.height ?? pos.height),
        title: literal(prop(objects.title, 'text')) || literal(prop(sv.vcObjects && obj(sv.vcObjects).title, 'text')),
        text: paragraphs(prop(objects.general, 'paragraphs')),
        fields: projections(sv.projections),
        hidden: obj(layout).visibility === 'hidden' || cfg.isHidden === true,
    };
}

function readLegacy(layout: Json): PbiPage[] {
    return arr(layout.sections).map((s, si) => {
        const sec = obj(s);
        return {
            id: str(sec.name) || `s${si}`,
            name: str(sec.displayName) || str(sec.name),
            width: numOf(sec.width) || 1280,
            height: numOf(sec.height) || 720,
            visuals: arr(sec.visualContainers).map((vc, i) => {
                const c = obj(vc);
                let cfg: Json = {};
                try { cfg = obj(JSON.parse(str(c.config))); } catch { /* a visual without a readable config keeps its box */ }
                return legacyVisual(c, cfg, i);
            }),
        };
    });
}

function readDefinition(files: Record<string, Uint8Array>): PbiPage[] {
    const order = arr(parseJson(files['Report/definition/pages/pages.json'])?.pageOrder).map(str);
    const ids = new Set<string>(order);
    for (const n of Object.keys(files)) {
        const m = /^Report\/definition\/pages\/([^/]+)\/page\.json$/.exec(n);
        if (m) ids.add(m[1]);
    }
    const pages: PbiPage[] = [];
    for (const id of order.concat([...ids].filter(x => !order.includes(x)))) {
        const page = parseJson(files[`Report/definition/pages/${id}/page.json`]);
        if (!page) continue;
        const visuals: PbiVisual[] = [];
        const prefix = `Report/definition/pages/${id}/visuals/`;
        for (const n of Object.keys(files)) {
            if (!n.startsWith(prefix) || !n.endsWith('/visual.json')) continue;
            const v = parseJson(files[n]);
            if (!v) continue;
            const pos = obj(v.position);
            const vis = obj(v.visual);
            const objects = obj(vis.objects);
            visuals.push({
                id: str(v.name) || n.slice(prefix.length, -'/visual.json'.length),
                type: str(vis.visualType) || (v.visualGroup ? 'group' : 'visual'),
                x: numOf(pos.x), y: numOf(pos.y), z: numOf(pos.z), w: numOf(pos.width), h: numOf(pos.height),
                title: literal(prop(obj(vis.visualContainerObjects).title, 'text')),
                text: paragraphs(prop(objects.general, 'paragraphs')),
                fields: projections(obj(obj(vis.query).queryState) && Object.fromEntries(Object.entries(obj(obj(vis.query).queryState)).map(([k, r]) => [k, obj(r).projections]))),
                hidden: v.isHidden === true,
            });
        }
        pages.push({ id, name: str(page.displayName) || id, width: numOf(page.width) || 1280, height: numOf(page.height) || 720, visuals });
    }
    return pages;
}

function readModel(schema: Json | null): { tables: PbiTable[]; relationships: string[] } {
    const model = obj(schema?.model);
    const tables = arr(model.tables).map((t): PbiTable => {
        const tb = obj(t);
        return {
            name: str(tb.name),
            hidden: tb.isHidden === true,
            columns: arr(tb.columns).map(c => {
                const col = obj(c);
                const e = col.expression;
                return { name: str(col.name), dataType: str(col.dataType), expression: Array.isArray(e) ? e.map(str).join('\n') : str(e) };
            }),
            measures: arr(tb.measures).map(m => {
                const ms = obj(m);
                const e = ms.expression;
                return { name: str(ms.name), expression: Array.isArray(e) ? e.map(str).join('\n') : str(e) };
            }),
        };
    });
    const relationships = arr(model.relationships).map(r => {
        const rel = obj(r);
        return `${str(rel.fromTable)}[${str(rel.fromColumn)}] -> ${str(rel.toTable)}[${str(rel.toColumn)}]`;
    });
    return { tables, relationships };
}

export function readPbi(bytes: Uint8Array): PbiFile {
    const names: { name: string; size: number }[] = [];
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, {
            filter: (f) => {
                names.push({ name: f.name, size: f.originalSize });
                return WANTED.test(f.name) && f.originalSize <= MAX_JSON;
            },
        });
    } catch {
        throw new Error('format');
    }
    const layout = parseJson(files['Report/Layout']);
    let pages: PbiPage[] = [];
    let kind: PbiFile['layout'] = 'none';
    if (layout) {
        pages = readLegacy(layout);
        kind = 'layout';
    } else if (Object.keys(files).some(n => n.startsWith('Report/definition/pages/'))) {
        pages = readDefinition(files);
        kind = 'definition';
    }
    const model = readModel(parseJson(files.DataModelSchema));
    if (pages.length === 0 && model.tables.length === 0 && names.length === 0) throw new Error('empty');
    return {
        pages,
        ...model,
        hasDataModel: names.some(n => n.name === 'DataModel'),
        files: names,
        layout: kind,
        version: files.Version ? decodeText(files.Version).trim() : '',
    };
}
