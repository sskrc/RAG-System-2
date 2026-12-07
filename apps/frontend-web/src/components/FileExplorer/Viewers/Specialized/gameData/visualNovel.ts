// Visual-novel engines: KiriKiri's `.xp3` archives and `.ks` / `.tjs` scripts, Ren'Py's `.rpa` and
// `.rpy`, NScripter's `.nsa` / `.sar`. Archives are listed from their index, never extracted.

import { cstr, fail, inflateCapped, readAll, sizeText, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GameReport, GameSection } from './types';

const MAX_INDEX = 128 * 1024 * 1024;
const MAX_FILES = 200000;
const MAX_TEXT = 8 * 1024 * 1024;

/** A table whose `total` is the real count while only the first rows are kept. */
const bigTable = (title: string, head: string[], rows: string[][], total: number): GameSection => ({ kind: 'table', title, head, rows, total });

const u64 = (d: DataView, o: number, little = true): number => {
    const lo = d.getUint32(o, little), hi = d.getUint32(o + 4, little);
    return little ? hi * 4294967296 + lo : lo * 4294967296 + hi;
};

/** Text of a script: UTF-16 with a BOM, else UTF-8, else Shift_JIS (the engines' own default). */
function scriptText(b: Uint8Array): string {
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, ''); } catch { /* not UTF-8 */ }
    try { return new TextDecoder('shift_jis').decode(b); } catch { return new TextDecoder('latin1').decode(b); }
}

// ---- XP3 -------------------------------------------------------------------

export async function describeXp3(io: Io): Promise<GameReport> {
    const head = await io.read(0, 64);
    const hd = view(head);
    if (!(head[0] === 0x58 && head[1] === 0x50 && head[2] === 0x33 && head[3] === 0x0d)) fail('not an XP3 archive');
    let indexAt = u64(hd, 11);
    let version = 1;
    if (indexAt === 0x17) { version = 2; indexAt = u64(hd, 32); }
    if (indexAt <= 0 || indexAt >= io.size) fail('the index lies outside the file');
    const flag = (await io.read(indexAt, indexAt + 1))[0];
    let index: Uint8Array;
    if ((flag & 7) === 1) {
        const h = view(await io.read(indexAt + 1, indexAt + 17));
        const packed = u64(h, 0), raw = u64(h, 8);
        if (packed > MAX_INDEX || raw > MAX_INDEX) fail('index too large');
        index = inflateCapped(await io.read(indexAt + 17, indexAt + 17 + packed), 'zlib', MAX_INDEX);
    } else {
        const size = u64(view(await io.read(indexAt + 1, indexAt + 9)), 0);
        if (size > MAX_INDEX) fail('index too large');
        index = await io.read(indexAt + 9, indexAt + 9 + size);
    }
    const d = view(index);
    const rows: string[][] = [];
    let protectedFiles = 0, total = 0, count = 0;
    let p = 0;
    const tag = (o: number): string => String.fromCharCode(...index.subarray(o, o + 4));
    while (p + 12 <= index.length && count < MAX_FILES) {
        const t = tag(p), size = u64(d, p + 4);
        const end = Math.min(index.length, p + 12 + size);
        if (t === 'File') {
            let q = p + 12;
            let name = '', orig = 0, packed = 0, prot = false;
            while (q + 12 <= end) {
                const st = tag(q), ss = u64(d, q + 4);
                if (st === 'info' && q + 12 + 22 <= end) {
                    prot = (d.getUint32(q + 12, true) & 0x80000000) !== 0;
                    orig = u64(d, q + 16); packed = u64(d, q + 24);
                    const n = d.getUint16(q + 32, true);
                    name = new TextDecoder('utf-16le').decode(index.subarray(q + 34, Math.min(end, q + 34 + n * 2)));
                }
                q += 12 + ss;
            }
            count++; total += orig;
            if (prot) protectedFiles++;
            if (rows.length < 1000) rows.push([name, sizeText(orig), orig === packed ? '' : sizeText(packed), prot ? 'protected' : '']);
        }
        p = end;
    }
    const sections: GameSection[] = [
        kv(undefined, [['format', `XP3 (KiriKiri), header version ${version}`], ['files', count], ['total size', sizeText(total)], ['archive size', sizeText(io.size)], ['protected files', protectedFiles || ''], ['index compressed', (flag & 7) === 1 ? 'yes' : 'no']]),
        bigTable('files', ['name', 'size', 'stored size', 'flags'], rows, count),
    ];
    return { summary: `${count} files`, sections, note: protectedFiles ? 'xp3Protected' : undefined };
}

