// GHDL waveform (GHW) reader, version 0 and 1, little or big endian, also gzip-wrapped.
// The layout follows GHDL's `ghwlib` and the BSD-3 wellen crate: a header, a string table
// (prefix-compressed), a type table, the hierarchy (scopes and signals, each signal naming
// the type that says how many signal ids it uses), then snapshot and cycle sections that
// carry one value per signal id. Bit signals are joined into vectors, enums keep their
// literal names, integers become bit vectors and reals stay reals; the result is the
// same `VcdFile` the text parser builds.

import { gunzipSync } from 'fflate';
import { boundedCount } from '../../Common/parseLimits';
import { VcdError, type VcdFile, type Wave, type WaveKind } from './vcdParser';
import { WaveBuilder, timescaleFromExponent } from './waveBuilder';

const MAGIC = 'GHDLwave\n';
const NINE = 'ux01zwlh-';
const MAX_GUNZIP = 1 << 30;

/** A GHW file: the `GHDLwave` magic, or the gzip wrapper some tools add. */
export function looksLikeGhw(head: Uint8Array): boolean {
    if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) return false;
    if (head.length < MAGIC.length) return false;
    for (let i = 0; i < MAGIC.length; i++) if (head[i] !== MAGIC.charCodeAt(i)) return false;
    return true;
}

const bad = (m: string) => new VcdError('BAD_HEADER', m);

