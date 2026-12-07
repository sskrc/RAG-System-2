// GTKWave FST reader. The layout follows GTKWave's block description and the BSD-3
// fst-reader / wellen crates: a header (329 bytes), a geometry block (one length per
// signal handle), the hierarchy (zlib / LZ4 / double LZ4), and value-change sections, each
// holding a frame (every signal's value at the section start), per-signal packed chains
// addressed by an offset table (alias 1 / alias 2 forms), and a time table at its end.
// The result is the same `VcdFile` the text parser builds.

import { gunzipSync, inflateSync, unzlibSync } from 'fflate';
import { lz4Block } from '../gameData/codec';
import { boundedCount } from '../../Common/parseLimits';
import { VcdError, type VcdFile, type Wave, type WaveKind } from './vcdParser';
import { WaveBuilder, timescaleFromExponent } from './waveBuilder';

const HEADER_LEN = 329;
/** Most bytes a decompressed block may grow to; a count read from the file is only ever this large. */
const MAX_BLOCK = 1 << 30;

/** An FST file, whole or inside GTKWave's gzip wrapper: a header block (0) of 329 bytes, or the wrapper block (254). */
export function looksLikeFst(head: Uint8Array): boolean {
    if (head.length < 9) return false;
    if (head[0] === 254) return true;
    if (head[0] !== 0) return false;
    return head[1] === 0 && head[2] === 0 && head[3] === 0 && head[4] === 0 && head[5] === 0 && head[6] === 0 && head[7] === 1 && head[8] === 0x49;
}

const BLOCK = { Header: 0, VcData: 1, Blackout: 2, Geometry: 3, Hierarchy: 4, VcDataDynAlias: 5, HierarchyLz4: 6, HierarchyLz4Duo: 7, VcDataDynAlias2: 8, GzWrapper: 254, Skip: 255 } as const;

const VAR_TYPES = ['event', 'integer', 'parameter', 'real', 'real_parameter', 'reg', 'supply0', 'supply1', 'time', 'tri', 'triand', 'trior', 'trireg', 'tri0', 'tri1', 'wand', 'wire', 'wor', 'port', 'sparray', 'realtime', 'string', 'bit', 'logic', 'int', 'shortint', 'longint', 'byte', 'enum', 'shortreal'];
const REAL_VARS = new Set([3, 4, 20, 29]);
const SCOPE_TYPES = ['module', 'task', 'function', 'begin', 'fork', 'generate', 'struct', 'union', 'class', 'interface', 'package', 'program', 'vhdl_architecture', 'vhdl_procedure', 'vhdl_function', 'vhdl_record', 'vhdl_process', 'vhdl_block', 'vhdl_for_generate', 'vhdl_if_generate', 'vhdl_generate', 'vhdl_package', 'sv_array'];
const SCALAR = 'xzhuwl-?';

const DOUBLE_TEST = 2.718281828459045;

class Reader {
    constructor(readonly b: Uint8Array, public p = 0) {}
    u8() { return this.b[this.p++]; }
    /** Unsigned LEB128 as a double (exact to 2^53). */
    varint(): number {
        let r = 0, mul = 1;
        for (let i = 0; i < 10; i++) {
            const c = this.b[this.p++];
            if (c === undefined) throw new VcdError('BAD_HEADER', 'truncated varint');
            r += (c & 0x7f) * mul;
            if (!(c & 0x80)) return r;
            mul *= 128;
        }
        throw new VcdError('BAD_HEADER', 'varint');
    }
    cstr(max = 1 << 20): string {
        const s = this.p;
        let e = s;
        while (e < this.b.length && this.b[e] !== 0 && e - s < max) e++;
        const out = new TextDecoder().decode(this.b.subarray(s, e));
        this.p = e + 1;
        return out;
    }
}

const be64 = (b: Uint8Array, o: number): number => {
    if (o + 8 > b.length) throw new VcdError('BAD_HEADER', 'truncated');
    return (b[o] * 2 ** 24 + (b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3])) * 2 ** 32 + (b[o + 4] * 2 ** 24 + (b[o + 5] << 16 | b[o + 6] << 8 | b[o + 7]));
};