// ---- RPA (Ren'Py) ----------------------------------------------------------

type PValue = null | boolean | number | string | Uint8Array | PValue[] | Map<PValue, PValue>;

/** The slice of the pickle format Ren'Py's index uses: a dict of names to lists of (offset, length[, prefix]) tuples. */
function unpickle(b: Uint8Array): PValue {
    const d = view(b);
    const stack: PValue[] = [];
    const marks: number[] = [];
    const memo = new Map<number, PValue>();
    let p = 0, nextMemo = 0;
    const text = (n: number): string => { const s = new TextDecoder('utf-8').decode(b.subarray(p, p + n)); p += n; return s; };
    const popMark = (): PValue[] => stack.splice(marks.pop() ?? fail('pickle: no mark'));
    for (let steps = 0; p < b.length; steps++) {
        if (steps > 5_000_000) fail('pickle too long');
        const op = String.fromCharCode(b[p++]);
        switch (op) {
            case '\x80': p += 1; break;
            case '\x95': p += 8; break;
            case '}': stack.push(new Map()); break;
            case ']': stack.push([]); break;
            case ')': stack.push([]); break;
            case '(': marks.push(stack.length); break;
            case 't': stack.push(popMark()); break;
            case '\x85': stack.push(stack.splice(-1)); break;
            case '\x86': stack.push(stack.splice(-2)); break;
            case '\x87': stack.push(stack.splice(-3)); break;
            case 'a': { const v = stack.pop() as PValue; (stack[stack.length - 1] as PValue[]).push(v); break; }
            case 'e': { const items = popMark(); (stack[stack.length - 1] as PValue[]).push(...items); break; }
            case 's': { const v = stack.pop() as PValue, k = stack.pop() as PValue; (stack[stack.length - 1] as Map<PValue, PValue>).set(k, v); break; }
            case 'u': { const items = popMark(); const m = stack[stack.length - 1] as Map<PValue, PValue>; for (let i = 0; i + 1 < items.length; i += 2) m.set(items[i], items[i + 1]); break; }
            case 'X': { const n = d.getUint32(p, true); p += 4; stack.push(text(n)); break; }
            case '\x8c': { const n = b[p++]; stack.push(text(n)); break; }
            case 'U': { const n = b[p++]; stack.push(text(n)); break; }
            case 'T': { const n = d.getUint32(p, true); p += 4; stack.push(text(n)); break; }
            case 'B': { const n = d.getUint32(p, true); p += 4; stack.push(b.slice(p, p + n)); p += n; break; }
            case 'C': { const n = b[p++]; stack.push(b.slice(p, p + n)); p += n; break; }
            case 'J': stack.push(d.getInt32(p, true)); p += 4; break;
            case 'K': stack.push(b[p++]); break;
            case 'M': stack.push(d.getUint16(p, true)); p += 2; break;
            case '\x8a': case '\x8b': {
                const n = op === '\x8a' ? b[p++] : (p += 4, d.getUint32(p - 4, true));
                let v = 0;
                for (let i = Math.min(n, 7) - 1; i >= 0; i--) v = v * 256 + b[p + i];
                p += n;
                stack.push(v);
                break;
            }
            case 'q': memo.set(b[p++], stack[stack.length - 1]); break;
            case 'r': memo.set(d.getUint32(p, true), stack[stack.length - 1]); p += 4; break;
            case '\x94': memo.set(nextMemo++, stack[stack.length - 1]); break;
            case 'h': stack.push(memo.get(b[p++]) ?? null); break;
            case 'j': stack.push(memo.get(d.getUint32(p, true)) ?? null); p += 4; break;
            case 'N': stack.push(null); break;
            case '\x88': stack.push(true); break;
            case '\x89': stack.push(false); break;
            case 'c': {
                const line = (): string => { let e = p; while (e < b.length && b[e] !== 10) e++; const s = text(e - p); p = e + 1; return s; };
                const mod = line();
                stack.push(`${mod}.${line()}`);
                break;
            }
            case 'R': { const args = stack.pop(); const fn = stack.pop(); stack.push(typeof fn === 'string' && fn.endsWith('.encode') && Array.isArray(args) && typeof args[0] === 'string' ? Uint8Array.from(args[0], (c) => c.charCodeAt(0) & 255) : null); break; }
            case '.': return stack.pop() ?? null;
            default: fail(`unsupported pickle opcode 0x${op.charCodeAt(0).toString(16)}`);
        }
    }
    return fail('pickle ended without a result');
}

