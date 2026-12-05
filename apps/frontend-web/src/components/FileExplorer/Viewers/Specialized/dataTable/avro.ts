// Apache Avro Object Container File (.avro): the header's JSON schema, then
// blocks of rows in the binary encoding. Codecs: null, deflate (fflate) and
// snappy (snappy.ts). The other codecs (zstandard, bzip2, xz) are reported.

import { inflateSync } from 'fflate';
import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, dateFromMs, decodeText, emptyTable, formatSeconds, viewOf } from './model';
import { snappyDecompress } from './snappy';

type Decoder = (r: AvroReader) => DataCell;

const MAX_DEPTH = 64;

class AvroReader {
    pos = 0;
    readonly view: DataView;
    constructor(readonly buf: Uint8Array) { this.view = viewOf(buf); }
    get remaining() { return this.buf.length - this.pos; }
    byte(): number {
        if (this.pos >= this.buf.length) throw new DataFormatError('truncated');
        return this.buf[this.pos++];
    }
    /** A zigzag varint `long`; a bigint only when it does not fit a safe integer. */
    long(): number | bigint {
        let result = 0;
        let shift = 0;
        let big: bigint | null = null;
        for (;;) {
            const b = this.byte();
            if (big === null && shift < 49) {
                result += (b & 0x7f) * 2 ** shift;
            } else {
                big ??= BigInt(result);
                big |= BigInt(b & 0x7f) << BigInt(shift);
            }
            if ((b & 0x80) === 0) break;
            shift += 7;
            if (shift > 70) throw new DataFormatError('badVarint');
        }
        if (big !== null) {
            const v = (big >> 1n) ^ -(big & 1n);
            return v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v;
        }
        return result % 2 === 0 ? result / 2 : -(result + 1) / 2;
    }
    /** A `long` used as a length or count. */
    count(): number {
        const n = this.long();
        if (typeof n === 'bigint' || n < 0 || n > this.buf.length * 8 + 8) throw new DataFormatError('badLength');
        return n;
    }
    bytes(n: number): Uint8Array {
        if (n < 0 || this.pos + n > this.buf.length) throw new DataFormatError('truncated');
        const out = this.buf.subarray(this.pos, this.pos + n);
        this.pos += n;
        return out;
    }
}

interface Compiled { decode: Decoder; name: string }

interface NamedEntry { name: string; decode?: Decoder; fieldNames?: string[]; fieldTypes?: string[]; decodeRow?: Decoder }

class SchemaCompiler {
    readonly named = new Map<string, NamedEntry>();
    private namespace = '';

