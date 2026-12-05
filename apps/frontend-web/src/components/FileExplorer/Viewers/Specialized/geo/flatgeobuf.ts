// FlatGeobuf (.fgb): a FlatBuffers header, an optional packed R-tree, then the
// features. Read with a few lines of FlatBuffers access, no library.
import { type GeoExtra, emptyExtra } from './types';
import { type RawFeat, placeFeatures } from './place';
import { MAX_FEATURES } from './limits';

const MAGIC = [0x66, 0x67, 0x62, 0x03, 0x66, 0x67, 0x62];

export const looksLikeFgb = (head: Uint8Array): boolean => MAGIC.every((b, i) => head[i] === b);

class Fb {
    constructor(readonly dv: DataView) {}
    /** Absolute position of the root table of the buffer that starts at `start`. */
    root(start: number): number { return start + this.dv.getUint32(start, true); }
    /** Absolute position of field `i` of the table at `t`, or 0 when absent. */
    field(t: number, i: number): number {
        const vt = t - this.dv.getInt32(t, true);
        const size = this.dv.getUint16(vt, true);
        const at = 4 + i * 2;
        if (at >= size) return 0;
        const off = this.dv.getUint16(vt + at, true);
        return off === 0 ? 0 : t + off;
    }
    u8(t: number, i: number, d = 0) { const p = this.field(t, i); return p ? this.dv.getUint8(p) : d; }
    i32(t: number, i: number, d = 0) { const p = this.field(t, i); return p ? this.dv.getInt32(p, true) : d; }
    u64(t: number, i: number, d = 0) { const p = this.field(t, i); return p ? Number(this.dv.getBigUint64(p, true)) : d; }
    u16(t: number, i: number, d = 0) { const p = this.field(t, i); return p ? this.dv.getUint16(p, true) : d; }
    table(t: number, i: number): number { const p = this.field(t, i); return p ? p + this.dv.getUint32(p, true) : 0; }
    /** [first element position, length] of a vector field. */
    vec(t: number, i: number): [number, number] {
        const p = this.field(t, i);
        if (!p) return [0, 0];
        const v = p + this.dv.getUint32(p, true);
        const len = this.dv.getUint32(v, true);
        if (v + 4 + len > this.dv.byteLength) return [0, 0];
        return [v + 4, len];
    }
    str(t: number, i: number): string {
        const [p, n] = this.vec(t, i);
        return p ? new TextDecoder().decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + p, n)) : '';
    }
}

