// Amazon Ion (.ion): the binary encoding (a 4-byte version marker, then typed values whose first byte is
// type<<4 | length) and the text encoding (JSON-like, with annotations, symbols, timestamps, decimals,
// blobs). Symbols are read through the local symbol table a stream declares; ones that cannot be
// resolved (a shared table this file does not carry) show as `$id`.

import { BinaryJsonError, ByteReader, Special, Tagged, fit, newRecord } from './common';

/** The system symbols, ids 1 to 9. */
const SYSTEM_SYMBOLS = ['$ion', '$ion_1_0', '$ion_symbol_table', 'name', 'version', 'imports', 'symbols', 'max_id', '$ion_shared_symbol_table'];
const BVM = [0xe0, 0x01, 0x00, 0xea];
const NULL_NAMES = ['null', 'bool', 'int', 'int', 'float', 'decimal', 'timestamp', 'symbol', 'string', 'clob', 'blob', 'list', 'sexp', 'struct'];

const isIonBinary = (b: Uint8Array): boolean => b.length >= 4 && BVM.every((v, i) => b[i] === v);

class IonBinary {
    symbols: string[] = [...SYSTEM_SYMBOLS];
    constructor(readonly r: ByteReader) { }

    private varUInt(): number {
        let v = 0;
        for (let i = 0; i < 8; i++) {
            const b = this.r.u8();
            v = v * 128 + (b & 0x7f);
            if (b & 0x80) return v;
        }
        throw new BinaryJsonError('badCount');
    }

    private varInt(): { value: number; negative: boolean } {
        let b = this.r.u8();
        const negative = (b & 0x40) !== 0;
        let v = b & 0x3f;
        while (!(b & 0x80)) {
            b = this.r.u8();
            v = v * 128 + (b & 0x7f);
            if (v > Number.MAX_SAFE_INTEGER) throw new BinaryJsonError('badCount');
        }
        return { value: negative ? -v : v, negative };
    }

    private uintOf(bytes: Uint8Array): bigint {
        let v = 0n;
        for (const b of bytes) v = (v << 8n) | BigInt(b);
        return v;
    }

    /** A sign-and-magnitude Int (decimal coefficients). */
    private signedOf(bytes: Uint8Array): bigint {
        if (bytes.length === 0) return 0n;
        const neg = (bytes[0] & 0x80) !== 0;
        const copy = bytes.slice();
        copy[0] &= 0x7f;
        const v = this.uintOf(copy);
        return neg ? -v : v;
    }

    private symbol(id: number): string {
        return this.symbols[id] ?? `$${id}`;
    }

    private length(low: number): number {
        const n = low === 14 ? this.varUInt() : low;
        this.r.count(n);
        return n;
    }

    private decimal(bytes: Uint8Array): Special {
        if (bytes.length === 0) return new Special('decimal', '0d0');
        const sub = new ByteReader(bytes);
        const exp = new IonBinary(sub).varInt();
        const coef = this.signedOf(bytes.subarray(sub.pos));
        const negZero = coef === 0n && bytes.length > sub.pos && (bytes[sub.pos] & 0x80) !== 0;
        return new Special('decimal', `${negZero ? '-' : ''}${coef}d${exp.value}`);
    }

    private timestamp(bytes: Uint8Array): Special {
        const sub = new ByteReader(bytes);
        const p = new IonBinary(sub);
        const offset = p.varInt();
        const year = p.varUInt();
        const part = (): number | null => (sub.done ? null : p.varUInt());
        const month = part(), day = part(), hour = part(), minute = part(), second = part();
        const two = (n: number) => String(n).padStart(2, '0');
        let s = String(year).padStart(4, '0');
        if (month !== null) s += `-${two(month)}`;
        if (day !== null) s += `-${two(day)}`;
        if (hour !== null && minute !== null) {
            s += `T${two(hour)}:${two(minute)}`;
            if (second !== null) {
                s += `:${two(second)}`;
                if (!sub.done) {
                    const exp = p.varInt().value;
                    const coef = this.signedOf(bytes.subarray(sub.pos));
                    if (exp < 0 && coef >= 0n) s += `.${String(coef).padStart(-exp, '0').slice(0, -exp)}`;
                }
            }
            if (offset.value === 0) s += offset.negative ? '-00:00' : 'Z';
            else s += `${offset.value < 0 ? '-' : '+'}${two(Math.floor(Math.abs(offset.value) / 60))}:${two(Math.abs(offset.value) % 60)}`;
        }
        return new Special('timestamp', s);
    }

