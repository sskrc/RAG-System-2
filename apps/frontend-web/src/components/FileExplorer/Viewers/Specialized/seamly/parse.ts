// Seamly2D / Valentina sewing-pattern files: a pattern (.val: points built from each other with
// formulas, lines and splines between them, increments) and individual measurements (.vit).
// A pattern's lengths mostly name measurements stored in the .vit, which is a separate file; those
// names are left as variables the viewer lets the reader fill in, and every point that depends on one
// waits for it. Angles are degrees, counter-clockwise from the right, with y growing downward on screen.

import { FormatError } from '../devArtifact/model';

export interface PatternPoint { id: string; name: string; type: string; attrs: Record<string, string>; draw: string }
export interface PatternLine { a: string; b: string; style: string }
export interface PatternSpline { ids: string[]; style: string }
export interface Increment { name: string; formula: string; description: string }
export interface Measurement { name: string; fullName: string; value: string; description: string }

export interface SeamlyDoc {
    kind: 'pattern' | 'measurements';
    unit: string;
    meta: Array<[string, string]>;
    points: PatternPoint[];
    lines: PatternLine[];
    splines: PatternSpline[];
    increments: Increment[];
    measurements: Measurement[];
    measurementsFile: string;
    raw: string;
}

const MAX_POINTS = 20_000;

const childText = (root: Element, tag: string): string => {
    for (const c of Array.from(root.children)) if (c.tagName === tag) return (c.textContent ?? '').trim();
    return '';
};

export function parseSeamly(bytes: Uint8Array): SeamlyDoc {
    const raw = new TextDecoder('utf-8').decode(bytes);
    const xml = new DOMParser().parseFromString(raw, 'application/xml');
    const root = xml.documentElement;
    if (!root || xml.getElementsByTagName('parsererror').length > 0) throw new FormatError('notXml');
    const meta: Array<[string, string]> = [];
    for (const key of ['version', 'unit', 'author', 'description', 'patternName', 'patternNumber', 'company', 'customer', 'notes']) {
        const v = childText(root, key);
        if (v) meta.push([key, v]);
    }
    const unit = childText(root, 'unit') || 'cm';
    if (root.tagName === 'vit' || root.tagName === 'vst') {
        const measurements: Measurement[] = [];
        for (const m of Array.from(root.getElementsByTagName('m'))) {
            if (measurements.length >= MAX_POINTS) break;
            measurements.push({ name: m.getAttribute('name') ?? '', fullName: m.getAttribute('full_name') ?? '', value: m.getAttribute('value') ?? '', description: m.getAttribute('description') ?? '' });
        }
        for (const p of Array.from(root.getElementsByTagName('personal')[0]?.children ?? [])) if ((p.textContent ?? '').trim()) meta.push([p.tagName, (p.textContent ?? '').trim()]);
        if (measurements.length === 0) throw new FormatError('noMeasurements');
        return { kind: 'measurements', unit, meta, points: [], lines: [], splines: [], increments: [], measurements, measurementsFile: '', raw };
    }
    if (root.tagName !== 'pattern') throw new FormatError('notSeamly');
    const points: PatternPoint[] = [];
    const lines: PatternLine[] = [];
    const splines: PatternSpline[] = [];
    for (const draw of Array.from(root.getElementsByTagName('draw'))) {
        const calc = Array.from(draw.children).find(c => c.tagName === 'calculation');
        for (const el of Array.from(calc?.children ?? [])) {
            if (points.length >= MAX_POINTS) break;
            const attrs: Record<string, string> = {};
            for (const a of Array.from(el.attributes)) attrs[a.name] = a.value;
            if (el.tagName === 'point') points.push({ id: attrs.id ?? '', name: attrs.name ?? '', type: attrs.type ?? '', attrs, draw: draw.getAttribute('name') ?? '' });
            else if (el.tagName === 'line' && attrs.firstPoint && attrs.secondPoint) lines.push({ a: attrs.firstPoint, b: attrs.secondPoint, style: attrs.typeLine ?? '' });
            else if (el.tagName === 'spline' && attrs.type === 'cubicBezier') splines.push({ ids: [attrs.point1, attrs.point2, attrs.point3, attrs.point4], style: attrs.typeLine ?? '' });
        }
    }
    const increments = Array.from(root.getElementsByTagName('increment')).map(i => ({ name: i.getAttribute('name') ?? '', formula: i.getAttribute('formula') ?? '', description: i.getAttribute('description') ?? '' }));
    if (points.length === 0 && increments.length === 0) throw new FormatError('noPoints');
    return { kind: 'pattern', unit, meta, points, lines, splines, increments, measurements: [], measurementsFile: childText(root, 'measurements'), raw };
}

// ---- formulas ----

class Missing extends Error {
    constructor(readonly variable: string) { super(variable); }
}

