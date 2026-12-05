// WKT text and WKB / EWKB binary (also as a hex string, the way PostGIS prints it).
import { type GeoExtra, emptyExtra, utf8 } from './types';
import { type RawFeat, placeFeatures } from './place';
import { MAX_FEATURES, MAX_ITEMS } from './limits';

type Geom =
    | { t: 'Point'; c: number[] | null }
    | { t: 'LineString'; c: number[][] }
    | { t: 'Polygon'; c: number[][][] }
    | { t: 'Multi'; of: Geom[]; name: string };

// --- WKT -------------------------------------------------------------------

class WktReader {
    private i = 0;
    constructor(private s: string) {}
    done() { this.skip(); return this.i >= this.s.length; }
    private skip() { while (this.i < this.s.length && /[\s;]/.test(this.s[this.i])) this.i += 1; }
    private peek() { this.skip(); return this.s[this.i]; }
    private word(): string {
        this.skip();
        const m = /^[A-Za-z]+/.exec(this.s.slice(this.i, this.i + 40));
        if (!m) throw new Error(`WKT: unexpected "${this.s.slice(this.i, this.i + 12)}"`);
        this.i += m[0].length;
        return m[0].toUpperCase();
    }
    private number(): number {
        this.skip();
        const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.s.slice(this.i, this.i + 40));
        if (!m) throw new Error(`WKT: number expected at ${this.i}`);
        this.i += m[0].length;
        return Number(m[0]);
    }
    private expect(ch: string) {
        if (this.peek() !== ch) throw new Error(`WKT: "${ch}" expected at ${this.i}`);
        this.i += 1;
    }
    private coord(): number[] {
        const c = [this.number(), this.number()];
        while (/[-+.\d]/.test(this.peek() ?? '')) c.push(this.number());
        return c;
    }
    private list<T>(item: () => T): T[] {
        this.expect('(');
        const out: T[] = [];
        for (;;) {
            out.push(item());
            if (this.peek() === ',') { this.i += 1; continue; }
            break;
        }
        this.expect(')');
        return out;
    }
    private empty(): boolean {
        this.skip();
        if (/^EMPTY/i.test(this.s.slice(this.i, this.i + 5))) { this.i += 5; return true; }
        return false;
    }
    /** Reads one geometry; `srid` is set when an EWKT "SRID=n;" prefix came first. */
    geometry(): { g: Geom; srid: number | null } {
        let srid: number | null = null;
        this.skip();
        const m = /^SRID=(\d+);/i.exec(this.s.slice(this.i, this.i + 24));
        if (m) { srid = Number(m[1]); this.i += m[0].length; }
        return { g: this.geom(), srid };
    }
    private geom(): Geom {
        let w = this.word();
        // Z / M / ZM modifiers, possibly glued on (POINTZ).
        if (/^(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)(Z|M|ZM)$/.test(w)) w = w.replace(/(ZM|Z|M)$/, '');
        this.skip();
        if (/^(ZM|Z|M)\b/i.test(this.s.slice(this.i, this.i + 3))) this.word();
        switch (w) {
            case 'POINT': return this.empty() ? { t: 'Point', c: null } : { t: 'Point', c: this.list(() => this.coord())[0] };
            case 'LINESTRING': return this.empty() ? { t: 'LineString', c: [] } : { t: 'LineString', c: this.list(() => this.coord()) };
            case 'LINEARRING': return { t: 'LineString', c: this.list(() => this.coord()) };
            case 'POLYGON': return this.empty() ? { t: 'Polygon', c: [] } : { t: 'Polygon', c: this.list(() => this.list(() => this.coord())) };
            case 'MULTIPOINT': {
                if (this.empty()) return { t: 'Multi', of: [], name: w };
                return { t: 'Multi', name: w, of: this.list(() => {
                    const paren = this.peek() === '(';
                    if (paren) { const c = this.list(() => this.coord())[0]; return { t: 'Point', c } as Geom; }
                    return { t: 'Point', c: this.coord() } as Geom;
                }) };
            }
            case 'MULTILINESTRING':
                return this.empty() ? { t: 'Multi', of: [], name: w } : { t: 'Multi', name: w, of: this.list(() => ({ t: 'LineString', c: this.list(() => this.coord()) }) as Geom) };
            case 'MULTIPOLYGON':
                return this.empty() ? { t: 'Multi', of: [], name: w } : { t: 'Multi', name: w, of: this.list(() => ({ t: 'Polygon', c: this.list(() => this.list(() => this.coord())) }) as Geom) };
            case 'GEOMETRYCOLLECTION':
                return this.empty() ? { t: 'Multi', of: [], name: w } : { t: 'Multi', name: w, of: this.list(() => this.geom()) };
            default: throw new Error(`WKT: unknown type ${w}`);
        }
    }
}

// --- WKB -------------------------------------------------------------------

