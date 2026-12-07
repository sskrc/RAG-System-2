// Bedrock Edition NBT (`level.dat` of a .mcworld): little endian, behind an 8-byte header (storage
// version and length). It is read into the same tree the Java reader (gameAsset/nbt.ts) produces.

import { FormatError } from '../devArtifact/model';
import type { TreeNode } from '../gameAsset/report';

const CHILD_LIMIT = 300;
const MAX_DEPTH = 32;
const TYPES = ['end', 'byte', 'short', 'int', 'long', 'float', 'double', 'byte[]', 'string', 'list', 'compound', 'int[]', 'long[]'];

class Reader {
    p = 0;
    nodes = 0;
    readonly v: DataView;
    constructor(readonly b: Uint8Array) { this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); }
    need(n: number): void { if (n < 0 || this.p + n > this.b.length) throw new FormatError('truncated'); }
    u8(): number { this.need(1); return this.b[this.p++]; }
    i16(): number { this.need(2); const x = this.v.getInt16(this.p, true); this.p += 2; return x; }
    i32(): number { this.need(4); const x = this.v.getInt32(this.p, true); this.p += 4; return x; }
    str(): string {
        this.need(2);
        const n = this.v.getUint16(this.p, true);
        this.p += 2;
        this.need(n);
        const s = new TextDecoder('utf-8').decode(this.b.subarray(this.p, this.p + n));
        this.p += n;
        return s;
    }

    payload(type: number, label: string, depth: number): TreeNode {
        if (depth > MAX_DEPTH || ++this.nodes > 200_000) throw new FormatError('tooBig');
        const tag = TYPES[type] ?? `?${type}`;
        switch (type) {
            case 1: return { label, tag, value: String(this.v.getInt8(this.p++ + (this.need(1), 0))) };
            case 2: return { label, tag, value: String(this.i16()) };
            case 3: return { label, tag, value: String(this.i32()) };
            case 4: { this.need(8); const x = this.v.getBigInt64(this.p, true); this.p += 8; return { label, tag, value: String(x) }; }
            case 5: { this.need(4); const x = this.v.getFloat32(this.p, true); this.p += 4; return { label, tag, value: String(x) }; }
            case 6: { this.need(8); const x = this.v.getFloat64(this.p, true); this.p += 8; return { label, tag, value: String(x) }; }
            case 7: { const n = this.i32(); this.need(n); this.p += n; return { label, tag, total: n }; }
            case 8: return { label, tag, value: JSON.stringify(this.str()) };
            case 9: {
                const inner = this.u8();
                const n = this.i32();
                if (n < 0 || n > this.b.length) throw new FormatError('badCount');
                const children: TreeNode[] = [];
                for (let i = 0; i < n; i++) {
                    const c = this.payload(inner, `[${i}]`, depth + 1);
                    if (children.length < CHILD_LIMIT) children.push(c);
                }
                return { label, tag: `list<${TYPES[inner] ?? inner}>`, total: n, children };
            }
            case 10: {
                const children: TreeNode[] = [];
                let total = 0;
                for (;;) {
                    const t = this.u8();
                    if (t === 0) break;
                    const name = this.str();
                    const c = this.payload(t, name, depth + 1);
                    total++;
                    if (children.length < CHILD_LIMIT) children.push(c);
                }
                return { label, tag, total, children };
            }
            case 11: { const n = this.i32(); this.need(n * 4); this.p += n * 4; return { label, tag, total: n }; }
            case 12: { const n = this.i32(); this.need(n * 8); this.p += n * 8; return { label, tag, total: n }; }
            default: throw new FormatError('badTag');
        }
    }
}

export function parseBedrockLevel(bytes: Uint8Array): { version: number; root: TreeNode } {
    if (bytes.length < 12) throw new FormatError('truncated');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getInt32(0, true);
    const r = new Reader(bytes);
    r.p = 8;
    const t = r.u8();
    if (t !== 10) throw new FormatError('notNbt');
    const name = r.str();
    return { version, root: r.payload(10, name || 'level.dat', 0) };
}