    /** The next value. `skip` is returned for a NOP pad. */
    value(depth: number): unknown {
        this.r.node(depth);
        const tag = this.r.u8();
        const type = tag >> 4;
        const low = tag & 15;
        if (type === 0) {
            if (low === 15) return null;
            this.r.bytes(this.length(low));
            return SKIP;
        }
        if (low === 15 && type !== 1) return new Special(`null.${NULL_NAMES[type]}`, '');
        switch (type) {
            case 1: return low === 15 ? new Special('null.bool', '') : low > 1 ? (() => { throw new BinaryJsonError('badByte'); })() : low === 1;
            case 2: return fit(this.uintOf(this.r.bytes(this.length(low))));
            case 3: { const n = this.length(low); if (n === 0) throw new BinaryJsonError('badByte'); return fit(-this.uintOf(this.r.bytes(n))); }
            case 4: {
                if (low === 0) return 0;
                if (low === 4) return this.r.f32();
                if (low === 8) return this.r.f64();
                throw new BinaryJsonError('badByte');
            }
            case 5: return this.decimal(this.r.bytes(this.length(low)));
            case 6: return this.timestamp(this.r.bytes(this.length(low)));
            case 7: return this.symbol(Number(this.uintOf(this.r.bytes(this.length(low)))));
            case 8: return this.r.text(this.length(low));
            case 9: return this.r.bytes(this.length(low));
            case 10: return this.r.bytes(this.length(low));
            case 11: case 12: return this.list(this.length(low), depth);
            case 13: return this.struct(low === 1 ? this.varUInt() : this.length(low), depth);
            case 14: return this.annotated(this.length(low), depth);
            default: throw new BinaryJsonError('badByte');
        }
    }

    private list(n: number, depth: number): unknown[] {
        const end = this.r.pos + n;
        const out: unknown[] = [];
        while (this.r.pos < end) {
            const v = this.value(depth + 1);
            if (v !== SKIP) out.push(v);
        }
        if (this.r.pos !== end) throw new BinaryJsonError('truncated');
        return out;
    }

    private struct(n: number, depth: number): Record<string, unknown> {
        const end = this.r.pos + n;
        const out = newRecord();
        while (this.r.pos < end) {
            const name = this.symbol(this.varUInt());
            const v = this.value(depth + 1);
            if (v === SKIP) continue;
            // A repeated field name is legal; keep each value.
            const had = Object.prototype.hasOwnProperty.call(out, name);
            out[had ? `${name}#${Object.keys(out).filter(k => k.startsWith(`${name}#`)).length + 2}` : name] = v;
        }
        if (this.r.pos !== end) throw new BinaryJsonError('truncated');
        return out;
    }

    private annotated(n: number, depth: number): unknown {
        const end = this.r.pos + n;
        const annotLen = this.varUInt();
        const annotEnd = this.r.pos + annotLen;
        if (annotEnd > end) throw new BinaryJsonError('badCount');
        const names: string[] = [];
        while (this.r.pos < annotEnd) names.push(this.symbol(this.varUInt()));
        const v = this.value(depth + 1);
        this.r.pos = end;
        return v === SKIP ? SKIP : new Tagged(names.join('::'), v);
    }

    /** Local symbol table updates a top-level struct annotated `$ion_symbol_table` makes. */
    private applyTable(v: unknown): boolean {
        if (!(v instanceof Tagged) || !String(v.tag).split('::').includes('$ion_symbol_table')) return false;
        const body = v.value as Record<string, unknown> | null;
        const syms = body && typeof body === 'object' ? body.symbols : null;
        const append = body && typeof body === 'object' && body.imports === '$ion_symbol_table';
        if (!append) this.symbols = [...SYSTEM_SYMBOLS];
        if (Array.isArray(syms)) for (const s of syms) this.symbols.push(typeof s === 'string' ? s : `$${this.symbols.length}`);
        return true;
    }

