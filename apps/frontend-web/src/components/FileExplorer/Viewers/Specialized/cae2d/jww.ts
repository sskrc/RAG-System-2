// Jw_cad `.jww`: the drawing from the published data-format description (Jw_cad's author, "Jw_cadのデータ形式")
// and the MFC CArchive object encoding (Microsoft TN002). Figures are lines, arcs, points, texts, solids,
// dimensions and block references; coordinates are paper millimetres, and a layer group's scale only says
// how large the real thing is, so it does not scale the figures. The header's many settings are skipped:
// the list of figures is found by its first class tag.

import { DrawingBuilder, type Drawing } from './drawModel';

const MAX_BYTES = 256 * 1024 * 1024;
const MAX_BLOCK_DEPTH = 24;
const MAX_FIGURES = 1_500_000;

interface Base { group: number; style: number; color: number; layer: number; layerGroup: number }
type Obj =
    | (Base & { t: 'line'; x0: number; y0: number; x1: number; y1: number })
    | (Base & { t: 'arc'; cx: number; cy: number; r: number; start: number; sweep: number; tilt: number; flat: number; full: boolean })
    | (Base & { t: 'point'; x: number; y: number; temporary: boolean; code: number; angle: number; scale: number })
    | (Base & { t: 'text'; x: number; y: number; sizeY: number; angle: number; text: string })
    | (Base & { t: 'solid'; p: number[]; fillRgb: number | null })
    | (Base & { t: 'dimension'; line: Obj; text: Obj; extra: Obj[] })
    | (Base & { t: 'block'; x: number; y: number; sx: number; sy: number; rotation: number; number: number })
    | (Base & { t: 'list'; number: number; name: string; items: Obj[] });

class Reader {
    p = 0;
    readonly view: DataView;
    private readonly sjis = new TextDecoder('shift_jis');
    constructor(readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    need(n: number) { if (this.p + n > this.bytes.length) throw new RangeError('end of data'); }
    u8() { this.need(1); return this.bytes[this.p++]; }
    u16() { this.need(2); const v = this.view.getUint16(this.p, true); this.p += 2; return v; }
    u32() { this.need(4); const v = this.view.getUint32(this.p, true); this.p += 4; return v; }
    f64() { this.need(8); const v = this.view.getFloat64(this.p, true); this.p += 8; return v; }
    /** An MFC CString: BYTE length, 0xFF then WORD, 0xFFFF then DWORD; 0xFFFE after 0xFF marks UTF-16. */
    str(): string {
        let n = this.u8();
        let wide = false;
        if (n === 0xff) {
            n = this.u16();
            if (n === 0xfffe) {
                wide = true;
                n = this.u8();
                if (n === 0xff) { n = this.u16(); if (n === 0xffff) n = this.u32(); }
            } else if (n === 0xffff) n = this.u32();
        }
        if (wide) {
            this.need(n * 2);
            let s = '';
            for (let i = 0; i < n; i++) s += String.fromCharCode(this.view.getUint16(this.p + i * 2, true));
            this.p += n * 2;
            return s;
        }
        this.need(n);
        const s = this.sjis.decode(this.bytes.subarray(this.p, this.p + n));
        this.p += n;
        return s;
    }
    /** An MFC count: WORD, or 0xFFFF then DWORD. */
    count(): number { const n = this.u16(); return n === 0xffff ? this.u32() : n; }
}

class Objects {
    /** MFC's map: every class and every object read gets the next index, which later tags refer to. */
    private readonly map: ({ cls: string } | { obj: Obj | null })[] = [{ obj: null }];
    /** CTime is 4 or 8 bytes depending on the program that wrote the file: found at the first block definition. */
    private timeSize = 0;
    constructor(private readonly r: Reader, private readonly version: number) {}

    private base(): Base {
        const r = this.r;
        const group = r.u32();
        const style = r.u8();
        const color = r.u16();
        if (this.version >= 351) r.u16();
        const layer = r.u16();
        const layerGroup = r.u16();
        r.u16();
        return { group, style, color, layer: layer & 15, layerGroup: layerGroup & 15 };
    }
    private line(): Obj { const b = this.base(); const r = this.r; return { ...b, t: 'line', x0: r.f64(), y0: r.f64(), x1: r.f64(), y1: r.f64() }; }
    private point(): Obj {
        const b = this.base();
        const r = this.r;
        const x = r.f64();
        const y = r.f64();
        const temporary = r.u32() !== 0;
        let code = 0;
        let angle = 0;
        let scale = 1;
        if (b.style === 100) { code = r.u32(); angle = r.f64(); scale = r.f64(); }
        return { ...b, t: 'point', x, y, temporary, code, angle, scale };
    }
    private text(): Obj {
        const b = this.base();
        const r = this.r;
        const x = r.f64();
        const y = r.f64();
        r.f64(); r.f64(); r.u32();
        r.f64();
        const sizeY = r.f64();
        r.f64();
        const angle = r.f64();
        r.str();
        const text = r.str();
        return { ...b, t: 'text', x, y, sizeY, angle, text };
    }

