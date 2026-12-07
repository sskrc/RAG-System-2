/**
 * tldraw files (`.tldr`): JSON with a schema and a flat list of records
 * (pages, shapes, bindings, assets), or the older v1 form (see tldrV1.ts). The shapes are laid out in page
 * coordinates here (parents' transforms applied, arrows resolved through their
 * bindings) so the view only has to draw them.
 */

import { tldrV1Document, tldrV1Records } from './tldrV1';

export type Matrix = [number, number, number, number, number, number];

export interface TlShape {
    id: string;
    type: string;
    parentId: string;
    index: string;
    x: number;
    y: number;
    rotation: number;
    opacity: number;
    props: Record<string, unknown>;
}

export interface TlBinding {
    fromId: string;
    toId: string;
    terminal: string;
    anchor: { x: number; y: number };
    precise: boolean;
}

export interface TlAsset {
    src: string;
    w: number;
    h: number;
    name: string;
}

export interface TlPage {
    id: string;
    name: string;
    shapes: PlacedShape[];
    bounds: { x: number; y: number; w: number; h: number };
}

export interface PlacedShape {
    shape: TlShape;
    m: Matrix;
    /** The shape's own size (geo, note, frame, image, text). */
    w: number;
    h: number;
    /** Arrows only: both ends in page coordinates, and the control point of a bend. */
    arrow?: { a: [number, number]; b: [number, number]; c?: [number, number] };
}

export interface TlDoc {
    pages: TlPage[];
    assets: Map<string, TlAsset>;
    shapeCount: number;
    skipped: number;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

export const SIZE_STROKE: Record<string, number> = { s: 2, m: 3.5, l: 5, xl: 10 };
export const SIZE_LABEL: Record<string, number> = { s: 18, m: 22, l: 26, xl: 32 };
export const SIZE_TEXT: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 };

/** The text of a shape: the plain `text`, or the paragraphs of a rich-text document. */
export function shapeText(props: Json): string {
    if (typeof props.text === 'string' && props.text) return props.text;
    const rt = props.richText;
    if (!isObj(rt)) return '';
    const walk = (n: unknown): string => {
        if (!isObj(n)) return '';
        if (n.type === 'text') return str(n.text);
        if (n.type === 'hardBreak') return '\n';
        const kids = Array.isArray(n.content) ? n.content.map(walk) : [];
        return kids.join('');
    };
    const doc = Array.isArray(rt.content) ? rt.content : [];
    return doc.map(walk).join('\n');
}

const mul = (a: Matrix, b: Matrix): Matrix => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const local = (s: TlShape): Matrix => {
    const c = Math.cos(s.rotation);
    const sn = Math.sin(s.rotation);
    return [c, sn, -sn, c, s.x, s.y];
};

function sizeOf(s: TlShape): { w: number; h: number } {
    const p = s.props;
    switch (s.type) {
        case 'note': return { w: num(p.w, 200) * num(p.scale, 1), h: (200 + num(p.growY)) * num(p.scale, 1) };
        case 'text': {
            const lines = shapeText(p).split('\n').length;
            return { w: num(p.w, 100) * num(p.scale, 1), h: lines * (SIZE_TEXT[str(p.size, 'm')] ?? 24) * 1.35 * num(p.scale, 1) };
        }
        default: return { w: num(p.w, 100), h: num(p.h, 100) + (s.type === 'geo' ? num(p.growY) : 0) };
    }
}

/** Where a segment from the inside point `from` to the outside point `to` leaves the convex quad `q`. */
function exitPoint(q: [number, number][], from: [number, number], to: [number, number]): [number, number] {
    let best: [number, number] | null = null;
    let bestT = Infinity;
    for (let i = 0; i < q.length; i++) {
        const p = q[i];
        const r = q[(i + 1) % q.length];
        const d1x = to[0] - from[0];
        const d1y = to[1] - from[1];
        const d2x = r[0] - p[0];
        const d2y = r[1] - p[1];
        const den = d1x * d2y - d1y * d2x;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((p[0] - from[0]) * d2y - (p[1] - from[1]) * d2x) / den;
        const u = ((p[0] - from[0]) * d1y - (p[1] - from[1]) * d1x) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < bestT) {
            bestT = t;
            best = [from[0] + d1x * t, from[1] + d1y * t];
        }
    }
    return best ?? from;
}

function decodeSegments(p: Json): [number, number][][] {
    const out: [number, number][][] = [];
    const segs = Array.isArray(p.segments) ? p.segments : [];
    for (const seg of segs) {
        if (!isObj(seg)) continue;
        if (Array.isArray(seg.points)) {
            out.push(seg.points.filter(isObj).map((q): [number, number] => [num(q.x), num(q.y)]));
        } else if (typeof seg.path === 'string') {
            const pts = decodePath(seg.path);
            if (pts.length) out.push(pts);
        }
    }
    return out;
}

