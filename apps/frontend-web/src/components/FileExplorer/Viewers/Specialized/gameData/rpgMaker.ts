// RPG Maker: MV's encrypted pictures (`.rpgmvp`, `.png_`), the Ruby Marshal data of VX/VX Ace/XP
// (`.rvdata2` `.rvdata` `.rxdata`), and the LCF files of RPG Maker 2000/2003 (`.ldb` `.lmt` `.lmu`).

import { fail, hasMagic, readAll, sizeText, view, type Io } from '../gameAsset/binary';
import { kv, table, type TreeNode } from '../gameAsset/report';
import type { GameReport, GameSection } from './types';

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
const MAX_IMAGE = 48 * 1024 * 1024;
const MAX_DATA = 32 * 1024 * 1024;

/** MV encrypts only the first 16 bytes of the picture, behind a 16-byte fake header; a PNG starts with a known 16 bytes, which is the key. */
export async function describeRpgMvPicture(io: Io): Promise<GameReport> {
    const b = await readAll(io, MAX_IMAGE);
    if (b.length < 48 || !hasMagic(b, 'RPGMV')) fail('not an RPG Maker MV encrypted file');
    const key = new Uint8Array(16);
    for (let i = 0; i < 16; i++) key[i] = b[16 + i] ^ PNG_HEAD[i];
    const out = b.slice(16);
    for (let i = 0; i < 16; i++) out[i] = out[i] ^ key[i];
    if (!hasMagic(out, '\x89PNG')) fail('the first bytes do not decrypt to a PNG');
    const d = view(out);
    const w = d.getUint32(16), h = d.getUint32(20);
    return {
        summary: `PNG ${w}x${h}`,
        sections: [
            { kind: 'pictures', pictures: [{ caption: `${w} x ${h}`, encoded: { mime: 'image/png', bytes: out } }] },
            kv(undefined, [['format', 'RPG Maker MV encrypted PNG'], ['header version', Array.from(b.subarray(8, 16)).map((x) => x.toString(16).padStart(2, '0')).join(' ')],
                ['encryption key', Array.from(key).map((x) => x.toString(16).padStart(2, '0')).join('')], ['width', w], ['height', h], ['file size', sizeText(b.length)]]),
        ],
    };
}

// ---- Ruby Marshal ----------------------------------------------------------

const NODE_BUDGET = 40000;
const STRING_SHOWN = 240;
const DEPTH_LIMIT = 120;

function decodeText(b: Uint8Array): string {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
    try { return new TextDecoder('shift_jis').decode(b); } catch { return String.fromCharCode(...b); }
}

class Marshal {
    p = 2;
    private symbols: string[] = [];
    private objects: TreeNode[] = [];
    nodes = 0;
    constructor(private b: Uint8Array) {}

    private byte(): number { if (this.p >= this.b.length) fail('marshal data cut short'); return this.b[this.p++]; }
    private long(): number {
        const c = (this.byte() << 24) >> 24;
        if (c === 0) return 0;
        if (c > 4) return c - 5;
        if (c < -4) return c + 5;
        let v = 0;
        const n = Math.abs(c);
        for (let i = 0; i < n; i++) v |= this.byte() << (8 * i);
        if (c < 0) v |= -1 << (8 * n);
        return v;
    }
    private bytes(): Uint8Array {
        const n = this.long();
        if (n < 0 || this.p + n > this.b.length) fail('marshal data cut short');
        const out = this.b.subarray(this.p, this.p + n);
        this.p += n;
        return out;
    }
    private symbol(): string {
        const t = this.byte();
        if (t === 0x3a) { const s = decodeText(this.bytes()); this.symbols.push(s); return s; }
        if (t === 0x3b) return this.symbols[this.long()] ?? '?';
        if (t === 0x49) { const s = this.symbol(); this.long(); return s; }
        return fail('symbol expected');
    }
    private node(label: string, value?: string, tag?: string): TreeNode {
        this.nodes++;
        return { label, value, tag };
    }
    private add(parent: TreeNode, child: TreeNode): void {
        parent.total = (parent.total ?? 0) + 1;
        if (this.nodes <= NODE_BUDGET) (parent.children ??= []).push(child);
    }
    private register(n: TreeNode): TreeNode { this.objects.push(n); return n; }
    private shown(s: string): string { return JSON.stringify(s.length > STRING_SHOWN ? `${s.slice(0, STRING_SHOWN)}...` : s); }

