// SXF (the Japanese MLIT / OCF drawing-exchange standard): `.sfc` and `.p21` in feature mode. The DATA section
// is a STEP file whose features are written as comments, `/*SXF #10 = line_feature('1','5','8','1',…) SXF*/`,
// every argument quoted (a name as `\'…\'`). Argument layouts follow the published feature descriptions as
// seen in the MLIT sample drawings; dimensions, hatches and predefined symbols are not drawn.
// A `.p21` of plain AP202 geometry (no feature comments) lists its entities only.

import { DrawingBuilder, type Drawing } from './drawModel';

interface Arg { text: boolean; value: string }
interface Feature { name: string; args: Arg[] }

const MAX_FEATURES = 2_000_000;
const MAX_SYMBOL_DEPTH = 16;

const decode = (bytes: Uint8Array): string => {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('shift_jis').decode(bytes);
    }
};

const isWhite = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f';

/** The features written in `/*SXF … SXF*\/` comments, in file order. */
function scanFeatures(text: string): Feature[] {
    const out: Feature[] = [];
    let i = text.indexOf('DATA;');
    if (i < 0) i = 0;
    while (out.length < MAX_FEATURES) {
        const start = text.indexOf('/*', i);
        if (start < 0) break;
        const end = text.indexOf('*/', start + 2);
        if (end < 0) break;
        i = end + 2;
        const body = text.slice(start + 2, end);
        const m = /^\s*SXF\d*\s*#\d+\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(body);
        if (!m) continue;
        const args: Arg[] = [];
        let p = m[0].length;
        while (p < body.length) {
            while (p < body.length && isWhite(body[p])) p++;
            if (p >= body.length || body[p] === ')') break;
            if (body[p] === '\\' && body[p + 1] === "'") {
                const close = body.indexOf("\\'", p + 2);
                if (close < 0) break;
                args.push({ text: true, value: body.slice(p + 2, close) });
                p = close + 2;
            } else if (body[p] === "'") {
                const close = body.indexOf("'", p + 1);
                if (close < 0) break;
                args.push({ text: false, value: body.slice(p + 1, close) });
                p = close + 1;
            } else {
                let q = p;
                while (q < body.length && body[q] !== ',' && body[q] !== ')') q++;
                args.push({ text: false, value: body.slice(p, q).trim() });
                p = q;
            }
            while (p < body.length && isWhite(body[p])) p++;
            if (body[p] === ',') p++;
        }
        out.push({ name: m[1].toLowerCase(), args });
    }
    return out;
}

const num = (a: Arg | undefined): number => (a ? Number(a.value.trim()) : NaN);
const int = (a: Arg | undefined, fallback = 0): number => { const v = num(a); return Number.isFinite(v) ? Math.round(v) : fallback; };
/** '(1,2,3)' as numbers. */
const list = (a: Arg | undefined): number[] => (a ? a.value.replace(/[()]/g, '').split(',').map((s) => Number(s.trim())).filter((v) => Number.isFinite(v)) : []);

