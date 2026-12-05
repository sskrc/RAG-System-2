import { type EarthDoc, type Grid, type GridLayer, cut, emptyDoc, fmtNum, gridRange } from './types';

// NetCDF classic (CDF-1) and 64-bit offset (CDF-2): the header with attributes
// of every variable, and any 2-D slice of a variable. The reader of the
// Amber trajectories (molecule/netcdf3.ts) keeps no variable attributes and
// reads one record at a time; this one is the general reader, and could serve
// that one too.

const MAX_CELLS = 64_000_000;
const TYPE_NAME = ['', 'byte', 'char', 'short', 'int', 'float', 'double'];
const TYPE_SIZE = [0, 1, 1, 2, 4, 4, 8];

type AttrValue = string | number[];

interface NcVariable {
    name: string;
    dims: number[];
    type: number;
    attrs: Map<string, AttrValue>;
    vsize: number;
    begin: number;
}

interface Netcdf {
    wide: boolean;
    records: number;
    dims: { name: string; length: number }[];
    unlimited: number;
    globals: Map<string, AttrValue>;
    vars: NcVariable[];
    recSize: number;
    bytes: Uint8Array;
    dv: DataView;
    truncated: boolean;
}

export const isNetcdf3 = (head: Uint8Array): boolean => head.length >= 4 && head[0] === 0x43 && head[1] === 0x44 && head[2] === 0x46 && (head[3] === 1 || head[3] === 2);

function parse(bytes: Uint8Array, truncated: boolean): Netcdf {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const wide = bytes[3] === 2;
    let p = 4;
    const need = (n: number) => { if (p + n > bytes.length) throw new Error('netcdf header ends early'); };
    const int = () => { need(4); const v = dv.getInt32(p); p += 4; return v; };
    const name = () => {
        const n = int();
        if (n < 0 || n > 65536) throw new Error('netcdf name');
        need(n);
        const s = new TextDecoder('utf-8').decode(bytes.subarray(p, p + n));
        p += (n + 3) & ~3;
        return s;
    };
    const attrs = (): Map<string, AttrValue> => {
        const out = new Map<string, AttrValue>();
        const tag = int();
        const count = int();
        if (tag !== 12 || count <= 0) return out;
        if (count > 100000) throw new Error('netcdf attribute count');
        for (let i = 0; i < count; i++) {
            const key = name();
            const type = int();
            const len = int();
            const el = TYPE_SIZE[type];
            if (!el || len < 0) throw new Error('netcdf attribute type');
            need(len * el);
            if (type === 2) {
                out.set(key, new TextDecoder('utf-8').decode(bytes.subarray(p, p + len)).replace(/\0+$/, ''));
            } else {
                const vals: number[] = [];
                for (let k = 0; k < Math.min(len, 64); k++) vals.push(readNum(dv, p + k * el, type));
                out.set(key, vals);
            }
            p += (len * el + 3) & ~3;
        }
        return out;
    };

    let records = dv.getUint32(p); p += 4;
    if (records === 0xffffffff) records = 0; // streaming: counted from the data below
    const dims: { name: string; length: number }[] = [];
    let unlimited = -1;
    let tag = int();
    let n = int();
    if (tag === 10) {
        if (n > 65536) throw new Error('netcdf dimensions');
        for (let i = 0; i < n; i++) {
            const dname = name();
            const length = int();
            if (length === 0) unlimited = i;
            dims.push({ name: dname, length });
        }
    }
    const globals = attrs();
    tag = int();
    n = int();
    const vars: NcVariable[] = [];
    let recSize = 0;
    if (tag === 11) {
        if (n > 65536) throw new Error('netcdf variables');
        for (let i = 0; i < n; i++) {
            const vname = name();
            const nd = int();
            if (nd < 0 || nd > 1024) throw new Error('netcdf rank');
            const ds: number[] = [];
            for (let k = 0; k < nd; k++) {
                const d = int();
                if (d < 0 || d >= dims.length) throw new Error('netcdf dimension id');
                ds.push(d);
            }
            const vattrs = attrs();
            const type = int();
            const vsize = int() >>> 0;
            need(wide ? 8 : 4);
            const begin = wide ? dv.getUint32(p) * 4294967296 + dv.getUint32(p + 4) : dv.getUint32(p);
            p += wide ? 8 : 4;
            vars.push({ name: vname, dims: ds, type, attrs: vattrs, vsize, begin });
            if (unlimited >= 0 && ds[0] === unlimited) recSize += vsize;
        }
    }
    if (unlimited >= 0 && recSize > 0) {
        let first = Infinity;
        for (const v of vars) if (v.dims[0] === unlimited) first = Math.min(first, v.begin);
        const fit = Math.max(0, Math.floor((bytes.length - first) / recSize));
        records = records > 0 ? Math.min(records, truncated ? fit : records) : fit;
    }
    return { wide, records, dims, unlimited, globals, vars, recSize, bytes, dv, truncated };
}

function readNum(dv: DataView, o: number, type: number): number {
    switch (type) {
        case 1: return dv.getInt8(o);
        case 3: return dv.getInt16(o);
        case 4: return dv.getInt32(o);
        case 5: return dv.getFloat32(o);
        case 6: return dv.getFloat64(o);
        default: return dv.getUint8(o);
    }
}

const dimLength = (nc: Netcdf, d: number) => (d === nc.unlimited ? nc.records : nc.dims[d].length);
const attrNum = (v: NcVariable, key: string): number | null => {
    const a = v.attrs.get(key);
    return Array.isArray(a) && a.length > 0 ? a[0] : null;
};
const attrText = (a: AttrValue | undefined): string => (a === undefined ? '' : typeof a === 'string' ? a : a.map(x => fmtNum(x)).join(', '));

