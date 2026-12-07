import { FormatError, hex, section, type DocModel, type TableRow } from './model';

// GCC coverage counters (.gcda). A header (magic `gcda`, version, stamp, and in
// newer GCC a checksum), then records of tag, length and body. A FUNCTION record
// names a function by its ident and two checksums; the counter records after it
// hold that function's arc counts (64-bit). Source file names and line numbers
// live in the .gcno written at compile time, so this lists counters, not lines.
// Newer GCC measures a record's length in bytes, older GCC in words, and writes
// a negative length for a counter record whose values are all zero.

const TAG_FUNCTION = 0x01000000;
const TAG_COUNTER_BASE = 0x01a10000;
const TAG_OBJECT_SUMMARY = 0xa1000000;
const TAG_PROGRAM_SUMMARY = 0xa3000000;
const MAX_FUNCTIONS = 100_000;

const KNOWN_TAGS = new Set([TAG_FUNCTION, TAG_OBJECT_SUMMARY, TAG_PROGRAM_SUMMARY]);
const isCounterTag = (tag: number): boolean => (tag & 0xffff01ff) === TAG_COUNTER_BASE;

interface Func { ident: number; lineCksum: number; cfgCksum: number; kinds: Map<number, number[]> }

interface Walk { funcs: Func[]; runs: number | null; ok: boolean }

/** The version word as GCC prints it: four characters, the first stored last. */
const versionText = (dv: DataView, le: boolean): string => {
    const w = dv.getUint32(4, le);
    return String.fromCharCode(w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255);
};

function walk(dv: DataView, le: boolean, start: number, unit: 1 | 4): Walk {
    const funcs: Func[] = [];
    let runs: number | null = null;
    let cur: Func | null = null;
    let p = start;
    const size = dv.byteLength;
    while (p + 8 <= size && funcs.length < MAX_FUNCTIONS) {
        const tag = dv.getUint32(p, le);
        if (tag === 0) return { funcs, runs, ok: p + 8 >= size - 8 };
        const rawLen = dv.getInt32(p + 4, le);
        const zero = rawLen < 0 && isCounterTag(tag);
        const bytes = (zero ? -rawLen : rawLen) * unit;
        if (!zero && (rawLen < 0 || p + 8 + bytes > size)) return { funcs, runs, ok: false };
        const body = p + 8;
        if (tag === TAG_FUNCTION && bytes >= 12) {
            cur = { ident: dv.getUint32(body, le), lineCksum: dv.getUint32(body + 4, le), cfgCksum: dv.getUint32(body + 8, le), kinds: new Map() };
            funcs.push(cur);
        } else if (isCounterTag(tag) && cur) {
            const type = (tag >>> 17) & 0xf;
            const n = bytes >> 3;
            const values: number[] = new Array(n).fill(0);
            if (!zero) for (let i = 0; i < n; i++) values[i] = dv.getUint32(body + i * 8 + 4, le) * 4294967296 + dv.getUint32(body + i * 8, le);
            cur.kinds.set(type, values);
        } else if ((tag === TAG_OBJECT_SUMMARY || tag === TAG_PROGRAM_SUMMARY) && runs === null && bytes >= 8) {
            // object summary: runs, sum_max; program summary: checksum, runs, ...
            runs = dv.getUint32(body + (tag === TAG_PROGRAM_SUMMARY ? 4 : 0), le);
        } else if (!KNOWN_TAGS.has(tag) && !isCounterTag(tag)) {
            return { funcs, runs, ok: false };
        }
        p = body + (zero ? 0 : bytes);
    }
    return { funcs, runs, ok: p + 8 > size };
}

const KIND_NAMES = ['arcs', 'interval', 'pow2', 'topn', 'indirect', 'average', 'ior', 'time'];

export function parseGcda(bytes: Uint8Array): DocModel {
    if (bytes.length < 16) throw new FormatError('notGcda');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, false);
    const le = magic === 0x61646367; // bytes `adcg`, as a little-endian file reads `gcda`
    if (!le && magic !== 0x67636461) throw new FormatError('notGcda');
    const stamp = dv.getUint32(8, le);
    // A checksum word follows the stamp in newer GCC; a record tag does not look like one.
    const word = dv.getUint32(12, le);
    const start = KNOWN_TAGS.has(word) || isCounterTag(word) || word === 0 ? 12 : 16;
    let res = walk(dv, le, start, 1);
    if (!res.ok) res = walk(dv, le, start, 4);
    if (!res.ok && res.funcs.length === 0) throw new FormatError('badRecord');

    const rows: TableRow[] = res.funcs.map(f => {
        const arcs = f.kinds.get(0) ?? [];
        const all = [...f.kinds.values()].flat();
        const executed = arcs.filter(v => v > 0).length;
        const others = [...f.kinds.keys()].filter(k => k !== 0).map(k => KIND_NAMES[k] ?? `#${k}`).join(', ');
        return {
            cells: [hex(f.ident, 8), hex(f.lineCksum, 8), hex(f.cfgCksum, 8), arcs.length, executed, arcs.reduce((m, v) => Math.max(m, v), 0), others],
            detail: all.length ? [...f.kinds.entries()].map(([k, v]) => `${KIND_NAMES[k] ?? `#${k}`}: ${v.slice(0, 200).join(' ')}${v.length > 200 ? ' …' : ''}`).join('\n') : undefined,
        };
    });
    const summary: Array<[string, string]> = [
        ['gcovVersion', versionText(dv, le)],
        ['stamp', hex(stamp, 8)],
        ['functions', String(res.funcs.length)],
    ];
    if (res.runs !== null) summary.push(['runs', String(res.runs)]);
    return {
        format: 'gcda',
        summary,
        sections: [section('functions', [
            { key: 'ident', mono: true }, { key: 'lineCksum', mono: true }, { key: 'cfgCksum', mono: true },
            { key: 'counters', num: true }, { key: 'executed', num: true }, { key: 'maxCount', num: true }, { key: 'kind' },
        ], rows)],
        notes: ['gcdaNeedsGcno'],
    };
}