class R {
    p = 0;
    private dv: DataView;
    constructor(readonly b: Uint8Array, public be = false) {
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    get eof() { return this.p >= this.b.length; }
    need(n: number) { if (this.p + n > this.b.length) throw bad('truncated'); }
    u8() { this.need(1); return this.b[this.p++]; }
    tag(): string {
        this.need(4);
        const s = String.fromCharCode(this.b[this.p], this.b[this.p + 1], this.b[this.p + 2], this.b[this.p + 3]);
        this.p += 4;
        return s;
    }
    i32() { this.need(4); const v = this.dv.getInt32(this.p, !this.be); this.p += 4; return v; }
    u32() { const v = this.i32(); if (v < 0) throw bad('negative count'); return v; }
    i64() { this.need(8); const v = Number(this.dv.getBigInt64(this.p, !this.be)); this.p += 8; return v; }
    f64() { this.need(8); const v = this.dv.getFloat64(this.p, true); this.p += 8; return v; }
    uleb(): number {
        let r = 0, mul = 1;
        for (let i = 0; i < 10; i++) {
            const c = this.u8();
            r += (c & 0x7f) * mul;
            if (!(c & 0x80)) return r;
            mul *= 128;
        }
        throw bad('leb128');
    }
    /** Signed LEB128: a number when it is exact, else a bigint. */
    sleb(): number | bigint {
        const start = this.p;
        let count = 0, c = 0;
        do { c = this.u8(); count++; } while (c & 0x80 && count < 10);
        if (count <= 7) {
            let r = 0, mul = 1;
            for (let i = start; i < start + count; i++) { r += (this.b[i] & 0x7f) * mul; mul *= 128; }
            if (c & 0x40) r -= mul;
            return r;
        }
        let big = 0n;
        for (let i = 0; i < count; i++) big |= BigInt(this.b[start + i] & 0x7f) << BigInt(7 * i);
        if (c & 0x40) big -= 1n << BigInt(7 * count);
        return big;
    }
    slebNum(): number { return Number(this.sleb()); }
}

// ───────────────────────── types ─────────────────────────

interface Range { dir: 'to' | 'downto'; left: number; right: number }

type VT =
    | { k: 'nine' | 'bit'; name: number }
    | { k: 'enum'; name: number; lits: number[] }
    | { k: 'i32' | 'i64' | 'p64'; name: number; range: Range | null }
    | { k: 'f64'; name: number }
    | { k: 'vec'; name: number; nine: boolean; range: Range | null }
    | { k: 'array'; name: number; elem: number; ranges: Array<Range | null> }
    | { k: 'record'; name: number; fields: Array<[number, number]> }
    | { k: 'alias'; name: number; base: number };

const rangeLen = (r: Range) => Math.max(0, Math.abs(r.left - r.right) + 1);

function rangeIndices(r: Range): number[] {
    const out: number[] = [];
    const n = rangeLen(r);
    if (r.dir === 'to') for (let i = 0; i < n; i++) out.push(r.left + i);
    else for (let i = 0; i < n; i++) out.push(r.left - i);
    return out;
}

function readRange(r: R): Range {
    const t = r.u8();
    const dir = t & 0x80 ? 'downto' : 'to';
    switch (t & 0x7f) {
        case 22: case 23: { const l = r.u8(), rr = r.u8(); return { dir, left: l, right: rr }; }
        case 25: case 26: case 28: case 29: { const l = r.slebNum(), rr = r.slebNum(); return { dir, left: l, right: rr }; }
        case 27: { const l = r.f64(), rr = r.f64(); return { dir, left: l, right: rr }; }
        default: throw bad(`range kind ${t & 0x7f}`);
    }
}

function readStrings(r: R): string[] {
    r.need(12);
    if (r.u32() !== 0) throw bad('string section');
    const n = r.u32() + 1;
    r.i32();
    const out = ['<anon>'];
    let buf: number[] = [];
    const dec = new TextDecoder('utf-8');
    for (let i = 1; i < boundedCount(n + 1, r.b.length - r.p + 2, 1 << 26); i++) {
        let c = 0;
        for (;;) {
            c = r.u8();
            if (c <= 31 || (c >= 128 && c <= 159)) break;
            buf.push(c);
        }
        out.push(dec.decode(Uint8Array.from(buf)));
        let prev = c & 0x1f, shift = 5;
        while (c >= 128) { c = r.u8(); prev |= (c & 0x1f) << shift; shift += 5; }
        buf = buf.slice(0, prev);
    }
    return out;
}

class Types {
    list: VT[] = [];
    constructor(readonly strings: string[]) {}
    concrete(id: number): VT {
        const t = this.list[id];
        return t.k === 'alias' ? this.list[t.base] : t;
    }
    concreteId(id: number): number {
        const t = this.list[id];
        return t.k === 'alias' ? t.base : id;
    }
    nameOf(id: number): number {
        return this.list[id].name;
    }
    finite(id: number): boolean {
        const t = this.list[id];
        switch (t.k) {
            case 'vec': return t.range !== null;
            case 'array': return t.ranges.every(x => x !== null) && this.finite(t.elem);
            case 'record': return t.fields.every(f => this.finite(f[1]));
            case 'alias': return this.finite(t.base);
            default: return true;
        }
    }
    intRange(t: VT): Range | null {
        switch (t.k) {
            case 'nine': return { dir: 'to', left: 0, right: 8 };
            case 'bit': return { dir: 'to', left: 0, right: 1 };
            case 'enum': return { dir: 'to', left: 0, right: t.lits.length - 1 };
            case 'i32': case 'i64': case 'p64': case 'vec': return t.range;
            case 'array': return t.ranges.length === 1 ? t.ranges[0] : null;
            default: return null;
        }
    }
    push(t: VT): number {
        this.list.push(t);
        return this.list.length - 1;
    }
}

const best = (a: number, b: number) => (a === 0 ? b : a);

function litChar(strings: string[], id: number): number {
    const s = strings[id] ?? '';
    return s.length === 1 ? s.charCodeAt(0) : s.length === 3 ? s.charCodeAt(1) : -1;
}

function matchLits(strings: string[], lits: number[], expected: string): boolean {
    if (lits.length !== expected.length) return false;
    for (let i = 0; i < lits.length; i++) {
        const c = litChar(strings, lits[i]);
        if (c < 0 || String.fromCharCode(c).toLowerCase() !== expected[i]) return false;
    }
    return true;
}

/** Constrain an unbounded array or record subtype by reading the bounds that follow it. */
function readBounds(r: R, ty: Types, name: number, base: number): VT {
    const c = ty.concrete(base);
    if (c.k === 'vec') return { k: 'vec', name: best(name, c.name), nine: c.nine, range: readRange(r) };
    if (c.k === 'array') {
        const ranges = c.ranges.map(() => readRange(r));
        let elem = c.elem;
        if (!ty.finite(elem)) elem = ty.push(readBounds(r, ty, 0, elem));
        return { k: 'array', name: best(name, c.name), elem, ranges };
    }
    if (c.k === 'record') {
        let finite = true;
        const fields: Array<[number, number]> = [];
        for (const [fname, ftid] of c.fields) {
            if (ty.finite(ftid)) fields.push([fname, ftid]);
            else { finite = false; fields.push([fname, ty.push(readBounds(r, ty, 0, ftid))]); }
        }
        return finite ? { k: 'alias', name: best(name, c.name), base } : { k: 'record', name: best(name, c.name), fields };
    }
    throw bad('subtype bounds of a scalar');
}

function readTypes(r: R, strings: string[], version: number): Types {
    r.need(8);
    if (r.u32() !== 0) throw bad('type section');
    const n = r.u32();
    const ty = new Types(strings);
    // The file's own types keep indices 0..n-1; the constrained copies a subtype makes are appended after them.
    const total = boundedCount(n, r.b.length - r.p, 1 << 22);
    ty.list = new Array<VT>(total);
    const sid = () => r.uleb();
    const tid = () => { const v = r.uleb(); if (v < 1) throw bad('type id'); return v - 1; };
    for (let i = 0; i < total; i++) {
        const kind = r.u8();
        const name = sid();
        let t: VT;
        switch (kind) {
            case 22: case 23: {
                const lits: number[] = [];
                const nl = r.uleb();
                for (let k = 0; k < boundedCount(nl, r.b.length - r.p, 1 << 20); k++) lits.push(sid());
                t = matchLits(strings, lits, NINE) ? { k: 'nine', name } : matchLits(strings, lits, '01') ? { k: 'bit', name } : { k: 'enum', name, lits };
                break;
            }
            case 25: t = { k: 'i32', name, range: null }; break;
            case 26: t = { k: 'i64', name, range: null }; break;
            case 27: t = { k: 'f64', name }; break;
            case 29: {
                if (version > 0) { const nu = r.uleb(); for (let k = 0; k < boundedCount(nu, r.b.length - r.p, 1 << 16); k++) { sid(); r.sleb(); } }
                t = { k: 'p64', name, range: null };
                break;
            }
            case 34: {
                const base = tid();
                const range = readRange(r);
                const bt = ty.concrete(base);
                if (bt.k === 'i32' || bt.k === 'i64' || bt.k === 'p64') t = { k: bt.k, name, range };
                else if (bt.k === 'f64') t = { k: 'f64', name };
                else t = { k: 'alias', name, base };
                break;
            }
            case 31: {
                const elem = tid();
                const nd = r.uleb();
                const dims: number[] = [];
                for (let k = 0; k < boundedCount(nd, 16, 16); k++) dims.push(tid());
                if (dims.length === 0) throw bad('array without dimensions');
                const elemId = ty.concreteId(elem);
                const e = ty.list[elemId];
                const ranges = dims.map(d => ty.intRange(ty.concrete(d)));
                if (dims.length === 1 && e.k === 'nine' && ranges[0]) t = { k: 'vec', name, nine: true, range: ranges[0] };
                else if (dims.length === 1 && e.k === 'bit' && ranges[0]) t = { k: 'vec', name, nine: false, range: ranges[0] };
                else t = { k: 'array', name, elem: elemId, ranges };
                break;
            }
            case 35: case 38: t = readBounds(r, ty, name, tid()); break;
            case 37: {
                const base = tid();
                const c = ty.concrete(base);
                if (c.k === 'array') t = { k: 'array', name, elem: c.elem, ranges: c.ranges.map(() => null) };
                else if (c.k === 'vec') t = { k: 'vec', name, nine: c.nine, range: null };
                else throw bad('unbounded subtype of a non-array');
                break;
            }
            case 32: {
                const nf = r.uleb();
                const fields: Array<[number, number]> = [];
                for (let k = 0; k < boundedCount(nf, r.b.length - r.p, 1 << 20); k++) { const fn = sid(); fields.push([fn, tid()]); }
                t = { k: 'record', name, fields };
                break;
            }
            default: throw new VcdError('BAD_HEADER', `GHW type kind ${kind} is not read`);
        }
        ty.list[i] = t;
    }
    if (r.u8() !== 0) throw bad('type section end');
    return ty;
}

// ───────────────────────── hierarchy ─────────────────────────

type SigType = 'nine' | 'two' | 'u8' | 'leb' | 'f64';

/** How a wave's value is built from signal states each time step. */
interface Dep {
    wave: Wave;
    kind: 'bit1' | 'bits' | 'enum' | 'int' | 'real';
    ids: number[];
    width: number;
    lits?: string[];
    last: string;
}

const SCOPE_NAMES: Record<number, string> = { 3: 'vhdl_block', 4: 'vhdl_if_generate', 5: 'vhdl_for_generate', 6: 'vhdl_architecture', 7: 'vhdl_package', 14: 'ghw_generic' };

function bitString(v: number | bigint, width: number): string {
    return BigInt.asUintN(width, BigInt(v)).toString(2).padStart(width, '0');
}

export function parseGhw(input: Uint8Array): VcdFile {
    let b = input;
    if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b, { out: new Uint8Array(Math.min(MAX_GUNZIP, Math.max(b.length * 8, 1 << 20))) });
    if (!looksLikeGhw(b)) throw new VcdError('NOT_VCD', 'not a GHW file');
    // header: magic (9) then 16-byte header fields
    if (b.length < 16 || b[9] !== 16 || b[10] !== 0) throw bad('header');
    const version = b[11];
    const endian = b[12];
    if (version > 1 || (endian !== 1 && endian !== 2)) throw bad('header');
    const r = new R(b, endian === 2);
    r.p = 16;

