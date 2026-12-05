// The common model every circuit / fabrication format is turned into. Each
// parser builds a `CircuitDoc`; the viewer draws its scenes on a canvas, its
// tables as tables, its series as a plot (CircuitDocPreview.tsx).

import type { SeriesDoc } from '../signalPlot/types';

export type Item =
    /** A polyline: `[x0, y0, x1, y1, ...]`. */
    | { t: 'l'; p: number[]; closed?: boolean }
    | { t: 'r'; x: number; y: number; w: number; h: number; fill?: boolean }
    | { t: 'o'; x: number; y: number; r: number }
    /** Text at (x, y), `size` in world units. */
    | { t: 's'; x: number; y: number; text: string; size: number };

export interface SceneLayer {
    id: string;
    label: string;
    color: string;
    dashed?: boolean;
    /** Drawn faint, behind the rest (obstructions, filler cells). */
    dim?: boolean;
    items: Item[];
}

export interface SceneView {
    id: string;
    label: string;
    /** y grows upward (a layout, a plotter); false for a schematic. */
    yUp: boolean;
    unit: string;
    layers: SceneLayer[];
    bounds: [number, number, number, number] | null;
}

export interface Table {
    title: string;
    columns: string[];
    rows: string[][];
    /** Rows in the file (`rows` may be a head of them). */
    total: number;
    /** Columns whose cells are numbers: they sort by value. */
    numeric?: number[];
}

export type InfoRow = [string, string];

export interface CircuitDoc {
    format: string;
    info: InfoRow[];
    views: SceneView[];
    tables: Table[];
    /** A pick list with a set of tables per item (a library's cells). */
    detail?: { label: string; keys: string[]; build: (key: string) => Table[] };
    series?: SeriesDoc;
    /** Graphviz source for the connection graph. */
    dot?: string;
    /** Pictures (a part's SVG), as markup `sanitizeSvgMarkup` takes. */
    images?: { name: string; markup: string }[];
    text: string;
    notes: string[];
}

export class CircuitError extends Error {
    constructor(readonly code: 'FORMAT' | 'EMPTY' | 'ZIP', message?: string) {
        super(message ?? code);
    }
}

/** At most this many rows of a table are kept (the count is kept whole). */
const MAX_TABLE_ROWS = 3000;

export const makeTable = (title: string, columns: string[], all: string[][], numeric?: number[]): Table => ({
    title, columns, rows: all.length > MAX_TABLE_ROWS ? all.slice(0, MAX_TABLE_ROWS) : all, total: all.length, numeric,
});

export function boundsOf(layers: readonly SceneLayer[]): SceneView['bounds'] {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x: number, y: number) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
    };
    for (const layer of layers) {
        if (layer.dim && layers.some(l => !l.dim && l.items.length > 0)) continue;
        for (const it of layer.items) {
            if (it.t === 'l') for (let i = 0; i + 1 < it.p.length; i += 2) add(it.p[i], it.p[i + 1]);
            else if (it.t === 'r') { add(it.x, it.y); add(it.x + it.w, it.y + it.h); }
            else if (it.t === 'o') { add(it.x - it.r, it.y - it.r); add(it.x + it.r, it.y + it.r); }
            else add(it.x, it.y);
        }
    }
    return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

export const makeView = (id: string, label: string, yUp: boolean, unit: string, layers: SceneLayer[]): SceneView => {
    const used = layers.filter(l => l.items.length > 0);
    return { id, label, yUp, unit, layers: used, bounds: boundsOf(used) };
};

/** A regular polygon's points for an arc of a circle, `[x, y, ...]`. */
export function arcPoints(cx: number, cy: number, r: number, a0: number, sweep: number): number[] {
    const n = Math.max(4, Math.min(120, Math.ceil(Math.abs(sweep) / (Math.PI / 24))));
    const out: number[] = [];
    for (let i = 0; i <= n; i++) {
        const a = a0 + (sweep * i) / n;
        out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    return out;
}