/** zlib stream of `ulen` bytes (stored raw when the two lengths match and `rawIfEqual`). */
function unz(src: Uint8Array, ulen: number, rawIfEqual: boolean): Uint8Array {
    if (ulen > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'block too large');
    if (rawIfEqual && src.length === ulen) return src;
    return unzlibSync(src, { out: new Uint8Array(ulen) });
}

// ───────────────────────── FastLZ (levels 1 and 2) ─────────────────────────

function fastlz(src: Uint8Array, ulen: number): Uint8Array {
    if (ulen > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'block too large');
    const out = new Uint8Array(ulen);
    const level = (src[0] >> 5) + 1;
    let ip = 0, op = 0;
    const copy = (start: number, len: number) => {
        if (start < 0 || op + len > ulen) throw new VcdError('BAD_HEADER', 'corrupt FastLZ');
        for (let i = 0; i < len; i++) out[op++] = out[start + i];
    };
    const lit = (b0: number) => {
        const run = b0 + 1;
        if (ip + run > src.length || op + run > ulen) throw new VcdError('BAD_HEADER', 'corrupt FastLZ');
        out.set(src.subarray(ip, ip + run), op);
        ip += run; op += run;
    };
    if (level === 1) {
        while (ip < src.length && op < ulen) {
            const b0 = src[ip++];
            if (b0 >= 32) {
                let len = (b0 >> 5) + 2;
                let start = op - 256 * (b0 & 31) - 1;
                if (len === 9) len += src[ip++];
                start -= src[ip++];
                copy(start, len);
            } else lit(b0);
        }
    } else if (level === 2) {
        let b0 = src[ip++] & 0x1f;
        for (;;) {
            if (b0 >= 32) {
                let len = (b0 >> 5) + 2;
                let start = op - 256 * (b0 & 31) - 1;
                if (len === 9) { let code: number; do { code = src[ip++]; len += code; } while (code === 255 && ip < src.length); }
                const oc = src[ip++];
                start -= oc;
                if (oc === 255 && (b0 & 0x1f) === 31) {
                    const hi = src[ip++] << 8;
                    start = op - (hi + src[ip++]) - 8191 - 1;
                }
                copy(start, len);
            } else lit(b0);
            if (ip >= src.length || op >= ulen) break;
            b0 = src[ip++];
        }
    } else throw new VcdError('BAD_HEADER', `FastLZ level ${level}`);
    return out;
}

// ───────────────────────── blocks ─────────────────────────

interface Sig { len: number; real: boolean; string: boolean }

interface Section { body: number; end: number; kind: number }

function unwrap(b: Uint8Array): Uint8Array {
    if (b[0] !== BLOCK.GzWrapper) return b;
    const ulen = be64(b, 9);
    if (be64(b, 1) === 0) throw new VcdError('BAD_HEADER', 'unfinished gzip wrapper');
    if (ulen > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'block too large');
    try {
        return gunzipSync(b.subarray(17), { out: new Uint8Array(ulen) });
    } catch {
        return inflateSync(b.subarray(17 + 10), { out: new Uint8Array(ulen) });
    }
}

function hierarchyBytes(b: Uint8Array, s: Section): Uint8Array {
    const body = s.body;
    const len = be64(b, body), ulen = be64(b, body + 8);
    const data = b.subarray(body + 16, body + len);
    if (ulen > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'block too large');
    if (s.kind === BLOCK.Hierarchy) return inflateSync(data.subarray(10), { out: new Uint8Array(ulen) });
    if (s.kind === BLOCK.HierarchyLz4) return lz4Block(data, ulen);
    const r = new Reader(data);
    const l1 = r.varint();
    if (l1 > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'block too large');
    return lz4Block(lz4Block(data.subarray(r.p), l1), ulen);
}