    const wb = new WaveBuilder();
    wb.file.version = `GHDL GHW ${version}`;
    wb.file.timescale = timescaleFromExponent(-15);

    let strings: string[] = [];
    let types: Types | null = null;
    const sigTypes: Array<SigType | undefined> = [];
    const deps = new Map<string, Dep>();
    const byId: Dep[][] = [];
    let maxSig = 0;
    let sawHierarchy = false;

    // ── header sections up to the end-of-header mark ──
    for (let done = false; !done;) {
        const tag = r.tag();
        switch (tag) {
            case 'STR\0': strings = readStrings(r); break;
            case 'TYP\0': types = readTypes(r, strings, version); break;
            case 'WKT\0': {
                r.need(4);
                r.u32();
                while (r.u8() > 0) r.uleb();
                break;
            }
            case 'HIE\0': readHierarchy(); sawHierarchy = true; break;
            case 'EOH\0': done = true; break;
            default: throw bad(`section ${JSON.stringify(tag)}`);
        }
    }
    if (!sawHierarchy) throw bad('no hierarchy');

    function readHierarchy() {
        if (!types) types = new Types(strings);
        const ty = types;
        r.need(16);
        if (r.u32() !== 0) throw bad('hierarchy section');
        r.u32();
        const declared = r.u32();
        maxSig = r.u32();
        let vars = 0;
        const sigId = () => {
            const v = r.uleb();
            if (v < 1 || v > maxSig) throw bad(`signal id ${v}`);
            return v;
        };
        const reg = (id: number, t: SigType) => {
            if (sigTypes[id] === undefined) sigTypes[id] = t;
        };
        const attach = (key: string, make: () => Dep, name: string, vtype: string, width: number, kind: WaveKind, ids: number[]) => {
            let d = deps.get(key);
            if (!d) {
                wb.addVar(vtype, width, key, name, kind);
                const dd = make();
                dd.wave = wb.wave(key)!;
                deps.set(key, dd);
                d = dd;
                for (const id of ids) (byId[id] ??= []).push(dd);
            } else wb.addVar(vtype, width, key, name, kind);
        };
        const makeDep = (kind: Dep['kind'], ids: number[], width: number, lits?: string[]): Dep => ({ wave: undefined as unknown as Wave, kind, ids, width, lits, last: '' });

        const addVar = (name: string, tid: number) => {
            const t = ty.concrete(tid);
            switch (t.k) {
                case 'enum': {
                    const id = sigId();
                    reg(id, 'u8');
                    attach(`e${id}`, () => makeDep('enum', [id], 1, t.lits.map(l => strings[l] ?? '')), name, 'enum', 1, 'real', [id]);
                    break;
                }
                case 'nine': case 'bit': {
                    const id = sigId();
                    reg(id, t.k === 'nine' ? 'nine' : 'two');
                    attach(`s${id}`, () => makeDep('bit1', [id], 1), name, 'wire', 1, 'bit', [id]);
                    break;
                }
                case 'i32': case 'i64': case 'p64': {
                    const id = sigId();
                    reg(id, 'leb');
                    const width = t.k === 'i32' ? 32 : 64;
                    attach(`i${id}`, () => makeDep('int', [id], width), name, 'integer', width, 'vec', [id]);
                    break;
                }
                case 'f64': {
                    const id = sigId();
                    reg(id, 'f64');
                    attach(`r${id}`, () => makeDep('real', [id], 64), name, 'real', 64, 'real', [id]);
                    break;
                }
                case 'vec': {
                    if (!t.range) throw bad('unbounded vector signal');
                    const n = rangeLen(t.range);
                    if (n === 0) break;
                    if (n > 1 << 16) throw bad('vector signal without a constrained length');
                    const ids: number[] = [];
                    for (let i = 0; i < n; i++) ids.push(sigId());
                    for (const id of ids) reg(id, t.nine ? 'nine' : 'two');
                    if (n === 1) attach(`s${ids[0]}`, () => makeDep('bit1', ids, 1), name, 'wire', 1, 'bit', ids);
                    else attach(`v${ids[0]}-${ids[n - 1]}`, () => makeDep('bits', ids, n), `${name}[${t.range!.left}:${t.range!.right}]`, 'wire', n, 'vec', ids);
                    break;
                }
                case 'record':
                    wb.openScope(name, 'vhdl_record');
                    for (const [fname, ftid] of t.fields) addVar(strings[fname] ?? '', ftid);
                    wb.closeScope();
                    break;
                case 'array': {
                    const dims = t.ranges.map(x => (x ? rangeIndices(x) : []));
                    if (dims.reduce((a, d) => a * d.length, 1) > 1 << 20) throw bad('array too large');
                    const walk = (nm: string, level: number) => {
                        wb.openScope(nm, 'vhdl_array');
                        for (const i of dims[level]) {
                            if (level + 1 < dims.length) walk(`[${i}]`, level + 1);
                            else addVar(`[${i}]`, t.elem);
                        }
                        wb.closeScope();
                    };
                    walk(name, 0);
                    break;
                }
                default: throw bad('signal of an unsupported type');
            }
        };

        for (;;) {
            const kind = r.u8();
            if (kind === 0) break;
            if (kind === 15) { wb.closeScope(); continue; }
            if (kind === 13) { r.uleb(); continue; }
            if (kind === 3 || kind === 4 || kind === 5 || kind === 6 || kind === 7 || kind === 14) {
                let name = strings[r.uleb()] ?? '';
                if (kind === 5) {
                    const t = ty.concrete(r.uleb() - 1);
                    let v: string;
                    if (t.k === 'nine' || t.k === 'bit' || t.k === 'enum') v = String(r.u8());
                    else if (t.k === 'i32' || t.k === 'i64') v = String(r.sleb());
                    else if (t.k === 'f64') v = String(r.f64());
                    else throw bad('generate iterator type');
                    name = `${name}(${v})`;
                }
                wb.openScope(name, SCOPE_NAMES[kind]);
                continue;
            }
            if (kind >= 16 && kind <= 21) {
                const name = strings[r.uleb()] ?? '';
                const tid = r.uleb() - 1;
                if (tid < 0 || tid >= ty.list.length) throw bad('type id');
                addVar(name, tid);
                if (++vars > declared) throw bad('more variables than declared');
                continue;
            }
            throw bad(`hierarchy entry ${kind}`);
        }
    }

