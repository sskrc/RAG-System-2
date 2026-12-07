import { FormatError, clip, hex, section, type DocModel, type TableRow } from './model';

// GCC coverage notes (.gcno), written at compile time next to the object file: the control-flow graph
// of each function (blocks, arcs) and which source lines each block covers. A header (magic `gcno`,
// version, stamp; newer GCC adds a checksum, the working directory and a flag word), then records of
// tag, length and body. GCC 12 and later measure lengths in bytes and pack strings without padding;
// older GCC measures in words and pads strings. The header's shape also varies, so each combination is
// tried and the first that walks the whole file wins.

const TAG_FUNCTION = 0x01000000;
const TAG_BLOCKS = 0x01410000;
const TAG_ARCS = 0x01430000;
const TAG_LINES = 0x01450000;
const MAX_FUNCTIONS = 50_000;
const MAX_LINE_ROWS = 100_000;

interface Block { index: number; flags: number; lines: Array<{ file: string; line: number }>; succ: Array<{ to: number; flags: number }> }
interface Func { ident: number; lineCksum: number; cfgCksum: number; name: string; source: string; startLine: number; blocks: Block[] }

interface Layout { checksum: boolean; cwd: boolean; unexecuted: boolean; bytes: boolean }

class Cursor {
    p: number;
    constructor(readonly dv: DataView, readonly le: boolean, readonly layout: Layout, start: number) { this.p = start; }
    u32(): number {
        if (this.p + 4 > this.dv.byteLength) throw new FormatError('badRecord');
        const v = this.dv.getUint32(this.p, this.le);
        this.p += 4;
        return v;
    }
    str(): string {
        const n = this.u32();
        const size = this.layout.bytes ? n : n * 4;
        if (size > 4096 || this.p + size > this.dv.byteLength) throw new FormatError('badRecord');
        let s = '';
        for (let i = 0; i < size; i++) {
            const c = this.dv.getUint8(this.p + i);
            if (c === 0) break;
            s += String.fromCharCode(c);
        }
        this.p += this.layout.bytes ? n : size;
        return s;
    }
}

function walk(dv: DataView, le: boolean, layout: Layout): { funcs: Func[]; cwd: string; ok: boolean } {
    const c = new Cursor(dv, le, layout, 12);
    let cwd = '';
    try {
        if (layout.checksum) c.u32();
        if (layout.cwd) cwd = c.str();
        if (layout.unexecuted) c.u32();
    } catch { return { funcs: [], cwd, ok: false }; }
    const funcs: Func[] = [];
    let cur: Func | null = null;
    const unit = layout.bytes ? 1 : 4;
    while (c.p + 8 <= dv.byteLength && funcs.length < MAX_FUNCTIONS) {
        const tag = c.u32();
        if (tag === 0) return { funcs, cwd, ok: true };
        const len = c.u32() * unit;
        const end = c.p + len;
        if (end > dv.byteLength) return { funcs, cwd, ok: false };
        try {
            if (tag === TAG_FUNCTION) {
                const ident = c.u32(), lineCksum = c.u32(), cfgCksum = c.u32();
                const name = c.str();
                c.u32(); // artificial
                const source = c.str();
                const startLine = c.u32();
                cur = { ident, lineCksum, cfgCksum, name, source, startLine, blocks: [] };
                funcs.push(cur);
            } else if (tag === TAG_BLOCKS && cur) {
                // Since GCC 4.x one word, the number of blocks; the oldest format lists a flag word for each.
                const n = len === 4 ? Math.min(c.u32(), 1_000_000) : len >> 2;
                for (let i = 0; i < n; i++) cur.blocks.push({ index: i, flags: len === 4 ? 0 : c.u32(), lines: [], succ: [] });
            } else if (tag === TAG_ARCS && cur) {
                const from = c.u32();
                const block = cur.blocks[from];
                for (let i = (len - 4) >> 3; i > 0; i--) {
                    const to = c.u32(), flags = c.u32();
                    block?.succ.push({ to, flags });
                }
            } else if (tag === TAG_LINES && cur) {
                const block = cur.blocks[c.u32()];
                let file = cur.source;
                while (c.p < end) {
                    const line = c.u32();
                    if (line === 0) {
                        const name = c.str();
                        if (!name) break;
                        file = name;
                    } else block?.lines.push({ file, line });
                }
            } else return { funcs, cwd, ok: false };
        } catch { return { funcs, cwd, ok: false }; }
        c.p = end;
    }
    return { funcs, cwd, ok: c.p + 8 > dv.byteLength };
}