export function parseFst(input: Uint8Array): VcdFile {
    const b = unwrap(input);
    if (b.length < 9 + HEADER_LEN) throw new VcdError('NOT_VCD', 'short FST');
    // ── block directory ──
    let header = -1, geometry = -1;
    let hier: Section | null = null;
    const data: Section[] = [];
    for (let pos = 0; pos < b.length;) {
        const kind = b[pos];
        if (pos + 9 > b.length) break;
        const len = be64(b, pos + 1);
        const body = pos + 1;
        const end = body + len;
        if (kind === BLOCK.Skip && len === 0) break;
        if (kind === BLOCK.Header) header = body;
        else if (kind === BLOCK.Geometry) geometry = body;
        else if (kind === BLOCK.Hierarchy || kind === BLOCK.HierarchyLz4 || kind === BLOCK.HierarchyLz4Duo) hier = { body, end, kind };
        else if (kind === BLOCK.VcData || kind === BLOCK.VcDataDynAlias || kind === BLOCK.VcDataDynAlias2) data.push({ body, end: Math.min(end, b.length), kind });
        else if (kind > BLOCK.VcDataDynAlias2 && kind !== BLOCK.Skip && kind !== BLOCK.GzWrapper) throw new VcdError('NOT_VCD', `block type ${kind}`);
        if (len < 8) break;
        pos = end;
    }
    if (header < 0) throw new VcdError('NOT_VCD', 'no header block');
    if (!hier) throw new VcdError('BAD_HEADER', 'no hierarchy block');

    // ── header ──
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let le = true;
    if (dv.getFloat64(header + 24, true) !== DOUBLE_TEST) {
        if (dv.getFloat64(header + 24, false) === DOUBLE_TEST) le = false;
        else throw new VcdError('BAD_HEADER', 'float byte order');
    }
    const startTime = be64(b, header + 8), endTime = be64(b, header + 16);
    const exponent = dv.getInt8(header + 72);
    const cs = (o: number, n: number) => {
        let e = o;
        while (e < o + n && b[e]) e++;
        return new TextDecoder().decode(b.subarray(o, e)).trim();
    };

    const wb = new WaveBuilder();
    wb.file.version = cs(header + 73, 128);
    wb.file.date = cs(header + 201, 119);
    wb.file.timescale = timescaleFromExponent(exponent);

    // ── hierarchy, then signal geometry (rebuilt from the hierarchy when the block is missing) ──
    const hb = hierarchyBytes(b, hier);
    const hr = new Reader(hb);
    const handles: number[] = []; // handle index (1-based) -> var type of its first declaration
    const handleReal: boolean[] = [];
    const handleWidth: number[] = [];
    let handleCount = 0;
    while (hr.p < hb.length) {
        const tag = hr.u8();
        if (tag === 254) {
            const type = SCOPE_TYPES[hr.u8()] ?? 'module';
            const name = hr.cstr();
            hr.cstr();
            wb.openScope(name, type);
        } else if (tag === 255) wb.closeScope();
        else if (tag <= 29) {
            hr.u8();
            const name = hr.cstr();
            let width = hr.varint();
            const alias = hr.varint();
            if (tag === 18) width = Math.max(1, Math.floor((width - 2) / 3));
            let handle = alias;
            if (alias === 0) {
                handle = ++handleCount;
                handles[handle] = tag;
                handleReal[handle] = REAL_VARS.has(tag);
                handleWidth[handle] = width;
            }
            const isReal = REAL_VARS.has(tag) || tag === 21;
            const kind: WaveKind = isReal ? 'real' : width <= 1 ? 'bit' : 'vec';
            wb.addVar(VAR_TYPES[tag], isReal ? 64 : width, String(handle), name, kind);
        } else if (tag === 252) {
            const at = hr.u8();
            const sub = hr.u8();
            if (at === 0 && (sub === 4 || sub === 5)) { hr.varint(); hr.u8(); } else hr.cstr();
            hr.varint();
        } else if (tag === 253) { /* attribute end */ } else throw new VcdError('BAD_HEADER', `hierarchy entry ${tag}`);
    }

    const sigs: Sig[] = [];
    if (geometry >= 0) {
        const len = be64(b, geometry), ulen = be64(b, geometry + 8), n = be64(b, geometry + 16);
        const g = new Reader(unz(b.subarray(geometry + 24, geometry + len), ulen, true));
        for (let i = 0; i < boundedCount(n, ulen, 1 << 26); i++) {
            const v = g.varint();
            sigs.push(v === 0 ? { len: 8, real: true, string: false } : v === 0xffffffff ? { len: 0, real: false, string: true } : { len: v, real: false, string: false });
        }
    } else {
        for (let h = 1; h <= handleCount; h++) sigs.push(handleReal[h] ? { len: 8, real: true, string: false } : handles[h] === 21 ? { len: 0, real: false, string: true } : { len: handleWidth[h], real: false, string: false });
    }

    // ── value changes ──
    let first = true;
    for (const s of data) {
        if (!readSection(b, s, sigs, wb, le, first)) break;
        first = false;
    }
    return wb.finish(startTime, endTime);
}