    // ── value changes ──
    const state: Array<number | bigint | undefined> = new Array(maxSig + 1);
    const dirty = new Set<Dep>();
    let time = 0, startTime = 0, sawTime = false, alive = true;

    const valueOf = (d: Dep): string | number | null => {
        switch (d.kind) {
            case 'bit1': {
                const c = state[d.ids[0]];
                return c === undefined ? null : (c as number);
            }
            case 'bits': {
                let s = '';
                for (const id of d.ids) { const c = state[id]; s += c === undefined ? 'x' : String.fromCharCode(c as number); }
                return s;
            }
            case 'enum': {
                const c = state[d.ids[0]];
                return c === undefined ? null : (d.lits![c as number] ?? String(c));
            }
            case 'int': {
                const c = state[d.ids[0]];
                return c === undefined ? null : bitString(c, d.width);
            }
            default: {
                const c = state[d.ids[0]];
                return c === undefined ? null : String(c);
            }
        }
    };

    const flush = () => {
        for (const d of dirty) {
            const v = valueOf(d);
            if (v === null) continue;
            const key = typeof v === 'number' ? String.fromCharCode(v) : v;
            if (key === d.last && d.wave.n > 0) continue;
            d.last = key;
            if (!wb.push(d.wave, time, v)) { alive = false; break; }
        }
        dirty.clear();
    };

