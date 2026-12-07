/**
 * Bounded reads of a numeric dataset for the three ways the viewer draws one: a line (or stacked traces),
 * a plane as a heat map, and a table of the first rows. A long axis is read with a stride, so the work
 * stays the size of the picture and not of the dataset.
 */
import type { Dataset } from 'h5wasm';
import { assertReadable, guarded, showValue, toNumbers, type DatasetInfo } from './h5io';

const MAX_POINTS = 4000;
const MAX_SIDE = 512;
const MAX_TRACES = 12;
export const TABLE_ROWS = 100;
const TABLE_COLUMNS = 24;

const strideFor = (n: number, limit: number) => Math.max(1, Math.ceil(n / limit));

export interface LineRead {
    values: Float64Array;
    /** Every `step`-th value of the axis was read. */
    step: number;
    length: number;
}

export function readLine(ds: Dataset, info: DatasetInfo): LineRead {
    assertReadable(info);
    const n = info.shape[0] ?? 1;
    const step = strideFor(n, MAX_POINTS);
    const v = guarded(() => (info.shape.length === 0 ? ds.value : ds.slice([[0, n, step]])));
    return { values: toNumbers(v), step, length: n };
}

export interface PlaneRead {
    values: Float64Array;
    width: number;
    height: number;
    stepX: number;
    stepY: number;
    /** Which index of the first axis, and how many there are, when the dataset has three or more axes. */
    slice: number;
    slices: number;
    min: number;
    max: number;
}

export function readPlane(ds: Dataset, info: DatasetInfo, slice: number): PlaneRead {
    assertReadable(info);
    const r = info.shape.length;
    const rows = info.shape[r - 2];
    const cols = info.shape[r - 1];
    const stepY = strideFor(rows, MAX_SIDE);
    const stepX = strideFor(cols, MAX_SIDE);
    const slices = r > 2 ? info.shape[0] : 1;
    const k = Math.min(Math.max(0, slice), slices - 1);
    const ranges: Array<[number, number, number] | [number, number]> = [];
    for (let i = 0; i < r - 2; i++) ranges.push(i === 0 ? [k, k + 1] : [0, 1]);
    ranges.push([0, rows, stepY], [0, cols, stepX]);
    const values = toNumbers(guarded(() => ds.slice(ranges)));
    let min = Infinity;
    let max = -Infinity;
    for (const x of values) {
        if (!Number.isFinite(x)) continue;
        if (x < min) min = x;
        if (x > max) max = x;
    }
    if (min === Infinity) { min = 0; max = 1; }
    return { values, width: Math.ceil(cols / stepX), height: Math.ceil(rows / stepY), stepX, stepY, slice: k, slices, min, max };
}

export type TraceAxis = 'columns' | 'rows';

export interface TracesRead {
    traces: Float64Array[];
    /** How many traces the dataset has, and how many of them were read. */
    channels: number;
    step: number;
    length: number;
}

/** A 2-D dataset as stacked traces: the columns are the channels (`columns`) or the rows are (`rows`). */
export function readTraces(ds: Dataset, info: DatasetInfo, axis: TraceAxis): TracesRead {
    assertReadable(info);
    const [rows, cols] = info.shape;
    if (axis === 'columns') {
        const take = Math.min(cols, MAX_TRACES);
        const step = strideFor(rows, MAX_POINTS);
        const v = toNumbers(guarded(() => ds.slice([[0, rows, step], [0, take]])));
        const len = Math.ceil(rows / step);
        const traces = Array.from({ length: take }, (_, c) => Float64Array.from({ length: len }, (_x, i) => v[i * take + c]));
        return { traces, channels: cols, step, length: rows };
    }
    const take = Math.min(rows, MAX_TRACES);
    const step = strideFor(cols, MAX_POINTS);
    const v = toNumbers(guarded(() => ds.slice([[0, take], [0, cols, step]])));
    const len = Math.ceil(cols / step);
    const traces = Array.from({ length: take }, (_, c) => v.slice(c * len, (c + 1) * len));
    return { traces, channels: rows, step, length: cols };
}

export interface TableRead {
    columns: string[];
    rows: string[][];
    total: number;
    cut: boolean;
    /** Filters the library lacks that kept some columns from being read. */
    blocked?: string[];
}

/** The first rows of a one- or two-dimensional dataset (a vector is a column). */
export function readTable(ds: Dataset, info: DatasetInfo): TableRead {
    assertReadable(info);
    if (info.shape.length === 0) return { columns: ['value'], rows: [[showValue(guarded(() => ds.value))]], total: 1, cut: false };
    const total = info.shape[0];
    const n = Math.min(total, TABLE_ROWS);
    if (info.shape.length === 1) {
        const v = guarded(() => ds.slice([[0, n]]));
        const list: unknown[] = Array.isArray(v) ? v : ArrayBuffer.isView(v) && !(v instanceof DataView) ? Array.from(v as unknown as ArrayLike<number | bigint>) : [v];
        if (info.kind === 'compound') return { columns: info.members, rows: list.map((row) => (Array.isArray(row) ? row.map(showValue) : [showValue(row)])), total, cut: total > n };
        return { columns: ['value'], rows: list.map((x) => [showValue(x)]), total, cut: total > n };
    }
    const cols = Math.min(info.shape[1], TABLE_COLUMNS);
    const ranges: Array<[number, number]> = [[0, n], [0, cols]];
    for (let i = 2; i < info.shape.length; i++) ranges.push([0, 1]);
    const v = toNumbers(guarded(() => ds.slice(ranges)));
    const rows = Array.from({ length: n }, (_, r) => Array.from({ length: cols }, (_x, c) => showValue(v[r * cols + c])));
    return { columns: Array.from({ length: cols }, (_, c) => String(c)), rows, total, cut: total > n || info.shape[1] > cols };
}