function readSection(b: Uint8Array, s: Section, sigs: Sig[], wb: WaveBuilder, le: boolean, isFirst: boolean): boolean {
    const start = be64(b, s.body + 8);
    const secLen = s.end - s.body;
    // time table: [data][uncompressed u64][compressed u64][count u64] at the end
    const tt = s.end - 24;
    const tUlen = be64(b, tt), tClen = be64(b, tt + 8), tCount = be64(b, tt + 16);
    if (tClen > secLen || tUlen > MAX_BLOCK) throw new VcdError('BAD_HEADER', 'time table');
    const tr = new Reader(unz(b.subarray(tt - tClen, tt), tUlen, true));
    const times: number[] = [];
    let acc = 0;
    for (let i = 0; i < boundedCount(tCount, tUlen, 1 << 26); i++) { acc += tr.varint(); times.push(acc); }

    // frame
    const fr = new Reader(b, s.body + 32);
    const fUlen = fr.varint(), fClen = fr.varint(), fMax = fr.varint();
    const frameAt = fr.p;
    const vcAt = frameAt + fClen;
    if (isFirst && (times.length === 0 || times[0] > start)) {
        const frame = new Reader(unz(b.subarray(frameAt, vcAt), fUlen, true));
        const n = Math.min(sigs.length, fMax);
        for (let i = 0; i < n; i++) {
            const sg = sigs[i];
            const w = wb.wave(String(i + 1));
            if (sg.string) continue;
            if (sg.real) {
                const v = new DataView(frame.b.buffer, frame.b.byteOffset + frame.p, 8).getFloat64(0, le);
                frame.p += 8;
                if (w && !wb.push(w, start, String(v))) return false;
            } else {
                const val = frame.b.subarray(frame.p, frame.p + sg.len);
                frame.p += sg.len;
                if (w && !wb.push(w, start, w.bits ? val[val.length - 1] | 32 : latin(val))) return false;
            }
        }
    }

    // chain table and packed per-signal data
    const vr = new Reader(b, vcAt);
    const maxHandle = vr.varint();
    const vcStart = vr.p;
    const pack = String.fromCharCode(b[vcStart]);
    const chainLenAt = tt - tClen - 8;
    const chainLen = be64(b, chainLenAt);
    const chainStart = chainLenAt - chainLen;
    if (chainStart < vcStart || chainLen > secLen) throw new VcdError('BAD_HEADER', 'chain table');
    const lastEntry = chainStart - vcStart;
    const table = new Array<{ off: number; len: number } | number | null>(boundedCount(maxHandle, secLen * 8, 1 << 26)).fill(null);
    readChain(b.subarray(chainStart, chainStart + chainLen), table, lastEntry, s.kind === BLOCK.VcDataDynAlias2);

    for (let i = 0; i < table.length; i++) {
        let ent = table[i];
        if (ent === null) continue;
        if (typeof ent === 'number') {
            const t = table[ent];
            if (t === null || typeof t === 'number') continue;
            ent = t;
        }
        if (i >= sigs.length) continue;
        const w = wb.wave(String(i + 1));
        if (!w) continue;
        const at = vcStart + ent.off;
        const pr = new Reader(b, at);
        const ulen = pr.varint();
                const src = b.subarray(pr.p, at + ent.len);
        let bytes: Uint8Array;
        if (ulen === 0) bytes = src;
        else if (pack === '4') bytes = lz4Block(src, boundedCount(ulen, MAX_BLOCK, MAX_BLOCK));
        else if (pack === 'F') bytes = fastlz(src, ulen);
        else bytes = unz(src, ulen, false);
        if (!decodeSignal(bytes, sigs[i], w, times, wb, le)) return false;
    }
    return true;
}