    top(): unknown[] {
        const out: unknown[] = [];
        while (!this.r.done && out.length < 100_000) {
            if (this.r.buf[this.r.pos] === 0xe0) {
                if (!BVM.every((b, i) => this.r.buf[this.r.pos + i] === b)) throw new BinaryJsonError('badByte');
                this.r.pos += 4;
                this.symbols = [...SYSTEM_SYMBOLS];
                continue;
            }
            const v = this.value(0);
            this.r.nodes = 0;
            if (v === SKIP || this.applyTable(v)) continue;
            out.push(v);
        }
        return out;
    }
}

const SKIP = Symbol('nop');

// ---- text ----

const NUMBER = /^[+-]?(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d[\d_]*(?:\.[\d_]*)?(?:[eEdD][+-]?\d+)?)$/;
const TIMESTAMP = /^\d{4}(?:-\d\d(?:-\d\d(?:T(?:\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?)?)?|T)$/;

class IonText {
    pos = 0;
    nodes = 0;
    constructor(readonly s: string) { }

    private ws(): void {
        const s = this.s;
        for (;;) {
            const c = s[this.pos];
            if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f') this.pos++;
            else if (c === '/' && s[this.pos + 1] === '/') { while (this.pos < s.length && s[this.pos] !== '\n') this.pos++; }
            else if (c === '/' && s[this.pos + 1] === '*') {
                const e = s.indexOf('*/', this.pos + 2);
                this.pos = e < 0 ? s.length : e + 2;
            } else return;
        }
    }

    get done(): boolean { this.ws(); return this.pos >= this.s.length; }

    private quoted(q: string): string {
        const s = this.s;
        let out = '';
        this.pos++;
        while (this.pos < s.length && s[this.pos] !== q) {
            let c = s[this.pos++];
            if (c === '\\') {
                c = s[this.pos++];
                switch (c) {
                    case 'n': out += '\n'; break;
                    case 't': out += '\t'; break;
                    case 'r': out += '\r'; break;
                    case '0': out += '\0'; break;
                    case 'a': out += '\x07'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'v': out += '\v'; break;
                    case 'x': out += String.fromCharCode(parseInt(s.slice(this.pos, this.pos + 2), 16)); this.pos += 2; break;
                    case 'u': out += String.fromCharCode(parseInt(s.slice(this.pos, this.pos + 4), 16)); this.pos += 4; break;
                    case 'U': out += String.fromCodePoint(parseInt(s.slice(this.pos, this.pos + 8), 16)); this.pos += 8; break;
                    case '\n': break;
                    default: out += c;
                }
            } else out += c;
        }
        if (this.pos >= s.length) throw new BinaryJsonError('truncated');
        this.pos++;
        return out;
    }

    private longString(): string {
        let out = '';
        while (this.s.startsWith("'''", this.pos)) {
            this.pos += 3;
            while (this.pos < this.s.length && !this.s.startsWith("'''", this.pos)) {
                if (this.s[this.pos] === '\\') { out += this.s[this.pos] + (this.s[this.pos + 1] ?? ''); this.pos += 2; } else out += this.s[this.pos++];
            }
            if (this.pos >= this.s.length) throw new BinaryJsonError('truncated');
            this.pos += 3;
            this.ws();
        }
        return out.replace(/\\(.)/g, (_, c: string) => ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[c] ?? c);
    }

    private word(): string {
        const m = /^[A-Za-z0-9_$.+-]+(?::\d[A-Za-z0-9_$.+-]*)*/.exec(this.s.slice(this.pos, this.pos + 400));
        if (!m) throw new BinaryJsonError('badByte');
        this.pos += m[0].length;
        return m[0];
    }

    private bareValue(w: string): unknown {
        if (w === 'true') return true;
        if (w === 'false') return false;
        if (w === 'null') return null;
        if (w === 'nan' || w === '+inf' || w === '-inf') return w === 'nan' ? NaN : w === '+inf' ? Infinity : -Infinity;
        if (w.startsWith('null.')) return new Special(w, '');
        if (TIMESTAMP.test(w)) return new Special('timestamp', w);
        if (NUMBER.test(w)) {
            const t = w.replace(/_/g, '');
            if (/^[+-]?0[xX]/.test(t)) return fit(BigInt(t.replace(/^\+/, '').replace(/^-0x/i, '-0x')));
            if (/^[+-]?0[bB]/.test(t)) return fit(t.startsWith('-') ? -BigInt(t.slice(1)) : BigInt(t.replace(/^\+/, '')));
            if (/[dD]/.test(t) || (/\./.test(t) && !/[eE]/.test(t))) return new Special('decimal', t);
            if (/[eE]|\./.test(t)) return Number(t);
            const n = BigInt(t.replace(/^\+/, ''));
            return fit(n);
        }
        return w;
    }

    value(depth: number): unknown {
        if (depth > 128) throw new BinaryJsonError('tooDeep');
        if (++this.nodes > 2_000_000) throw new BinaryJsonError('tooLarge');
        this.ws();
        const s = this.s;
        const c = s[this.pos];
        if (c === undefined) throw new BinaryJsonError('truncated');
        const annotations: string[] = [];
        let v: unknown;
        for (;;) {
            this.ws();
            const ch = s[this.pos];
            if (ch === '"') { v = this.quoted('"'); }
            else if (s.startsWith("'''", this.pos)) { v = this.longString(); }
            else if (ch === "'") {
                const text = this.quoted("'");
                this.ws();
                if (s.startsWith('::', this.pos)) { this.pos += 2; annotations.push(text); continue; }
                v = text;
            } else if (ch === '{' && s[this.pos + 1] === '{') { v = this.lob(); }
            else if (ch === '{') { v = this.struct(depth); }
            else if (ch === '[') { v = this.seq(']', depth); }
            else if (ch === '(') { v = this.seq(')', depth); }
            else {
                const w = this.word();
                if (s.startsWith('::', this.pos)) { this.pos += 2; annotations.push(w); continue; }
                v = this.bareValue(w);
            }
            break;
        }
        return annotations.length ? new Tagged(annotations.join('::'), v) : v;
    }

    private lob(): Uint8Array | string {
        this.pos += 2;
        const e = this.s.indexOf('}}', this.pos);
        if (e < 0) throw new BinaryJsonError('truncated');
        const body = this.s.slice(this.pos, e).trim();
        this.pos = e + 2;
        if (body.startsWith('"') || body.startsWith("'")) return body.slice(body.startsWith("'''") ? 3 : 1, body.endsWith("'''") ? -3 : -1);
        const bin = atob(body.replace(/\s+/g, ''));
        return Uint8Array.from(bin, ch => ch.charCodeAt(0));
    }

    private seq(close: string, depth: number): unknown[] {
        this.pos++;
        const out: unknown[] = [];
        for (;;) {
            this.ws();
            if (this.pos >= this.s.length) throw new BinaryJsonError('truncated');
            if (this.s[this.pos] === close) { this.pos++; return out; }
            if (close === ']' && this.s[this.pos] === ',') { this.pos++; continue; }
            if (close === ')' && /[!#%&*+\-/;<=>?@^`|~]/.test(this.s[this.pos]) && !/[+-]\d/.test(this.s.slice(this.pos, this.pos + 2))) {
                let e = this.pos;
                while (e < this.s.length && /[!#%&*+\-/;<=>?@^`|~.]/.test(this.s[e])) e++;
                out.push(this.s.slice(this.pos, e));
                this.pos = e;
                continue;
            }
            out.push(this.value(depth + 1));
        }
    }

    private struct(depth: number): Record<string, unknown> {
        this.pos++;
        const out = newRecord();
        for (;;) {
            this.ws();
            if (this.pos >= this.s.length) throw new BinaryJsonError('truncated');
            const c = this.s[this.pos];
            if (c === '}') { this.pos++; return out; }
            if (c === ',') { this.pos++; continue; }
            let name: string;
            if (c === '"') name = this.quoted('"');
            else if (this.s.startsWith("'''", this.pos)) name = this.longString();
            else if (c === "'") name = this.quoted("'");
            else {
                const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(this.s.slice(this.pos, this.pos + 400));
                if (!m) throw new BinaryJsonError('badByte');
                name = m[0];
                this.pos += name.length;
            }
            this.ws();
            if (this.s[this.pos] !== ':') throw new BinaryJsonError('badByte');
            this.pos++;
            const v = this.value(depth + 1);
            out[Object.prototype.hasOwnProperty.call(out, name) ? `${name}#2` : name] = v;
        }
    }
}

export function readIon(bytes: Uint8Array): { value: unknown; count: number; damaged: boolean } {
    let items: unknown[] = [];
    let damaged = false;
    if (isIonBinary(bytes)) {
        const r = new ByteReader(bytes);
        const dec = new IonBinary(r);
        try { items = dec.top(); } catch (e) {
            // Whatever came before the break is kept: `top` has no partial result, so read again value by value.
            const again = new IonBinary(new ByteReader(bytes));
            again.r.pos = 4;
            try {
                while (!again.r.done) {
                    const v = again.value(0);
                    if (v !== SKIP) items.push(v);
                }
            } catch { /* the break */ }
            if (items.length === 0) throw e;
            damaged = true;
        }
    } else {
        const text = new TextDecoder('utf-8').decode(bytes);
        const p = new IonText(text);
        try {
            while (!p.done && items.length < 100_000) {
                const v = p.value(0);
                p.nodes = 0;
                if (v === '$ion_1_0') continue;
                items.push(v);
            }
        } catch (e) {
            if (items.length === 0) throw e;
            damaged = true;
        }
    }
    return { value: items.length === 1 ? items[0] : items, count: items.length, damaged };
}
