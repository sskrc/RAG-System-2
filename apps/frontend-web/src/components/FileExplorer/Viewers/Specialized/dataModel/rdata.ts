/**
 * R's serialization format (`saveRDS`, `save`; `.rds` / `.rdata` / `.rda`).
 *
 * The container is gzip, bzip2, xz, or nothing; an RData
 * file adds the "RDX2\n" / "RDX3\n" word; the stream itself starts "X\n" for
 * XDR (big endian), "B\n" for the native little-endian binary form, or "A\n"
 * for the text form (one token per line, strings with C escapes). Objects come out as plain values: vectors
 * with their attributes, lists, pairlists, environments (with their
 * variables), and stubs for functions and other things that hold no data.
 */

import { Gunzip } from 'fflate';
import { bunzip2 } from './bzip2';
import { isXz, unxz } from './xz';

export type RAttrs = Map<string, RValue>;

export interface RVector {
    t: 'lgl' | 'int' | 'dbl' | 'cplx' | 'str' | 'raw';
    len: number;
    /** Logical and integer NA are null, a missing string is null; a double NA is NaN. Complex: re, im interleaved. */
    v: ArrayLike<number | string | null>;
    attrs?: RAttrs;
}
export interface RList { t: 'list' | 'expr'; items: RValue[]; attrs?: RAttrs }
export interface RPairs { t: 'pairlist' | 'lang'; items: { tag: string; value: RValue }[]; attrs?: RAttrs }
export interface RSymbol { t: 'sym'; name: string }
export interface REnv { t: 'env'; name: string; vars: { tag: string; value: RValue }[]; attrs?: RAttrs }
export interface ROther { t: 'null' | 'missing' | 'closure' | 'builtin' | 'promise' | 'bytecode' | 'extptr' | 'weakref' | 's4'; name?: string; attrs?: RAttrs }
export type RValue = RVector | RList | RPairs | RSymbol | REnv | ROther;

export interface RFile {
    /** `rdata` for a `save()` file (named objects), `rds` for one object. */
    kind: 'rdata' | 'rds';
    compression: 'gzip' | 'bzip2' | 'xz' | 'none';
    version: number;
    writer: string;
    encoding: string;
    /** One entry per saved object (RData), or a single unnamed one (RDS). */
    objects: { name: string; value: RValue }[];
}

const MAX_OUT = 512 * 1024 * 1024;
const MAX_ELEMENTS = 40_000_000;
const MAX_DEPTH = 400;

const NIL: ROther = { t: 'null' };