const versionText = (dv: DataView, le: boolean): string => {
    const w = dv.getUint32(4, le);
    return String.fromCharCode(w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255);
};

const ARC_FLAGS: Array<[number, string]> = [[1, 'tree'], [2, 'fake'], [4, 'fallthrough']];
const arcText = (a: { to: number; flags: number }): string => `${a.to}${ARC_FLAGS.filter(([m]) => a.flags & m).map(([, n]) => ` ${n}`).join('')}`;

export function parseGcno(bytes: Uint8Array): DocModel {
    if (bytes.length < 16) throw new FormatError('notGcno');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, false);
    const le = magic === 0x6f6e6367; // bytes `oncg`, as a little-endian file reads `gcno`
    if (!le && magic !== 0x67636e6f) throw new FormatError('notGcno');

    let best: ReturnType<typeof walk> | null = null;
    for (const bytesMode of [true, false]) {
        for (const checksum of [true, false]) {
            for (const cwd of [true, false]) {
                for (const unexecuted of [true, false]) {
                    const res = walk(dv, le, { checksum, cwd, unexecuted, bytes: bytesMode });
                    if (res.ok && res.funcs.length > 0) { best = res; break; }
                    if (!best || res.funcs.length > best.funcs.length) best = { ...res, ok: false };
                }
                if (best?.ok) break;
            }
            if (best?.ok) break;
        }
        if (best?.ok) break;
    }
    if (!best || best.funcs.length === 0) throw new FormatError('badRecord');

    const funcRows: TableRow[] = best.funcs.map(f => {
        const arcs = f.blocks.reduce((n, b) => n + b.succ.length, 0);
        const lines = f.blocks.reduce((n, b) => n + b.lines.length, 0);
        const detail = f.blocks.map(b => {
            const ls = b.lines.map(l => (l.file === f.source ? String(l.line) : `${l.file}:${l.line}`)).join(', ');
            return `block ${b.index}${ls ? `  lines ${ls}` : ''}${b.succ.length ? `  → ${b.succ.map(arcText).join('; ')}` : ''}`;
        }).join('\n');
        return { cells: [f.name, f.source, f.startLine, f.blocks.length, arcs, lines, hex(f.ident, 8)], detail: clip(detail) };
    });
    const lineRows: TableRow[] = [];
    outer: for (const f of best.funcs) {
        for (const b of f.blocks) {
            for (const l of b.lines) {
                if (lineRows.length >= MAX_LINE_ROWS) break outer;
                lineRows.push({ cells: [l.file, l.line, f.name, b.index] });
            }
        }
    }
    lineRows.sort((a, b) => String(a.cells[0]).localeCompare(String(b.cells[0])) || Number(a.cells[1]) - Number(b.cells[1]));

    const summary: Array<[string, string]> = [
        ['gcovVersion', versionText(dv, le)],
        ['stamp', hex(dv.getUint32(8, le), 8)],
        ['functions', String(best.funcs.length)],
        ['blocks', String(best.funcs.reduce((n, f) => n + f.blocks.length, 0))],
    ];
    if (best.cwd) summary.push(['cwd', best.cwd]);
    return {
        format: 'gcno',
        summary,
        sections: [
            section('functions', [
                { key: 'name', mono: true }, { key: 'file', mono: true }, { key: 'line', num: true },
                { key: 'blocks', num: true }, { key: 'arcs', num: true }, { key: 'lineCount', num: true }, { key: 'ident', mono: true },
            ], funcRows),
            section('sourceLines', [{ key: 'file', mono: true }, { key: 'line', num: true }, { key: 'name', mono: true }, { key: 'block', num: true }], lineRows),
        ],
        notes: best.ok ? [] : ['gcnoPartial'],
    };
}