export async function describeRpa(io: Io): Promise<GameReport> {
    const first = await io.read(0, 256);
    const line = cstr(first, 0, 256).split('\n')[0];
    const m = /^RPA-(\d\.\d)\s+([0-9a-f]+)(?:\s+(.*))?$/i.exec(line);
    if (!m) fail('not a Ren\'Py archive');
    const offset = parseInt(m![2], 16);
    const version = m![1];
    const keys = (m![3] ?? '').split(/\s+/).filter(Boolean).map((k) => parseInt(k, 16));
    const key = version.startsWith('3') && keys.length ? keys[0] : 0;
    if (!(offset > 0 && offset < io.size)) fail('the index lies outside the file');
    const packedLen = Math.min(io.size - offset, MAX_INDEX);
    const index = unpickle(inflateCapped(await io.read(offset, offset + packedLen), 'zlib', MAX_INDEX));
    if (!(index instanceof Map)) return fail('the index is not a table');
    const rows: string[][] = [];
    let total = 0, count = 0;
    for (const [name, entry] of index) {
        if (count++ >= MAX_FILES) break;
        const part = Array.isArray(entry) ? entry[0] : null;
        const tuple = Array.isArray(part) ? part : null;
        const off = typeof tuple?.[0] === 'number' ? (tuple[0] ^ key) >>> 0 : 0;
        const len = typeof tuple?.[1] === 'number' ? (tuple[1] ^ key) >>> 0 : 0;
        const prefix = tuple?.[2];
        const extra = prefix instanceof Uint8Array ? prefix.length : typeof prefix === 'string' ? prefix.length : 0;
        total += len + extra;
        if (rows.length < 1000) rows.push([String(name), sizeText(len + extra), `0x${off.toString(16)}`]);
    }
    return {
        summary: `${count} files`,
        sections: [
            kv(undefined, [['format', `Ren'Py archive RPA-${version}`], ['files', count], ['total size', sizeText(total)], ['archive size', sizeText(io.size)], ['key', key ? `0x${key.toString(16)}` : '']]),
            bigTable('files', ['name', 'size', 'offset'], rows, count),
        ],
    };
}

// ---- NScripter archives ----------------------------------------------------

const NS_COMPRESSION = ['none', 'SPB', 'LZSS', '', 'NBZ'];

/** The directory of an `.nsa` (with a compression byte per file) or `.sar`: a count, the data start, then name + offset + size. */
function readNsDirectory(b: Uint8Array, nsa: boolean): { name: string; offset: number; size: number; type: number }[] | null {
    if (b.length < 8) return null;
    const d = view(b);
    const count = d.getUint16(0), data = d.getUint32(2);
    if (count === 0 || data < 6 || data > 0x7fffffff) return null;
    const out: { name: string; offset: number; size: number; type: number }[] = [];
    let p = 6;
    for (let i = 0; i < count; i++) {
        let n = p;
        while (n < b.length && b[n] !== 0) n++;
        const need = nsa ? 13 : 8;
        if (n >= b.length || n - p > 255 || n + 1 + need > b.length || n + 1 + need > data) return null;
        for (let k = p; k < n; k++) if (b[k] < 0x20) return null;
        const name = new TextDecoder('shift_jis').decode(b.subarray(p, n));
        const q = n + 1;
        const type = nsa ? b[q] : 0;
        const o = nsa ? q + 1 : q;
        out.push({ name, type, offset: d.getUint32(o), size: d.getUint32(o + 4) });
        p = o + (nsa ? 12 : 8);
    }
    return out;
}

/** Whether a head holds an NScripter directory (the check the registry's sniff uses). */
export const looksLikeNsDirectory = (head: Uint8Array, nsa: boolean): boolean => {
    const e = readNsDirectory(head.subarray(0, Math.min(head.length, 4096)), nsa);
    return e !== null && e.length > 0 && e[0].offset === 0;
};

export async function describeNsArchive(io: Io, nsa: boolean): Promise<GameReport> {
    const first = view(await io.read(0, 6));
    const dataAt = first.getUint32(2);
    const dir = readNsDirectory(await io.read(0, Math.min(io.size, dataAt, MAX_INDEX)), nsa);
    if (!dir) fail('not an NScripter archive');
    const entries = dir!;
    const total = entries.reduce((s, e) => s + e.size, 0);
    return {
        summary: `${entries.length} files`,
        sections: [
            kv(undefined, [['format', nsa ? 'NScripter NSA archive' : 'NScripter SAR archive'], ['files', entries.length], ['data starts at', `0x${dataAt.toString(16)}`], ['total size', sizeText(total)]]),
            bigTable('files', nsa ? ['name', 'size', 'offset', 'compression'] : ['name', 'size', 'offset'], entries.slice(0, 1000).map((e) => [e.name, sizeText(e.size), `0x${(dataAt + e.offset).toString(16)}`, ...(nsa ? [NS_COMPRESSION[e.type] || `type ${e.type}`] : [])]), entries.length),
        ],
    };
}