type Lookup = (name: string) => number;

function evaluateFormula(src: string, lookup: Lookup): number {
    const s = src.replace(/,/g, '.');
    let i = 0;
    const ws = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
    const expr = (): number => {
        let v = term();
        for (;;) {
            ws();
            if (s[i] === '+') { i++; v += term(); } else if (s[i] === '-') { i++; v -= term(); } else return v;
        }
    };
    const term = (): number => {
        let v = power();
        for (;;) {
            ws();
            if (s[i] === '*') { i++; v *= power(); } else if (s[i] === '/') { i++; v /= power(); } else return v;
        }
    };
    const power = (): number => {
        const b = unary();
        ws();
        if (s[i] === '^') { i++; return b ** power(); }
        return b;
    };
    const unary = (): number => {
        ws();
        if (s[i] === '-') { i++; return -unary(); }
        if (s[i] === '+') { i++; return unary(); }
        return primary();
    };
    const args = (): number[] => {
        const out: number[] = [];
        ws();
        if (s[i] === ')') { i++; return out; }
        for (;;) {
            out.push(expr());
            ws();
            if (s[i] === ';') { i++; continue; }
            if (s[i] === ')') { i++; return out; }
            throw new Error('syntax');
        }
    };
    const primary = (): number => {
        ws();
        if (s[i] === '(') { i++; const v = expr(); ws(); if (s[i++] !== ')') throw new Error('syntax'); return v; }
        const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(i));
        if (num) { i += num[0].length; return Number(num[0]); }
        const id = /^[#A-Za-z_][\w#]*/.exec(s.slice(i));
        if (!id) throw new Error('syntax');
        i += id[0].length;
        ws();
        if (s[i] === '(') {
            i++;
            const a = args();
            const rad = (d: number) => (d * Math.PI) / 180;
            switch (id[0].toLowerCase()) {
                case 'sqrt': return Math.sqrt(a[0]);
                case 'abs': return Math.abs(a[0]);
                case 'sin': return Math.sin(rad(a[0]));
                case 'cos': return Math.cos(rad(a[0]));
                case 'tan': return Math.tan(rad(a[0]));
                case 'asin': return (Math.asin(a[0]) * 180) / Math.PI;
                case 'acos': return (Math.acos(a[0]) * 180) / Math.PI;
                case 'atan': return (Math.atan(a[0]) * 180) / Math.PI;
                case 'ln': return Math.log(a[0]);
                case 'log': return Math.log10(a[0]);
                case 'exp': return Math.exp(a[0]);
                case 'min': return Math.min(...a);
                case 'max': return Math.max(...a);
                case 'round': return Math.round(a[0]);
                case 'ceil': return Math.ceil(a[0]);
                case 'floor': return Math.floor(a[0]);
                default: throw new Error(`function ${id[0]}`);
            }
        }
        return lookup(id[0]);
    };
    const v = expr();
    ws();
    if (i < s.length) throw new Error('trailing');
    return v;
}

export interface Solved {
    pos: Map<string, { x: number; y: number }>;
    /** Variables the formulas use that nothing defines (measurement names). */
    missing: string[];
    unresolved: number;
}

type P = { x: number; y: number };