const TYPE_NAMES = ['Unknown', 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection', 'CircularString', 'CompoundCurve', 'CurvePolygon', 'MultiCurve', 'MultiSurface', 'Curve', 'Surface', 'PolyhedralSurface', 'TIN', 'Triangle'];

export const readFgb = (bytes: Uint8Array): GeoExtra => {
    if (!looksLikeFgb(bytes) || bytes.length < 12) throw new Error('not FlatGeobuf');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const fb = new Fb(dv);
    const headerLen = dv.getUint32(8, true);
    const hdrStart = 12;
    if (hdrStart + headerLen > bytes.length) throw new Error('FlatGeobuf: header past the end');
    const h = fb.root(hdrStart);
    const name = fb.str(h, 0);
    const geomType = fb.u8(h, 2);
    const hasZ = fb.u8(h, 3) !== 0;
    const count = fb.u64(h, 8);
    const nodeSize = fb.u16(h, 9, 16);
    const crs = fb.table(h, 10);
    const epsg = crs ? fb.i32(crs, 1) || null : null;
    // Columns: name and type, in the order the feature's properties index them.
    const cols: { name: string; type: number }[] = [];
    const [cp, cn] = fb.vec(h, 7);
    for (let i = 0; i < Math.min(cn, 256); i += 1) {
        const ct = cp + i * 4 + dv.getUint32(cp + i * 4, true);
        cols.push({ name: fb.str(ct, 0), type: fb.u8(ct, 1) });
    }
    let pos = hdrStart + headerLen;
    if (nodeSize > 0 && count > 0) {
        let n = count;
        let nodes = n;
        do { n = Math.ceil(n / nodeSize); nodes += n; } while (n !== 1);
        pos += nodes * 40;
    }

    const readXY = (g: number): number[][] => {
        const [p, n] = fb.vec(g, 1);
        const [zp, zn] = hasZ ? fb.vec(g, 2) : [0, 0];
        const pts: number[][] = [];
        for (let i = 0; i + 1 < n; i += 2) {
            const c = [dv.getFloat64(p + i * 8, true), dv.getFloat64(p + (i + 1) * 8, true)];
            if (zp && i / 2 < zn) c.push(dv.getFloat64(zp + (i / 2) * 8, true));
            pts.push(c);
        }
        return pts;
    };
    const readEnds = (g: number): number[] => {
        const [p, n] = fb.vec(g, 0);
        const ends: number[] = [];
        for (let i = 0; i < n; i += 1) ends.push(dv.getUint32(p + i * 4, true));
        return ends;
    };
    const split = (pts: number[][], ends: number[]): number[][][] => {
        if (ends.length === 0) return [pts];
        const out: number[][][] = [];
        let s = 0;
        for (const e of ends) { out.push(pts.slice(s, e)); s = e; }
        return out;
    };
    const geometry = (g: number, type: number, push: (kind: RawFeat['kind'], coords: number[][]) => void) => {
        const own = fb.u8(g, 6);
        const t = own || type;
        switch (t) {
            case 1: push('point', readXY(g).slice(0, 1)); break;
            case 2: push('line', readXY(g)); break;
            case 4: readXY(g).forEach(p => push('point', [p])); break;
            case 3: split(readXY(g), readEnds(g)).forEach(r => push('polygon', r)); break;
            case 5: split(readXY(g), readEnds(g)).forEach(r => push('line', r)); break;
            case 6: case 7: {
                const [pp, pn] = fb.vec(g, 7);
                for (let i = 0; i < Math.min(pn, 10_000); i += 1) {
                    const part = pp + i * 4 + dv.getUint32(pp + i * 4, true);
                    geometry(part, t === 6 ? 3 : 0, push);
                }
                break;
            }
            default: break;
        }
    };

    const raw: RawFeat[] = [];
    const rows: string[][] = [];
    let seen = 0;
    while (pos + 4 <= bytes.length) {
        const size = dv.getUint32(pos, true);
        const start = pos + 4;
        if (size < 8 || start + size > bytes.length) break;
        seen += 1;
        if (raw.length < MAX_FEATURES) {
            const f = fb.root(start);
            const g = fb.table(f, 0);
            let label: string | null = null;
            const props = readProps(fb, f, cols);
            if (rows.length < 200 && cols.length > 0) rows.push(cols.slice(0, 6).map(c => props.get(c.name) ?? ''));
            label = props.get('name') ?? props.get('Name') ?? props.get('NAME') ?? null;
            if (g) {
                geometry(g, geomType, (kind, coords) => {
                    if (coords.length > 0 && raw.length < MAX_FEATURES) raw.push({ id: `fgb-${seen}-${raw.length}`, kind, name: label, coords });
                });
            }
        }
        pos = start + size;
        if (count > 0 && seen >= count) break;
    }
    const out = emptyExtra('FlatGeobuf');
    const placed = placeFeatures(raw, epsg);
    out.features = placed.features;
    out.planar = placed.planar;
    if (placed.planar) out.notes.push(placed.unsupportedCrs ? 'unsupportedCrs' : 'planar');
    if (name) out.facts.push({ labelKey: 'title', value: name });
    out.facts.push({ labelKey: 'geometryType', value: TYPE_NAMES[geomType] ?? String(geomType) });
    out.facts.push({ labelKey: 'featureCount', value: String(count || seen) });
    if (epsg) out.facts.push({ labelKey: 'srid', value: `EPSG:${epsg}` });
    if (cols.length > 0) {
        out.tables.push({ titleKey: 'attributes', headers: cols.slice(0, 6).map(c => c.name), rows, totalRows: count || seen });
    }
    out.rawText = JSON.stringify({ name, geometryType: TYPE_NAMES[geomType], features: count || seen, epsg, hasZ, columns: cols.map(c => c.name) }, null, 2);
    return out;
};

const readProps = (fb: Fb, f: number, cols: { name: string; type: number }[]): Map<string, string> => {
    const out = new Map<string, string>();
    const [p, n] = fb.vec(f, 1);
    if (!p) return out;
    const dv = fb.dv;
    let o = 0;
    try {
        while (o + 2 <= n) {
            const ci = dv.getUint16(p + o, true);
            o += 2;
            const col = cols[ci];
            if (!col) break;
            let v = '';
            switch (col.type) {
                case 0: v = String(dv.getInt8(p + o)); o += 1; break;
                case 1: case 2: v = String(dv.getUint8(p + o)); o += 1; break;
                case 3: v = String(dv.getInt16(p + o, true)); o += 2; break;
                case 4: v = String(dv.getUint16(p + o, true)); o += 2; break;
                case 5: v = String(dv.getInt32(p + o, true)); o += 4; break;
                case 6: v = String(dv.getUint32(p + o, true)); o += 4; break;
                case 7: v = String(dv.getBigInt64(p + o, true)); o += 8; break;
                case 8: v = String(dv.getBigUint64(p + o, true)); o += 8; break;
                case 9: v = String(Math.round(dv.getFloat32(p + o, true) * 1e4) / 1e4); o += 4; break;
                case 10: v = String(Math.round(dv.getFloat64(p + o, true) * 1e6) / 1e6); o += 8; break;
                case 11: case 12: case 13: case 14: {
                    const len = dv.getUint32(p + o, true);
                    o += 4;
                    if (o + len > n) return out;
                    v = col.type === 14 ? `(${len} bytes)` : new TextDecoder().decode(new Uint8Array(dv.buffer, dv.byteOffset + p + o, len));
                    o += len;
                    break;
                }
                default: return out;
            }
            out.set(col.name, v);
        }
    } catch {
        // a property block that runs short: keep what was read
    }
    return out;
};
