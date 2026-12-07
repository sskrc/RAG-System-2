import type { FolderReader } from '../../Common/useFolderReader';

// An Esri File Geodatabase (`x.gdb`, a folder): one `a<hex id>.gdbtable` +
// `.gdbtablx` pair per table. The layout is the one GDAL's OpenFileGDB driver
// documents from the outside. Table 1 (`a00000001`) is the catalogue: its row
// n names the table in `a<n>.gdbtable`. The tablx holds the byte offset of each
// row in the gdbtable; a row is a null bitmap and then each field's value,
// strings and blobs prefixed by a variable-length count. Geometries are
// delta-coded varints against the field's origin and scale. Curved segments
// (arcs, Beziers) keep only their end points here, so a curve is drawn as a
// chord; Z and M values are skipped.

export class GdbError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = 'GdbError';
    }
}

export type GdbValue = string | number | null;

export interface GdbField {
    name: string;
    alias: string;
    /** Esri field type: 0 int16, 1 int32, 2 float32, 3 float64, 4 string, 5 date, 6 object id, 7 geometry, 8 binary, 10/11 uuid, 12 xml, 13 int64 ... */
    type: number;
    nullable: boolean;
    geometry?: { wkt: string; xOrigin: number; yOrigin: number; xyScale: number };
}

export interface GdbTableInfo {
    /** The catalogue's object id: the file is `a<id as 8 hex digits>.gdbtable`. */
    id: number;
    name: string;
    file: string;
    /** 0 none, 1 point, 2 multipoint, 3 polyline, 4 polygon, 9 multipatch. */
    geometryType: number;
    fields: GdbField[];
    validRows: number;
    /** Set when the table's rows cannot be read (a raster field, a sparse index). */
    unreadable?: string;
}

export interface GdbLonLat { x: number; y: number }
/** A geometry as parts of points: a point or multipoint has one point per part; lines and polygons one part per path or ring. */
export interface GdbGeometry { type: number; parts: GdbLonLat[][] }

export interface GdbRow {
    objectId: number;
    values: GdbValue[];
    geometry: GdbGeometry | null;
}

const FIELD_NAMES: Record<number, string> = {
    0: 'int16', 1: 'int32', 2: 'float32', 3: 'float64', 4: 'string', 5: 'date', 6: 'objectid', 7: 'geometry',
    8: 'binary', 9: 'raster', 10: 'uuid', 11: 'globalid', 12: 'xml', 13: 'int64', 14: 'date', 15: 'time', 16: 'datetimeoffset',
};
export const gdbFieldTypeName = (type: number): string => FIELD_NAMES[type] ?? `type${type}`;

export const GDB_GEOMETRY_NAMES: Record<number, string> = { 0: 'none', 1: 'point', 2: 'multipoint', 3: 'polyline', 4: 'polygon', 9: 'multipatch' };

const HEADER_BYTES = 40;
const TABLE_BYTES_MAX = 48 * 1024 * 1024;