const lineAngle = (a: P, b: P): number => (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI;
const fromAngle = (o: P, deg: number, len: number): P => ({ x: o.x + len * Math.cos((deg * Math.PI) / 180), y: o.y - len * Math.sin((deg * Math.PI) / 180) });

function intersect(a: P, b: P, c: P, d: P): P | null {
    const den = (a.x - b.x) * (c.y - d.y) - (a.y - b.y) * (c.x - d.x);
    if (Math.abs(den) < 1e-12) return null;
    const t = ((a.x - c.x) * (c.y - d.y) - (a.y - c.y) * (c.x - d.x)) / den;
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

export function solvePattern(doc: SeamlyDoc, values: Record<string, number>): Solved {
    const pos = new Map<string, P>();
    const byName = new Map<string, P>();
    const missing = new Set<string>();
    const incs = new Map(doc.increments.map(i => [i.name, i.formula]));
    const cache = new Map<string, number>();
    const visiting = new Set<string>();
    const lookup: Lookup = name => {
        if (name in values) return values[name];
        const cached = cache.get(name);
        if (cached !== undefined) return cached;
        const f = incs.get(name);
        if (f !== undefined) {
            if (visiting.has(name)) throw new Error('cycle');
            visiting.add(name);
            try { const v = evaluateFormula(f, lookup); cache.set(name, v); return v; } finally { visiting.delete(name); }
        }
        const line = /^Line_(.+?)_(.+)$/.exec(name);
        if (line) {
            const a = byName.get(line[1]), b = byName.get(line[2]);
            if (a && b) return Math.hypot(b.x - a.x, b.y - a.y);
        }
        const ang = /^AngleLine_(.+?)_(.+)$/.exec(name);
        if (ang) {
            const a = byName.get(ang[1]), b = byName.get(ang[2]);
            if (a && b) return (lineAngle(a, b) + 360) % 360;
        }
        throw new Missing(name);
    };
    const f = (p: PatternPoint, key: string): number => evaluateFormula(p.attrs[key] ?? '0', lookup);
    const ref = (p: PatternPoint, key: string): P => {
        const r = pos.get(p.attrs[key] ?? '');
        if (!r) throw new Error('unresolved');
        return r;
    };
    let unresolved = 0;
    for (const p of doc.points) {
        try {
            let at: P | null = null;
            switch (p.type) {
                case 'single': at = { x: Number(p.attrs.x), y: Number(p.attrs.y) }; break;
                case 'endLine': at = fromAngle(ref(p, 'basePoint'), f(p, 'angle'), f(p, 'length')); break;
                case 'alongLine': {
                    const a = ref(p, 'firstPoint'), b = ref(p, 'secondPoint');
                    at = fromAngle(a, lineAngle(a, b), f(p, 'length'));
                    break;
                }
                case 'normal': {
                    const a = ref(p, 'firstPoint'), b = ref(p, 'secondPoint');
                    at = fromAngle(a, lineAngle(a, b) + 90 + f(p, 'angle'), f(p, 'length'));
                    break;
                }
                case 'bisector': {
                    const a = ref(p, 'firstPoint'), v = ref(p, 'secondPoint'), c = ref(p, 'thirdPoint');
                    const a1 = lineAngle(v, a), a2 = lineAngle(v, c);
                    let diff = a2 - a1;
                    while (diff > 180) diff -= 360;
                    while (diff < -180) diff += 360;
                    at = fromAngle(v, a1 + diff / 2, f(p, 'length'));
                    break;
                }
                case 'lineIntersect': at = intersect(ref(p, 'p1Line1'), ref(p, 'p2Line1'), ref(p, 'p1Line2'), ref(p, 'p2Line2')); break;
                case 'lineIntersectAxis': {
                    const base = ref(p, 'basePoint');
                    const far = fromAngle(base, f(p, 'angle'), 1);
                    at = intersect(ref(p, 'firstPoint'), ref(p, 'secondPoint'), base, far);
                    break;
                }
                case 'height': {
                    const b = ref(p, 'basePoint'), a1 = ref(p, 'p1Line'), a2 = ref(p, 'p2Line');
                    const dx = a2.x - a1.x, dy = a2.y - a1.y;
                    const t = ((b.x - a1.x) * dx + (b.y - a1.y) * dy) / (dx * dx + dy * dy);
                    at = { x: a1.x + t * dx, y: a1.y + t * dy };
                    break;
                }
                case 'shoulder': {
                    const a1 = ref(p, 'p1Line'), a2 = ref(p, 'p2Line'), s = ref(p, 'pShoulder');
                    const r = f(p, 'length');
                    const dx = a2.x - a1.x, dy = a2.y - a1.y;
                    const len2 = dx * dx + dy * dy;
                    const t0 = ((s.x - a1.x) * dx + (s.y - a1.y) * dy) / len2;
                    const foot = { x: a1.x + t0 * dx, y: a1.y + t0 * dy };
                    const h2 = r * r - ((s.x - foot.x) ** 2 + (s.y - foot.y) ** 2);
                    if (h2 >= 0) {
                        const k = Math.sqrt(h2 / len2);
                        at = { x: foot.x + k * dx, y: foot.y + k * dy };
                    }
                    break;
                }
                default: break;
            }
            if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
                pos.set(p.id, at);
                if (p.name) byName.set(p.name, at);
            } else unresolved++;
        } catch (e) {
            unresolved++;
            if (e instanceof Missing) missing.add(e.variable);
        }
    }
    return { pos, missing: [...missing].sort(), unresolved };
}

/** Names the formulas use that the file itself does not define: the measurements (and anything else) the reader has to supply. */
export function variablesOf(doc: SeamlyDoc): string[] {
    const incs = new Set(doc.increments.map(i => i.name));
    const out = new Set<string>();
    const scan = (formula: string) => {
        for (const m of formula.matchAll(/[#A-Za-z_][\w#]*/g)) {
            const after = formula.slice(m.index + m[0].length).trimStart();
            if (after.startsWith('(') || incs.has(m[0]) || /^(Line|AngleLine)_/.test(m[0]) || /^[eE]\d*$/.test(m[0])) continue;
            out.add(m[0]);
        }
    };
    for (const p of doc.points) for (const k of ['length', 'angle']) if (p.attrs[k]) scan(p.attrs[k]);
    for (const i of doc.increments) scan(i.formula);
    return [...out].sort();
}
