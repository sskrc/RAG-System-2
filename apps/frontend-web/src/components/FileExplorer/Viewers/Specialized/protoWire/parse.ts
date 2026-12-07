// Protocol Buffers binary (.binpb) read without a schema, the way protoscope does: every field is
// (number, wire type, value). The wire type says only how long the value is, so what a
// length-delimited value *is* (text, a nested message, packed numbers, raw bytes) is a guess, made in
// that order: printable UTF-8 first, then something that parses cleanly as a message, then packed
// varints, then bytes.

import { FormatError } from '../devArtifact/model';

export interface WireNode {
    number: number;
    /** 0 varint, 1 fixed64, 2 length-delimited, 3 group, 5 fixed32. */
    wire: number;
    kind: 'varint' | 'fixed64' | 'fixed32' | 'string' | 'message' | 'packed' | 'bytes' | 'group';
    /** The value as text (empty for a message or group, whose children are the value). */
    value: string;
    /** Other readings of the same bits (signed, zigzag, float, double). */
    alt?: string;
    children?: WireNode[];
}

const MAX_DEPTH = 32;
const MAX_NODES = 300_000;
const MAX_PACKED = 64;

class Reader {
    pos = 0;
    nodes = 0;
    constructor(readonly b: Uint8Array) { }

    varint(): bigint | null {
        let v = 0n;
        let shift = 0n;
        for (let i = 0; i < 10; i++) {
            if (this.pos >= this.b.length) return null;
            const byte = this.b[this.pos++];
            v |= BigInt(byte & 0x7f) << shift;
            if (!(byte & 0x80)) return v;
            shift += 7n;
        }
        return null;
    }
}

const hex = (b: Uint8Array, max = 48): string => {
    let s = '';
    for (let i = 0; i < Math.min(b.length, max); i++) s += b[i].toString(16).padStart(2, '0');
    return b.length > max ? `${s}…` : s;
};

const signed64 = (v: bigint): bigint => BigInt.asIntN(64, v);
const zigzag = (v: bigint): bigint => (v >> 1n) ^ -(v & 1n);

function printable(b: Uint8Array): string | null {
    if (b.length === 0) return null;
    let s: string;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; }
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) ? null : s;
}

function readFields(r: Reader, end: number, depth: number, group: number | null): WireNode[] | null {
    const out: WireNode[] = [];
    while (r.pos < end) {
        if (++r.nodes > MAX_NODES) return null;
        const tag = r.varint();
        if (tag === null) return null;
        const number = Number(tag >> 3n);
        const wire = Number(tag & 7n);
        if (number === 0 || number > 536_870_911) return null;
        if (wire === 4) {
            if (group === number) return out;
            return null;
        }
        if (wire === 0) {
            const v = r.varint();
            if (v === null) return null;
            const s = signed64(v);
            const z = zigzag(v);
            out.push({ number, wire, kind: 'varint', value: v.toString(), alt: v > 1n && (s < 0n || z !== v) ? `${s < 0n ? `signed ${s}` : ''}${s < 0n ? ' · ' : ''}zigzag ${z}` : undefined });
        } else if (wire === 1 || wire === 5) {
            const n = wire === 1 ? 8 : 4;
            if (r.pos + n > end) return null;
            const dv = new DataView(r.b.buffer, r.b.byteOffset + r.pos, n);
            r.pos += n;
            if (wire === 1) {
                const u = dv.getBigUint64(0, true);
                const d = dv.getFloat64(0, true);
                out.push({ number, wire, kind: 'fixed64', value: u.toString(), alt: `${Number.isFinite(d) && Math.abs(d) > 1e-300 && Math.abs(d) < 1e300 ? `double ${d}` : ''}${dv.getBigInt64(0, true) < 0n ? ` · signed ${dv.getBigInt64(0, true)}` : ''}`.replace(/^ · /, '') || undefined });
            } else {
                const u = dv.getUint32(0, true);
                const f = dv.getFloat32(0, true);
                out.push({ number, wire, kind: 'fixed32', value: String(u), alt: `${Number.isFinite(f) && Math.abs(f) > 1e-30 && Math.abs(f) < 1e30 ? `float ${f}` : ''}${dv.getInt32(0, true) < 0 ? ` · signed ${dv.getInt32(0, true)}` : ''}`.replace(/^ · /, '') || undefined });
            }
        } else if (wire === 2) {
            const len = r.varint();
            if (len === null || len > BigInt(end - r.pos)) return null;
            const n = Number(len);
            const body = r.b.subarray(r.pos, r.pos + n);
            const bodyStart = r.pos;
            r.pos += n;
            out.push(guessBytes(r, body, bodyStart, number, depth));
        } else if (wire === 3) {
            if (depth >= MAX_DEPTH) return null;
            const children = readFields(r, end, depth + 1, number);
            if (!children) return null;
            out.push({ number, wire, kind: 'group', value: '', children });
        } else return null;
    }
    return group === null ? out : null;
}

function guessBytes(r: Reader, body: Uint8Array, start: number, number: number, depth: number): WireNode {
    if (body.length === 0) return { number, wire: 2, kind: 'string', value: '""' };
    const text = printable(body);
    if (text !== null) return { number, wire: 2, kind: 'string', value: JSON.stringify(text.length > 4000 ? `${text.slice(0, 4000)}…` : text) };
    if (depth < MAX_DEPTH) {
        const sub = new Reader(r.b);
        sub.pos = start;
        sub.nodes = r.nodes;
        const children = readFields(sub, start + body.length, depth + 1, null);
        if (children && children.length > 0 && sub.pos === start + body.length) { r.nodes = sub.nodes; return { number, wire: 2, kind: 'message', value: '', children }; }
    }
    const pr = new Reader(body);
    const nums: string[] = [];
    while (pr.pos < body.length && nums.length <= MAX_PACKED) {
        const v = pr.varint();
        if (v === null) { nums.length = 0; break; }
        nums.push(v.toString());
    }
    if (nums.length >= 2 && nums.length <= MAX_PACKED) return { number, wire: 2, kind: 'packed', value: `[${nums.join(', ')}]`, alt: `${body.length} bytes` };
    return { number, wire: 2, kind: 'bytes', value: `<${body.length} bytes> ${hex(body)}` };
}

export interface WireDoc { fields: WireNode[]; count: number }

export function parseWire(bytes: Uint8Array): WireDoc {
    if (bytes.length === 0) throw new FormatError('empty');
    const r = new Reader(bytes);
    const fields = readFields(r, bytes.length, 0, null);
    if (!fields || fields.length === 0) throw new FormatError('notProtobuf');
    return { fields, count: r.nodes };
}

/** The protoscope-like text of a decoded message. */
export function toText(fields: WireNode[], indent = ''): string {
    const lines: string[] = [];
    for (const f of fields) {
        if (f.children) {
            lines.push(`${indent}${f.number}: ${f.kind === 'group' ? '!' : ''}{`);
            lines.push(toText(f.children, `${indent}  `));
            lines.push(`${indent}}`);
        } else if (f.kind === 'fixed64') lines.push(`${indent}${f.number}: ${f.value}i64`);
        else if (f.kind === 'fixed32') lines.push(`${indent}${f.number}: ${f.value}i32`);
        else if (f.kind === 'bytes') lines.push(`${indent}${f.number}: \`${f.value.replace(/^<\d+ bytes> /, '')}\``);
        else if (f.kind === 'packed') lines.push(`${indent}${f.number}: {${f.value.slice(1, -1).replace(/, /g, ' ')}}`);
        else lines.push(`${indent}${f.number}: ${f.value}`);
    }
    return lines.join('\n');
}
