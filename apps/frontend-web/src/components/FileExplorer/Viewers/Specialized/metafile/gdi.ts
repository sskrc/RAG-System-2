import { decodeDib } from './dib';
import { INK, PAPER, STOCK_BRUSH_COLORS } from './palette';

// A small GDI: the device context a metafile's records are played into. Shapes are
// built in logical coordinates and the canvas transform carries the window/viewport
// mapping and the world transform, so pens, text and bitmaps scale with them.

export interface Pen { kind: 'pen'; style: number; width: number; color: string; cap: CanvasLineCap; join: CanvasLineJoin }
export interface Brush { kind: 'brush'; style: number; color: string; hatch: number }
export interface Font { kind: 'font'; height: number; escapement: number; weight: number; italic: boolean; underline: boolean; strike: boolean; charset: number; face: string }
type GdiObject = Pen | Brush | Font | { kind: 'other' };
export type Matrix = [number, number, number, number, number, number];
export type Point = [number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const STOCK_NULL_BRUSH = 5;

interface DcState {
    mapMode: number; wOrg: Point; wExt: Point; vOrg: Point; vExt: Point; world: Matrix;
    pen: Pen; brush: Brush; font: Font | null; textColor: string; bkColor: string; bkMode: number;
    polyFill: number; textAlign: number; cur: Point;
}

export const colorRef = (v: number): string =>
    `#${[v & 255, (v >> 8) & 255, (v >> 16) & 255].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

const solid = (color: string): Brush => ({ kind: 'brush', style: 0, color, hatch: 0 });
const NULL_BRUSH: Brush = { kind: 'brush', style: 1, color: INK, hatch: 0 };
const BLACK_PEN: Pen = { kind: 'pen', style: 0, width: 0, color: INK, cap: 'round', join: 'round' };
const NULL_PEN: Pen = { ...BLACK_PEN, style: 5 };
const WHITE_PEN: Pen = { ...BLACK_PEN, color: PAPER };

const decoderFor = (charset: number): string => (
    { 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5', 204: 'windows-1251', 161: 'windows-1253', 162: 'windows-1254', 238: 'windows-1250' } as Record<number, string>
)[charset] ?? 'windows-1252';

export const decodeBytes = (bytes: Uint8Array, charset: number): string => {
    try { return new TextDecoder(decoderFor(charset)).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};

export class Gdi {
    private s: DcState = {
        mapMode: 1, wOrg: [0, 0], wExt: [1, 1], vOrg: [0, 0], vExt: [1, 1], world: IDENTITY,
        pen: BLACK_PEN, brush: solid(PAPER), font: null, textColor: INK, bkColor: PAPER, bkMode: 2,
        polyFill: 1, textAlign: 0, cur: [0, 0],
    };
    private stack: DcState[] = [];
    private objects: (GdiObject | undefined)[] = [];
    private path: Path2D | null = null;
    private recording = false;
    private patterns = new Map<string, CanvasPattern>();
    drawn = 0;
    readonly skipped = new Map<string, number>();

    constructor(private ctx: CanvasRenderingContext2D, private base: { x: number; y: number; k: number }) {
        this.transform();
    }

    /** The character set of the selected font, for decoding byte strings. */
    get charset(): number { return this.s.font?.charset ?? 0; }

    skip(name: string) { this.skipped.set(name, (this.skipped.get(name) ?? 0) + 1); }

    private scale(): Point {
        const { mapMode, wExt, vExt } = this.s;
        if (mapMode !== 7 && mapMode !== 8) return [1, 1];
        return [wExt[0] ? vExt[0] / wExt[0] : 1, wExt[1] ? vExt[1] / wExt[1] : 1];
    }

    private transform() {
        const { ctx, base, s } = this;
        const [sx, sy] = this.scale();
        ctx.setTransform(base.k, 0, 0, base.k, -base.x * base.k, -base.y * base.k);
        ctx.transform(sx, 0, 0, sy, s.vOrg[0] - s.wOrg[0] * sx, s.vOrg[1] - s.wOrg[1] * sy);
        ctx.transform(...s.world);
    }

    // ---- state
    setMapMode(m: number) { this.s.mapMode = m; this.transform(); }
    setWindowOrg(x: number, y: number) { this.s.wOrg = [x, y]; this.transform(); }
    setWindowExt(x: number, y: number) { this.s.wExt = [x, y]; this.transform(); }
    setViewportOrg(x: number, y: number) { this.s.vOrg = [x, y]; this.transform(); }
    setViewportExt(x: number, y: number) { this.s.vExt = [x, y]; this.transform(); }
    offsetWindowOrg(x: number, y: number) { this.setWindowOrg(this.s.wOrg[0] + x, this.s.wOrg[1] + y); }
    offsetViewportOrg(x: number, y: number) { this.setViewportOrg(this.s.vOrg[0] + x, this.s.vOrg[1] + y); }
    setWorld(m: Matrix) { this.s.world = m; this.transform(); }
    /** `mode` as EMR_MODIFYWORLDTRANSFORM: 1 identity, 2 left-multiply, 3 right-multiply, 4 set. */
    modifyWorld(m: Matrix, mode: number) {
        const mul = (a: Matrix, b: Matrix): Matrix => [
            a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
            a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
        ];
        const w = this.s.world;
        this.setWorld(mode === 1 ? IDENTITY : mode === 2 ? mul(m, w) : mode === 3 ? mul(w, m) : m);
    }
    setTextColor(c: string) { this.s.textColor = c; }
    setBkColor(c: string) { this.s.bkColor = c; }
    setBkMode(m: number) { this.s.bkMode = m; }
    setPolyFill(m: number) { this.s.polyFill = m; }
    setTextAlign(a: number) { this.s.textAlign = a; }
    save() {
        this.ctx.save();
        this.stack.push({ ...this.s });
    }
    /** `n` as the record states it: negative is relative to the top of the stack, positive is an absolute level. */
    restore(n: number) {
        let times = n < 0 ? -n : this.stack.length - n + 1;
        times = Math.min(Math.max(times, 0), this.stack.length);
        while (times-- > 0) {
            const saved = this.stack.pop();
            this.ctx.restore();
            if (saved) this.s = saved;
        }
        this.transform();
    }

    // ---- objects
    addObject(o: GdiObject): number {
        let i = this.objects.findIndex((x) => x === undefined);
        if (i < 0) i = this.objects.length;
        this.objects[i] = o;
        return i;
    }
    setObject(i: number, o: GdiObject) { if (i >= 0 && i < 100000) this.objects[i] = o; }
    deleteObject(i: number) { if (i >= 0 && i < this.objects.length) this.objects[i] = undefined; }
    selectObject(i: number) {
        if (i >= 0x80000000) {
            const k = i - 0x80000000;
            if (k <= 4) this.s.brush = solid(STOCK_BRUSH_COLORS[k]);
            else if (k === STOCK_NULL_BRUSH) this.s.brush = NULL_BRUSH;
            else if (k === 6) this.s.pen = WHITE_PEN;
            else if (k === 7) this.s.pen = BLACK_PEN;
            else if (k === 8) this.s.pen = NULL_PEN;
            else if (k === 18) this.s.brush = solid(this.s.bkColor);
            else if (k === 19) this.s.pen = BLACK_PEN;
            else this.s.font = null;
            return;
        }
        const o = this.objects[i];
        if (!o) return;
        if (o.kind === 'pen') this.s.pen = o;
        else if (o.kind === 'brush') this.s.brush = o;
        else if (o.kind === 'font') this.s.font = o;
    }

    // ---- painting
    private brushStyle(b: Brush): string | CanvasPattern {
        if (b.style !== 2) return b.color;
        const key = `${b.hatch}|${b.color}|${this.s.bkMode === 2 ? this.s.bkColor : ''}`;
        let p = this.patterns.get(key);
        if (!p) {
            const c = document.createElement('canvas');
            c.width = c.height = 8;
            const g = c.getContext('2d');
            if (!g) return b.color;
            if (this.s.bkMode === 2) { g.fillStyle = this.s.bkColor; g.fillRect(0, 0, 8, 8); }
            g.strokeStyle = b.color;
            g.lineWidth = 1;
            g.beginPath();
            const h = b.hatch;
            if (h === 0 || h === 4 || h === 5) { g.moveTo(0, 4.5); g.lineTo(8, 4.5); }
            if (h === 1 || h === 4 || h === 5) { g.moveTo(4.5, 0); g.lineTo(4.5, 8); }
            if (h === 2 || h === 5) { g.moveTo(0, 0); g.lineTo(8, 8); }
            if (h === 3 || h === 5) { g.moveTo(0, 8); g.lineTo(8, 0); }
            g.stroke();
            const made = this.ctx.createPattern(c, 'repeat');
            if (!made) return b.color;
            p = made;
            this.patterns.set(key, p);
        }
        return p;
    }

    private paint(p: Path2D, fillable: boolean) {
        if (this.recording && this.path) { this.path.addPath(p); this.drawn++; return; }
        const { ctx, s } = this;
        if (fillable && s.brush.style !== 1) {
            ctx.fillStyle = this.brushStyle(s.brush);
            ctx.fill(p, s.polyFill === 2 ? 'nonzero' : 'evenodd');
        }
        this.stroke(p);
        this.drawn++;
    }

    private stroke(p: Path2D) {
        const { ctx, s } = this;
        if (s.pen.style === 5) return;
        const m = ctx.getTransform();
        const px = 1 / Math.max(1e-6, Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)));
        const w = Math.max(s.pen.width, px);
        ctx.strokeStyle = s.pen.color;
        ctx.lineWidth = w;
        ctx.lineCap = s.pen.cap;
        ctx.lineJoin = s.pen.join;
        const dashes: Record<number, number[]> = { 1: [9, 3], 2: [2, 2], 3: [9, 3, 2, 3], 4: [9, 3, 2, 3, 2, 3] };
        ctx.setLineDash((dashes[s.pen.style & 15] ?? []).map((d) => d * Math.max(w, px)));
        ctx.stroke(p);
        ctx.setLineDash([]);
    }

    moveTo(x: number, y: number) { this.s.cur = [x, y]; }
    lineTo(x: number, y: number) {
        const p = new Path2D();
        p.moveTo(...this.s.cur);
        p.lineTo(x, y);
        this.s.cur = [x, y];
        this.paint(p, false);
    }
    private poly(pts: Point[], close: boolean, fill: boolean, beziers = false, from?: Point) {
        if (!pts.length) return;
        const p = new Path2D();
        let i = 0;
        if (from) p.moveTo(...from); else { p.moveTo(...pts[0]); i = 1; }
        if (beziers) for (; i + 2 < pts.length; i += 3) p.bezierCurveTo(...pts[i], ...pts[i + 1], ...pts[i + 2]);
        else for (; i < pts.length; i++) p.lineTo(...pts[i]);
        if (close) p.closePath();
        this.s.cur = pts[pts.length - 1];
        this.paint(p, fill);
    }
    polyline(pts: Point[]) { this.poly(pts, false, false); }
    polylineTo(pts: Point[]) { this.poly(pts, false, false, false, this.s.cur); }
    polygon(pts: Point[]) { this.poly(pts, true, true); }
    polyBezier(pts: Point[]) { this.poly(pts, false, false, true); }
    polyBezierTo(pts: Point[]) { this.poly(pts, false, false, true, this.s.cur); }
    polyPolygon(polys: Point[][], closed = true) {
        const p = new Path2D();
        for (const pts of polys) {
            if (!pts.length) continue;
            p.moveTo(...pts[0]);
            for (let i = 1; i < pts.length; i++) p.lineTo(...pts[i]);
            if (closed) p.closePath();
        }
        this.paint(p, closed);
    }
    rect(l: number, t: number, r: number, b: number) {
        const p = new Path2D();
        p.rect(Math.min(l, r), Math.min(t, b), Math.abs(r - l), Math.abs(b - t));
        this.paint(p, true);
    }
    roundRect(l: number, t: number, r: number, b: number, cw: number, ch: number) {
        const p = new Path2D();
        p.roundRect(Math.min(l, r), Math.min(t, b), Math.abs(r - l), Math.abs(b - t), { x: Math.abs(cw) / 2, y: Math.abs(ch) / 2 });
        this.paint(p, true);
    }
    ellipse(l: number, t: number, r: number, b: number) {
        const p = new Path2D();
        p.ellipse((l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2, 0, 0, Math.PI * 2);
        this.paint(p, true);
    }
    /** Arc (open), Chord and Pie of the ellipse in the box, counter-clockwise from the start point to the end point. */
    arc(kind: 'arc' | 'chord' | 'pie', l: number, t: number, r: number, b: number, start: Point, end: Point) {
        const cx = (l + r) / 2, cy = (t + b) / 2, rx = Math.abs(r - l) / 2 || 1e-6, ry = Math.abs(b - t) / 2 || 1e-6;
        const a1 = Math.atan2((start[1] - cy) / ry, (start[0] - cx) / rx);
        let a2 = Math.atan2((end[1] - cy) / ry, (end[0] - cx) / rx);
        if (a1 === a2) a2 = a1 - Math.PI * 2;
        const p = new Path2D();
        if (kind === 'pie') p.moveTo(cx, cy);
        p.ellipse(cx, cy, rx, ry, 0, a1, a2, true);
        if (kind !== 'arc') p.closePath();
        this.paint(p, kind !== 'arc');
    }
    setPixel(x: number, y: number, color: string) {
        this.ctx.fillStyle = color;
        this.ctx.fillRect(x, y, 1, 1);
        this.drawn++;
    }
    /** A rectangle filled with the ROP's flat result (BLACKNESS, WHITENESS, PATCOPY); false when the ROP is anything else. */
    patBlt(x: number, y: number, w: number, h: number, rop: number): boolean {
        const fill = rop === 0x42 ? INK : rop === 0xff0062 ? PAPER : rop === 0xf00021 ? this.brushStyle(this.s.brush) : null;
        if (fill === null || (rop === 0xf00021 && this.s.brush.style === 1)) return fill !== null;
        this.ctx.fillStyle = fill;
        this.ctx.fillRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h));
        this.drawn++;
        return true;
    }

    text(x: number, y: number, str: string, opts?: { rect?: [number, number, number, number]; opaque?: boolean }) {
        if (!str) return;
        const { ctx, s } = this;
        if (this.recording) { this.skip('text in path'); return; }
        const f = s.font;
        const m = ctx.getTransform();
        const [ox, oy] = [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
        const cell = Math.abs(f?.height ?? 12) * Math.hypot(m.b, m.d);
        const size = Math.max(1, (f && f.height > 0 ? cell * 0.85 : cell) || 12);
        if (opts?.opaque && opts.rect) {
            ctx.fillStyle = s.bkColor;
            ctx.fillRect(opts.rect[0], opts.rect[1], opts.rect[2] - opts.rect[0], opts.rect[3] - opts.rect[1]);
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, ox, oy);
        if (f?.escapement) ctx.rotate((-f.escapement / 10) * (Math.PI / 180));
        const face = (f?.face || 'sans-serif').replace(/["';\\]/g, '');
        ctx.font = `${f?.italic ? 'italic ' : ''}${(f?.weight ?? 400) >= 600 ? 'bold ' : ''}${size}px "${face}", sans-serif`;
        const a = s.textAlign;
        ctx.textAlign = (a & 6) === 6 ? 'center' : (a & 6) === 2 ? 'right' : 'left';
        ctx.textBaseline = (a & 24) === 24 ? 'alphabetic' : (a & 24) === 8 ? 'bottom' : 'top';
        if (s.bkMode === 2 && !opts?.opaque) {
            const w = ctx.measureText(str).width;
            const left = ctx.textAlign === 'center' ? -w / 2 : ctx.textAlign === 'right' ? -w : 0;
            const top = ctx.textBaseline === 'top' ? 0 : ctx.textBaseline === 'bottom' ? -size : -size * 0.8;
            ctx.fillStyle = s.bkColor;
            ctx.fillRect(left, top, w, size * 1.2);
        }
        ctx.fillStyle = s.textColor;
        ctx.fillText(str, 0, 0);
        if (f?.underline || f?.strike) {
            const w = ctx.measureText(str).width;
            const left = ctx.textAlign === 'center' ? -w / 2 : ctx.textAlign === 'right' ? -w : 0;
            const base = ctx.textBaseline === 'top' ? size * 0.85 : ctx.textBaseline === 'bottom' ? -size * 0.15 : 0;
            ctx.fillRect(left, base + (f.underline ? size * 0.1 : -size * 0.3), w, Math.max(1, size / 14));
        }
        ctx.restore();
        this.drawn++;
    }

    /**
     * A DIB drawn into the logical rectangle (dx, dy, dw, dh) from the source rectangle of the bitmap.
     * Returns false when the bitmap cannot be decoded (RLE, JPEG, PNG).
     */
    dib(buf: Uint8Array, bmi: number, bits: number | undefined, src: [number, number, number, number] | null, dx: number, dy: number, dw: number, dh: number): boolean {
        const d = decodeDib(buf, bmi, bits);
        if (!d) return false;
        const c = document.createElement('canvas');
        c.width = d.width;
        c.height = d.height;
        const g = c.getContext('2d');
        if (!g) return false;
        g.putImageData(new ImageData(d.rgba, d.width, d.height), 0, 0);
        let [sx, sy, sw, sh] = src ?? [0, 0, d.width, d.height];
        if (d.bottomUp && src) sy = d.height - sy - sh;
        sx = Math.max(0, sx); sy = Math.max(0, sy);
        sw = Math.min(sw, d.width - sx); sh = Math.min(sh, d.height - sy);
        if (sw <= 0 || sh <= 0 || !dw || !dh) return true;
        const { ctx } = this;
        ctx.save();
        ctx.translate(dx, dy);
        ctx.scale(dw < 0 ? -1 : 1, dh < 0 ? -1 : 1);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(c, sx, sy, sw, sh, 0, 0, Math.abs(dw), Math.abs(dh));
        ctx.restore();
        this.drawn++;
        return true;
    }

    // ---- clipping and paths
    clipRect(l: number, t: number, r: number, b: number) {
        const p = new Path2D();
        p.rect(Math.min(l, r), Math.min(t, b), Math.abs(r - l), Math.abs(b - t));
        this.ctx.clip(p);
    }
    beginPath() { this.path = new Path2D(); this.recording = true; }
    endPath() { this.recording = false; }
    closeFigure() { this.path?.closePath(); }
    /** Ends the bracket and paints the recorded path: 'fill', 'stroke' or both. */
    paintPath(mode: 'fill' | 'stroke' | 'both') {
        const p = this.path;
        this.path = null;
        this.recording = false;
        if (!p) return;
        const { ctx, s } = this;
        if (mode !== 'stroke' && s.brush.style !== 1) {
            ctx.fillStyle = this.brushStyle(s.brush);
            ctx.fill(p, s.polyFill === 2 ? 'nonzero' : 'evenodd');
        }
        if (mode !== 'fill') this.stroke(p);
        this.drawn++;
    }
    clipPath() {
        const p = this.path;
        this.path = null;
        if (p) this.ctx.clip(p, this.s.polyFill === 2 ? 'nonzero' : 'evenodd');
    }
    abortPath() { this.path = null; this.recording = false; }
}
