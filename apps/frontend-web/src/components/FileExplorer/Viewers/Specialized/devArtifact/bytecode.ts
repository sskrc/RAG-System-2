import { unzlibSync, gunzipSync } from 'fflate';
import { FormatError, clip, hex, isGzip, section, type DocModel, type TableRow } from './model';
import { PY_OPCODES } from './pyOpcodes';

// Compiled bytecode: Python (.pyc .pyo, read by marshal), Lua (.luac, 5.1 /
// 5.3 / 5.4) and BEAM (.beam). Each is shown as the header facts plus the
// objects inside: code objects, function prototypes, or chunks with their atoms
// and exports.

// ───────────────────────── Python ─────────────────────────

const PY_MAGIC: Array<[number, number, string]> = [
    // [first magic number, last, version]
    [3600, 3699, '3.14'], [3550, 3599, '3.13'], [3500, 3549, '3.12'], [3450, 3499, '3.11'], [3430, 3449, '3.10'],
    [3420, 3429, '3.9'], [3400, 3419, '3.8'], [3390, 3399, '3.7'], [3360, 3389, '3.6'], [3320, 3359, '3.5'],
    [3250, 3319, '3.4'], [3190, 3249, '3.3'], [3180, 3189, '3.2'], [3150, 3179, '3.1'], [3130, 3149, '3.0'],
    [62211, 62211, '2.7'], [62161, 62161, '2.6'],
];

class PyBytes { constructor(readonly data: Uint8Array) {} }
class PyConst { constructor(readonly name: string) {} }
class PyColl { constructor(readonly kind: string, readonly items: PyVal[]) {} }
class PyDict { constructor(readonly pairs: Array<[PyVal, PyVal]>) {} }
class PyCode {
    argcount = 0; posonly = 0; kwonly = 0; nlocals = 0; stacksize = 0; flags = 0;
    code: Uint8Array = new Uint8Array(0);
    consts: PyVal[] = []; names: string[] = []; varnames: string[] = [];
    filename = ''; name = ''; qualname = ''; firstline = 0;
    children: PyCode[] = [];
}
type PyVal = string | number | bigint | PyBytes | PyConst | PyColl | PyDict | PyCode | null;

const FLAG_NAMES: Array<[number, string]> = [
    [0x1, 'OPTIMIZED'], [0x2, 'NEWLOCALS'], [0x4, 'VARARGS'], [0x8, 'VARKEYWORDS'], [0x10, 'NESTED'], [0x20, 'GENERATOR'],
    [0x40, 'NOFREE'], [0x80, 'COROUTINE'], [0x100, 'ITERABLE_COROUTINE'], [0x200, 'ASYNC_GENERATOR'],
];

function pyRepr(v: PyVal, depth = 0): string {
    if (v === null) return 'NULL';
    if (typeof v === 'string') return JSON.stringify(v.length > 80 ? `${v.slice(0, 80)}…` : v);
    if (typeof v === 'number' || typeof v === 'bigint') return String(v);
    if (v instanceof PyConst) return v.name;
    if (v instanceof PyBytes) return `b'${[...v.data.subarray(0, 24)].map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : `\\x${hex(b, 2)}`)).join('')}${v.data.length > 24 ? '…' : ''}'`;
    if (v instanceof PyCode) return `<code ${v.qualname || v.name}>`;
    if (depth > 3) return '…';
    if (v instanceof PyDict) return `{${v.pairs.slice(0, 8).map(([k, x]) => `${pyRepr(k, depth + 1)}: ${pyRepr(x, depth + 1)}`).join(', ')}}`;
    const body = v.items.slice(0, 12).map(x => pyRepr(x, depth + 1)).join(', ');
    const more = v.items.length > 12 ? ', …' : '';
    if (v.kind === 'tuple') return `(${body}${v.items.length === 1 ? ',' : ''}${more})`;
    if (v.kind === 'list') return `[${body}${more}]`;
    return `${v.kind}{${body}${more}}`;
}

interface Marshal { minor: number }

