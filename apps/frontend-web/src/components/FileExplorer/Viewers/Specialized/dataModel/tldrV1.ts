/**
 * tldraw v1 files (`document.pages` keyed by page id, each page with its own
 * `shapes` and `bindings` maps) rewritten as the flat records of the current
 * format, so the one layout pass in `tldr.ts` handles both.
 *
 * v1 shapes differ in kind: a rectangle, ellipse (radius, not size) and triangle
 * are geo shapes; a sticky is a note; a draw keeps `[x, y, pressure]` points
 * relative to its `point`; an arrow stores both end handles and a bend handle
 * (its end points already sit where a bound arrow stops, so bindings are not
 * needed). A group's children are in the page's coordinates, so each child's
 * point is made relative to its group's.
 */

import { TLDRAW_V1_COLOR } from './palette';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const pair = (v: unknown): [number, number] => (Array.isArray(v) ? [num(v[0]), num(v[1])] : [0, 0]);

/** The v1 document of a parsed file: wrapped in `document`, or the document itself. */
export function tldrV1Document(root: unknown): Json | null {
    if (!isObj(root)) return null;
    if (isObj(root.document) && isObj(root.document.pages)) return root.document;
    if (isObj(root.pages) && !Array.isArray(root.records)) return root;
    return null;
}

const SIZE: Record<string, string> = { small: 's', medium: 'm', large: 'l' };
const TEXT_PX: Record<string, number> = { small: 28, medium: 48, large: 96 };
const STICKY_PX: Record<string, number> = { small: 24, medium: 36, large: 48 };

/** A fractional child index as a string that sorts like the number. */
const indexOf = (n: unknown): string => String(Math.round((num(n) + 1e6) * 1000)).padStart(14, '0');

const isWide = (c: string) => /[ᄀ-ᇿ⺀-鿿가-힯＀-￯]/.test(c);
const textWidth = (text: string, px: number): number =>
    Math.max(...text.split('\n').map(l => [...l].reduce((a, c) => a + px * (isWide(c) ? 1 : 0.58), 0)), px);

function styleProps(s: Json): Json {
    const st = isObj(s.style) ? s.style : {};
    return {
        color: TLDRAW_V1_COLOR[str(st.color)] ?? '',
        size: SIZE[str(st.size)] ?? 'm',
        dash: str(st.dash, 'draw'),
        fill: st.isFilled === true ? 'semi' : 'none',
    };
}

function convertShape(s: Json, groups: Map<string, [number, number]>): Json | null {
    const st = isObj(s.style) ? s.style : {};
    let [x, y] = pair(s.point);
    const parent = groups.get(str(s.parentId));
    if (parent) { x -= parent[0]; y -= parent[1]; }
    const base = { typeName: 'shape', id: str(s.id), parentId: str(s.parentId), index: indexOf(s.childIndex), x, y, rotation: num(s.rotation), opacity: 1 };
    const sp = styleProps(s);
    const label = str(s.label) || str(s.text);
    const [w, h] = pair(s.size);
    switch (str(s.type)) {
        case 'rectangle': case 'triangle':
            return { ...base, type: 'geo', props: { ...sp, geo: s.type, w, h, text: str(s.label), align: 'middle' } };
        case 'ellipse': {
            const [rx, ry] = pair(s.radius);
            return { ...base, type: 'geo', props: { ...sp, geo: 'ellipse', w: rx * 2, h: ry * 2, text: str(s.label), align: 'middle' } };
        }
        case 'draw': {
            const pts = (Array.isArray(s.points) ? s.points : []).map((p) => ({ x: num((p as unknown[])[0]), y: num((p as unknown[])[1]) }));
            return { ...base, type: 'draw', props: { ...sp, segments: [{ type: 'free', points: pts }], isClosed: st.isFilled === true } };
        }
        case 'arrow': {
            const hs = isObj(s.handles) ? s.handles : {};
            const hp = (k: string): [number, number] => pair(isObj(hs[k]) ? (hs[k] as Json).point : undefined);
            const a = hp('start');
            const b = hp('end');
            const c = hp('bend');
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const len = Math.hypot(dx, dy) || 1;
            const bend = ((c[0] - (a[0] + b[0]) / 2) * -dy + (c[1] - (a[1] + b[1]) / 2) * dx) / len;
            const dec = isObj(s.decorations) ? s.decorations : {};
            return {
                ...base, type: 'arrow',
                props: {
                    ...sp, fill: 'none', start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, bend: Math.abs(bend) < 1 ? 0 : bend,
                    arrowheadStart: dec.start ? 'arrow' : 'none', arrowheadEnd: dec.end ? 'arrow' : 'none', text: str(s.label),
                },
            };
        }
        case 'text': {
            const px = (TEXT_PX[str(st.size)] ?? 48) * num(st.scale, 1);
            const scale = px / 24;
            return { ...base, type: 'text', props: { ...sp, size: 'm', scale, w: textWidth(label, px) / scale, text: label, textAlign: str(st.textAlign, 'start') } };
        }
        case 'sticky': {
            const px = (STICKY_PX[str(st.size)] ?? 36) * num(st.scale, 1);
            const scale = px / 22;
            return { ...base, type: 'note', props: { ...sp, size: 'm', scale, w: (w || 200) / scale, growY: (h || 200) / scale - 200, text: label, align: 'middle' } };
        }
        case 'image': case 'video':
            return { ...base, type: 'image', props: { w, h, assetId: str(s.assetId) } };
        case 'group':
            return { ...base, rotation: 0, type: 'group', props: { w, h } };
        default:
            return null;
    }
}

/** The records of the v1 document `doc`, and how many shapes had a kind that is not drawn. */
export function tldrV1Records(doc: Json, top: Json): { records: Json[]; skipped: number } {
    const records: Json[] = [];
    let skipped = 0;
    const pages = isObj(doc.pages) ? Object.values(doc.pages).filter(isObj) : [];
    for (const pg of pages) {
        records.push({ typeName: 'page', id: str(pg.id), name: str(pg.name, 'Page'), index: indexOf(pg.childIndex) });
        const shapes = (isObj(pg.shapes) ? Object.values(pg.shapes) : []).filter(isObj);
        const groups = new Map<string, [number, number]>();
        for (const s of shapes) if (s.type === 'group') groups.set(str(s.id), pair(s.point));
        for (const s of shapes) {
            const rec = convertShape(s, groups);
            if (rec) records.push(rec);
            else skipped++;
        }
    }
    for (const src of [doc.assets, top.assets]) {
        for (const a of isObj(src) ? Object.values(src) : []) {
            if (!isObj(a)) continue;
            const [w, h] = pair(a.size);
            records.push({ typeName: 'asset', id: str(a.id), props: { src: str(a.src), w, h, name: str(a.fileName) } });
        }
    }
    return { records, skipped };
}
