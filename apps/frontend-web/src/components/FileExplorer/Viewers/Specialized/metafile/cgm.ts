import { PAPER } from './palette';
import { rgbCss } from '../media2/palette';

// Computer Graphics Metafile (ISO 8632, `.cgm`): the binary encoding (class and
// element id in a 16-bit header, big-endian) and a light reading of the clear text
// encoding (`BEGMF ... ENDMF;`). Lines, polygons, rectangles, circles, ellipses and
// arcs, markers, text, cell arrays (packed) and the colour table are drawn on the
// VDC extent; patterns, hatches, bundles and the character-coded encoding are not.

export interface CgmResult {
    canvas: HTMLCanvasElement;
    /** The picture's size in VDC units. */
    width: number;
    height: number;
    records: number;
    drawn: number;
    description: string;
    encoding: 'binary' | 'clear text';
    skipped: [string, number][];
}

type Pt = [number, number];
type Rgb = [number, number, number];

interface Attr {
    lineColor: Rgb;
    lineWidth: number;
    lineType: number;
    fillColor: Rgb;
    interior: number;
    edgeColor: Rgb;
    edgeWidth: number;
    edgeVisible: boolean;
    textColor: Rgb;
    charHeight: number;
    markerColor: Rgb;
    markerSize: number;
    markerType: number;
}

type Op =
    | { t: 'line'; pts: Pt[]; a: Attr; disjoint?: boolean }
    | { t: 'poly'; pts: Pt[]; a: Attr }
    | { t: 'marker'; pts: Pt[]; a: Attr }
    | { t: 'text'; at: Pt; text: string; a: Attr }
    | { t: 'ellipse'; c: Pt; rx: number; ry: number; start: number; end: number; closed: 'none' | 'chord' | 'pie' | 'full'; a: Attr }
    | { t: 'cells'; p: Pt; q: Pt; nx: number; ny: number; colors: Rgb[] };

const MAX_RECORDS = 400_000;
const MAX_SIDE = 1600;

const ELEMENT_NAMES: Record<string, string> = {
    '4/4': 'TEXT', '4/5': 'RESTRICTED TEXT', '4/6': 'APPEND TEXT', '4/10': 'GDP', '4/9': 'CELL ARRAY', '5/10': 'TEXT FONT', '5/25': 'PATTERN INDEX',
    '5/24': 'HATCH INDEX', '5/32': 'PATTERN TABLE', '5/21': 'FILL BUNDLE', '5/26': 'EDGE BUNDLE', '5/27': 'EDGE TYPE', '6/1': 'ESCAPE', '7/1': 'EXTERNAL',
};

const newAttr = (): Attr => ({
    lineColor: [0, 0, 0], lineWidth: 0, lineType: 1, fillColor: [0, 0, 0], interior: 0, edgeColor: [0, 0, 0], edgeWidth: 0, edgeVisible: false,
    textColor: [0, 0, 0], charHeight: 0, markerColor: [0, 0, 0], markerSize: 0, markerType: 3,
});

/** A big-endian reader over one element's parameters. */
class Params {
    p = 0;
    constructor(readonly b: Uint8Array) {}
    get left() { return this.b.length - this.p; }
    uint(bytes: number): number {
        let v = 0;
        for (let i = 0; i < bytes; i++) v = v * 256 + (this.b[this.p++] ?? 0);
        return v;
    }
    int(bytes: number): number {
        const v = this.uint(bytes);
        const top = 2 ** (bytes * 8 - 1);
        return v >= top ? v - 2 * top : v;
    }
    float(bytes: number): number {
        const dv = new DataView(this.b.buffer, this.b.byteOffset + this.p, Math.min(bytes, this.left));
        this.p += bytes;
        return bytes === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
    }
}

interface Precision { int: number; index: number; colour: number; colourIndex: number; vdcReal: boolean; vdcInt: number; vdcRealKind: { float: boolean; bytes: number }; real: { float: boolean; bytes: number }; direct: boolean; maxIndex: number; extent: Rgb }