const latin = (v: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < v.length; i++) s += String.fromCharCode(v[i]);
    return s;
};

function readChain(chain: Uint8Array, table: Array<{ off: number; len: number } | number | null>, last: number, v2: boolean) {
    const n = table.length;
    let idx = 0, off = 0, prevIdx = 0, prevAlias = 0;
    const r = new Reader(chain);
    const close = (newOff: number) => {
        if (off) table[prevIdx] = { off, len: newOff - off };
    };
    while (r.p < chain.length && idx <= n) {
        if (v2) {
            const kind = chain[r.p];
            if (kind & 1) {
                // signed LEB128, shifted right by one
                let res = 0, mul = 1, c = 0, i = 0;
                do { c = chain[r.p++]; res += (c & 0x7f) * mul; mul *= 128; i++; } while ((c & 0x80) && i < 10 && r.p < chain.length);
                if (c & 0x40) res -= mul;
                const sh = Math.floor(res / 2);
                if (sh > 0) {
                    const newOff = off + sh;
                    close(newOff);
                    off = newOff; prevIdx = idx;
                    idx++;
                } else if (sh < 0) { prevAlias = -sh - 1; if (idx < n) table[idx] = prevAlias; idx++; } else { if (idx < n) table[idx] = prevAlias; idx++; }
            } else idx += Math.floor(r.varint() / 2);
        } else {
            const raw = r.varint();
            if (raw === 0) { const a = r.varint() - 1; if (idx < n) table[idx] = a; idx++; }
            else if (raw % 2 === 1) {
                const newOff = off + Math.floor(raw / 2);
                close(newOff);
                off = newOff; prevIdx = idx;
                idx++;
            } else idx += Math.floor(raw / 2);
        }
    }
    if (off && prevIdx < n) table[prevIdx] = { off, len: last - off };
}

function decodeSignal(bytes: Uint8Array, sg: Sig, w: Wave, times: number[], wb: WaveBuilder, le: boolean): boolean {
    const r = new Reader(bytes);
    let ti = 0;
    const bytesView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (r.p < bytes.length) {
        const vli = r.varint();
        let value: string | number;
        if (sg.len === 1) {
            const two = vli % 2 === 0;
            ti += Math.floor(vli / (two ? 4 : 16));
            const code = two ? 48 + (Math.floor(vli / 2) % 2) : SCALAR.charCodeAt(Math.floor(vli / 2) % 8);
            value = w.bits ? (code === 63 ? 120 : code) : String.fromCharCode(code === 63 ? 120 : code);
        } else if (sg.string) {
            ti += Math.floor(vli / 2);
            const n = r.varint();
            value = latin(bytes.subarray(r.p, r.p + n));
            r.p += n;
        } else if (sg.real) {
            ti += Math.floor(vli / 2);
            if (r.p + 8 > bytes.length) break;
            value = String(bytesView.getFloat64(r.p, le));
            r.p += 8;
        } else {
            ti += Math.floor(vli / 2);
            if (vli % 2 === 0) {
                const nb = Math.ceil(sg.len / 8);
                if (r.p + nb > bytes.length) break;
                const chars = new Array<string>(sg.len);
                for (let i = 0; i < sg.len; i++) chars[i] = (bytes[r.p + (i >> 3)] >> (7 - (i & 7))) & 1 ? '1' : '0';
                value = chars.join('');
                r.p += nb;
            } else {
                if (r.p + sg.len > bytes.length) break;
                value = latin(bytes.subarray(r.p, r.p + sg.len));
                r.p += sg.len;
            }
            if (w.bits) value = (value as string).charCodeAt((value as string).length - 1) | 32;
        }
        const t = times[ti];
        if (t === undefined) break;
        if (!wb.push(w, t, value)) return false;
    }
    return true;
}