    compile(schema: unknown, depth = 0): Compiled {
        if (depth > MAX_DEPTH) throw new DataFormatError('schemaTooDeep');
        if (typeof schema === 'string') return this.primitiveOrRef(schema);
        if (Array.isArray(schema)) {
            const branches = schema.map(s => this.compile(s, depth + 1));
            const decode: Decoder = r => {
                const idx = r.long();
                const branch = typeof idx === 'number' ? branches[idx] : undefined;
                if (!branch) throw new DataFormatError('badUnion');
                return branch.decode(r);
            };
            return { decode, name: `union<${branches.map(b => b.name).join(', ')}>` };
        }
        if (!schema || typeof schema !== 'object') throw new DataFormatError('badSchema');
        const s = schema as Record<string, unknown>;
        const type = s.type;
        const logical = typeof s.logicalType === 'string' ? s.logicalType : '';
        if (typeof type !== 'string') return this.compile(type, depth + 1);
        switch (type) {
            case 'record':
            case 'error': {
                const fullName = this.fullName(s);
                const entry: NamedEntry = { name: String(s.name ?? 'record') };
                this.named.set(fullName, entry);
                this.named.set(entry.name, entry);
                const saved = this.namespace;
                this.namespace = fullName.includes('.') ? fullName.slice(0, fullName.lastIndexOf('.')) : '';
                const fields = (Array.isArray(s.fields) ? s.fields : []).map((f: Record<string, unknown>) => ({
                    name: String(f.name ?? ''), c: this.compile(f.type, depth + 1),
                }));
                this.namespace = saved;
                entry.decodeRow = r => fields.map(f => f.c.decode(r));
                const names = fields.map(f => f.name);
                entry.fieldNames = names;
                entry.fieldTypes = fields.map(f => f.c.name);
                // An object keyed by field name reads better inside a nested value.
                const decodeObject: Decoder = r => {
                    const out: { [k: string]: DataCell } = {};
                    for (let i = 0; i < fields.length; i++) out[names[i]] = fields[i].c.decode(r);
                    return out;
                };
                entry.decode = decodeObject;
                return { decode: decodeObject, name: entry.name };
            }
            case 'enum': {
                const symbols = (Array.isArray(s.symbols) ? s.symbols : []).map(String);
                const entry: NamedEntry = { name: String(s.name ?? 'enum') };
                const decode: Decoder = r => {
                    const i = r.long();
                    return typeof i === 'number' ? (symbols[i] ?? `#${i}`) : null;
                };
                entry.decode = decode;
                this.named.set(this.fullName(s), entry);
                this.named.set(entry.name, entry);
                return { decode, name: `enum ${entry.name}` };
            }
            case 'fixed': {
                const size = Number(s.size);
                if (!Number.isInteger(size) || size < 0) throw new DataFormatError('badSchema');
                const entry: NamedEntry = { name: String(s.name ?? 'fixed') };
                const decode: Decoder = logical === 'decimal'
                    ? r => decimalString(r.bytes(size), Number(s.scale ?? 0))
                    : r => r.bytes(size).slice();
                entry.decode = decode;
                this.named.set(this.fullName(s), entry);
                this.named.set(entry.name, entry);
                return { decode, name: `fixed(${size})` };
            }
            case 'array': {
                const item = this.compile(s.items, depth + 1);
                return {
                    decode: r => {
                        const out: DataCell[] = [];
                        for (;;) {
                            let n = r.long();
                            if (typeof n === 'bigint') throw new DataFormatError('badLength');
                            if (n === 0) break;
                            if (n < 0) { n = -n; r.long(); }
                            if (n > r.remaining) throw new DataFormatError('badLength');
                            for (let i = 0; i < n; i++) out.push(item.decode(r));
                        }
                        return out;
                    },
                    name: `array<${item.name}>`,
                };
            }
            case 'map': {
                const value = this.compile(s.values, depth + 1);
                return {
                    decode: r => {
                        const out: { [k: string]: DataCell } = {};
                        for (;;) {
                            let n = r.long();
                            if (typeof n === 'bigint') throw new DataFormatError('badLength');
                            if (n === 0) break;
                            if (n < 0) { n = -n; r.long(); }
                            if (n > r.remaining) throw new DataFormatError('badLength');
                            for (let i = 0; i < n; i++) {
                                const key = decodeText(r.bytes(r.count()));
                                out[key] = value.decode(r);
                            }
                        }
                        return out;
                    },
                    name: `map<${value.name}>`,
                };
            }
            default: {
                const base = this.primitiveOrRef(type);
                const scale = Number(s.scale ?? 0);
                switch (logical) {
                    case 'decimal':
                        if (type === 'bytes') return { decode: r => decimalString(r.bytes(r.count()), scale), name: `decimal(${s.precision ?? ''},${scale})` };
                        break;
                    case 'date':
                        return { decode: r => { const d = r.long(); return typeof d === 'number' ? dateFromMs(d * 86400000) : null; }, name: 'date' };
                    case 'timestamp-millis':
                    case 'local-timestamp-millis':
                        return { decode: r => { const d = r.long(); return typeof d === 'number' ? dateFromMs(d) : null; }, name: logical };
                    case 'timestamp-micros':
                    case 'local-timestamp-micros':
                        return { decode: r => { const d = r.long(); return typeof d === 'number' ? dateFromMs(Math.floor(d / 1000)) : null; }, name: logical };
                    case 'time-millis':
                        return { decode: r => { const d = r.long(); return typeof d === 'number' ? formatSeconds(d / 1000) : null; }, name: logical };
                    case 'time-micros':
                        return { decode: r => { const d = r.long(); return typeof d === 'number' ? formatSeconds(d / 1e6) : null; }, name: logical };
                    default:
                }
                return base;
            }
        }
    }

    private fullName(s: Record<string, unknown>): string {
        const name = String(s.name ?? '');
        if (name.includes('.')) return name;
        const ns = typeof s.namespace === 'string' ? s.namespace : this.namespace;
        return ns ? `${ns}.${name}` : name;
    }

    private primitiveOrRef(name: string): Compiled {
        switch (name) {
            case 'null': return { decode: () => null, name };
            case 'boolean': return { decode: r => r.byte() !== 0, name };
            case 'int':
            case 'long': return { decode: r => r.long(), name };
            case 'float': return { decode: r => { const v = r.view.getFloat32(r.pos, true); r.bytes(4); return v; }, name };
            case 'double': return { decode: r => { const v = r.view.getFloat64(r.pos, true); r.bytes(8); return v; }, name };
            case 'bytes': return { decode: r => r.bytes(r.count()).slice(), name };
            case 'string': return { decode: r => decodeText(r.bytes(r.count())), name };
            default: {
                const ns = this.namespace ? `${this.namespace}.${name}` : name;
                const entry = this.named.get(name) ?? this.named.get(ns);
                if (!entry) throw new DataFormatError('unknownType', name);
                return { decode: r => (entry.decode ? entry.decode(r) : null), name: entry.name };
            }
        }
    }
}