/** tldraw's packed point list: the first point as three float32, then float16 deltas (x, y, pressure). */
function decodePath(b64: string): [number, number][] {
    let bin: string;
    try { bin = atob(b64); } catch { return []; }
    const b = Uint8Array.from(bin, c => c.charCodeAt(0));
    if (b.length < 12 || (b.length - 12) % 6 !== 0) return [];
    const v = new DataView(b.buffer);
    const half = (o: number): number => {
        const h = v.getUint16(o, true);
        const e = (h >> 10) & 31;
        const f = h & 1023;
        const s = h & 0x8000 ? -1 : 1;
        if (e === 0) return s * 2 ** -14 * (f / 1024);
        if (e === 31) return f ? NaN : s * Infinity;
        return s * 2 ** (e - 15) * (1 + f / 1024);
    };
    let x = v.getFloat32(0, true);
    let y = v.getFloat32(4, true);
    const out: [number, number][] = [[x, y]];
    for (let o = 12; o < b.length; o += 6) {
        x += half(o);
        y += half(o + 2);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return out;
        out.push([x, y]);
    }
    return out;
}

/** The points of a draw, highlight or line shape in the shape's own space. */
export function shapePoints(s: TlShape): [number, number][][] {
    const p = s.props;
    if (s.type === 'line') {
        const pts = isObj(p.points) ? Object.values(p.points).filter(isObj) : [];
        pts.sort((a, b) => (str(a.index) < str(b.index) ? -1 : 1));
        return [pts.map((q): [number, number] => [num(q.x), num(q.y)])];
    }
    return decodeSegments(p);
}

