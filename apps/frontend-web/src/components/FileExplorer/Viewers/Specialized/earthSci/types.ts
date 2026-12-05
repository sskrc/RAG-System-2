// What the readers of the earth-science viewer hand to `EarthSciPreview`:
// facts, tables, a tree, gridded layers, a point cloud or a raster picture.
// Every reader works on the bytes it is given and never throws for a file that
// is merely unusual: it returns what it could read plus `notes`.

/** A label/value pair. `label` is a key under `preview.earthSci.fact.` (the key itself shows when none is translated). */
export interface Fact { label: string; value: string }

export interface Table {
    /** Key under `preview.earthSci.table.`. */
    title: string;
    /** Column names; a key under `preview.earthSci.col.` when translated, shown as written otherwise. */
    headers: string[];
    rows: string[][];
    /** How many rows the file has when the table is cut. */
    total: number;
}

export interface TreeNode {
    label: string;
    detail?: string;
    /** A colour the file itself names for this node (a symbol fill), as a CSS value. */
    swatch?: string;
    children: TreeNode[];
}

/** A rectangle of numbers, row 0 on top (north up). NaN marks a missing value. */
export interface Grid {
    width: number;
    height: number;
    values: Float32Array;
    min: number;
    max: number;
}

/** One gridded field: a NetCDF variable or a GRIB message. The leading dimensions are picked by index. */
export interface GridLayer {
    id: string;
    label: string;
    unit: string;
    /** Extra text under the label (the dimensions, the level). */
    detail: string;
    /** Names and sizes of the dimensions before the last two (time, level ...). */
    dimLabels: string[];
    dimSizes: number[];
    load: (index: number[]) => Grid | Promise<Grid>;
}

export interface PointCloud {
    /** Points kept (x y z each), centred on the origin. */
    count: number;
    /** Points the file has. */
    total: number;
    positions: Float32Array;
    /** 0-1 rgb per point, when the file has colours. */
    colors: Float32Array | null;
    /** 0-1 per point, when the file has intensities. */
    intensity: Float32Array | null;
    /** ASPRS class per point, when the file has it. */
    classes: Uint8Array | null;
    /** Extent of the kept points in the file's own units. */
    extent: { min: [number, number, number]; max: [number, number, number] };
}

export interface RasterImage {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
}

export interface EarthDoc {
    /** The mark in the header chip. */
    label: string;
    facts: Fact[];
    tables: Table[];
    tree: TreeNode[];
    layers: GridLayer[];
    cloud: PointCloud | null;
    image: RasterImage | null;
    /** Keys under `preview.earthSci.note.`. */
    notes: string[];
    /** What the text tab shows: the file's text, or a summary of a binary one. */
    raw: string;
}

export const emptyDoc = (label: string): EarthDoc => ({ label, facts: [], tables: [], tree: [], layers: [], cloud: null, image: null, notes: [], raw: '' });

export const MAX_ROWS = 500;
export const cut = <T,>(rows: T[], max = MAX_ROWS): T[] => (rows.length > max ? rows.slice(0, max) : rows);

export const fmtNum = (v: number, digits = 4): string => {
    if (!Number.isFinite(v)) return String(v);
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    const a = Math.abs(v);
    return a !== 0 && (a < 1e-3 || a >= 1e7) ? v.toExponential(digits - 1) : String(Number(v.toPrecision(digits + 2)));
};

export const latin1 = (bytes: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 8192)));
    return s;
};
export const utf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');

export const gridRange = (values: Float32Array): { min: number; max: number } => {
    let min = Infinity; let max = -Infinity;
    for (let i = 0; i < values.length; i++) { const v = values[i]; if (v < min) min = v; if (v > max) max = v; }
    return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 };
};