function decimalString(bytes: Uint8Array, scale: number): string {
    if (bytes.length === 0) return '0';
    let v = 0n;
    for (const b of bytes) v = (v << 8n) | BigInt(b);
    if (bytes[0] & 0x80) v -= 1n << BigInt(8 * bytes.length);
    const neg = v < 0n;
    let digits = (neg ? -v : v).toString();
    if (scale > 0) {
        digits = digits.padStart(scale + 1, '0');
        digits = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
    }
    return neg ? `-${digits}` : digits;
}

const MAGIC = [0x4f, 0x62, 0x6a, 0x01];

export function parseAvro(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (bytes.length < 20 || MAGIC.some((b, i) => bytes[i] !== b)) throw new DataFormatError('notAvro');
    const r = new AvroReader(bytes);
    r.pos = 4;
    const metadata = new Map<string, Uint8Array>();
    for (;;) {
        let n = r.long();
        if (typeof n === 'bigint') throw new DataFormatError('badLength');
        if (n === 0) break;
        if (n < 0) { n = -n; r.long(); }
        for (let i = 0; i < n; i++) {
            const key = decodeText(r.bytes(r.count()));
            metadata.set(key, r.bytes(r.count()));
        }
    }
    const sync = r.bytes(16);
    const schemaText = metadata.get('avro.schema');
    if (!schemaText) throw new DataFormatError('noSchema');
    let schemaJson: unknown;
    try { schemaJson = JSON.parse(decodeText(schemaText)); } catch { throw new DataFormatError('badSchema'); }
    const codec = metadata.has('avro.codec') ? decodeText(metadata.get('avro.codec')!) : 'null';
    if (codec !== 'null' && codec !== 'deflate' && codec !== 'snappy') throw new DataFormatError('codec', codec);

    const compiler = new SchemaCompiler();
    const root = compiler.compile(schemaJson);
    // A record's top-level fields are the columns; anything else is one `value` column.
    const rootSchema = (typeof schemaJson === 'object' && schemaJson && !Array.isArray(schemaJson)) ? schemaJson as Record<string, unknown> : null;
    let columns: DataColumn[];
    let rowDecoder: Decoder;
    if (rootSchema && (rootSchema.type === 'record' || rootSchema.type === 'error') && Array.isArray(rootSchema.fields)) {
        const fields = rootSchema.fields as Record<string, unknown>[];
        if (fields.length > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
        const entry = compiler.named.get(String(rootSchema.name ?? '')) ?? null;
        const names = entry?.fieldNames ?? fields.map(f => String(f.name));
        const types = entry?.fieldTypes ?? fields.map(() => '');
        columns = names.map((name, i) => {
            const type = types[i];
            const kind = /timestamp/.test(type) ? 'datetime' as const : type === 'date' ? 'date' as const : undefined;
            const doc = typeof fields[i]?.doc === 'string' ? fields[i].doc as string : undefined;
            return { name, type, kind, label: doc };
        });
        rowDecoder = entry?.decodeRow ?? root.decode;
    } else {
        columns = [{ name: 'value', type: root.name }];
        const single = root.decode;
        rowDecoder = r2 => [single(r2)];
    }

    const table = emptyTable('avro');
    table.columns = columns;
    let total = 0;
    let damaged = false;
    while (r.remaining > 0) {
        let count: number;
        let size: number;
        try {
            count = r.count();
            size = r.count();
        } catch { damaged = true; break; }
        if (r.remaining < size + 16) { damaged = true; break; }
        const raw = r.bytes(size);
        const marker = r.bytes(16);
        if (marker.some((b, i) => b !== sync[i])) { damaged = true; break; }
        const wanted = Math.min(count, Math.max(0, opts.maxRows - table.rows.length));
        if (wanted > 0 && !damaged) {
            let data: Uint8Array;
            try {
                data = codec === 'null' ? raw
                    : codec === 'deflate' ? inflateSync(raw)
                        : snappyDecompress(raw.subarray(0, Math.max(0, raw.length - 4)));
            } catch { damaged = true; break; }
            const br = new AvroReader(data);
            try {
                for (let i = 0; i < wanted; i++) {
                    const row = rowDecoder(br);
                    table.rows.push(Array.isArray(row) ? row as DataCell[] : [row]);
                }
            } catch { damaged = true; }
        }
        total += count;
        if (damaged) break;
    }
    if (damaged) table.warnings.push('rowsDamaged');
    table.totalRows = damaged ? null : total;
    table.truncated = damaged ? true : total > table.rows.length;
    table.meta.push(['codec', codec]);
    if (rootSchema?.name) table.meta.push(['schema', String(rootSchema.name)]);
    for (const [k, v] of metadata) {
        if (!k.startsWith('avro.')) table.meta.push([k, decodeText(v).slice(0, 200)]);
    }
    return table;
}