// ---- Scripts ---------------------------------------------------------------

const countBy = (items: string[]): string[][] => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => [k, String(v)]);
};

/** KAG scenario (`.ks`): labels, and which tags the script leans on. */
export async function describeKag(io: Io): Promise<GameReport> {
    const text = scriptText(await readAll(io, MAX_TEXT));
    const lines = text.split(/\r?\n/);
    const labels: string[][] = [];
    lines.forEach((l, i) => { const m = /^\*([^|\s]+)(?:\|(.*))?$/.exec(l.trim()); if (m && labels.length < 2000) labels.push([String(i + 1), m[1], m[2] ?? '']); });
    const tags = [...text.matchAll(/\[(\w+)[\s\]]/g)].map((m) => m[1].toLowerCase());
    const sections: GameSection[] = [kv(undefined, [['lines', lines.length], ['labels', labels.length], ['tags', tags.length]])];
    if (labels.length) sections.push(table('labels', ['line', 'label', 'caption'], labels));
    if (tags.length) sections.push(table('most used tags', ['tag', 'count'], countBy(tags)));
    return { summary: `${lines.length} lines`, sections, source: text };
}

/** TJS2 source: classes and functions by line; compiled bytecode (`TJS2` header) is told apart. */
export async function describeTjs(io: Io): Promise<GameReport> {
    const raw = await readAll(io, MAX_TEXT);
    if (raw[0] === 0x54 && raw[1] === 0x4a && raw[2] === 0x53 && raw[3] === 0x32) {
        return { summary: 'TJS2 bytecode', sections: [kv(undefined, [['format', `TJS2 compiled script (${cstr(raw, 0, 8)})`], ['file size', sizeText(raw.length)]])], note: 'tjsBytecode' };
    }
    const text = scriptText(raw);
    const lines = text.split(/\r?\n/);
    const defs: string[][] = [];
    lines.forEach((l, i) => { const m = /^\s*(class|function|property)\s+(\w+)/.exec(l); if (m && defs.length < 3000) defs.push([String(i + 1), m[1], m[2]]); });
    const sections: GameSection[] = [kv(undefined, [['lines', lines.length], ['classes', defs.filter((d) => d[1] === 'class').length], ['functions', defs.filter((d) => d[1] === 'function').length]])];
    if (defs.length) sections.push(table('definitions', ['line', 'kind', 'name'], defs));
    return { summary: `${lines.length} lines`, sections, source: text };
}

/** Ren'Py script: labels, screens, character definitions and how many lines of dialogue. */
export async function describeRenpy(io: Io): Promise<GameReport> {
    const text = scriptText(await readAll(io, MAX_TEXT));
    const lines = text.split(/\r?\n/);
    const defs: string[][] = [];
    const characters: string[][] = [];
    let dialogue = 0, menus = 0, jumps = 0;
    lines.forEach((raw, i) => {
        const l = raw.trim();
        let m = /^(label|screen|transform|init python|define|default)\s+([\w.]+)/.exec(l);
        if (m && defs.length < 3000 && m[1] !== 'define' && m[1] !== 'default') defs.push([String(i + 1), m[1], m[2]]);
        m = /^define\s+([\w.]+)\s*=\s*(?:Character|DynamicCharacter)\(\s*(?:_\()?\s*(["'])(.*?)\2/.exec(l);
        if (m && characters.length < 500) characters.push([String(i + 1), m[1], m[3]]);
        if (/^menu\b/.test(l)) menus++;
        if (/^(jump|call)\s/.test(l)) jumps++;
        if (/^(\w+\s+)?"[^"]*"\s*$/.test(l) && !/^(define|default)\b/.test(l)) dialogue++;
    });
    const sections: GameSection[] = [kv(undefined, [['lines', lines.length], ['labels', defs.filter((d) => d[1] === 'label').length], ['characters', characters.length], ['menus', menus], ['jumps and calls', jumps], ['dialogue lines', dialogue]])];
    if (characters.length) sections.push(table('characters', ['line', 'variable', 'name'], characters));
    if (defs.length) sections.push(table('labels and screens', ['line', 'kind', 'name'], defs));
    return { summary: `${lines.length} lines`, sections, source: text };
}
