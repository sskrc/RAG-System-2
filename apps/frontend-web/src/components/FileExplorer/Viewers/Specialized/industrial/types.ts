// The common model of the industrial-file viewer (IndustrialPreview.tsx): every
// format is parsed into diagrams (a flat list of drawing items), tables, a few
// info rows and, for text formats, the source. Colours are never chosen here:
// an item names a role and the viewer's stylesheet gives the role its colour.

export type InfoRow = [string, string];

export class IndustrialError extends Error {
    constructor(readonly code: 'FORMAT' | 'EMPTY' | 'UNSUPPORTED' | 'TRUNCATED', message?: string) {
        super(message ?? code);
    }
}

export type Role = 'ink' | 'wire' | 'body' | 'pin' | 'power' | 'port' | 'sheet' | 'muted' | 'top' | 'bottom' | 'silk' | 'via' | 'outline' | 'warn';

export type SceneItem =
    | { t: 'line'; x1: number; y1: number; x2: number; y2: number; r: Role; w?: number }
    | { t: 'poly'; pts: number[]; r: Role; closed?: boolean; fill?: boolean; w?: number }
    | { t: 'rect'; x: number; y: number; w: number; h: number; r: Role; fill?: boolean }
    | { t: 'ellipse'; cx: number; cy: number; rx: number; ry: number; r: Role; fill?: boolean }
    | { t: 'text'; x: number; y: number; s: string; size: number; r: Role; anchor?: 'start' | 'middle' | 'end'; rot?: number };

/** One drawing: items in a y-down space, with the box they fill. */
export interface Scene {
    name: string;
    /** Number shown next to the name in the list of diagrams. */
    count?: number;
    x: number;
    y: number;
    width: number;
    height: number;
    items: SceneItem[];
}

export interface Table {
    title: string;
    columns: string[];
    /** Rows kept (a long table is cut); `total` counts the rows the file has. */
    rows: string[][];
    total: number;
}

export interface IndustrialDoc {
    format: string;
    title: string;
    info: InfoRow[];
    scenes: Scene[];
    tables: Table[];
    /** The file as text, when it is text. */
    text?: string;
    notes: string[];
}

/** Rows a table keeps. */
const MAX_TABLE_ROWS = 3000;
/** Items a scene keeps (the SVG is made of one element each). */
const MAX_SCENE_ITEMS = 40000;

export function makeTable(title: string, columns: string[], all: string[][]): Table {
    return { title, columns, rows: all.length > MAX_TABLE_ROWS ? all.slice(0, MAX_TABLE_ROWS) : all, total: all.length };
}

/** Collects drawing items and the box they cover. */
export class SceneBuilder {
    items: SceneItem[] = [];
    private x0 = Infinity;
    private y0 = Infinity;
    private x1 = -Infinity;
    private y1 = -Infinity;
    cut = false;

    private grow(x: number, y: number) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < this.x0) this.x0 = x;
        if (y < this.y0) this.y0 = y;
        if (x > this.x1) this.x1 = x;
        if (y > this.y1) this.y1 = y;
    }

    private push(item: SceneItem): boolean {
        if (this.items.length >= MAX_SCENE_ITEMS) {
            this.cut = true;
            return false;
        }
        this.items.push(item);
        return true;
    }

    line(x1: number, y1: number, x2: number, y2: number, r: Role, w?: number) {
        if (!this.push({ t: 'line', x1, y1, x2, y2, r, w })) return;
        this.grow(x1, y1);
        this.grow(x2, y2);
    }

    poly(pts: number[], r: Role, opt: { closed?: boolean; fill?: boolean; w?: number } = {}) {
        if (pts.length < 4 || !this.push({ t: 'poly', pts, r, ...opt })) return;
        for (let i = 0; i + 1 < pts.length; i += 2) this.grow(pts[i], pts[i + 1]);
    }

    rect(x: number, y: number, w: number, h: number, r: Role, fill?: boolean) {
        if (!this.push({ t: 'rect', x, y, w, h, r, fill })) return;
        this.grow(x, y);
        this.grow(x + w, y + h);
    }

    ellipse(cx: number, cy: number, rx: number, ry: number, r: Role, fill?: boolean) {
        if (!this.push({ t: 'ellipse', cx, cy, rx, ry, r, fill })) return;
        this.grow(cx - rx, cy - ry);
        this.grow(cx + rx, cy + ry);
    }

    text(x: number, y: number, s: string, size: number, r: Role, anchor?: 'start' | 'middle' | 'end', rot?: number) {
        if (!s || !this.push({ t: 'text', x, y, s, size, r, anchor, rot })) return;
        const w = s.length * size * 0.55;
        this.grow(x, y);
        // The text's own extent, so a label at the edge is not cut off.
        if (!rot) {
            const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
            this.grow(left, y - size);
            this.grow(left + w, y);
        }
    }

    build(name: string, count?: number, margin = 12): Scene {
        if (this.items.length === 0 || !Number.isFinite(this.x0)) {
            return { name, count, x: 0, y: 0, width: 100, height: 60, items: [] };
        }
        return {
            name,
            count,
            x: this.x0 - margin,
            y: this.y0 - margin,
            width: this.x1 - this.x0 + margin * 2,
            height: this.y1 - this.y0 + margin * 2,
            items: this.items,
        };
    }
}

export const latin1 = (b: Uint8Array, start = 0, end = b.length): string => {
    let s = '';
    const e = Math.min(end, b.length);
    for (let i = Math.max(0, start); i < e; i++) s += String.fromCharCode(b[i]);
    return s;
};

/** `1234.5mil` / `12.7mm` / a bare number, as mils. NaN when it is none of them. */
export function toMil(v: string | undefined): number {
    if (!v) return NaN;
    const m = /^\s*(-?[\d.]+(?:[eE][-+]?\d+)?)\s*(mil|mm|in)?/i.exec(v);
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    const u = (m[2] ?? 'mil').toLowerCase();
    return u === 'mm' ? n / 0.0254 : u === 'in' ? n * 1000 : n;
}
