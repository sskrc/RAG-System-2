/**
 * The classic NetCDF-3 container (`CDF\x01` / `CDF\x02`), read as far as an
 * Amber trajectory needs: dimensions, variables with their offsets, and the
 * numbers of a variable for one record (frame). Big-endian throughout.
 */

export interface NcVar {
    name: string;
    dims: number[];
    type: number;
    /** Bytes per record for a record variable, the whole variable otherwise. */
    size: number;
    begin: number;
}

export interface NcFile {
    dims: { name: string; length: number }[];
    unlimited: number;
    records: number;
    recSize: number;
    vars: Map<string, NcVar>;
    attrs: Map<string, string>;
    dv: DataView;
    bytes: Uint8Array;
}

const TYPE_SIZE = [0, 1, 1, 2, 4, 4, 8];

export const looksLikeNetcdf3 = (head: Uint8Array): boolean => head.length >= 4 && head[0] === 0x43 && head[1] === 0x44 && head[2] === 0x46 && (head[3] === 1 || head[3] === 2);

export function parseNetcdf3(bytes: Uint8Array): NcFile {
    if (!looksLikeNetcdf3(bytes)) throw new Error('netcdf magic');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const wide = bytes[3] === 2;
    let p = 4;
    const int = () => { const v = dv.getInt32(p); p += 4; return v; };
    const str = () => {
        const n = int();
        if (n < 0 || n > 4096) throw new Error('netcdf name');
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[p + i]);
        p += (n + 3) & ~3;
        return s;
    };
    let records = int();
    const dims: { name: string; length: number }[] = [];
    let unlimited = -1;
    let tag = int();
    let n = int();
    if (tag === 10) {
        for (let i = 0; i < n; i++) {
            const name = str();
            const length = int();
            if (length === 0) unlimited = i;
            dims.push({ name, length });
        }
    }
    const attrs = new Map<string, string>();
    const readAttrs = (into: Map<string, string> | null) => {
        const t = int();
        const cnt = int();
        if (t !== 12) return;
        for (let i = 0; i < cnt; i++) {
            const name = str();
            const type = int();
            const len = int();
            const size = len * (TYPE_SIZE[type] ?? 1);
            if (type === 2 && into) {
                let s = '';
                for (let k = 0; k < len; k++) s += String.fromCharCode(bytes[p + k]);
                into.set(name, s.replace(/\0+$/, ''));
            }
            p += (size + 3) & ~3;
        }
    };
    readAttrs(attrs);
    const vars = new Map<string, NcVar>();
    tag = int();
    n = int();
    let recSize = 0;
    if (tag === 11) {
        for (let i = 0; i < n; i++) {
            const name = str();
            const nd = int();
            const ds: number[] = [];
            for (let k = 0; k < nd; k++) ds.push(int());
            readAttrs(null);
            const type = int();
            const size = int() >>> 0;
            const begin = wide ? dv.getUint32(p) * 4294967296 + dv.getUint32(p + 4) : dv.getUint32(p);
            p += wide ? 8 : 4;
            vars.set(name, { name, dims: ds, type, size, begin });
            if (ds[0] === unlimited && unlimited >= 0) recSize += size;
        }
    }
    // A streamed file leaves the record count open; the bytes say how many there are.
    if (unlimited >= 0 && recSize > 0) {
        let first = Infinity;
        for (const v of vars.values()) if (v.dims[0] === unlimited) first = Math.min(first, v.begin);
        const fit = Math.floor((bytes.length - first) / recSize);
        records = records > 0 && records <= fit ? records : fit;
    }
    return { dims, unlimited, records, recSize, vars, attrs, dv, bytes };
}

/** The numbers of `name` in record `rec` (or the whole variable when it has no record dimension). */
export function readNcVar(f: NcFile, name: string, rec: number): Float64Array | null {
    const v = f.vars.get(name);
    if (!v) return null;
    const isRec = f.unlimited >= 0 && v.dims[0] === f.unlimited;
    const at = v.begin + (isRec ? rec * f.recSize : 0);
    const elSize = TYPE_SIZE[v.type] ?? 4;
    let count = 1;
    for (let i = isRec ? 1 : 0; i < v.dims.length; i++) count *= f.dims[v.dims[i]].length;
    if (at + count * elSize > f.bytes.length) return null;
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        const o = at + i * elSize;
        out[i] = v.type === 5 ? f.dv.getFloat32(o) : v.type === 6 ? f.dv.getFloat64(o) : v.type === 4 ? f.dv.getInt32(o) : v.type === 3 ? f.dv.getInt16(o) : f.bytes[o];
    }
    return out;
}