type Matrix = [number, number, number, number, number, number];
const compose = (p: Matrix, c: Matrix): Matrix => [
    p[0] * c[0] + p[2] * c[1], p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3], p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4], p[1] * c[4] + p[3] * c[5] + p[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** The arc from start to end degrees: direction 1 runs clockwise. Returns [start radians, signed sweep radians]. */
function sweepOf(start: number, end: number, direction: number): [number, number] {
    const s = Number.isFinite(start) ? start : 0;
    const e = Number.isFinite(end) ? end : 360;
    let sweep = direction === 1 ? s - e : e - s;
    sweep = ((sweep % 360) + 360) % 360;
    if (sweep < 1e-9) sweep = 360;
    const r = (sweep * Math.PI) / 180;
    return [(s * Math.PI) / 180, direction === 1 ? -r : r];
}

export function parseSxf(bytes: Uint8Array): Drawing {
    const text = decode(bytes);
    if (!/^\s*ISO-10303-21;/.test(text.slice(0, 200)) && !text.includes('/*SXF')) throw new Error('NOT_SXF');
    const features = scanFeatures(text);
    const b = new DrawingBuilder();
    const header = /FILE_DESCRIPTION\s*\(\s*\(\s*'([^']*)'/i.exec(text.slice(0, 4000));
    if (header) b.info.push(['description', header[1]]);

    if (features.length === 0) {
        const counts = new Map<string, number>();
        const re = /#\d+\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
        let m: RegExpExecArray | null;
        let guard = 0;
        while ((m = re.exec(text)) && guard++ < 3_000_000) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
        b.note('sxfAp202');
        for (const [name, n] of [...counts].sort((x, y) => y[1] - x[1]).slice(0, 24)) b.info.push([name, String(n)]);
        return b.finish();
    }

    const layerNames: string[] = [];
    const symbols = new Map<string, Feature[]>();
    const sheetItems: Feature[] = [];
    let pending: Feature[] = [];
    let sheetName = '';
    const counts = new Map<string, number>();
    for (const f of features) {
        counts.set(f.name, (counts.get(f.name) ?? 0) + 1);
        switch (f.name) {
            case 'layer_feature': layerNames.push(f.args[0]?.value || `layer${layerNames.length + 1}`); break;
            case 'sfig_org_feature': symbols.set(f.args[0]?.value ?? '', pending); pending = []; break;
            case 'drawing_sheet_feature': sheetName = f.args[0]?.value ?? ''; sheetItems.push(...pending); pending = []; break;
            case 'pre_defined_colour_feature': case 'user_defined_colour_feature': case 'pre_defined_font_feature':
            case 'user_defined_font_feature': case 'width_feature': case 'text_font_feature': case 'drawing_attribute_feature':
            case 'composite_curve_org_feature': break;
            default: pending.push(f);
        }
    }
    sheetItems.push(...pending);

    const layerOf = (a: Arg | undefined): number => {
        const n = int(a);
        return b.layer(n >= 1 && n <= layerNames.length ? layerNames[n - 1] : `${n}`);
    };
    const drawList = (items: Feature[], m: Matrix, depth: number, stack: string[], forced: number | null) => {
        for (const f of items) {
            const a = f.args;
            const layer = forced ?? layerOf(a[0]);
            switch (f.name) {
                case 'line_feature': {
                    const [x0, y0] = apply(m, num(a[4]), num(a[5]));
                    const [x1, y1] = apply(m, num(a[6]), num(a[7]));
                    b.poly(layer, [x0, y0, x1, y1]);
                    break;
                }
                case 'polyline_feature': {
                    const xs = list(a[5]);
                    const ys = list(a[6]);
                    const pts: number[] = [];
                    for (let k = 0; k < Math.min(xs.length, ys.length); k++) pts.push(...apply(m, xs[k], ys[k]));
                    b.poly(layer, pts);
                    break;
                }
                case 'spline_feature': case 'clothoid_feature': {
                    const xs = list(a[6]);
                    const ys = list(a[7]);
                    const pts: number[] = [];
                    for (let k = 0; k < Math.min(xs.length, ys.length); k++) pts.push(...apply(m, xs[k], ys[k]));
                    b.poly(layer, pts);
                    break;
                }
                case 'circle_feature': case 'arc_feature': case 'ellipse_feature': {
                    const [cx, cy] = apply(m, num(a[4]), num(a[5]));
                    const sx = Math.hypot(m[0], m[1]);
                    const sy = Math.hypot(m[2], m[3]);
                    const rx = num(a[6]) * sx;
                    const ry = (f.name === 'ellipse_feature' ? num(a[7]) : num(a[6])) * sy;
                    const rotation = Math.atan2(m[1], m[0]);
                    if (f.name === 'arc_feature') {
                        const [s, sw] = sweepOf(num(a[8]), num(a[9]), int(a[7]));
                        b.arc(layer, cx, cy, rx, ry, s + rotation, sw);
                    } else {
                        const tilt = f.name === 'ellipse_feature' ? ((num(a[8]) || 0) * Math.PI) / 180 + rotation : rotation;
                        b.arc(layer, cx, cy, rx, ry, 0, Math.PI * 2, { tilt });
                    }
                    break;
                }
                case 'text_string_feature': {
                    const [x, y] = apply(m, num(a[4]), num(a[5]));
                    b.text(layer, x, y, num(a[7]) * Math.hypot(m[2], m[3]), ((num(a[9]) || 0) * Math.PI) / 180 + Math.atan2(m[1], m[0]), a[3]?.value ?? '');
                    break;
                }
                case 'point_marker_feature': {
                    const [x, y] = apply(m, num(a[2]), num(a[3]));
                    b.poly(layer, [x - 0.5, y, x + 0.5, y]);
                    b.poly(layer, [x, y - 0.5, x, y + 0.5]);
                    break;
                }
                case 'sfig_locate_feature': {
                    const name = a[1]?.value ?? '';
                    const symbol = symbols.get(name);
                    if (!symbol || depth > MAX_SYMBOL_DEPTH || stack.includes(name)) break;
                    const angle = ((num(a[4]) || 0) * Math.PI) / 180;
                    const sx = num(a[5]) || 1;
                    const sy = num(a[6]) || 1;
                    const c = Math.cos(angle);
                    const s = Math.sin(angle);
                    const place: Matrix = [c * sx, s * sx, -s * sy, c * sy, num(a[2]) || 0, num(a[3]) || 0];
                    const code = int(a[0]);
                    drawList(symbol, compose(m, place), depth + 1, [...stack, name], code ? layerOf(a[0]) : forced);
                    break;
                }
                default: b.note('sxfSymbols');
            }
        }
    };
    drawList(sheetItems, [1, 0, 0, 1, 0, 0], 0, [], null);

    if (sheetName) b.info.push(['sheet', sheetName]);
    b.info.push(['layers', String(layerNames.length)]);
    b.info.push(['features', [...counts].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, n]) => `${k.replace(/_feature$/, '')} ${n}`).join(', ')]);
    return b.finish();
}