export function readTldr(text: string): TlDoc {
    let root: unknown;
    try { root = JSON.parse(text); } catch { throw new Error('format'); }
    let extraSkipped = 0;
    const v1 = tldrV1Document(root);
    if (v1) {
        const conv = tldrV1Records(v1, root as Json);
        extraSkipped = conv.skipped;
        root = { records: conv.records };
    }
    if (!isObj(root) || !Array.isArray(root.records)) throw new Error('format');

    const pages: { id: string; name: string; index: string }[] = [];
    const shapes = new Map<string, TlShape>();
    const bindings: TlBinding[] = [];
    const assets = new Map<string, TlAsset>();
    let skipped = extraSkipped;
    for (const r of root.records) {
        if (!isObj(r)) continue;
        const props = isObj(r.props) ? r.props : {};
        switch (r.typeName) {
            case 'page': pages.push({ id: str(r.id), name: str(r.name, 'Page'), index: str(r.index) }); break;
            case 'shape':
                shapes.set(str(r.id), {
                    id: str(r.id), type: str(r.type), parentId: str(r.parentId), index: str(r.index),
                    x: num(r.x), y: num(r.y), rotation: num(r.rotation), opacity: num(r.opacity, 1), props,
                });
                break;
            case 'binding':
                if (r.type === 'arrow') {
                    const a = isObj(props.normalizedAnchor) ? props.normalizedAnchor : {};
                    bindings.push({ fromId: str(r.fromId), toId: str(r.toId), terminal: str(props.terminal), anchor: { x: num(a.x, 0.5), y: num(a.y, 0.5) }, precise: props.isPrecise === true });
                }
                break;
            case 'asset': assets.set(str(r.id), { src: str(props.src), w: num(props.w), h: num(props.h), name: str(props.name) }); break;
            default: skipped++;
        }
    }
    if (shapes.size === 0 && pages.length === 0) throw new Error('empty');
    pages.sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));
    if (pages.length === 0) pages.push({ id: 'page:page', name: 'Page 1', index: 'a1' });

    // Shapes whose parent page has no record (an export that kept `page:page`): one page record takes them,
    // otherwise each such id becomes a page of its own.
    const pageIds = new Set(pages.map(p => p.id));
    const alias = new Map<string, string>();
    const anyKnown = [...shapes.values()].some(s => pageIds.has(s.parentId));
    for (const s of shapes.values()) {
        if (!s.parentId.startsWith('page:') || pageIds.has(s.parentId) || alias.has(s.parentId)) continue;
        if (pages.length === 1 && alias.size === 0 && !anyKnown) alias.set(s.parentId, pages[0].id);
        else {
            alias.set(s.parentId, s.parentId);
            pages.push({ id: s.parentId, name: s.parentId.replace(/^page:/, ''), index: 'z' });
        }
    }
    for (const s of shapes.values()) s.parentId = alias.get(s.parentId) ?? s.parentId;

    const children = new Map<string, TlShape[]>();
    for (const s of shapes.values()) {
        const list = children.get(s.parentId) ?? [];
        list.push(s);
        children.set(s.parentId, list);
    }
    for (const list of children.values()) list.sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0));

    const identity: Matrix = [1, 0, 0, 1, 0, 0];
    const bindingsOf = new Map<string, TlBinding[]>();
    for (const b of bindings) {
        const l = bindingsOf.get(b.fromId) ?? [];
        l.push(b);
        bindingsOf.set(b.fromId, l);
    }

    const out: TlPage[] = pages.map((pg) => {
        const flat: PlacedShape[] = [];
        const byId = new Map<string, PlacedShape>();
        const walk = (parent: string, pm: Matrix, depth: number) => {
            if (depth > 40) return;
            for (const s of children.get(parent) ?? []) {
                const m = mul(pm, local(s));
                const { w, h } = sizeOf(s);
                const placed: PlacedShape = { shape: s, m, w, h };
                flat.push(placed);
                byId.set(s.id, placed);
                if (s.type === 'frame' || s.type === 'group') walk(s.id, m, depth + 1);
            }
        };
        walk(pg.id, identity, 0);

        // Arrows: a bound end is a point of the target shape, a free one is the arrow's own point.
        for (const p of flat) {
            if (p.shape.type !== 'arrow') continue;
            const props = p.shape.props;
            const st = isObj(props.start) ? props.start : {};
            const en = isObj(props.end) ? props.end : {};
            const free = (o: Json): [number, number] => apply(p.m, num(o.x), num(o.y));
            const ends: Record<string, { pt: [number, number]; target?: PlacedShape; precise: boolean }> = {
                start: { pt: free(st), precise: true },
                end: { pt: free(en), precise: true },
            };
            for (const b of bindingsOf.get(p.shape.id) ?? []) {
                const target = byId.get(b.toId);
                if (!target || !(b.terminal in ends)) continue;
                const centre = apply(target.m, target.w / 2, target.h / 2);
                ends[b.terminal] = {
                    pt: b.precise ? apply(target.m, b.anchor.x * target.w, b.anchor.y * target.h) : centre,
                    target,
                    precise: b.precise,
                };
            }
            const raw = { start: ends.start.pt, end: ends.end.pt };
            for (const k of ['start', 'end'] as const) {
                const e = ends[k];
                if (!e.target || e.precise) continue;
                const t = e.target;
                const quad = ([[0, 0], [t.w, 0], [t.w, t.h], [0, t.h]] as [number, number][]).map(([x, y]) => apply(t.m, x, y));
                e.pt = exitPoint(quad, raw[k], raw[k === 'start' ? 'end' : 'start']);
            }
            const a = ends.start.pt;
            const b = ends.end.pt;
            const bend = num(props.bend);
            let c: [number, number] | undefined;
            if (bend) {
                const dx = b[0] - a[0];
                const dy = b[1] - a[1];
                const len = Math.hypot(dx, dy) || 1;
                c = [(a[0] + b[0]) / 2 + (-dy / len) * bend * 2, (a[1] + b[1]) / 2 + (dx / len) * bend * 2];
            }
            p.arrow = { a, b, c };
        }

        // Bounds over everything drawn.
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const add = (x: number, y: number) => {
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (x > x1) x1 = x;
            if (y > y1) y1 = y;
        };
        for (const p of flat) {
            const t = p.shape.type;
            if (t === 'arrow' && p.arrow) { add(...p.arrow.a); add(...p.arrow.b); if (p.arrow.c) add(...p.arrow.c); continue; }
            if (t === 'draw' || t === 'highlight' || t === 'line') {
                for (const seg of shapePoints(p.shape)) for (const [x, y] of seg) add(...apply(p.m, x, y));
                continue;
            }
            for (const [x, y] of [[0, 0], [p.w, 0], [p.w, p.h], [0, p.h]]) add(...apply(p.m, x, y));
        }
        if (!Number.isFinite(x0)) { x0 = 0; y0 = 0; x1 = 100; y1 = 100; }
        return { id: pg.id, name: pg.name, shapes: flat, bounds: { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) } };
    });
    return { pages: out, assets, shapeCount: shapes.size, skipped };
}

// ───────────────────────── geometry of geo shapes ─────────────────────────

const poly = (pts: [number, number][]): string => `M${pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join('L')}Z`;

function regular(n: number, w: number, h: number, inner = 1): [number, number][] {
    const out: [number, number][] = [];
    const count = inner < 1 ? n * 2 : n;
    for (let i = 0; i < count; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const k = inner < 1 && i % 2 ? inner : 1;
        out.push([w / 2 + (Math.cos(a) * w * k) / 2, h / 2 + (Math.sin(a) * h * k) / 2]);
    }
    return out;
}