    const readSignal = (id: number) => {
        const t = sigTypes[id];
        if (t === undefined) throw bad(`signal ${id} has no type`);
        switch (t) {
            case 'nine': { const v = r.u8(); state[id] = NINE.charCodeAt(v) || 120; break; }
            case 'two': state[id] = 48 + (r.u8() & 1); break;
            case 'u8': state[id] = r.u8(); break;
            case 'leb': state[id] = r.sleb(); break;
            default: state[id] = r.f64();
        }
        const ds = byId[id];
        if (ds) for (const d of ds) dirty.add(d);
    };

    try {
        while (alive && !r.eof) {
            const tag = r.tag();
            if (tag === 'SNP\0') {
                r.need(12);
                r.u32();
                time = r.i64();
                if (!sawTime) { startTime = time; sawTime = true; }
                for (let id = 1; id <= maxSig; id++) if (sigTypes[id] !== undefined) readSignal(id);
                flush();
                if (r.tag() !== 'ESN\0') throw bad('snapshot end');
            } else if (tag === 'CYC\0') {
                time = r.i64();
                if (!sawTime) { startTime = time; sawTime = true; }
                for (;;) {
                    let pos = 0;
                    for (;;) {
                        const delta = r.uleb();
                        if (delta === 0) break;
                        pos += delta;
                        if (pos > maxSig) throw bad('signal index');
                        readSignal(pos);
                    }
                    flush();
                    if (!alive) break;
                    const dt = r.slebNum();
                    if (dt < 0) break;
                    time += dt;
                }
                if (alive && r.tag() !== 'ECY\0') throw bad('cycle end');
            } else if (tag === 'DIR\0') {
                r.need(8);
                r.u32();
                const n = r.u32();
                r.p += 8 * n;
                r.tag();
            } else if (tag === 'TAI\0') {
                break;
            } else throw bad(`section ${JSON.stringify(tag)}`);
        }
    } catch (e) {
        // A dump cut short (a simulation still running) keeps the changes read so far.
        if (!(e instanceof VcdError) || wb.file.changeCount === 0) throw e;
    }
    return wb.finish(startTime, time);
}