function readBinary(b: Uint8Array) {
    const ops: Op[] = [];
    const skipped = new Map<string, number>();
    const skip = (n: string) => skipped.set(n, (skipped.get(n) ?? 0) + 1);
    const prec: Precision = { int: 2, index: 2, colour: 1, colourIndex: 1, vdcReal: false, vdcInt: 2, vdcRealKind: { float: false, bytes: 4 }, real: { float: false, bytes: 4 }, direct: false, maxIndex: 63, extent: [255, 255, 255] };
    let extent: [Pt, Pt] = [[0, 0], [32767, 32767]];
    let bg: Rgb | null = null;
    let description = '';
    const table = new Map<number, Rgb>();
    table.set(0, [255, 255, 255]);
    table.set(1, [0, 0, 0]);
    let attr = newAttr();
    let records = 0;
    let lastText: { at: Pt } | null = null;
    let widthScaled = false;
    let p = 0;
    const colorOf = (r: Params): Rgb => {
        if (prec.direct) return [0, 1, 2].map((i) => Math.min(255, Math.round((r.uint(prec.colour) / prec.extent[i]) * 255))) as Rgb;
        return table.get(r.uint(prec.colourIndex)) ?? [0, 0, 0];
    };
    const vdc = (r: Params): number => {
        if (!prec.vdcReal) return r.int(prec.vdcInt);
        const k = prec.vdcRealKind;
        if (k.float) return r.float(k.bytes);
        // Fixed point: the integer part then the fraction, together `bytes` long.
        const whole = r.int(k.bytes / 2);
        return whole + r.uint(k.bytes / 2) / 2 ** (k.bytes * 4);
    };
    const real = (r: Params): number => {
        const k = prec.real;
        if (k.float) return r.float(k.bytes);
        const whole = r.int(k.bytes / 2);
        return whole + r.uint(k.bytes / 2) / 2 ** (k.bytes * 4);
    };
    const point = (r: Params): Pt => [vdc(r), vdc(r)];
    const points = (r: Params): Pt[] => {
        const out: Pt[] = [];
        const size = prec.vdcReal ? prec.vdcRealKind.bytes * 2 : prec.vdcInt * 2;
        while (r.left >= size) out.push(point(r));
        return out;
    };
    while (p + 2 <= b.length && records < MAX_RECORDS) {
        const head = (b[p] << 8) | b[p + 1];
        p += 2;
        const cls = head >> 12;
        const id = (head >> 5) & 0x7f;
        let len = head & 0x1f;
        let data: Uint8Array;
        if (len === 31) {
            // Long form: partitions of up to 32767 bytes, each with its own 16-bit count.
            const parts: Uint8Array[] = [];
            for (;;) {
                if (p + 2 > b.length) return { ops, extent, bg, description, skipped, records, encoding: 'binary' as const, table, truncated: true };
                const w = (b[p] << 8) | b[p + 1];
                p += 2;
                len = w & 0x7fff;
                parts.push(b.subarray(p, p + len));
                p += len + (len & 1);
                if (!(w & 0x8000)) break;
            }
            data = parts.length === 1 ? parts[0] : Uint8Array.from(parts.flatMap((x) => [...x]));
        } else {
            data = b.subarray(p, p + len);
            p += len + (len & 1);
        }
        records++;
        const r = new Params(data);
        const k = `${cls}/${id}`;
        try {
            switch (k) {
                case '0/3': attr = newAttr(); lastText = null; break;
                case '1/3': prec.vdcReal = r.uint(2) === 1; break;
                case '1/4': prec.int = r.uint(2) / 8; break;
                case '1/5': { const kind = r.uint(2); const e = r.uint(2); const f = r.uint(2); prec.real = { float: kind === 0, bytes: (e + f) / 8 }; break; }
                case '1/6': prec.index = r.uint(2) / 8; break;
                case '1/7': prec.colour = r.uint(2) / 8; break;
                case '1/8': prec.colourIndex = r.uint(2) / 8; break;
                case '1/9': prec.maxIndex = r.uint(prec.colourIndex); break;
                case '1/10': { r.p += 3 * prec.colour; prec.extent = [r.uint(prec.colour) || 255, r.uint(prec.colour) || 255, r.uint(prec.colour) || 255]; break; }
                case '1/2': { const n = r.uint(1); description = new TextDecoder('latin1').decode(data.subarray(1, 1 + n)); break; }
                case '2/2': prec.direct = r.uint(2) === 1; break;
                case '2/3': widthScaled = r.uint(2) === 1; break;
                case '2/6': extent = [point(r), point(r)]; break;
                case '2/7': { const save = prec.direct; prec.direct = true; bg = colorOf(r); prec.direct = save; break; }
                case '3/1': prec.vdcInt = r.uint(2) / 8; break;
                case '3/2': { const kind = r.uint(2); const e = r.uint(2); const f = r.uint(2); prec.vdcRealKind = { float: kind === 0, bytes: (e + f) / 8 }; break; }
                case '4/1': ops.push({ t: 'line', pts: points(r), a: { ...attr } }); break;
                case '4/2': ops.push({ t: 'line', pts: points(r), a: { ...attr }, disjoint: true }); break;
                case '4/3': ops.push({ t: 'marker', pts: points(r), a: { ...attr } }); break;
                case '4/4': case '4/5': {
                    const at = point(r);
                    if (k === '4/5') { vdc(r); vdc(r); }
                    r.uint(2);
                    const n = r.uint(1);
                    ops.push({ t: 'text', at, text: new TextDecoder('latin1').decode(data.subarray(r.p, r.p + n)), a: { ...attr } });
                    lastText = { at };
                    break;
                }
                case '4/6': {
                    r.uint(2);
                    const n = r.uint(1);
                    const last = ops[ops.length - 1];
                    if (last?.t === 'text' && lastText) last.text += new TextDecoder('latin1').decode(data.subarray(r.p, r.p + n));
                    break;
                }
                case '4/7': ops.push({ t: 'poly', pts: points(r), a: { ...attr } }); break;
                case '4/8': {
                    // Polygon set: points each followed by an edge flag; a polygon ends at flag 2 or 3.
                    const pts: Pt[] = [];
                    let cur: Pt[] = [];
                    const size = (prec.vdcReal ? prec.vdcRealKind.bytes * 2 : prec.vdcInt * 2) + 2;
                    while (r.left >= size) {
                        cur.push(point(r));
                        const flag = r.uint(2);
                        if (flag >= 2) { ops.push({ t: 'poly', pts: cur, a: { ...attr } }); cur = []; }
                    }
                    if (cur.length) ops.push({ t: 'poly', pts: cur, a: { ...attr } });
                    void pts;
                    break;
                }
                case '4/9': {
                    const P = point(r); const Q = point(r); const R = point(r);
                    const nx = r.int(prec.int); const ny = r.int(prec.int);
                    const lp = r.uint(2);
                    const mode = r.uint(2);
                    const cellBytes = lp === 0 ? (prec.direct ? prec.colour * 3 : prec.colourIndex) : lp / 8;
                    if (mode !== 1 || nx * ny > 4_000_000 || nx < 1 || ny < 1) { skip('CELL ARRAY (run length)'); break; }
                    const colors: Rgb[] = [];
                    for (let row = 0; row < ny; row++) {
                        for (let col = 0; col < nx; col++) {
                            if (prec.direct) {
                                const cb = (lp === 0 ? prec.colour : lp / 8);
                                colors.push([r.uint(cb), r.uint(cb), r.uint(cb)]);
                            } else colors.push(table.get(r.uint(cellBytes)) ?? [0, 0, 0]);
                        }
                        if (r.p & 1) r.p++; // rows are padded to a whole word
                    }
                    void R;
                    ops.push({ t: 'cells', p: P, q: Q, nx, ny, colors });
                    break;
                }
                case '4/11': { const a = point(r); const c = point(r); ops.push({ t: 'poly', pts: [a, [c[0], a[1]], c, [a[0], c[1]]], a: { ...attr } }); break; }
                case '4/12': { const c = point(r); const rad = vdc(r); ops.push({ t: 'ellipse', c, rx: rad, ry: rad, start: 0, end: 2 * Math.PI, closed: 'full', a: { ...attr } }); break; }
                case '4/17': {
                    const c = point(r); const a = point(r); const bb = point(r);
                    const rx = Math.hypot(a[0] - c[0], a[1] - c[1]);
                    const ry = Math.hypot(bb[0] - c[0], bb[1] - c[1]);
                    ops.push({ t: 'ellipse', c, rx, ry, start: 0, end: 2 * Math.PI, closed: 'full', a: { ...attr } });
                    break;
                }
                case '4/15': case '4/16': {
                    const c = point(r); const s = point(r); const e = point(r); const rad = vdc(r);
                    const start = Math.atan2(s[1], s[0]);
                    const end = Math.atan2(e[1], e[0]);
                    ops.push({ t: 'ellipse', c, rx: rad, ry: rad, start, end, closed: k === '4/16' ? (r.uint(2) === 1 ? 'chord' : 'pie') : 'none', a: { ...attr } });
                    break;
                }
                case '5/2': attr.lineType = r.int(prec.index); break;
                case '5/3': attr.lineWidth = widthScaled ? real(r) : vdc(r); break;
                case '5/4': attr.lineColor = colorOf(r); break;
                case '5/6': attr.markerType = r.int(prec.index); break;
                case '5/7': attr.markerSize = widthScaled ? real(r) : vdc(r); break;
                case '5/8': attr.markerColor = colorOf(r); break;
                case '5/14': attr.textColor = colorOf(r); break;
                case '5/15': attr.charHeight = vdc(r); break;
                case '5/22': attr.interior = r.uint(2); break;
                case '5/23': attr.fillColor = colorOf(r); break;
                case '5/28': attr.edgeWidth = widthScaled ? real(r) : vdc(r); break;
                case '5/29': attr.edgeColor = colorOf(r); break;
                case '5/30': attr.edgeVisible = r.uint(2) === 1; break;
                case '5/34': {
                    let index = r.uint(prec.colourIndex);
                    while (r.left >= prec.colour * 3) {
                        table.set(index++, [0, 1, 2].map((i) => Math.min(255, Math.round((r.uint(prec.colour) / prec.extent[i]) * 255))) as Rgb);
                    }
                    break;
                }
                default:
                    if (cls === 4 || cls === 5 || cls === 6) skip(ELEMENT_NAMES[k] ?? `class ${cls} id ${id}`);
            }
        } catch {
            skip(`${k} (unreadable)`);
        }
    }
    return { ops, extent, bg, description, skipped, records, encoding: 'binary' as const, table, truncated: false };
}