class Cursor {
    pos = 0;
    constructor(readonly b: Uint8Array, readonly view: DataView) {}
    static of(b: Uint8Array): Cursor { return new Cursor(b, new DataView(b.buffer, b.byteOffset, b.byteLength)); }
    u8(): number { return this.b[this.pos++]; }
    u16(): number { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
    u32(): number { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
    f64(): number { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
    skip(n: number) { this.pos += n; }
    bytes(n: number): Uint8Array { const out = this.b.subarray(this.pos, this.pos + n); this.pos += n; return out; }
    utf16(chars: number): string { return new TextDecoder('utf-16le').decode(this.bytes(chars * 2)); }
    /** Unsigned varint: 7 bits a byte, low first. */
    varUint(): number {
        let v = 0; let mul = 1;
        for (;;) {
            if (this.pos >= this.b.length) throw new GdbError('truncated');
            const c = this.b[this.pos++];
            v += (c & 0x7f) * mul;
            if (!(c & 0x80)) return v;
            mul *= 128;
        }
    }
    /** Signed varint: bit 6 of the first byte is the sign, the rest is magnitude. */
    varInt(): number {
        if (this.pos >= this.b.length) throw new GdbError('truncated');
        const first = this.b[this.pos++];
        let v = first & 0x3f;
        let mul = 64;
        let c = first;
        while (c & 0x80) {
            if (this.pos >= this.b.length) throw new GdbError('truncated');
            c = this.b[this.pos++];
            v += (c & 0x7f) * mul;
            mul *= 128;
        }
        return first & 0x40 ? -v : v;
    }
}

const u32At = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const tableFile = (id: number) => `a${id.toString(16).padStart(8, '0')}`;

/** The header of one gdbtable (its first bytes and the field section), or null when the file is not one. */
function parseFields(head: Uint8Array): { fields: GdbField[]; geometryType: number; validRows: number } {
    if (head.length < HEADER_BYTES + 12 || u32At(head, 0) !== 3) throw new GdbError('notTable');
    const validRows = u32At(head, 4);
    const fieldsAt = u32At(head, 32);
    if (fieldsAt < HEADER_BYTES || fieldsAt + 14 > head.length) throw new GdbError('notTable');
    const c = Cursor.of(head);
    c.pos = fieldsAt;
    const sectionSize = c.u32();
    const end = fieldsAt + 4 + sectionSize;
    c.skip(4); // version: 3 (10.x) or 4 (64-bit object ids)
    const geometryType = c.u8();
    c.skip(2);
    // The last flag byte says which extra ranges the geometry field's extent carries: 0x40 M, 0x80 Z.
    const layerFlags = c.u8();
    const count = c.u16();
    const fields: GdbField[] = [];
    for (let i = 0; i < count; i += 1) {
        const name = c.utf16(c.u8());
        const alias = c.utf16(c.u8());
        const type = c.u8();
        const field: GdbField = { name, alias, type, nullable: false };
        switch (type) {
            case 4: { // string: max length, flags, optional default
                c.skip(4);
                const flags = c.u8();
                field.nullable = (flags & 1) !== 0;
                c.skip(c.varUint()); // the default value, its length first (0 when none)
                break;
            }
            case 6: // object id
                c.skip(2);
                break;
            case 7: { // geometry: spatial reference text and the domain of the coordinates
                c.skip(1);
                const flags = c.u8();
                field.nullable = (flags & 1) !== 0;
                const wkt = c.utf16(c.u16() / 2);
                const g = c.u8();
                const xOrigin = c.f64(); const yOrigin = c.f64(); const xyScale = c.f64();
                if (g & 2) c.skip(16);
                if (g & 4) c.skip(16);
                c.skip(8); // xy tolerance
                if (g & 2) c.skip(8);
                if (g & 4) c.skip(8);
                c.skip(32); // extent
                if (layerFlags & 0x80) c.skip(16);
                if (layerFlags & 0x40) c.skip(16);
                c.skip(1);
                c.skip(c.u32() * 8);
                field.geometry = { wkt, xOrigin, yOrigin, xyScale };
                break;
            }
            case 9: // raster: not read
                throw new GdbError('raster');
            case 8: case 10: case 11: case 12: { // blob, uuid, xml: a width and flags only
                c.skip(1);
                field.nullable = (c.u8() & 1) !== 0;
                break;
            }
            default: { // numbers and dates: width, flags, the default value (length first, 0 when none)
                c.skip(1);
                field.nullable = (c.u8() & 1) !== 0;
                c.skip(c.u8());
            }
        }
        fields.push(field);
    }
    // The field section ends where the fields do, or 4 bytes later when the writer left the marker 0xDEADBEEF.
    if (c.pos !== end && !(c.pos === end - 4 && u32At(head, c.pos) === 0xefbeadde)) throw new GdbError('fieldSection');
    return { fields, geometryType, validRows };
}

const decodeText = (b: Uint8Array) => new TextDecoder('utf-8').decode(b);

/** Days since 1899-12-30, the way the geodatabase stores a date, as an ISO text. */
const dateText = (days: number): string => {
    if (!Number.isFinite(days)) return '';
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86400000));
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace('.000Z', 'Z').replace('T00:00:00Z', '');
};

const hexUuid = (b: Uint8Array): string => {
    const h = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
    return `{${h.slice(6, 8)}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}-${h.slice(10, 12)}${h.slice(8, 10)}-${h.slice(14, 16)}${h.slice(12, 14)}-${h.slice(16, 20)}-${h.slice(20)}}`.toUpperCase();
};

function readGeometry(blob: Uint8Array, tableType: number, geo: NonNullable<GdbField['geometry']>): GdbGeometry | null {
    const c = Cursor.of(blob);
    const type = c.varUint();
    // The scale is a power of ten in practice; rounding drops the float noise it leaves (1.0000000000000568).
    const round = (v: number) => Math.round(v * 1e9) / 1e9;
    const x = (n: number) => round(n / geo.xyScale + geo.xOrigin);
    const y = (n: number) => round(n / geo.xyScale + geo.yOrigin);
    if (tableType === 1) {
        const px = c.varUint(); const py = c.varUint();
        if (px === 0 || py === 0) return null;
        return { type, parts: [[{ x: x(px - 1), y: y(py - 1) }]] };
    }
    if (tableType !== 2 && tableType !== 3 && tableType !== 4) return null;
    const total = c.varUint();
    if (total === 0) return null;
    if (total > 4_000_000) throw new GdbError('tooManyPoints');
    let partCount = 1;
    if (tableType !== 2) {
        partCount = c.varUint();
        if (type & 0x20000000) c.varUint(); // number of curves
    }
    for (let i = 0; i < 4; i += 1) c.varUint(); // bounding box
    const sizes: number[] = [];
    let rest = total;
    for (let i = 0; i < partCount - 1; i += 1) {
        const n = c.varUint();
        sizes.push(n);
        rest -= n;
    }
    sizes.push(rest);
    const parts: GdbLonLat[][] = [];
    let px = 0; let py = 0;
    for (const n of sizes) {
        const pts: GdbLonLat[] = [];
        for (let i = 0; i < n; i += 1) {
            px += c.varInt(); py += c.varInt();
            pts.push({ x: x(px), y: y(py) });
        }
        parts.push(pts);
    }
    if (tableType === 2) return { type, parts: parts[0].map((p) => [p]) };
    return { type, parts };
}

function readRow(c: Cursor, fields: GdbField[], tableType: number): GdbRow['values'] & { geometry?: GdbGeometry | null } {
    const nullable = fields.filter((f) => f.nullable).length;
    const bitmap = c.bytes(Math.ceil(nullable / 8));
    let bit = 0;
    const values: GdbValue[] = [];
    let geometry: GdbGeometry | null = null;
    for (const f of fields) {
        if (f.type === 6) { values.push(null); continue; }
        if (f.nullable) {
            const isNull = (bitmap[bit >> 3] >> (bit & 7)) & 1;
            bit += 1;
            if (isNull) { values.push(null); continue; }
        }
        switch (f.type) {
            case 0: values.push(c.view.getInt16(c.pos, true)); c.skip(2); break;
            case 1: values.push(c.view.getInt32(c.pos, true)); c.skip(4); break;
            case 2: values.push(c.view.getFloat32(c.pos, true)); c.skip(4); break;
            case 3: values.push(c.f64()); break;
            case 4: case 12: values.push(decodeText(c.bytes(c.varUint()))); break;
            case 5: case 14: values.push(dateText(c.f64())); break;
            case 15: values.push(c.f64()); break;
            case 13: values.push(Number(c.view.getBigInt64(c.pos, true))); c.skip(8); break;
            case 16: c.skip(10); values.push(null); break;
            case 10: case 11: values.push(hexUuid(c.bytes(16))); break;
            case 7: {
                const blob = c.bytes(c.varUint());
                try { geometry = f.geometry ? readGeometry(blob, tableType, f.geometry) : null; } catch { geometry = null; }
                values.push(geometry ? `${GDB_GEOMETRY_NAMES[tableType] ?? ''} (${geometry.parts.reduce((n, p) => n + p.length, 0)})` : null);
                break;
            }
            default: { const blob = c.bytes(c.varUint()); values.push(`<${blob.length} bytes>`); }
        }
    }
    return Object.assign(values, { geometry });
}

/** `signal` aborts a pending read; every read is a range or a small file of the folder. */
export interface GdbCatalog {
    tables: GdbTableInfo[];
    /** The system tables (`GDB_*`), listed apart from the user's. */
    system: GdbTableInfo[];
}

async function openTable(reader: FolderReader, id: number, name: string, signal: AbortSignal): Promise<GdbTableInfo> {
    const file = tableFile(id);
    const head = await reader.readBytes(`${file}.gdbtable`, { signal, range: { start: 0, end: 65535 } });
    if (!head) throw new GdbError('missingTable');
    const info: GdbTableInfo = { id, name, file, geometryType: 0, fields: [], validRows: 0 };
    try {
        const parsed = parseFields(head);
        info.fields = parsed.fields;
        info.geometryType = parsed.geometryType;
        info.validRows = parsed.validRows;
    } catch (e) {
        if (e instanceof GdbError) info.unreadable = e.code; else throw e;
    }
    return info;
}

export async function openGdb(reader: FolderReader, signal: AbortSignal): Promise<GdbCatalog> {
    const catalogTable = await openTable(reader, 1, 'GDB_SystemCatalog', signal);
    if (catalogTable.unreadable) throw new GdbError('notGdb');
    const rows = await readGdbRows(reader, catalogTable, 4096, signal);
    const nameIndex = catalogTable.fields.findIndex((f) => f.name.toLowerCase() === 'name');
    if (nameIndex < 0) throw new GdbError('notGdb');
    const tables: GdbTableInfo[] = [];
    const system: GdbTableInfo[] = [];
    for (const row of rows) {
        const name = String(row.values[nameIndex] ?? '');
        if (!name || row.objectId === 1) continue;
        const info = await openTable(reader, row.objectId, name, signal).catch((e) => {
            if (signal.aborted) throw e;
            return { id: row.objectId, name, file: tableFile(row.objectId), geometryType: 0, fields: [], validRows: 0, unreadable: 'missingTable' } as GdbTableInfo;
        });
        (name.startsWith('GDB_') ? system : tables).push(info);
    }
    system.unshift(catalogTable);
    return { tables, system };
}

/** The first `limit` rows of a table by object id (rows in the file's order, deleted ones skipped). */
export async function readGdbRows(reader: FolderReader, table: GdbTableInfo, limit: number, signal: AbortSignal): Promise<GdbRow[]> {
    if (table.unreadable) throw new GdbError(table.unreadable);
    const tablx = await reader.readBytes(`${table.file}.gdbtablx`, { signal, maxBytes: TABLE_BYTES_MAX });
    if (!tablx || tablx.length < 16 || u32At(tablx, 0) !== 3) throw new GdbError('notTable');
    const blocks = u32At(tablx, 4);
    const offsetSize = u32At(tablx, 12);
    if (offsetSize < 4 || offsetSize > 6) throw new GdbError('notTable');
    const entries = blocks * 1024;
    // A short file is a sparse table, which keeps a bitmap of the blocks it has: not read. A 16-byte tail after the offsets is ordinary.
    if (tablx.length < 16 + entries * offsetSize) throw new GdbError('sparse');
    const picked: { id: number; offset: number }[] = [];
    for (let i = 0; i < entries && picked.length < limit; i += 1) {
        let offset = 0;
        for (let k = offsetSize - 1; k >= 0; k -= 1) offset = offset * 256 + tablx[16 + i * offsetSize + k];
        if (offset > 0) picked.push({ id: i + 1, offset });
    }
    if (picked.length === 0) return [];
    const first = picked[0].offset;
    const lastOffset = picked.reduce((m, p) => Math.max(m, p.offset), 0);
    const tail = await reader.readBytes(`${table.file}.gdbtable`, { signal, range: { start: lastOffset, end: lastOffset + 3 } });
    if (!tail || tail.length < 4) throw new GdbError('truncated');
    let span = lastOffset + 4 + u32At(tail, 0) - first;
    let use = picked;
    if (span > TABLE_BYTES_MAX) {
        use = picked.filter((p) => p.offset - first < TABLE_BYTES_MAX / 2);
        span = TABLE_BYTES_MAX / 2 + 65536;
    }
    const data = await reader.readBytes(`${table.file}.gdbtable`, { signal, range: { start: first, end: first + span - 1 } });
    if (!data) throw new GdbError('truncated');
    const rows: GdbRow[] = [];
    for (const p of use) {
        const at = p.offset - first;
        if (at + 4 > data.length) break;
        const size = u32At(data, at);
        if (at + 4 + size > data.length) break;
        try {
            const c = Cursor.of(data.subarray(at + 4, at + 4 + size));
            const values = readRow(c, table.fields, table.geometryType);
            const cells = Array.from(values);
            table.fields.forEach((f, i) => { if (f.type === 6) cells[i] = p.id; });
            rows.push({ objectId: p.id, values: cells, geometry: values.geometry ?? null });
        } catch (e) {
            if (!(e instanceof GdbError) && !(e instanceof RangeError)) throw e;
        }
    }
    return rows;
}

/** The EPSG code the spatial reference text names (the last one, the outermost), or null. */
export function gdbEpsg(wkt: string): number | null {
    const all = [...wkt.matchAll(/(?:AUTHORITY\["EPSG",|WKID\[)"?(\d+)/g)];
    return all.length ? Number(all[all.length - 1][1]) : null;
}

/** The spatial reference's name (`GCS_WGS_1984`, `WGS_1984_UTM_Zone_33N`). */
export const gdbCrsName = (wkt: string): string => /^(?:GEOGCS|PROJCS)\["([^"]+)"/.exec(wkt)?.[1] ?? '';
export const gdbIsProjected = (wkt: string): boolean => wkt.startsWith('PROJCS');