/** The outline of a geo shape (`geo: "diamond"`...) as an SVG path in a w x h box, plus strokes drawn over it. */
export function geoPath(geo: string, w: number, h: number): { d: string; lines: string[] } {
    const lines: string[] = [];
    switch (geo) {
        case 'ellipse': return { d: `M${w / 2},0A${w / 2},${h / 2} 0 1 1 ${w / 2},${h}A${w / 2},${h / 2} 0 1 1 ${w / 2},0Z`, lines };
        case 'cloud': return { d: `M${w / 2},0A${w / 2},${h / 2} 0 1 1 ${w / 2},${h}A${w / 2},${h / 2} 0 1 1 ${w / 2},0Z`, lines };
        case 'oval': {
            const r = Math.min(w, h) / 2;
            return { d: `M${r},0H${w - r}A${r},${r} 0 0 1 ${w - r},${h}H${r}A${r},${r} 0 0 1 ${r},0Z`, lines };
        }
        case 'diamond': return { d: poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]), lines };
        case 'triangle': return { d: poly([[w / 2, 0], [w, h], [0, h]]), lines };
        case 'rhombus': case 'rhombus-2': { const o = Math.min(w * 0.38, h * 0.38); return { d: poly([[o, 0], [w, 0], [w - o, h], [0, h]]), lines }; }
        case 'trapezoid': { const o = w * 0.2; return { d: poly([[o, 0], [w - o, 0], [w, h], [0, h]]), lines }; }
        case 'pentagon': return { d: poly(regular(5, w, h)), lines };
        case 'hexagon': return { d: poly(regular(6, w, h)), lines };
        case 'octagon': return { d: poly(regular(8, w, h)), lines };
        case 'star': return { d: poly(regular(5, w, h, 0.42)), lines };
        case 'x-box':
            lines.push(`M0,0L${w},${h}M${w},0L0,${h}`);
            return { d: `M0,0H${w}V${h}H0Z`, lines };
        case 'check-box':
            lines.push(`M${w * 0.2},${h * 0.5}L${w * 0.42},${h * 0.72}L${w * 0.8},${h * 0.28}`);
            return { d: `M0,0H${w}V${h}H0Z`, lines };
        case 'arrow-right': return { d: poly([[0, h * 0.3], [w * 0.6, h * 0.3], [w * 0.6, 0], [w, h / 2], [w * 0.6, h], [w * 0.6, h * 0.7], [0, h * 0.7]]), lines };
        case 'arrow-left': return { d: poly([[w, h * 0.3], [w * 0.4, h * 0.3], [w * 0.4, 0], [0, h / 2], [w * 0.4, h], [w * 0.4, h * 0.7], [w, h * 0.7]]), lines };
        case 'arrow-up': return { d: poly([[w * 0.3, h], [w * 0.3, h * 0.4], [0, h * 0.4], [w / 2, 0], [w, h * 0.4], [w * 0.7, h * 0.4], [w * 0.7, h]]), lines };
        case 'arrow-down': return { d: poly([[w * 0.3, 0], [w * 0.3, h * 0.6], [0, h * 0.6], [w / 2, h], [w, h * 0.6], [w * 0.7, h * 0.6], [w * 0.7, 0]]), lines };
        case 'heart': return { d: `M${w / 2},${h}C${-w * 0.15},${h * 0.45} ${w * 0.2},${-h * 0.1} ${w / 2},${h * 0.28}C${w * 0.8},${-h * 0.1} ${w * 1.15},${h * 0.45} ${w / 2},${h}Z`, lines };
        default: return { d: `M0,0H${w}V${h}H0Z`, lines };
    }
}

const isWide = (c: string) => /[ᄀ-ᇿ⺀-鿿가-힯＀-￯]/.test(c);
const charWidth = (c: string, size: number): number => size * (isWide(c) ? 1 : 0.58);

/** Break text into lines no wider than `max` (the estimate is rough; widths are not measured). */
export function wrapText(text: string, size: number, max: number): string[] {
    const out: string[] = [];
    for (const para of text.split('\n')) {
        let line = '';
        let width = 0;
        for (const word of para.split(/(?<=[\s\u3000])|(?=[⺀-鿿＀-￯])/)) {
            const ww = [...word].reduce((a, c) => a + charWidth(c, size), 0);
            if (line && width + ww > max) {
                out.push(line.trimEnd());
                line = '';
                width = 0;
            }
            line += word;
            width += ww;
        }
        out.push(line.trimEnd());
    }
    return out;
}