    private skipTime(): void {
        const r = this.r;
        if (!this.timeSize) {
            const plausible = (size: number): boolean => {
                const b = r.bytes;
                let q = r.p + size;
                if (q >= b.length) return false;
                const n = b[q];
                if (n === 0xff) return false;
                q += 1 + n;
                if (q + 2 > b.length) return false;
                const count = b[q] | (b[q + 1] << 8);
                if (count === 0) return true;
                if (q + 4 > b.length) return false;
                const tag = b[q + 2] | (b[q + 3] << 8);
                return tag === 0xffff || tag === 0x7fff || ((tag & 0x8000) !== 0 && (tag & 0x7fff) < this.map.length);
            };
            this.timeSize = plausible(8) ? 8 : 4;
        }
        r.need(this.timeSize);
        r.p += this.timeSize;
    }

    read(depth: number): Obj | null {
        const r = this.r;
        const tag = r.u16();
        if (tag === 0) return null;
        let cls: string;
        if (tag === 0x7fff) {
            const big = r.u32();
            const entry = this.map[big & 0x7fffffff];
            if (big & 0x80000000) {
                if (!entry || !('cls' in entry)) throw new RangeError('class tag');
                cls = entry.cls;
            } else {
                return entry && 'obj' in entry ? entry.obj : null;
            }
        } else if (tag === 0xffff) {
            r.u16();
            const length = r.u16();
            r.need(length);
            cls = String.fromCharCode(...r.bytes.subarray(r.p, r.p + length));
            r.p += length;
            this.map.push({ cls });
        } else if (tag & 0x8000) {
            const entry = this.map[tag & 0x7fff];
            if (!entry || !('cls' in entry)) throw new RangeError('class tag');
            cls = entry.cls;
        } else {
            const entry = this.map[tag];
            return entry && 'obj' in entry ? entry.obj : null;
        }
        const slot = this.map.length;
        this.map.push({ obj: null });
        let o: Obj;
        switch (cls) {
            case 'CDataSen': o = this.line(); break;
            case 'CDataEnko': {
                const b = this.base();
                o = { ...b, t: 'arc', cx: r.f64(), cy: r.f64(), r: r.f64(), start: r.f64(), sweep: r.f64(), tilt: r.f64(), flat: r.f64(), full: r.u32() !== 0 };
                break;
            }
            case 'CDataTen': o = this.point(); break;
            case 'CDataMoji': o = this.text(); break;
            case 'CDataSolid': {
                const b = this.base();
                const p = [r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64()];
                o = { ...b, t: 'solid', p, fillRgb: b.color === 10 ? r.u32() : null };
                break;
            }
            case 'CDataSunpou': {
                const b = this.base();
                const line = this.line();
                const text = this.text();
                const extra: Obj[] = [];
                if (this.version >= 420) {
                    r.u16();
                    extra.push(this.line(), this.line(), this.point(), this.point(), this.point(), this.point());
                }
                o = { ...b, t: 'dimension', line, text, extra };
                break;
            }
            case 'CDataBlock': {
                const b = this.base();
                o = { ...b, t: 'block', x: r.f64(), y: r.f64(), sx: r.f64(), sy: r.f64(), rotation: r.f64(), number: r.u32() };
                break;
            }
            case 'CDataList': {
                if (depth > MAX_BLOCK_DEPTH) throw new RangeError('nesting');
                const b = this.base();
                const number = r.u32();
                r.u32();
                this.skipTime();
                const name = r.str();
                const n = r.count();
                const items: Obj[] = [];
                for (let i = 0; i < n; i++) { const c = this.read(depth + 1); if (c) items.push(c); }
                o = { ...b, t: 'list', number, name, items };
                break;
            }
            default: throw new RangeError(`class ${cls}`);
        }
        this.map[slot] = { obj: o };
        return o;
    }
}

/** The byte where the count of figures and the first class tag start (the tag is 0xFFFF, a schema WORD, a name length, "CData…"). */
function findListStart(b: Uint8Array, from: number): number {
    for (let p = from; p + 13 < b.length; p++) {
        if (b[p + 2] !== 0xff || b[p + 3] !== 0xff) continue;
        if (b[p + 8] !== 0x43 || b[p + 9] !== 0x44 || b[p + 10] !== 0x61 || b[p + 11] !== 0x74 || b[p + 12] !== 0x61) continue;
        const length = b[p + 6] | (b[p + 7] << 8);
        if (length >= 6 && length <= 32) return p;
    }
    return -1;
}

const PAPER: Record<number, string> = { 0: 'A0', 1: 'A1', 2: 'A2', 3: 'A3', 4: 'A4', 8: '2A', 9: '3A', 10: '4A', 11: '5A', 12: '10m', 13: '50m', 14: '100m' };

type Matrix = [number, number, number, number, number, number];
const compose = (p: Matrix, c: Matrix): Matrix => [
    p[0] * c[0] + p[2] * c[1], p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3], p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4], p[1] * c[4] + p[3] * c[5] + p[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export function parseJww(bytes: Uint8Array): Drawing {
    if (bytes.length > MAX_BYTES) throw new Error('TOO_LARGE');
    if (bytes.length < 16 || String.fromCharCode(...bytes.subarray(0, 8)) !== 'JwwData.') throw new Error('NOT_JWW');
    const r = new Reader(bytes);
    r.p = 8;
    const version = r.u32();
    let memo = '';
    try { memo = r.str().trim(); } catch { memo = ''; }
    let paper = '';
    try { paper = PAPER[r.u32()] ?? ''; } catch { paper = ''; }

    const start = findListStart(bytes, 16);
    if (start < 0) throw new Error('NO_FIGURES');
    r.p = start;
    const reading = new Objects(r, version);
    const figures: Obj[] = [];
    const blocks = new Map<number, Obj & { t: 'list' }>();
    const b = new DrawingBuilder();
    try {
        const n = r.count();
        for (let i = 0; i < n && figures.length < MAX_FIGURES; i++) {
            const o = reading.read(0);
            if (o) figures.push(o);
        }
        const nb = r.count();
        for (let i = 0; i < nb; i++) {
            const o = reading.read(0);
            if (o && o.t === 'list') blocks.set(o.number, o);
        }
    } catch {
        b.note('figuresEnded');
        if (figures.length === 0) throw new Error('NO_FIGURES');
    }

    const layerOf = (o: Base) => b.layer(`${o.layerGroup.toString(16).toUpperCase()}-${o.layer.toString(16).toUpperCase()}`);
    const draw = (o: Obj, m: Matrix, depth: number, stack: number[], layer: number | null, rot: number, tscale: number): void => {
        const li = layer ?? layerOf(o);
        switch (o.t) {
            case 'line': {
                const [x0, y0] = apply(m, o.x0, o.y0);
                const [x1, y1] = apply(m, o.x1, o.y1);
                b.poly(li, [x0, y0, x1, y1]);
                break;
            }
            case 'arc': {
                const sx = Math.hypot(m[0], m[1]);
                const sy = Math.hypot(m[2], m[3]);
                const flat = o.flat > 0 ? o.flat : 1;
                const full = o.full || Math.abs(o.sweep) >= Math.PI * 2 - 1e-9;
                const rotation = Math.atan2(m[1], m[0]);
                const [cx, cy] = apply(m, o.cx, o.cy);
                b.arc(li, cx, cy, o.r * sx, o.r * flat * sy, full ? 0 : o.start, full ? Math.PI * 2 : o.sweep, { tilt: o.tilt + rotation });
                break;
            }
            case 'point': {
                if (o.temporary) break;
                const [x, y] = apply(m, o.x, o.y);
                if (o.code) b.note('markerCodes');
                b.poly(li, [x - 0.4, y, x + 0.4, y]);
                b.poly(li, [x, y - 0.4, x, y + 0.4]);
                break;
            }
            case 'text': {
                if (!o.text || (o.x === 0 && o.y === -1000)) break;
                if (o.text.startsWith('^@BM')) { b.note('images'); break; }
                const text = o.text.replace(/\^[udcowbm]/g, '').trimEnd();
                const [x, y] = apply(m, o.x, o.y);
                b.text(li, x, y, (o.sizeY > 0 ? o.sizeY : 2.5) * tscale, (o.angle * Math.PI) / 180 + rot, text);
                break;
            }
            case 'solid': {
                if (o.style >= 101) { b.note('markerCodes'); break; }
                const order = [0, 1, 4, 5, 6, 7, 2, 3];
                const pts: number[] = [];
                for (let i = 0; i < 8; i += 2) {
                    const [x, y] = apply(m, o.p[order[i]], o.p[order[i + 1]]);
                    pts.push(x, y);
                }
                b.poly(li, pts, { closed: true, fill: true });
                break;
            }
            case 'dimension':
                draw(o.line, m, depth, stack, li, rot, tscale);
                draw(o.text, m, depth, stack, li, rot, tscale);
                for (const e of o.extra) if (!(e.t === 'point' && !e.code)) draw(e, m, depth, stack, li, rot, tscale);
                break;
            case 'block': {
                const def = blocks.get(o.number);
                if (!def) { b.note('blockMissing'); break; }
                if (stack.includes(o.number) || depth > MAX_BLOCK_DEPTH) { b.note('blockRecursive'); break; }
                const c = Math.cos(o.rotation);
                const s = Math.sin(o.rotation);
                const local: Matrix = [c * o.sx, s * o.sx, -s * o.sy, c * o.sy, o.x, o.y];
                const inner = compose(m, local);
                for (const item of def.items) draw(item, inner, depth + 1, [...stack, o.number], li, rot + o.rotation, tscale * Math.abs(o.sy || 1));
                break;
            }
            case 'list': break;
        }
    };
    const identity: Matrix = [1, 0, 0, 1, 0, 0];
    for (const o of figures) draw(o, identity, 0, [], null, 0, 1);

    b.info.push(['version', `${version} (${(version / 100).toFixed(2)})`]);
    if (paper) b.info.push(['paper', paper]);
    if (memo) b.info.push(['memo', memo.split(/\r?\n/)[0]]);
    b.info.push(['figures', String(figures.length)]);
    b.info.push(['blocks', String(blocks.size)]);
    return b.finish();
}