class MarshalReader {
    private p: number;
    private readonly refs: PyVal[] = [];
    private count = 0;
    private readonly dv: DataView;
    constructor(private readonly b: Uint8Array, start: number, private readonly ver: Marshal) {
        this.p = start;
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    private need(n: number): void { if (this.p + n > this.b.length) throw new FormatError('truncated'); }
    private u8(): number { this.need(1); return this.b[this.p++]; }
    private i32(): number { this.need(4); const v = this.dv.getInt32(this.p, true); this.p += 4; return v; }
    private len(): number {
        const n = this.i32();
        if (n < 0 || n > this.b.length) throw new FormatError('badMarshal');
        return n;
    }
    private bytes(n: number): Uint8Array { this.need(n); const s = this.b.subarray(this.p, this.p + n); this.p += n; return s; }
    private str(n: number, latin: boolean): string {
        const s = this.bytes(n);
        return latin ? String.fromCharCode(...s) : new TextDecoder('utf-8', { fatal: false }).decode(s);
    }

    read(depth = 0): PyVal {
        if (depth > 200 || ++this.count > 2_000_000) throw new FormatError('badMarshal');
        const raw = this.u8();
        const flag = (raw & 0x80) !== 0;
        const type = String.fromCharCode(raw & 0x7f);
        let slot = -1;
        const reserve = () => { if (flag) { slot = this.refs.length; this.refs.push(null); } };
        const done = (v: PyVal): PyVal => {
            if (flag) { if (slot >= 0) this.refs[slot] = v; else this.refs.push(v); }
            return v;
        };
        switch (type) {
            case '0': return null;
            case 'N': return done(new PyConst('None'));
            case 'F': return done(new PyConst('False'));
            case 'T': return done(new PyConst('True'));
            case 'S': return done(new PyConst('StopIteration'));
            case '.': return done(new PyConst('Ellipsis'));
            case 'i': return done(this.i32());
            case 'I': { this.need(8); const v = this.dv.getBigInt64(this.p, true); this.p += 8; return done(v); }
            case 'l': {
                const n = this.i32();
                const digits = Math.abs(n);
                this.need(digits * 2);
                let v = 0n;
                for (let i = digits - 1; i >= 0; i--) v = (v << 15n) | BigInt(this.dv.getUint16(this.p + i * 2, true));
                this.p += digits * 2;
                return done(n < 0 ? -v : v);
            }
            case 'g': { this.need(8); const v = this.dv.getFloat64(this.p, true); this.p += 8; return done(v); }
            case 'f': { const n = this.u8(); return done(Number(this.str(n, true))); }
            case 'y': { this.need(16); this.p += 16; return done('(complex)'); }
            case 'x': { const a = this.u8(); this.p += a; const c = this.u8(); this.p += c; return done('(complex)'); }
            case 's': return done(new PyBytes(this.bytes(this.len()).slice()));
            case 't': case 'u': return done(this.str(this.len(), false));
            case 'a': case 'A': return done(this.str(this.len(), true));
            case 'z': case 'Z': return done(this.str(this.u8(), true));
            case ')': case '(': case '[': case '<': case '>': {
                reserve();
                const n = type === ')' ? this.u8() : this.len();
                const items: PyVal[] = [];
                for (let i = 0; i < n; i++) items.push(this.read(depth + 1));
                const kind = type === '[' ? 'list' : type === '<' ? 'set' : type === '>' ? 'frozenset' : 'tuple';
                return done(new PyColl(kind, items));
            }
            case '{': {
                reserve();
                const pairs: Array<[PyVal, PyVal]> = [];
                for (let i = 0; i < 100000; i++) {
                    const k = this.read(depth + 1);
                    if (k === null) break;
                    pairs.push([k, this.read(depth + 1)]);
                }
                return done(new PyDict(pairs));
            }
            case 'r': {
                const i = this.i32();
                if (i < 0 || i >= this.refs.length) throw new FormatError('badMarshal');
                return this.refs[i];
            }
            case 'c': { reserve(); return done(this.code(depth)); }
            default: throw new FormatError('badMarshal', type);
        }
    }

    private names(v: PyVal): string[] {
        return v instanceof PyColl ? v.items.map(x => (typeof x === 'string' ? x : '')) : [];
    }

    private code(depth: number): PyCode {
        const c = new PyCode();
        const minor = this.ver.minor;
        c.argcount = this.i32();
        if (minor >= 8) c.posonly = this.i32();
        c.kwonly = this.i32();
        if (minor < 11) c.nlocals = this.i32();
        c.stacksize = this.i32();
        c.flags = this.i32();
        const code = this.read(depth + 1);
        c.code = code instanceof PyBytes ? code.data : new Uint8Array(0);
        const consts = this.read(depth + 1);
        c.consts = consts instanceof PyColl ? consts.items : [];
        c.names = this.names(this.read(depth + 1));
        if (minor >= 11) {
            c.varnames = this.names(this.read(depth + 1)); // localsplusnames
            this.read(depth + 1); // localspluskinds
        } else {
            c.varnames = this.names(this.read(depth + 1));
            this.read(depth + 1); // freevars
            this.read(depth + 1); // cellvars
        }
        const filename = this.read(depth + 1);
        c.filename = typeof filename === 'string' ? filename : '';
        const name = this.read(depth + 1);
        c.name = typeof name === 'string' ? name : '';
        if (minor >= 11) { const q = this.read(depth + 1); c.qualname = typeof q === 'string' ? q : ''; }
        c.firstline = this.i32();
        this.read(depth + 1); // lnotab / linetable
        if (minor >= 11) this.read(depth + 1); // exceptiontable
        c.children = c.consts.filter((x): x is PyCode => x instanceof PyCode);
        return c;
    }
}

const NAME_OPS = new Set(['LOAD_NAME', 'STORE_NAME', 'DELETE_NAME', 'LOAD_ATTR', 'STORE_ATTR', 'DELETE_ATTR', 'LOAD_GLOBAL', 'STORE_GLOBAL', 'DELETE_GLOBAL', 'IMPORT_NAME', 'IMPORT_FROM', 'LOAD_METHOD', 'LOAD_SUPER_ATTR']);
const LOCAL_OPS = new Set(['LOAD_FAST', 'STORE_FAST', 'DELETE_FAST', 'LOAD_FAST_CHECK', 'LOAD_FAST_AND_CLEAR']);

/** Disassembly of 3.11 - 3.13 code; the cache slots between instructions are left out. */
function disassemble(code: PyCode, minor: number): string {
    const table = PY_OPCODES[`3${minor}`];
    if (!table) return '';
    const names = new Map<number, string>();
    for (const pair of table.split(' ')) { const i = pair.indexOf(':'); names.set(Number(pair.slice(0, i)), pair.slice(i + 1)); }
    const out: string[] = [];
    const b = code.code;
    for (let i = 0; i + 1 < b.length && out.length < 5000; i += 2) {
        const op = names.get(b[i]) ?? `<${b[i]}>`;
        if (op === 'CACHE') continue;
        const arg = b[i + 1];
        let hint = '';
        if (op === 'LOAD_CONST' || op === 'RETURN_CONST') hint = pyRepr(code.consts[arg] ?? null);
        else if (NAME_OPS.has(op)) hint = code.names[op === 'LOAD_GLOBAL' || (op === 'LOAD_ATTR' && minor >= 12) ? arg >> 1 : arg] ?? '';
        else if (LOCAL_OPS.has(op)) hint = code.varnames[arg] ?? '';
        out.push(`${String(i).padStart(5)}  ${op.padEnd(26)}${String(arg).padStart(4)}${hint ? `  (${hint})` : ''}`);
    }
    return out.join('\n');
}

function parsePyc(bytes: Uint8Array): DocModel {
    if (bytes.length < 16) throw new FormatError('truncated');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const number = dv.getUint16(0, true);
    if (bytes[2] !== 0x0d || bytes[3] !== 0x0a) throw new FormatError('notBytecode');
    const found = PY_MAGIC.find(([lo, hi]) => number >= lo && number <= hi);
    const version = found ? found[2] : '';
    const summary: Array<[string, string]> = [['magic', String(number)], ['pythonVersion', version || '?']];
    if (!found) throw new FormatError('unknownPython', String(number));
    const [maj, min] = version.split('.').map(Number);
    if (maj === 2 || min < 3) throw new FormatError('oldPython', version);
    let start = 8;
    if (min >= 7) {
        const flags = dv.getUint32(4, true);
        start = 16;
        summary.push(['flags', flags === 0 ? 'timestamp' : (flags & 1) ? ((flags & 2) ? 'hash (checked)' : 'hash (unchecked)') : String(flags)]);
        if (flags === 0) summary.push(['mtime', new Date(dv.getUint32(8, true) * 1000).toISOString()], ['sourceSize', String(dv.getUint32(12, true))]);
    } else {
        summary.push(['mtime', new Date(dv.getUint32(4, true) * 1000).toISOString()]);
        if (min >= 3) { start = 12; summary.push(['sourceSize', String(dv.getUint32(8, true))]); }
    }
    const reader = new MarshalReader(bytes, start, { minor: min });
    const top = reader.read();
    if (!(top instanceof PyCode)) throw new FormatError('badMarshal');
    const rows: TableRow[] = [];
    const stack: Array<[PyCode, number]> = [[top, 0]];
    let more = 0;
    while (stack.length) {
        const [c, depth] = stack.pop()!;
        if (rows.length >= 3000) { more++; continue; }
        const flags = FLAG_NAMES.filter(([bit]) => c.flags & bit).map(([, n]) => n).join(' ');
        const detail: string[] = [
            `file: ${c.filename}`, `flags: ${flags || c.flags}`,
            `consts: ${c.consts.slice(0, 40).map(x => pyRepr(x)).join(', ')}`,
            `names: ${c.names.join(', ')}`,
            `${min >= 11 ? 'locals+cells' : 'varnames'}: ${c.varnames.join(', ')}`,
        ];
        const asm = min >= 11 && min <= 13 ? disassemble(c, min) : '';
        if (asm) detail.push('', asm);
        rows.push({
            cells: [`${'  '.repeat(depth)}${c.qualname || c.name}`, c.firstline, c.argcount, c.stacksize, c.code.length, c.consts.length, c.names.length],
            detail: clip(detail.join('\n'), 60000),
        });
        for (let i = c.children.length - 1; i >= 0; i--) stack.push([c.children[i], depth + 1]);
    }
    summary.push(['codeObjects', String(rows.length + more)]);
    return {
        format: 'pyc',
        summary,
        sections: [section('codeObjects', [{ key: 'name', mono: true }, { key: 'line', num: true }, { key: 'args', num: true }, { key: 'stack', num: true }, { key: 'codeBytes', num: true }, { key: 'consts', num: true }, { key: 'names', num: true }], rows)],
        notes: min >= 11 && min <= 13 ? [] : ['pycNoDisasm'],
    };
}

// ───────────────────────── Lua ─────────────────────────

interface LuaProto { source: string; line: number; lastLine: number; params: number; vararg: number; stack: number; code: number; consts: string[]; protos: LuaProto[]; upvalues: number }

class LuaReader {
    p = 0;
    private readonly dv: DataView;
    constructor(private readonly b: Uint8Array, readonly sizeT: number, readonly intSize: number, readonly numSize: number, readonly be: boolean, readonly ver: number) {
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    private need(n: number): void { if (n < 0 || this.p + n > this.b.length) throw new FormatError('truncated'); }
    u8(): number { this.need(1); return this.b[this.p++]; }
    private uint(size: number): number {
        this.need(size);
        let v = 0;
        for (let i = 0; i < size; i++) {
            const byte = this.b[this.p + (this.be ? i : size - 1 - i)];
            v = v * 256 + byte;
        }
        this.p += size;
        return v;
    }
    int(): number { return this.ver === 0x54 ? this.varint() : this.uint(this.intSize); }
    private varint(): number {
        let x = 0;
        for (let i = 0; i < 10; i++) { const b = this.u8(); x = x * 128 + (b & 0x7f); if (b & 0x80) return x; }
        throw new FormatError('badLua');
    }
    skip(n: number): void { this.need(n); this.p += n; }
    double(): number { this.need(this.numSize); const v = this.numSize === 8 ? this.dv.getFloat64(this.p, !this.be) : this.dv.getFloat32(this.p, !this.be); this.p += this.numSize; return v; }
    string(): string {
        let n: number;
        if (this.ver === 0x54) n = this.varint();
        else if (this.ver === 0x53) { n = this.u8(); if (n === 0xff) n = this.uint(this.sizeT); }
        else n = this.uint(this.sizeT);
        if (n === 0) return '';
        const len = this.ver === 0x51 || this.ver === 0x52 ? n - 1 : n - 1;
        this.need(len + (this.ver <= 0x52 ? 1 : 0));
        const s = new TextDecoder('utf-8', { fatal: false }).decode(this.b.subarray(this.p, this.p + len));
        this.p += len + (this.ver <= 0x52 ? 1 : 0);
        return s;
    }
}

function luaProto(r: LuaReader, parentSource: string, depth: number): LuaProto {
    if (depth > 100) throw new FormatError('badLua');
    const ver = r.ver;
    const proto: LuaProto = { source: '', line: 0, lastLine: 0, params: 0, vararg: 0, stack: 0, code: 0, consts: [], protos: [], upvalues: 0 };
    proto.source = r.string() || parentSource;
    proto.line = r.int(); proto.lastLine = r.int();
    if (ver === 0x51) { proto.upvalues = r.u8(); proto.params = r.u8(); proto.vararg = r.u8(); proto.stack = r.u8(); }
    else { proto.params = r.u8(); proto.vararg = r.u8(); proto.stack = r.u8(); }
    const ncode = r.int();
    proto.code = ncode;
    r.skip(ncode * 4);
    const nk = r.int();
    if (nk > 1_000_000) throw new FormatError('badLua');
    for (let i = 0; i < nk; i++) {
        const tt = r.u8();
        const base = tt & 0x0f;
        if (base === 0) proto.consts.push('nil');
        else if (base === 1) proto.consts.push(ver === 0x54 ? (tt === 0x11 ? 'true' : 'false') : (r.u8() ? 'true' : 'false'));
        else if (tt === 3 && ver >= 0x53) {
            // 5.3: 3 = float, 0x13 = integer; 5.4: 0x13 = float, 3 = integer.
            const isInt = ver === 0x53 ? false : true;
            if (isInt) { r.skip(8); proto.consts.push('int'); } else proto.consts.push(String(r.double()));
        } else if (tt === 0x13 && ver >= 0x53) {
            if (ver === 0x53) { r.skip(8); proto.consts.push('int'); } else proto.consts.push(String(r.double()));
        } else if (base === 3) proto.consts.push(String(r.double()));
        else if (base === 4) proto.consts.push(JSON.stringify(r.string()));
        else throw new FormatError('badLua');
    }
    if (ver === 0x53 || ver === 0x54) {
        const nu = r.int();
        proto.upvalues = nu;
        r.skip(nu * (ver === 0x54 ? 3 : 2));
    }
    const np = r.int();
    if (np > 100000) throw new FormatError('badLua');
    for (let i = 0; i < np; i++) proto.protos.push(luaProto(r, proto.source, depth + 1));
    // Debug information is not needed for the tree.
    return proto;
}

function parseLuac(bytes: Uint8Array): DocModel {
    if (bytes.length < 12) throw new FormatError('truncated');
    const ver = bytes[4];
    if (![0x51, 0x52, 0x53, 0x54].includes(ver)) throw new FormatError('unknownLua');
    const summary: Array<[string, string]> = [['luaVersion', `${ver >> 4}.${ver & 15}`]];
    let p: number; let intSize = 4; let sizeT = 8; let numSize = 8; let be = false;
    if (ver === 0x51 || ver === 0x52) {
        be = bytes[6] === 0; intSize = bytes[7]; sizeT = bytes[8]; numSize = bytes[10];
        p = 12;
        if (ver === 0x52) p = 18;
        summary.push(['byteOrder', be ? 'big' : 'little'], ['sizeT', String(sizeT)]);
    } else {
        // 5.3: sizes follow the 6 check bytes; 5.4 has no int / size_t size, only Instruction, Integer, Number.
        const base = 5 + 1 + 6;
        if (ver === 0x53) { intSize = bytes[base]; sizeT = bytes[base + 1]; numSize = bytes[base + 4]; p = base + 5 + 8 + 8 + 1; }
        else { numSize = bytes[base + 2]; p = base + 3 + 8 + 8 + 1; }
    }
    if (ver === 0x52) throw new FormatError('lua52');
    const r = new LuaReader(bytes, sizeT, intSize, numSize, be, ver);
    r.p = p;
    const root = luaProto(r, '', 0);
    const rows: TableRow[] = [];
    const stack: Array<[LuaProto, number]> = [[root, 0]];
    while (stack.length && rows.length < 3000) {
        const [f, depth] = stack.pop()!;
        rows.push({
            cells: [`${'  '.repeat(depth)}${f.line === 0 ? '(main)' : `function @${f.line}`}`, f.source.replace(/^@/, ''), f.line, f.lastLine, f.params, f.vararg ? '✓' : '', f.stack, f.code, f.consts.length],
            detail: f.consts.length ? `constants:\n${f.consts.slice(0, 200).join('\n')}` : undefined,
        });
        for (let i = f.protos.length - 1; i >= 0; i--) stack.push([f.protos[i], depth + 1]);
    }
    summary.push(['functions', String(rows.length)]);
    return {
        format: 'luac',
        summary,
        sections: [section('functions', [{ key: 'name', mono: true }, { key: 'source' }, { key: 'line', num: true }, { key: 'lastLine', num: true }, { key: 'params', num: true }, { key: 'vararg' }, { key: 'stack', num: true }, { key: 'instructions', num: true }, { key: 'consts', num: true }], rows)],
        notes: [],
    };
}

// ───────────────────────── BEAM ─────────────────────────

/** A small reader of Erlang's external term format, enough for the Attr and CInf chunks. */
function etf(b: Uint8Array, start: number): string {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = start;
    const text = (n: number) => { const s = new TextDecoder().decode(b.subarray(p, p + n)); p += n; return s; };
    const term = (depth: number): string => {
        if (depth > 12 || p >= b.length) return '…';
        const tag = b[p++];
        switch (tag) {
            case 97: return String(b[p++]);
            case 98: { const v = dv.getInt32(p); p += 4; return String(v); }
            case 100: case 118: { const n = tag === 100 ? dv.getUint16(p) : dv.getUint16(p); p += 2; return text(n); }
            case 115: case 119: { const n = b[p++]; return text(n); }
            case 70: { const v = dv.getFloat64(p); p += 8; return String(v); }
            case 104: case 105: {
                const n = tag === 104 ? b[p++] : (p += 4, dv.getUint32(p - 4));
                const items: string[] = [];
                for (let i = 0; i < Math.min(n, 32); i++) items.push(term(depth + 1));
                return `{${items.join(', ')}}`;
            }
            case 106: return '[]';
            case 107: { const n = dv.getUint16(p); p += 2; const bytes = [...b.subarray(p, p + n)]; p += n; return `[${bytes.join(',')}]`; }
            case 108: {
                const n = dv.getUint32(p); p += 4;
                const items: string[] = [];
                for (let i = 0; i < Math.min(n, 64); i++) items.push(term(depth + 1));
                if (n > 64) return `[${items.join(', ')}, …]`;
                const tail = term(depth + 1);
                return `[${items.join(', ')}${tail === '[]' ? '' : ` | ${tail}`}]`;
            }
            case 109: { const n = dv.getUint32(p); p += 4; const s = new TextDecoder().decode(b.subarray(p, p + n)); p += n; return `<<"${s.slice(0, 80)}">>`; }
            case 110: { const n = b[p++]; p += 1 + n; return '(bignum)'; }
            case 111: { const n = dv.getUint32(p); p += 5 + n; return '(bignum)'; }
            default: p = b.length; return '…';
        }
    };
    if (b[p] !== 131) return '';
    p++;
    try { return term(0); } catch { return ''; }
}

function parseBeam(input: Uint8Array): DocModel {
    let b = input;
    if (isGzip(b)) { try { b = gunzipSync(b); } catch { throw new FormatError('gzip'); } }
    const tag = (p: number) => String.fromCharCode(...b.subarray(p, p + 4));
    if (b.length < 12 || tag(0) !== 'FOR1' || tag(8) !== 'BEAM') throw new FormatError('notBytecode');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const chunks: Array<{ id: string; pos: number; size: number }> = [];
    let p = 12;
    while (p + 8 <= b.length && chunks.length < 64) {
        const size = dv.getUint32(p + 4);
        if (p + 8 + size > b.length) break;
        chunks.push({ id: tag(p), pos: p + 8, size });
        p += 8 + ((size + 3) & ~3);
    }
    const find = (id: string) => chunks.find(c => c.id === id);
    const atoms: string[] = [''];
    const at = find('AtU8') ?? find('Atom');
    if (at) {
        let q = at.pos;
        const count = Math.abs(dv.getInt32(q));
        q += 4;
        for (let i = 0; i < count && q < at.pos + at.size && i < 100000; i++) {
            const len = b[q++];
            atoms.push(new TextDecoder().decode(b.subarray(q, q + len)));
            q += len;
        }
    }
    const atom = (i: number) => atoms[i] ?? `#${i}`;
    const triples = (id: string, n: number): number[][] => {
        const c = find(id);
        if (!c) return [];
        const count = dv.getUint32(c.pos);
        const out: number[][] = [];
        for (let i = 0; i < count && i < 100000 && 4 + (i + 1) * n * 4 <= c.size; i++) {
            const row: number[] = [];
            for (let k = 0; k < n; k++) row.push(dv.getUint32(c.pos + 4 + (i * n + k) * 4));
            out.push(row);
        }
        return out;
    };
    const exports: TableRow[] = triples('ExpT', 3).map(([f, a, l]) => ({ cells: [atom(f), a, l] }));
    const locals: TableRow[] = triples('LocT', 3).map(([f, a, l]) => ({ cells: [atom(f), a, l] }));
    const imports: TableRow[] = triples('ImpT', 3).map(([m, f, a]) => ({ cells: [`${atom(m)}:${atom(f)}`, a, ''] }));
    const summary: Array<[string, string]> = [['module', atoms[1] ?? ''], ['atoms', String(atoms.length - 1)]];
    const code = find('Code');
    if (code) summary.push(['instructionSet', String(dv.getUint32(code.pos + 4))], ['functions', String(dv.getUint32(code.pos + 16))], ['labels', String(dv.getUint32(code.pos + 12))]);
    const lit = find('LitT');
    if (lit) {
        try { const raw = unzlibSync(b.subarray(lit.pos + 4, lit.pos + lit.size)); summary.push(['literals', `${raw.length} B`]); } catch { /* a literal table that does not inflate is only left out */ }
    }
    const chunkRows: TableRow[] = chunks.map(c => ({ cells: [c.id, c.size], detail: c.id === 'Attr' || c.id === 'CInf' ? etf(b, c.pos) : undefined }));
    const sections = [
        section('chunks', [{ key: 'chunk', mono: true }, { key: 'bytes', num: true }], chunkRows),
        section('exports', [{ key: 'function', mono: true }, { key: 'arity', num: true }, { key: 'label', num: true }], exports),
        section('imports', [{ key: 'function', mono: true }, { key: 'arity', num: true }, { key: 'label', num: true }], imports),
        section('locals', [{ key: 'function', mono: true }, { key: 'arity', num: true }, { key: 'label', num: true }], locals),
        section('atoms', [{ key: 'name', mono: true }], atoms.slice(1).map(a => ({ cells: [a] }))),
    ];
    return { format: 'beam', summary, sections, notes: [], raw: undefined };
}

export function parseBytecode(bytes: Uint8Array, filename: string): DocModel {
    const name = filename.toLowerCase();
    if (name.endsWith('.beam')) return parseBeam(bytes);
    if (name.endsWith('.luac') || (bytes[0] === 0x1b && bytes[1] === 0x4c)) return parseLuac(bytes);
    return parsePyc(bytes);
}