function gunzipCapped(data: Uint8Array): Uint8Array {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const z = new Gunzip((chunk) => {
        total += chunk.length;
        if (total > MAX_OUT) throw new Error('large');
        chunks.push(chunk);
    });
    z.push(data, true);
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

class Stream {
    private p = 0;
    private readonly view: DataView;
    private readonly refs: RValue[] = [];
    private budget = MAX_ELEMENTS;
    constructor(private readonly buf: Uint8Array, private readonly le: boolean, private readonly text = false) {
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    private need(n: number): void {
        if (this.p + n > this.buf.length) throw new Error('format');
    }

    /** The next whitespace-delimited token of the text form. */
    private word(): string {
        const b = this.buf;
        while (this.p < b.length && b[this.p] <= 32) this.p++;
        const start = this.p;
        while (this.p < b.length && b[this.p] > 32) this.p++;
        if (start === this.p) throw new Error('format');
        return latin1.decode(b.subarray(start, this.p));
    }

    private dbl(): number {
        if (!this.text) {
            this.need(8);
            const v = this.view.getFloat64(this.p, this.le);
            this.p += 8;
            return v;
        }
        const w = this.word();
        if (w === 'NA') return NaN;
        if (w === 'Inf') return Infinity;
        if (w === '-Inf') return -Infinity;
        const x = Number(w);
        if (Number.isNaN(x) && w !== 'NaN') throw new Error('format');
        return x;
    }

    int(): number {
        if (this.text) {
            const w = this.word();
            if (w === 'NA') return -2147483648;
            const x = Number(w);
            if (!Number.isInteger(x)) throw new Error('format');
            return x;
        }
        this.need(4);
        const v = this.view.getInt32(this.p, this.le);
        this.p += 4;
        return v;
    }

    private length(): number {
        let n = this.int();
        if (n === -1) {
            const hi = this.int();
            const lo = this.int() >>> 0;
            n = hi * 4294967296 + lo;
        }
        if (n < 0) throw new Error('format');
        this.budget -= n;
        if (this.budget < 0) throw new Error('large');
        return n;
    }

    private bytes(n: number): Uint8Array {
        if (this.text) return this.escaped(n);
        this.need(n);
        const b = this.buf.subarray(this.p, this.p + n);
        this.p += n;
        return b;
    }

    /** `n` bytes of a string in the text form: C escapes, after leading whitespace. */
    private escaped(n: number): Uint8Array {
        const b = this.buf;
        while (this.p < b.length && b[this.p] <= 32) this.p++;
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            if (this.p >= b.length) throw new Error('format');
            let c = b[this.p++];
            if (c === 0x5c) {
                c = b[this.p++];
                switch (c) {
                    case 0x6e: c = 10; break;
                    case 0x74: c = 9; break;
                    case 0x76: c = 11; break;
                    case 0x62: c = 8; break;
                    case 0x72: c = 13; break;
                    case 0x66: c = 12; break;
                    case 0x61: c = 7; break;
                    default:
                        if (c >= 0x30 && c <= 0x37) {
                            let v = c - 0x30;
                            for (let k = 0; k < 2 && b[this.p] >= 0x30 && b[this.p] <= 0x37; k++) v = v * 8 + b[this.p++] - 0x30;
                            c = v & 255;
                        }
                }
            }
            out[i] = c;
        }
        return out;
    }

    header(): { version: number; writer: string; encoding: string } {
        const version = this.int();
        const writer = this.int();
        const minReader = this.int();
        void minReader;
        let encoding = '';
        if (version === 3) {
            const n = this.int();
            if (n < 0 || n > 256) throw new Error('format');
            encoding = latin1.decode(this.bytes(n));
        } else if (version !== 2) throw new Error('format');
        const dec = (x: number) => `${x >> 16}.${(x >> 8) & 255}.${x & 255}`;
        return { version, writer: dec(writer), encoding };
    }

    private charsxp(flags: number): string | null {
        const n = this.int();
        if (n === -1) return null;
        if (n < 0) throw new Error('format');
        const b = this.bytes(n);
        const levels = flags >> 12;
        return levels & 4 && !(levels & 8) ? latin1.decode(b) : utf8.decode(b);
    }

    private readString(): string | null {
        const f = this.int();
        if ((f & 0xff) !== 9) throw new Error('format');
        return this.charsxp(f);
    }

    private stringVec(): string[] {
        if (this.int() !== 0) throw new Error('format');
        const n = this.length();
        const out: string[] = [];
        for (let i = 0; i < n; i++) out.push(this.readString() ?? '');
        return out;
    }

    private attrsOf(v: RValue | undefined): RAttrs | undefined {
        if (!v || v.t !== 'pairlist') return undefined;
        const m: RAttrs = new Map();
        for (const it of v.items) m.set(it.tag, it.value);
        return m;
    }

    item(depth = 0): RValue {
        return this.withFlags(this.int(), depth);
    }

    private withFlags(flags: number, depth: number): RValue {
        if (depth > MAX_DEPTH) throw new Error('format');
        const type = flags & 0xff;
        const hasAttr = (flags & 0x200) !== 0;
        const hasTag = (flags & 0x400) !== 0;
        switch (type) {
            case 254: return NIL;
            case 242: return { t: 'env', name: 'R_EmptyEnv', vars: [] };
            case 241: return { t: 'env', name: 'R_BaseEnv', vars: [] };
            case 253: return { t: 'env', name: 'R_GlobalEnv', vars: [] };
            case 250: return { t: 'env', name: 'base namespace', vars: [] };
            case 252: return { t: 'missing', name: 'unbound' };
            case 251: return { t: 'missing' };
            case 255: {
                let idx = flags >> 8;
                if (idx === 0) idx = this.int();
                const r = this.refs[idx - 1];
                if (!r) throw new Error('format');
                return r;
            }
            case 247: {
                const names = this.stringVec();
                const v: RValue = { t: 'sym', name: names.join(',') };
                this.refs.push(v);
                return v;
            }
            case 249:
            case 248: {
                const names = this.stringVec();
                const v: REnv = { t: 'env', name: `${type === 249 ? 'namespace' : 'package'}:${names[0] ?? ''}`, vars: [] };
                this.refs.push(v);
                return v;
            }
            case 1: {
                const f = this.int();
                if ((f & 0xff) !== 9) throw new Error('format');
                const v: RSymbol = { t: 'sym', name: this.charsxp(f) ?? '' };
                this.refs.push(v);
                return v;
            }
            case 4: {
                this.int(); // locked
                const env: REnv = { t: 'env', name: '', vars: [] };
                this.refs.push(env);
                this.item(depth + 1); // enclosure
                const frame = this.item(depth + 1);
                const hash = this.item(depth + 1);
                const attr = this.item(depth + 1);
                if (frame.t === 'pairlist') env.vars.push(...frame.items);
                if (hash.t === 'list') for (const b of hash.items) if (b.t === 'pairlist') env.vars.push(...b.items);
                env.attrs = this.attrsOf(attr);
                return env;
            }
            case 2: case 6: case 17: {
                const items: { tag: string; value: RValue }[] = [];
                let attrs: RAttrs | undefined;
                let f = flags;
                let first = true;
                for (;;) {
                    const ha = (f & 0x200) !== 0;
                    const ht = (f & 0x400) !== 0;
                    const a = ha ? this.item(depth + 1) : undefined;
                    if (first) attrs = this.attrsOf(a);
                    first = false;
                    const tag = ht ? this.item(depth + 1) : NIL;
                    const car = this.item(depth + 1);
                    items.push({ tag: tag.t === 'sym' ? tag.name : '', value: car });
                    this.budget -= 1;
                    if (this.budget < 0) throw new Error('large');
                    const nf = this.int();
                    const nt = nf & 0xff;
                    if (nt === 2 || nt === 6 || nt === 17) { f = nf; continue; }
                    if (nt !== 254) this.withFlags(nf, depth + 1);
                    break;
                }
                return { t: type === 6 ? 'lang' : 'pairlist', items, attrs };
            }
            case 3: case 5: {
                const a = hasAttr ? this.item(depth + 1) : undefined;
                if (hasTag) this.item(depth + 1);
                this.item(depth + 1);
                this.item(depth + 1);
                return { t: type === 3 ? 'closure' : 'promise', attrs: this.attrsOf(a) };
            }
            case 9: {
                const s = this.charsxp(flags);
                return { t: 'str', len: 1, v: [s] };
            }
            case 7: case 8: {
                const n = this.int();
                const name = latin1.decode(this.bytes(Math.max(0, n)));
                return { t: 'builtin', name };
            }
            case 238: return this.altrep(depth);
            default: break;
        }

        let value: RValue;
        switch (type) {
            case 10: case 13: {
                const n = this.length();
                if (!this.text) this.need(n * 4);
                const v = new Array<number | null>(n);
                for (let i = 0; i < n; i++) {
                    const x = this.int();
                    v[i] = x === -2147483648 ? null : x;
                }
                value = { t: type === 10 ? 'lgl' : 'int', len: n, v };
                break;
            }
            case 14: case 15: {
                const n = this.length() * (type === 15 ? 2 : 1);
                if (!this.text) this.need(n * 8);
                const v = new Float64Array(n);
                for (let i = 0; i < n; i++) v[i] = this.dbl();
                value = { t: type === 14 ? 'dbl' : 'cplx', len: type === 15 ? n / 2 : n, v };
                break;
            }
            case 16: {
                const n = this.length();
                const v = new Array<string | null>(n);
                for (let i = 0; i < n; i++) v[i] = this.readString();
                value = { t: 'str', len: n, v };
                break;
            }
            case 19: case 20: {
                const n = this.length();
                const items: RValue[] = [];
                for (let i = 0; i < n; i++) items.push(this.item(depth + 1));
                value = { t: type === 19 ? 'list' : 'expr', items };
                break;
            }
            case 24: {
                const n = this.length();
                if (this.text) {
                    const v = new Uint8Array(n);
                    for (let i = 0; i < n; i++) v[i] = parseInt(this.word(), 16) & 255;
                    value = { t: 'raw', len: n, v };
                } else value = { t: 'raw', len: n, v: this.bytes(n).slice() };
                break;
            }
            case 25: value = { t: 's4' }; break;
            case 22: {
                value = { t: 'extptr' };
                this.refs.push(value);
                this.item(depth + 1);
                this.item(depth + 1);
                break;
            }
            case 23: value = { t: 'weakref' }; this.refs.push(value); break;
            case 21: {
                const reps = new Array<unknown>(this.int());
                this.bc(reps, depth);
                value = { t: 'bytecode' };
                break;
            }
            default: throw new Error('format');
        }
        if (hasAttr) {
            const attrs = this.attrsOf(this.item(depth + 1));
            if (attrs) (value as { attrs?: RAttrs }).attrs = attrs;
        }
        return value;
    }

    private altrep(depth: number): RValue {
        const info = this.item(depth + 1);
        const state = this.item(depth + 1);
        const attr = this.attrsOf(this.item(depth + 1));
        const cls = info.t === 'pairlist' && info.items[0]?.value.t === 'sym' ? (info.items[0].value as RSymbol).name : '';
        let value: RValue;
        const num = (v: RValue | undefined): number[] => (v && (v.t === 'dbl' || v.t === 'int') ? Array.from(v.v as ArrayLike<number>) : []);
        if (cls === 'compact_intseq' || cls === 'compact_realseq') {
            const [n = 0, start = 0, inc = 1] = num(state);
            if (n < 0 || n > MAX_ELEMENTS) throw new Error('large');
            const v = new Float64Array(n);
            for (let i = 0; i < n; i++) v[i] = start + i * inc;
            value = { t: cls === 'compact_intseq' ? 'int' : 'dbl', len: n, v };
        } else if (cls.startsWith('wrap_')) {
            const x = state.t === 'list' ? state.items[0] : undefined;
            if (!x) throw new Error('format');
            value = x;
        } else if (cls === 'deferred_string') {
            const arg = state.t === 'pairlist' ? state.items[0]?.value : undefined;
            if (!arg || (arg.t !== 'int' && arg.t !== 'dbl')) throw new Error('format');
            const v = Array.from(arg.v as ArrayLike<number | null>, (x) => (x === null || Number.isNaN(x) ? null : String(x)));
            value = { t: 'str', len: v.length, v };
        } else {
            throw new Error(`ALTREP ${cls}`);
        }
        if (attr) (value as { attrs?: RAttrs }).attrs = attr;
        return value;
    }

    // Byte code: read only to get past it.
    private bc(reps: unknown[], depth: number): void {
        this.item(depth + 1); // the code vector
        const n = this.int();
        if (n < 0) throw new Error('format');
        for (let i = 0; i < n; i++) {
            const type = this.int();
            switch (type) {
                case 21: this.bc(reps, depth + 1); break;
                case 6: case 2: case 244: case 243: case 240: case 239: this.bcLang(type, reps, depth + 1); break;
                default: this.item(depth + 1);
            }
        }
    }

    private bcLang(type: number, reps: unknown[], depth: number): void {
        if (depth > MAX_DEPTH) throw new Error('format');
        switch (type) {
            case 243: this.int(); return;
            case 244: case 6: case 2: case 240: case 239: {
                let hasAttr = false;
                let pos = -1;
                if (type === 244) {
                    pos = this.int();
                    const real = this.int();
                    hasAttr = real === 240 || real === 239;
                } else hasAttr = type === 240 || type === 239;
                if (pos >= 0) reps[pos] = true;
                if (hasAttr) this.item(depth + 1);
                this.item(depth + 1); // tag
                this.bcLang(this.int(), reps, depth + 1);
                this.bcLang(this.int(), reps, depth + 1);
                return;
            }
            default: this.item(depth + 1);
        }
    }
}

export function readRFile(raw: Uint8Array): RFile {
    let compression: RFile['compression'] = 'none';
    let data = raw;
    if (raw[0] === 0x1f && raw[1] === 0x8b) {
        compression = 'gzip';
        data = gunzipCapped(raw);
    } else if (raw[0] === 0x42 && raw[1] === 0x5a && raw[2] === 0x68) {
        compression = 'bzip2';
        data = bunzip2(raw, MAX_OUT);
    } else if (isXz(raw)) {
        compression = 'xz';
        data = unxz(raw, MAX_OUT);
    }
    let p = 0;
    let kind: RFile['kind'] = 'rds';
    const word = latin1.decode(data.subarray(0, 5));
    if (/^RD[XAB][23]\n/.test(word)) {
        kind = 'rdata';
        p = 5;
    }
    const fmt = latin1.decode(data.subarray(p, p + 2));
    if (fmt !== 'X\n' && fmt !== 'B\n' && fmt !== 'A\n') throw new Error('format');
    const s = new Stream(data.subarray(p + 2), fmt === 'B\n', fmt === 'A\n');
    const head = s.header();
    const top = s.item();
    const objects: RFile['objects'] = [];
    if (kind === 'rdata') {
        if (top.t === 'pairlist') for (const it of top.items) objects.push({ name: it.tag, value: it.value });
        else if (top.t !== 'null') objects.push({ name: '', value: top });
    } else {
        objects.push({ name: '', value: top });
    }
    return { kind, compression, ...head, objects };
}

// ───────────────────────── reading values ─────────────────────────

export function rClass(v: RValue): string[] {
    const c = (v as { attrs?: RAttrs }).attrs?.get('class');
    return c && c.t === 'str' ? Array.from(c.v as ArrayLike<string | null>, (x) => x ?? '') : [];
}

export function rAttr(v: RValue, name: string): RValue | undefined {
    return (v as { attrs?: RAttrs }).attrs?.get(name);
}

export function rStrings(v: RValue | undefined): string[] | undefined {
    if (!v || v.t !== 'str') return undefined;
    return Array.from(v.v as ArrayLike<string | null>, (x) => x ?? 'NA');
}

export function rDims(v: RValue): number[] | undefined {
    const d = rAttr(v, 'dim');
    return d && (d.t === 'int' || d.t === 'dbl') ? Array.from(d.v as ArrayLike<number>) : undefined;
}

export function isDataFrame(v: RValue): boolean {
    return v.t === 'list' && rClass(v).includes('data.frame');
}

const fmtNum = (x: number): string => {
    if (Number.isNaN(x)) return 'NA';
    if (!Number.isFinite(x)) return x > 0 ? 'Inf' : '-Inf';
    if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
    return String(Number(x.toPrecision(7)));
};

/** One element of an atomic vector as text, honouring factor levels and Date / POSIXct classes. */
export function rCell(v: RValue, i: number): string {
    if (v.t === 'list') return `<${describeR(v.items[i])}>`;
    if (v.t !== 'lgl' && v.t !== 'int' && v.t !== 'dbl' && v.t !== 'cplx' && v.t !== 'str' && v.t !== 'raw') return '';
    const x = v.v[i];
    if (v.t === 'str') return x === null ? 'NA' : String(x);
    if (v.t === 'raw') return (x as number).toString(16).padStart(2, '0');
    if (v.t === 'cplx') {
        const re = v.v[i * 2] as number;
        const im = v.v[i * 2 + 1] as number;
        return `${fmtNum(re)}${im < 0 ? '-' : '+'}${fmtNum(Math.abs(im))}i`;
    }
    if (x === null || x === undefined) return 'NA';
    if (v.t === 'lgl') return x ? 'TRUE' : 'FALSE';
    const cls = rClass(v);
    if (v.t === 'int' && cls.includes('factor')) {
        const levels = rStrings(rAttr(v, 'levels'));
        return levels?.[(x as number) - 1] ?? 'NA';
    }
    const n = x as number;
    if (Number.isNaN(n)) return 'NA';
    if (cls.includes('Date') && Math.abs(n) < 3e6) return new Date(n * 86400000).toISOString().slice(0, 10);
    if (cls.includes('POSIXct')) return new Date(n * 1000).toISOString().replace('T', ' ').replace(/\.000Z$/, 'Z');
    return fmtNum(n);
}

export function rLength(v: RValue): number {
    switch (v.t) {
        case 'lgl': case 'int': case 'dbl': case 'cplx': case 'str': case 'raw': return v.len;
        case 'list': case 'expr': case 'pairlist': case 'lang': return v.items.length;
        case 'env': return v.vars.length;
        default: return 0;
    }
}

const TYPE_NAMES: Record<string, string> = {
    lgl: 'logical', int: 'integer', dbl: 'numeric', cplx: 'complex', str: 'character', raw: 'raw',
    list: 'list', expr: 'expression', pairlist: 'pairlist', lang: 'call', sym: 'symbol', env: 'environment',
    closure: 'function', builtin: 'function', promise: 'promise', bytecode: 'bytecode', extptr: 'externalptr',
    weakref: 'weakref', s4: 'S4', null: 'NULL', missing: 'missing',
};

/** "data.frame 150 x 5", "numeric [100]", "factor [150]", "matrix 3 x 4 (integer)" ... */
export function describeR(v: RValue | undefined): string {
    if (!v) return '';
    const cls = rClass(v);
    const dims = rDims(v);
    if (isDataFrame(v)) {
        const n = rowCount(v as RList);
        return `data.frame ${n.toLocaleString()} x ${(v as RList).items.length}`;
    }
    if (cls.includes('factor')) return `factor [${rLength(v)}]`;
    if (dims && dims.length === 2) return `${cls[0] ?? 'matrix'} ${dims[0]} x ${dims[1]} (${TYPE_NAMES[v.t]})`;
    if (dims) return `array ${dims.join(' x ')} (${TYPE_NAMES[v.t]})`;
    const name = cls[0] ?? TYPE_NAMES[v.t] ?? v.t;
    if (v.t === 'null' || v.t === 'closure' || v.t === 'builtin' || v.t === 'sym' || v.t === 'env') return name;
    return `${name} [${rLength(v).toLocaleString()}]`;
}

export function rowCount(df: RList): number {
    const rn = rAttr(df, 'row.names');
    if (rn && rn.t === 'int' && rn.len === 2 && rn.v[0] === null) return Math.abs(rn.v[1] as number);
    if (rn) return rLength(rn);
    return df.items[0] ? rLength(df.items[0]) : 0;
}

export function rNames(v: RValue): string[] | undefined {
    return rStrings(rAttr(v, 'names'));
}