// ---------------------------------------------------------------- clear text

function readClearText(text: string) {
    const ops: Op[] = [];
    const skipped = new Map<string, number>();
    const skip = (n: string) => skipped.set(n, (skipped.get(n) ?? 0) + 1);
    let extent: [Pt, Pt] = [[0, 0], [32767, 32767]];
    let bg: Rgb | null = null;
    let description = '';
    let attr = newAttr();
    const table = new Map<number, Rgb>([[0, [255, 255, 255]], [1, [0, 0, 0]]]);
    let direct = false;
    let records = 0;
    // Statements end at `;`, outside quotes.
    const statements: string[] = [];
    let cur = '';
    let quote = '';
    for (const ch of text.replace(/\/\*[\s\S]*?\*\//g, ' ')) {
        if (quote) { cur += ch; if (ch === quote) quote = ''; } else if (ch === "'" || ch === '"') { cur += ch; quote = ch; } else if (ch === ';') { statements.push(cur); cur = ''; } else cur += ch;
    }
    const nums = (s: string) => (s.replace(/'[^']*'|"[^"]*"/g, ' ').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    const pts = (n: number[]): Pt[] => { const out: Pt[] = []; for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]); return out; };
    const color = (n: number[]): Rgb => (direct && n.length >= 3 ? [n[0], n[1], n[2]] : table.get(n[0]) ?? [0, 0, 0]);
    for (const st of statements) {
        const m = /^\s*([A-Za-z_]+)\s*([\s\S]*)$/.exec(st);
        if (!m) continue;
        records++;
        const name = m[1].toUpperCase();
        const rest = m[2];
        const n = nums(rest);
        const str = /'([^']*)'|"([^"]*)"/.exec(rest);
        switch (name) {
            case 'BEGPIC': attr = newAttr(); break;
            case 'BEGMF': description = str?.[1] ?? ''; break;
            case 'COLRMODE': direct = /DIRECT/i.test(rest); break;
            case 'VDCEXT': if (n.length >= 4) extent = [[n[0], n[1]], [n[2], n[3]]]; break;
            case 'BACKCOLR': bg = n.length >= 3 ? [n[0], n[1], n[2]] : null; break;
            case 'LINECOLR': attr.lineColor = color(n); break;
            case 'FILLCOLR': attr.fillColor = color(n); break;
            case 'TEXTCOLR': attr.textColor = color(n); break;
            case 'EDGECOLR': attr.edgeColor = color(n); break;
            case 'MARKERCOLR': attr.markerColor = color(n); break;
            case 'LINEWIDTH': attr.lineWidth = n[0] ?? 0; break;
            case 'EDGEWIDTH': attr.edgeWidth = n[0] ?? 0; break;
            case 'LINETYPE': attr.lineType = n[0] ?? 1; break;
            case 'CHARHEIGHT': attr.charHeight = n[0] ?? 0; break;
            case 'MARKERSIZE': attr.markerSize = n[0] ?? 0; break;
            case 'MARKERTYPE': attr.markerType = n[0] ?? 3; break;
            case 'EDGEVIS': attr.edgeVisible = /ON/i.test(rest); break;
            case 'INTSTYLE': attr.interior = /SOLID/i.test(rest) ? 1 : /PAT/i.test(rest) ? 2 : /HATCH/i.test(rest) ? 3 : /EMPTY/i.test(rest) ? 4 : 0; break;
            case 'COLRTABLE': { let i = n[0] ?? 0; for (let j = 1; j + 2 < n.length; j += 3) table.set(i++, [n[j], n[j + 1], n[j + 2]]); break; }
            case 'LINE': case 'POLYLINE': ops.push({ t: 'line', pts: pts(n), a: { ...attr } }); break;
            case 'DISJTLINE': ops.push({ t: 'line', pts: pts(n), a: { ...attr }, disjoint: true }); break;
            case 'MARKER': ops.push({ t: 'marker', pts: pts(n), a: { ...attr } }); break;
            case 'POLYGON': ops.push({ t: 'poly', pts: pts(n), a: { ...attr } }); break;
            case 'RECT': if (n.length >= 4) ops.push({ t: 'poly', pts: [[n[0], n[1]], [n[2], n[1]], [n[2], n[3]], [n[0], n[3]]], a: { ...attr } }); break;
            case 'CIRCLE': if (n.length >= 3) ops.push({ t: 'ellipse', c: [n[0], n[1]], rx: n[2], ry: n[2], start: 0, end: 2 * Math.PI, closed: 'full', a: { ...attr } }); break;
            case 'ELLIPSE': if (n.length >= 6) ops.push({ t: 'ellipse', c: [n[0], n[1]], rx: Math.hypot(n[2] - n[0], n[3] - n[1]), ry: Math.hypot(n[4] - n[0], n[5] - n[1]), start: 0, end: 2 * Math.PI, closed: 'full', a: { ...attr } }); break;
            case 'TEXT': if (n.length >= 2 && str) ops.push({ t: 'text', at: [n[0], n[1]], text: str[1] ?? str[2] ?? '', a: { ...attr } }); break;
            default:
                if (!/^(BEG|END|MF|MFVERSION|MFELEMLIST|MFDESC|VDCTYPE|INTEGERPREC|REALPREC|INDEXPREC|COLRPREC|COLRINDEXPREC|MAXCOLRINDEX|COLRVALUEEXT|FONTLIST|CHARSETLIST|CHARCODING|SCALEMODE|LINEWIDTHMODE|MARKERSIZEMODE|EDGEWIDTHMODE|VDCINTEGERPREC|VDCREALPREC|VDCEXT|CLIP|CLIPRECT|CLIPINDIC|AUXCOLR|TRANSPARENCY)/i.test(name)) skip(name);
        }
    }
    return { ops, extent, bg, description, skipped, records, encoding: 'clear text' as const, table, truncated: false };
}