/** The values of the last two dimensions of `v` at the leading `index`, scaled and with missing values as NaN. */
function slice(nc: Netcdf, v: NcVariable, index: number[]): Grid {
    const rank = v.dims.length;
    const height = dimLength(nc, v.dims[rank - 2]);
    const width = dimLength(nc, v.dims[rank - 1]);
    const cells = width * height;
    if (cells > MAX_CELLS) throw new Error('netcdf slice too large');
    const el = TYPE_SIZE[v.type];
    const isRec = nc.unlimited >= 0 && v.dims[0] === nc.unlimited;
    // flat position of the leading index; for a record variable the first index is the record number
    let flat = 0;
    let rec = 0;
    for (let i = 0; i < rank - 2; i++) {
        const idx = Math.min(Math.max(0, index[i] ?? 0), Math.max(0, dimLength(nc, v.dims[i]) - 1));
        if (isRec && i === 0) { rec = idx; continue; }
        flat = flat * dimLength(nc, v.dims[i]) + idx;
    }
    const start = v.begin + (isRec ? rec * nc.recSize : 0) + flat * width * height * el;
    if (start + width * height * el > nc.bytes.length) throw new Error(nc.truncated ? 'beyond the part of the file that was read' : 'netcdf data ends early');
    const scale = attrNum(v, 'scale_factor') ?? 1;
    const offset = attrNum(v, 'add_offset') ?? 0;
    const fill = attrNum(v, '_FillValue') ?? attrNum(v, 'missing_value');
    const out = new Float32Array(width * height);
    for (let i = 0; i < out.length; i++) {
        const raw = readNum(nc.dv, start + i * el, v.type);
        out[i] = (fill !== null && raw === fill) || Number.isNaN(raw) || Math.abs(raw) > 1e30 ? NaN : raw * scale + offset;
    }
    const r = gridRange(out);
    return { width, height, values: out, min: r.min, max: r.max };
}

/** Whether a 1-D coordinate variable of the row dimension runs south to north (so the picture must be flipped). */
function flipRows(nc: Netcdf, v: NcVariable): boolean {
    const rowDim = v.dims[v.dims.length - 2];
    const coord = nc.vars.find(c => c.dims.length === 1 && c.dims[0] === rowDim && /^(lat|latitude|y|south_north|nav_lat)$/i.test(c.name) && (c.type === 5 || c.type === 6));
    if (!coord) return false;
    const n = dimLength(nc, rowDim);
    if (n < 2) return false;
    const at = (i: number) => readNum(nc.dv, coord.begin + i * TYPE_SIZE[coord.type], coord.type);
    return at(n - 1) > at(0);
}

export function readNetcdf(bytes: Uint8Array, truncated: boolean): EarthDoc {
    const nc = parse(bytes, truncated);
    const doc = emptyDoc(nc.wide ? 'NetCDF-3 (64-bit)' : 'NetCDF-3');
    for (const key of ['title', 'institution', 'source', 'history', 'Conventions', 'references', 'comment']) {
        const a = nc.globals.get(key);
        if (a !== undefined) doc.facts.push({ label: key, value: attrText(a).slice(0, 400) });
    }
    doc.facts.push({ label: 'dimensions', value: nc.dims.map(d => `${d.name}=${d.name && nc.dims.indexOf(d) === nc.unlimited ? `${nc.records} (unlimited)` : d.length}`).join(', ') });
    doc.facts.push({ label: 'variables', value: String(nc.vars.length) });
    if (truncated) doc.notes.push('partial');

    const dimsText = (v: NcVariable) => v.dims.map(d => nc.dims[d].name).join(', ');
    const rows = nc.vars.map(v => [
        v.name, TYPE_NAME[v.type] ?? String(v.type), `(${dimsText(v)})`,
        attrText(v.attrs.get('long_name') ?? v.attrs.get('standard_name')), attrText(v.attrs.get('units')),
    ]);
    doc.tables.push({ title: 'variables', headers: ['name', 'type', 'dims', 'longName', 'units'], rows: cut(rows), total: rows.length });
    const attrRows: string[][] = [];
    for (const [k, a] of nc.globals) attrRows.push(['', k, attrText(a).slice(0, 300)]);
    for (const v of nc.vars) for (const [k, a] of v.attrs) attrRows.push([v.name, k, attrText(a).slice(0, 300)]);
    if (attrRows.length) doc.tables.push({ title: 'attributes', headers: ['variable', 'name', 'value'], rows: cut(attrRows), total: attrRows.length });

    for (const v of nc.vars) {
        if (v.dims.length < 2 || v.type === 2) continue;
        const rank = v.dims.length;
        const lead = v.dims.slice(0, rank - 2);
        const flip = flipRows(nc, v);
        const layer: GridLayer = {
            id: v.name,
            label: v.name,
            unit: attrText(v.attrs.get('units')),
            detail: [attrText(v.attrs.get('long_name')), `(${dimsText(v)})`].filter(Boolean).join(' '),
            dimLabels: lead.map(d => nc.dims[d].name),
            dimSizes: lead.map(d => dimLength(nc, d)),
            load: (index) => {
                const g = slice(nc, v, index);
                if (!flip) return g;
                const values = new Float32Array(g.values.length);
                for (let r = 0; r < g.height; r++) values.set(g.values.subarray((g.height - 1 - r) * g.width, (g.height - r) * g.width), r * g.width);
                return { ...g, values };
            },
        };
        doc.layers.push(layer);
    }
    doc.raw = `CDF\\x0${bytes[3]}  records=${nc.records}\n` + doc.facts.map(f => `${f.label}: ${f.value}`).join('\n');
    if (doc.layers.length === 0) doc.notes.push('noGrid');
    return doc;
}