const readWkb = (dv: DataView, start: number, srid: { v: number | null }): { g: Geom; end: number } => {
    let p = start;
    const le = dv.getUint8(p) === 1;
    p += 1;
    const raw = dv.getUint32(p, le);
    p += 4;
    let type = raw & 0xFFFF;
    let z = (raw & 0x80000000) !== 0;
    let m = (raw & 0x40000000) !== 0;
    if (raw & 0x20000000) { const s = dv.getUint32(p, le); p += 4; if (srid.v == null) srid.v = s; }
    const iso = Math.floor(type / 1000);
    if (iso === 1) z = true; else if (iso === 2) m = true; else if (iso === 3) { z = true; m = true; }
    type %= 1000;
    const dim = 2 + (z ? 1 : 0) + (m ? 1 : 0);
    const coord = (): number[] => {
        const c: number[] = [];
        for (let k = 0; k < dim; k += 1) { c.push(dv.getFloat64(p, le)); p += 8; }
        return z ? c.slice(0, 3) : c.slice(0, 2);
    };
    const count = () => { const n = dv.getUint32(p, le); p += 4; if (n > (dv.byteLength - p) / 8) throw new Error('WKB: count past the end'); return n; };
    const ring = () => { const n = count(); const r: number[][] = []; for (let k = 0; k < n; k += 1) r.push(coord()); return r; };
    switch (type) {
        case 1: { const c = coord(); return { g: { t: 'Point', c: Number.isNaN(c[0]) ? null : c }, end: p }; }
        case 2: return { g: { t: 'LineString', c: ring() }, end: p };
        case 3: { const n = count(); const rings: number[][][] = []; for (let k = 0; k < n; k += 1) rings.push(ring()); return { g: { t: 'Polygon', c: rings }, end: p }; }
        case 4: case 5: case 6: case 7: {
            const n = count();
            const of: Geom[] = [];
            for (let k = 0; k < n; k += 1) { const r = readWkb(dv, p, srid); of.push(r.g); p = r.end; }
            return { g: { t: 'Multi', of, name: ['MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON', 'GEOMETRYCOLLECTION'][type - 4] }, end: p };
        }
        default: throw new Error(`WKB: unsupported geometry type ${raw}`);
    }
};

// --- to features -----------------------------------------------------------

const flatten = (g: Geom, out: RawFeat[], name: string) => {
    if (out.length >= MAX_FEATURES) return;
    const id = `wkt-${out.length}`;
    switch (g.t) {
        case 'Point': if (g.c) out.push({ id, kind: 'point', name, coords: [g.c] }); break;
        case 'LineString': if (g.c.length > 0) out.push({ id, kind: 'line', name, coords: g.c }); break;
        case 'Polygon': g.c.forEach((r, i) => { if (r.length > 0) out.push({ id: `${id}-${i}`, kind: 'polygon', name: i === 0 ? name : `${name} (hole)`, coords: r }); }); break;
        case 'Multi': g.of.forEach(child => flatten(child, out, name)); break;
    }
};

const describe = (g: Geom): string => (g.t === 'Multi' ? g.name : g.t.toUpperCase());

const finish = (label: string, rawText: string, geoms: { g: Geom; srid: number | null }[]): GeoExtra => {
    const out = emptyExtra(label, rawText);
    const raw: RawFeat[] = [];
    geoms.forEach(({ g }, i) => flatten(g, raw, `${describe(g)} ${i + 1}`));
    const srid = geoms.find(x => x.srid != null)?.srid ?? null;
    const placed = placeFeatures(raw, srid);
    out.features = placed.features;
    out.planar = placed.planar;
    if (placed.planar) out.notes.push(placed.unsupportedCrs ? 'unsupportedCrs' : 'planar');
    if (srid != null) out.facts.push({ labelKey: 'srid', value: `EPSG:${srid}` });
    out.facts.push({ labelKey: 'geometries', value: String(geoms.length) });
    const counts = new Map<string, number>();
    geoms.forEach(({ g }) => counts.set(describe(g), (counts.get(describe(g)) ?? 0) + 1));
    out.tables.push({ titleKey: 'geometryTypes', headers: ['type', 'count'], rows: [...counts].map(([k, v]) => [k, String(v)]) });
    return out;
};

export const readWkt = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const reader = new WktReader(text);
    const geoms: { g: Geom; srid: number | null }[] = [];
    while (!reader.done() && geoms.length < MAX_ITEMS) geoms.push(reader.geometry());
    return finish('WKT', text, geoms);
};

const isHexText = (bytes: Uint8Array): boolean => {
    if (bytes.length < 10 || bytes.length > 64 * 1024 * 1024) return false;
    const n = Math.min(bytes.length, 200);
    for (let i = 0; i < n; i += 1) {
        const c = bytes[i];
        const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102) || c === 10 || c === 13 || c === 32;
        if (!ok) return false;
    }
    return true;
};

export const readWkbFile = (input: Uint8Array, label: 'WKB' | 'EWKB'): GeoExtra => {
    let bytes = input;
    if (isHexText(input)) {
        const hex = utf8(input).replace(/\s+/g, '');
        bytes = new Uint8Array(Math.floor(hex.length / 2));
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const geoms: { g: Geom; srid: number | null }[] = [];
    const srid = { v: null as number | null };
    let p = 0;
    // A file of several geometries one after another; a stray tail ends the loop.
    while (p + 5 <= bytes.length && geoms.length < MAX_ITEMS) {
        if (bytes[p] !== 0 && bytes[p] !== 1) break;
        try {
            const r = readWkb(dv, p, srid);
            geoms.push({ g: r.g, srid: srid.v });
            p = r.end;
        } catch (e) {
            if (geoms.length === 0) throw e;
            break;
        }
    }
    if (geoms.length === 0) throw new Error('WKB: no geometry');
    const out = finish(label, '', geoms);
    out.rawText = geoms.map(({ g }) => JSON.stringify(g)).slice(0, 200).join('\n');
    return out;
};
