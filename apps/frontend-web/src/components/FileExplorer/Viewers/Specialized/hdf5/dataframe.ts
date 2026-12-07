/**
 * Tables out of the HDF5 layouts that hold one: an AnnData data frame (`obs`, `var`: columns as datasets,
 * a categorical as `categories` + `codes`, or the older `__categories` group), a Loom attribute group (equal-length
 * datasets) and the corner of a compressed-row sparse matrix (AnnData's `X`).
 */
import type { Group } from 'h5wasm';
import { assertReadable, attrValue, datasetOf, describeDataset, entityAt, guarded, readFirst, showValue, toNumbers, type H5Source } from './h5io';
import type { TableRead } from './h5read';

const ROWS = 50;
const COLUMNS = 30;
const CATEGORY_CAP = 50_000;

const stringsOf = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.map((x) => String(x)) : []);

const subPath = (parent: string, name: string) => (parent === '/' ? `/${name}` : `${parent}/${name}`);

const keysOf = (src: H5Source, path: string): string[] => {
    const g = entityAt(src, path);
    return g && (g as { type?: string }).type === 'Group' ? (g as Group).keys() : [];
};

/** The first `n` values of dataset `path`, or null when it cannot be read (an LZF-packed column). */
function tryFirst(src: H5Source, path: string, n: number, blocked?: Set<string>): string[] | null {
    const ds = datasetOf(src, path);
    if (!ds) return null;
    try {
        const info = describeDataset(ds);
        if (info.unsupportedFilter) blocked?.add(info.unsupportedFilter);
        return readFirst(ds, info, n);
    } catch { return null; }
}

function datasetLength(src: H5Source, path: string): number {
    const ds = datasetOf(src, path);
    return ds ? (ds.shape?.[0] ?? 1) : 0;
}

/** An AnnData data frame, or any group of equal-length datasets (Loom's `row_attrs`). */
export function readFrame(src: H5Source, path: string): TableRead {
    const names = keysOf(src, path);
    const indexAttr = stringsOf(attrValue(src, path, '_index'))[0];
    const index = [indexAttr, '_index', 'index', 'obs_names', 'var_names'].find((n) => n && names.includes(n));
    const order = stringsOf(attrValue(src, path, 'column-order'));
    const columns = (order.length ? order : names.filter((n) => n !== index && n !== '__categories')).filter((n) => names.includes(n)).slice(0, COLUMNS);
    const total = index ? datasetLength(src, subPath(path, index)) : Math.max(0, ...columns.map((c) => datasetLength(src, subPath(path, c))));
    const n = Math.min(total, ROWS);
    const blocked = new Set<string>();
    const cols: string[][] = [];
    const heads: string[] = [];
    const add = (head: string, values: string[] | null) => {
        heads.push(head);
        cols.push(values ?? Array.from({ length: n }, () => '–'));
    };
    if (index) add(indexAttr === index ? index : 'index', tryFirst(src, subPath(path, index), n, blocked));
    for (const c of columns) {
        const p = subPath(path, c);
        const child = entityAt(src, p);
        if (child && (child as { type?: string }).type === 'Group') {
            // categorical (AnnData 0.8+): `codes` indexes `categories`
            const cats = tryFirst(src, subPath(p, 'categories'), CATEGORY_CAP, blocked);
            const codes = tryFirst(src, subPath(p, 'codes'), n, blocked);
            add(c, cats && codes ? codes.map((x) => (Number(x) >= 0 ? cats[Number(x)] ?? x : '')) : codes);
            continue;
        }
        const values = tryFirst(src, p, n, blocked);
        const legacy = names.includes('__categories') && keysOf(src, subPath(path, '__categories')).includes(c);
        const cats = legacy && values ? tryFirst(src, subPath(subPath(path, '__categories'), c), CATEGORY_CAP, blocked) : null;
        add(c, values && cats ? values.map((x) => (Number(x) >= 0 ? cats[Number(x)] ?? x : '')) : values);
    }
    const rows = Array.from({ length: n }, (_, r) => cols.map((col) => col[r] ?? ''));
    return { columns: heads, rows, total, cut: total > n || order.length > COLUMNS, blocked: [...blocked] };
}

/** The first rows and columns of a CSR matrix stored as `data` / `indices` / `indptr`, as a dense table. */
export function readSparseCorner(src: H5Source, path: string, rowLabels: string[] | null, colLabels: string[] | null): TableRead | null {
    const enc = String(attrValue(src, path, 'encoding-type') ?? attrValue(src, path, 'h5sparse_format') ?? '');
    if (!enc.startsWith('csr')) return null;
    const indptr = datasetOf(src, subPath(path, 'indptr'));
    const data = datasetOf(src, subPath(path, 'data'));
    const indices = datasetOf(src, subPath(path, 'indices'));
    if (!indptr || !data || !indices) return null;
    const shape = toNumbers(attrValue(src, path, 'shape') ?? attrValue(src, path, 'h5sparse_shape'));
    const totalRows = Math.max(0, (indptr.shape?.[0] ?? 1) - 1);
    const totalCols = shape.length === 2 ? shape[1] : 0;
    const rows = Math.min(totalRows, 20);
    const cols = Math.min(totalCols || 20, 20);
    for (const d of [indptr, data, indices]) assertReadable(describeDataset(d));
    const ptr = toNumbers(guarded(() => indptr.slice([[0, rows + 1]])));
    const lo = ptr[0];
    const hi = ptr[rows];
    const vals = toNumbers(guarded(() => data.slice([[lo, hi]])));
    const idx = toNumbers(guarded(() => indices.slice([[lo, hi]])));
    const out: string[][] = [];
    for (let r = 0; r < rows; r++) {
        const row = Array.from({ length: cols }, () => '0');
        for (let k = ptr[r] - lo; k < ptr[r + 1] - lo; k++) if (idx[k] < cols) row[idx[k]] = showValue(vals[k]);
        out.push([rowLabels?.[r] ?? String(r), ...row]);
    }
    const heads = Array.from({ length: cols }, (_, c) => colLabels?.[c] ?? String(c));
    return { columns: ['', ...heads], rows: out, total: totalRows, cut: totalRows > rows || totalCols > cols };
}