// ---------------------------------------------------------------- drawing

const css = rgbCss;

export function renderCgm(b: Uint8Array): CgmResult {
    const text = new TextDecoder('latin1').decode(b.subarray(0, 64));
    const parsed = /^\s*BEGMF\b/i.test(text) ? readClearText(new TextDecoder('latin1').decode(b)) : readBinary(b);
    const [[x0, y0], [x1, y1]] = parsed.extent;
    const w = Math.abs(x1 - x0) || 1;
    const h = Math.abs(y1 - y0) || 1;
    const k = MAX_SIDE / Math.max(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * k));
    canvas.height = Math.max(1, Math.ceil(h * k));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.fillStyle = parsed.bg ? css(parsed.bg) : PAPER;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // VDC has y up.
    const X = (v: number) => (v - Math.min(x0, x1)) * k;
    const Y = (v: number) => canvas.height - (v - Math.min(y0, y1)) * k;
    const lineW = (v: number) => Math.max(1, v * k);
    let drawn = 0;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    const dash = (type: number): number[] => (type === 2 ? [8, 4] : type === 3 ? [2, 3] : type === 4 ? [8, 3, 2, 3] : type === 5 ? [8, 3, 2, 3, 2, 3] : []);
    const path = (pts: Pt[], closed: boolean) => {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(X(x), Y(y)) : ctx.lineTo(X(x), Y(y))));
        if (closed) ctx.closePath();
    };
    for (const op of parsed.ops) {
        if (op.t === 'line') {
            ctx.strokeStyle = css(op.a.lineColor);
            ctx.lineWidth = lineW(op.a.lineWidth);
            ctx.setLineDash(dash(op.a.lineType));
            if (op.disjoint) {
                ctx.beginPath();
                for (let i = 0; i + 1 < op.pts.length; i += 2) { ctx.moveTo(X(op.pts[i][0]), Y(op.pts[i][1])); ctx.lineTo(X(op.pts[i + 1][0]), Y(op.pts[i + 1][1])); }
            } else path(op.pts, false);
            ctx.stroke();
            drawn++;
        } else if (op.t === 'poly' || op.t === 'ellipse') {
            const a = op.a;
            if (op.t === 'poly') path(op.pts, true);
            else {
                ctx.beginPath();
                const sweepStart = -op.start;
                const sweepEnd = -op.end;
                ctx.ellipse(X(op.c[0]), Y(op.c[1]), Math.max(0.5, op.rx * k), Math.max(0.5, op.ry * k), 0, sweepStart, op.closed === 'full' ? sweepStart - 2 * Math.PI : sweepEnd, op.closed !== 'full');
                if (op.closed === 'pie') ctx.lineTo(X(op.c[0]), Y(op.c[1]));
                if (op.closed === 'pie' || op.closed === 'chord' || op.closed === 'full') ctx.closePath();
            }
            if (a.interior === 1) {
                ctx.fillStyle = css(a.fillColor);
                ctx.fill();
            } else if (a.interior === 2 || a.interior === 3) {
                ctx.globalAlpha = 0.3;
                ctx.fillStyle = css(a.fillColor);
                ctx.fill();
                ctx.globalAlpha = 1;
            }
            const outline = a.edgeVisible || a.interior === 0 || a.interior === 3 || a.interior === 2 || op.t === 'ellipse' && op.closed === 'none';
            if (outline) {
                ctx.strokeStyle = css(a.edgeVisible ? a.edgeColor : a.fillColor);
                ctx.lineWidth = lineW(a.edgeWidth);
                ctx.setLineDash([]);
                ctx.stroke();
            }
            drawn++;
        } else if (op.t === 'marker') {
            ctx.fillStyle = css(op.a.markerColor);
            ctx.strokeStyle = css(op.a.markerColor);
            const s = Math.max(2, (op.a.markerSize || w / 100) * k);
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            for (const [x, y] of op.pts) {
                const cx = X(x);
                const cy = Y(y);
                ctx.beginPath();
                if (op.a.markerType === 4) ctx.arc(cx, cy, s / 2, 0, 2 * Math.PI);
                else if (op.a.markerType === 5) { ctx.moveTo(cx - s / 2, cy - s / 2); ctx.lineTo(cx + s / 2, cy + s / 2); ctx.moveTo(cx - s / 2, cy + s / 2); ctx.lineTo(cx + s / 2, cy - s / 2); } else { ctx.moveTo(cx - s / 2, cy); ctx.lineTo(cx + s / 2, cy); ctx.moveTo(cx, cy - s / 2); ctx.lineTo(cx, cy + s / 2); }
                if (op.a.markerType === 4) ctx.fill(); else ctx.stroke();
            }
            drawn++;
        } else if (op.t === 'text') {
            const size = Math.max(6, (op.a.charHeight || h / 40) * k);
            ctx.font = `${size}px sans-serif`;
            ctx.fillStyle = css(op.a.textColor);
            ctx.textBaseline = 'alphabetic';
            ctx.fillText(op.text, X(op.at[0]), Y(op.at[1]));
            drawn++;
        } else {
            const off = document.createElement('canvas');
            off.width = op.nx;
            off.height = op.ny;
            const octx = off.getContext('2d');
            if (octx) {
                const data = octx.createImageData(op.nx, op.ny);
                op.colors.forEach((c, i) => { data.data[i * 4] = c[0]; data.data[i * 4 + 1] = c[1]; data.data[i * 4 + 2] = c[2]; data.data[i * 4 + 3] = 255; });
                octx.putImageData(data, 0, 0);
                const left = Math.min(X(op.p[0]), X(op.q[0]));
                const top = Math.min(Y(op.p[1]), Y(op.q[1]));
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(off, left, top, Math.abs(X(op.q[0]) - X(op.p[0])), Math.abs(Y(op.q[1]) - Y(op.p[1])));
                drawn++;
            }
        }
    }
    return {
        canvas, width: w, height: h, records: parsed.records, drawn, description: parsed.description, encoding: parsed.encoding,
        skipped: [...parsed.skipped].sort((a, c) => c[1] - a[1]),
    };
}