    value(label: string, depth = 0): TreeNode {
        if (depth > DEPTH_LIMIT) fail('nested too deeply');
        const t = this.byte();
        switch (t) {
            case 0x30: return this.node(label, 'nil');
            case 0x54: return this.node(label, 'true');
            case 0x46: return this.node(label, 'false');
            case 0x69: return this.node(label, String(this.long()));
            case 0x3a: case 0x3b: { this.p--; return this.node(label, `:${this.symbol()}`); }
            case 0x40: { const o = this.objects[this.long()]; return this.node(label, o ? `-> ${o.tag ?? ''} ${o.value ?? o.label}`.trim() : '-> ?'); }
            case 0x49: { const n = this.value(label, depth + 1); const c = this.long(); for (let i = 0; i < c; i++) { this.symbol(); this.value('', depth + 1); } return n; }
            case 0x22: return this.register(this.node(label, this.shown(decodeText(this.bytes())), 'String'));
            case 0x66: { const s = decodeText(this.bytes()); return this.register(this.node(label, s, 'Float')); }
            case 0x6c: { this.byte(); const n = this.long(); const raw = this.b.subarray(this.p, this.p + n * 2); this.p += n * 2; let v = 0n; for (let i = raw.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(raw[i]); return this.register(this.node(label, v.toString(), 'Bignum')); }
            case 0x5b: {
                const n = this.register(this.node(label, undefined, 'Array'));
                const c = this.long();
                if (c < 0 || c > this.b.length) fail('corrupt array');
                for (let i = 0; i < c; i++) this.add(n, this.value(`[${i}]`, depth + 1));
                n.value = `${c} items`;
                return n;
            }
            case 0x7b: case 0x7d: {
                const n = this.register(this.node(label, undefined, 'Hash'));
                const c = this.long();
                if (c < 0 || c > this.b.length) fail('corrupt hash');
                for (let i = 0; i < c; i++) {
                    const k = this.value('', depth + 1);
                    const v = this.value(k.value ?? k.tag ?? '?', depth + 1);
                    this.add(n, v);
                }
                if (t === 0x7d) this.value('default', depth + 1);
                n.value = `${c} entries`;
                return n;
            }
            case 0x6f: case 0x53: {
                const cls = this.symbol();
                const n = this.register(this.node(label, undefined, cls));
                const c = this.long();
                if (c < 0 || c > this.b.length) fail('corrupt object');
                for (let i = 0; i < c; i++) { const name = this.symbol(); this.add(n, this.value(name, depth + 1)); }
                const named = n.children?.find((x) => x.label === '@name' || x.label === 'name');
                if (named?.value) n.value = named.value;
                return n;
            }
            case 0x75: {
                const cls = this.symbol();
                const raw = this.bytes();
                return this.register(this.node(label, this.dumped(cls, raw), cls));
            }
            case 0x55: { const cls = this.symbol(); const inner = this.value(label, depth + 1); inner.tag = inner.tag ? `${cls} (${inner.tag})` : cls; return this.register(inner); }
            case 0x65: { this.symbol(); return this.value(label, depth + 1); }
            case 0x43: { const cls = this.symbol(); const inner = this.value(label, depth + 1); inner.tag = cls; return inner; }
            case 0x63: case 0x6d: case 0x4d: return this.register(this.node(label, decodeText(this.bytes()), t === 0x63 ? 'Class' : 'Module'));
            case 0x2f: { const s = decodeText(this.bytes()); this.byte(); return this.register(this.node(label, `/${s}/`, 'Regexp')); }
            default: return fail(`unknown marshal type 0x${t.toString(16)}`);
        }
    }

    /** `_dump` strings: RPG Maker's Table (tile data) and Color / Tone (four doubles). */
    private dumped(cls: string, raw: Uint8Array): string {
        const d = view(raw);
        if (cls === 'Table' && raw.length >= 20) return `${d.getInt32(4, true)} x ${d.getInt32(8, true)} x ${d.getInt32(12, true)} (${d.getInt32(0, true)}D, ${Math.max(0, d.getInt32(16, true))} cells)`;
        if ((cls === 'Color' || cls === 'Tone') && raw.length >= 32) return [0, 8, 16, 24].map((o) => String(Math.round(d.getFloat64(o, true) * 100) / 100)).join(', ');
        return `${raw.length} bytes`;
    }
}

export async function describeMarshal(io: Io): Promise<GameReport> {
    const b = await readAll(io, MAX_DATA);
    if (b.length < 3 || b[0] !== 4 || b[1] > 8) fail('not Ruby Marshal data');
    const m = new Marshal(b);
    const root = m.value('root');
    const sections: GameSection[] = [kv(undefined, [['format', `Ruby Marshal ${b[0]}.${b[1]}`], ['file size', sizeText(b.length)], ['root', root.tag ?? root.value ?? ''], ['nodes', m.nodes]]), { kind: 'tree', title: 'data', root }];
    return { summary: `Marshal · ${root.tag ?? root.value ?? ''}`, sections };
}

// ---- LCF (RPG Maker 2000 / 2003) -------------------------------------------

const MAX_LCF = 64 * 1024 * 1024;
const MAX_MAP_CELLS = 1_000_000;

class Lcf {
    p = 0;
    constructor(public b: Uint8Array, p = 0) { this.p = p; }
    get eof(): boolean { return this.p >= this.b.length; }
    ber(): number {
        let v = 0;
        for (let i = 0; i < 6; i++) {
            if (this.p >= this.b.length) fail('LCF data cut short');
            const c = this.b[this.p++];
            v = v * 128 + (c & 0x7f);
            if (!(c & 0x80)) return v;
        }
        return fail('bad LCF number');
    }
    text(start: number, len: number): string {
        const raw = this.b.subarray(start, start + len);
        try { return new TextDecoder('shift_jis').decode(raw); } catch { return String.fromCharCode(...raw); }
    }
}

/** An array of structs whose field 1 is the name (the database's lists, the map tree): the (index, name) rows and the other fields' ids. */
function lcfArray(r: Lcf, end: number, fields: Record<number, string> = {}): string[][] {
    const rows: string[][] = [];
    const count = r.ber();
    const fieldKeys = Object.keys(fields).map(Number);
    for (let i = 0; i < count && r.p < end; i++) {
        const index = r.ber();
        let name = '';
        const extra: Record<number, number> = {};
        for (;;) {
            const id = r.ber();
            if (id === 0) break;
            const len = r.ber();
            if (r.p + len > end) fail('LCF field past the end');
            if (id === 1) name = r.text(r.p, len);
            else if (fieldKeys.includes(id) && len <= 4) { let v = 0; for (let k = len - 1; k >= 0; k--) v = (v << 8) | r.b[r.p + k]; extra[id] = v; }
            r.p += len;
        }
        rows.push([String(index), name, ...fieldKeys.map((k) => (extra[k] === undefined ? '' : String(extra[k])))]);
    }
    return rows;
}

const DATABASE_LISTS: Record<number, string> = {
    0x0b: 'actors', 0x0c: 'skills', 0x0d: 'items', 0x0e: 'enemies', 0x0f: 'troops', 0x10: 'terrains', 0x11: 'attributes', 0x12: 'states',
    0x13: 'animations', 0x14: 'chipsets', 0x17: 'switches', 0x18: 'variables', 0x19: 'common events', 0x1a: 'battle commands', 0x1b: 'classes', 0x1c: 'battle animations',
};

export async function describeLcf(io: Io, ext: string): Promise<GameReport> {
    const b = await readAll(io, MAX_LCF);
    const r = new Lcf(b);
    const hl = r.ber();
    const header = r.text(r.p, hl);
    r.p += hl;
    const expected = ext === 'ldb' ? 'LcfDataBase' : ext === 'lmt' ? 'LcfMapTree' : 'LcfMapUnit';
    if (header !== expected) fail(`not an RPG Maker 2000/2003 ${ext} file (header ${header})`);
    const chunks: { id: number; at: number; len: number }[] = [];
    while (!r.eof) {
        const id = r.ber();
        if (id === 0) break;
        const len = r.ber();
        if (r.p + len > b.length) break;
        chunks.push({ id, at: r.p, len });
        r.p += len;
    }
    const sections: GameSection[] = [];
    const info: [string, string | number][] = [['format', header], ['file size', sizeText(b.length)], ['chunks', chunks.length]];
    if (ext === 'ldb') {
        for (const c of chunks) {
            const name = DATABASE_LISTS[c.id];
            if (!name) continue;
            const rows = lcfArray(new Lcf(b, c.at), c.at + c.len).filter((row) => row[1] !== '');
            if (rows.length) sections.push(table(name, ['#', 'name'], rows));
        }
        info.push(['lists', sections.length]);
    } else if (ext === 'lmt') {
        const maps = chunks.find((c) => c.id === 1);
        if (maps) {
            const rows = lcfArray(new Lcf(b, maps.at), maps.at + maps.len, { 2: 'parent', 4: 'type' });
            const kind = ['root', 'map', 'area'];
            sections.push(table('maps', ['#', 'name', 'parent', 'type'], rows.map((row) => [row[0], row[1], row[2], kind[Number(row[3])] ?? row[3]])));
            info.push(['maps', rows.length]);
        }
    } else {
        const num = (id: number): number => { const c = chunks.find((x) => x.id === id); if (!c) return 0; let v = 0; for (let k = c.len - 1; k >= 0; k--) v = (v << 8) | b[c.at + k]; return v; };
        const width = num(2), height = num(3);
        const lower = chunks.find((c) => c.id === 0x47);
        const cellCount = width * height;
        info.push(['width', width], ['height', height], ['chipset', num(1)]);
        const events = chunks.find((c) => c.id === 0x51);
        if (events) info.push(['events', new Lcf(b, events.at).ber()]);
        if (lower && cellCount > 0 && lower.len >= cellCount * 2 && cellCount <= MAX_MAP_CELLS) {
            const cells = new Uint16Array(cellCount);
            const d = view(b);
            for (let i = 0; i < cells.length; i++) cells[i] = d.getUint16(lower.at + i * 2, true);
            sections.push({ kind: 'drawing', title: 'lower layer', drawing: { type: 'grid', width, height, cells } });
        }
    }
    sections.unshift(kv(undefined, info));
    return { summary: header, sections, note: ext === 'lmu' ? 'tileIdsOnly' : undefined };
}
