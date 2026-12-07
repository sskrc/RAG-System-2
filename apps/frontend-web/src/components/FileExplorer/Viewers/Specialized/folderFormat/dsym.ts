import type { PlistValue } from '../../Code/binaryPlist';
import type { FolderReader } from '../../Common/useFolderReader';
import { ForensicError, col, section, type Doc, type Row } from '../devForensic/model';
import { plistDict, readPlist } from './plist';

// A debug-symbols bundle (`x.dSYM`, a folder): `Contents/Info.plist` and, in
// `Contents/Resources/DWARF/`, the Mach-O file that carries the DWARF
// sections and the symbol table. It may be a "fat" file with one slice per
// architecture. Per slice: the architecture, the UUID that ties it to the
// binary it was made from, the sections (the DWARF ones named), and the
// first symbols of the symbol table (nlist). The DWARF itself is not decoded.

const HEAD_BYTES = 1024 * 1024;
const SYMBOLS_READ = 400;
const STRINGS_BYTES = 2 * 1024 * 1024;
const SECTIONS_SHOWN = 120;

const CPU: Record<number, string> = {
    7: 'i386', 0x01000007: 'x86_64', 12: 'arm', 0x0100000c: 'arm64', 0x0200000c: 'arm64_32', 18: 'ppc', 0x01000012: 'ppc64',
};

const STABS: Record<number, string> = {
    0x20: 'GSYM', 0x22: 'FNAME', 0x24: 'FUN', 0x26: 'STSYM', 0x28: 'LCSYM', 0x2e: 'BNSYM', 0x3c: 'OPT', 0x40: 'RSYM', 0x44: 'SLINE',
    0x4e: 'ENSYM', 0x60: 'SSYM', 0x64: 'SO', 0x66: 'OSO', 0x80: 'LSYM', 0x82: 'BINCL', 0x84: 'SOL', 0x86: 'PARAMS', 0x88: 'VERSION',
    0x8a: 'OLEVEL', 0xa0: 'PSYM', 0xa2: 'EINCL', 0xa4: 'ENTRY', 0xc0: 'LBRAC', 0xc2: 'EXCL', 0xe0: 'RBRAC', 0xe2: 'BCOMM', 0xe4: 'ECOMM',
    0xe8: 'ECOML', 0xfe: 'LENG',
};

const scalar = (v: PlistValue | undefined): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

const cstring = (b: Uint8Array, at: number, n: number): string => {
    let s = '';
    for (let i = at; i < at + n && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
    return s;
};

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const uuidText = (b: Uint8Array): string => {
    const h = hex(b);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
};

interface Slice {
    arch: string;
    offset: number;
    size: number;
}

interface MachSection {
    segment: string;
    name: string;
    size: number;
}

/** The slices of a Mach-O file's head: one for a thin file, one per architecture for a fat one. */
function slicesOf(head: Uint8Array): Slice[] | null {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (head.length < 8) return null;
    const magic = view.getUint32(0, false);
    if (magic === 0xcafebabe || magic === 0xcafebabf) {
        const wide = magic === 0xcafebabf;
        const count = view.getUint32(4, false);
        const step = wide ? 32 : 20;
        const slices: Slice[] = [];
        for (let i = 0; i < Math.min(count, 16) && 8 + (i + 1) * step <= head.length; i++) {
            const at = 8 + i * step;
            const cpu = view.getUint32(at, false);
            const offset = wide ? Number(view.getBigUint64(at + 8, false)) : view.getUint32(at + 8, false);
            const size = wide ? Number(view.getBigUint64(at + 16, false)) : view.getUint32(at + 12, false);
            slices.push({ arch: CPU[cpu] ?? `0x${cpu.toString(16)}`, offset, size });
        }
        return slices;
    }
    const little = view.getUint32(0, true);
    if (little === 0xfeedface || little === 0xfeedfacf) {
        const cpu = view.getUint32(4, true);
        return [{ arch: CPU[cpu] ?? `0x${cpu.toString(16)}`, offset: 0, size: 0 }];
    }
    return null;
}

interface Parsed {
    uuid: string;
    sections: MachSection[];
    symtab?: { symoff: number; nsyms: number; stroff: number; strsize: number };
    wide: boolean;
}

/** The load commands of one slice (`head` starts at the slice): its UUID, sections and symbol table. */
function loadCommands(head: Uint8Array): Parsed | null {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (head.length < 32) return null;
    const magic = view.getUint32(0, true);
    if (magic !== 0xfeedface && magic !== 0xfeedfacf) return null;
    const wide = magic === 0xfeedfacf;
    const ncmds = view.getUint32(16, true);
    let at = wide ? 32 : 28;
    const parsed: Parsed = { uuid: '', sections: [], wide };
    for (let i = 0; i < Math.min(ncmds, 4096) && at + 8 <= head.length; i++) {
        const cmd = view.getUint32(at, true);
        const size = view.getUint32(at + 4, true);
        if (size < 8 || at + size > head.length) break;
        if (cmd === 0x1b && size >= 24) parsed.uuid = uuidText(head.subarray(at + 8, at + 24));
        else if (cmd === 0x2 && size >= 24) {
            parsed.symtab = { symoff: view.getUint32(at + 8, true), nsyms: view.getUint32(at + 12, true), stroff: view.getUint32(at + 16, true), strsize: view.getUint32(at + 20, true) };
        } else if (cmd === 0x19 || cmd === 0x1) {
            const sixtyFour = cmd === 0x19;
            const headSize = sixtyFour ? 72 : 56;
            const sectSize = sixtyFour ? 80 : 68;
            const count = view.getUint32(at + (sixtyFour ? 64 : 48), true);
            for (let s = 0; s < Math.min(count, 256); s++) {
                const so = at + headSize + s * sectSize;
                if (so + sectSize > at + size) break;
                parsed.sections.push({
                    name: cstring(head, so, 16),
                    segment: cstring(head, so + 16, 16),
                    size: sixtyFour ? Number(view.getBigUint64(so + 40, true)) : view.getUint32(so + 36, true),
                });
            }
        }
        at += size;
    }
    return parsed;
}

function symbolType(type: number): string {
    if (type & 0xe0) return `stab ${STABS[type] ?? `0x${type.toString(16)}`}`;
    const kind = type & 0x0e;
    const label = kind === 0xe ? 'section' : kind === 0 ? 'undefined' : kind === 2 ? 'absolute' : kind === 0xa ? 'indirect' : 'prebound';
    return `${label}${type & 1 ? ' ext' : ''}`;
}

/** The first symbols of a slice's symbol table, with their names from the string table's head. */
async function symbolRows(reader: FolderReader, path: string, base: number, parsed: Parsed, signal: AbortSignal): Promise<Row[]> {
    const symtab = parsed.symtab;
    if (!symtab || symtab.nsyms === 0) return [];
    const entry = parsed.wide ? 16 : 12;
    const count = Math.min(symtab.nsyms, SYMBOLS_READ);
    const table = await reader.readBytes(path, { signal, range: { start: base + symtab.symoff, end: base + symtab.symoff + count * entry - 1 } });
    if (!table) return [];
    const strings = await reader.readBytes(path, { signal, range: { start: base + symtab.stroff, end: base + symtab.stroff + Math.min(symtab.strsize, STRINGS_BYTES) - 1 } });
    const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
    const rows: Row[] = [];
    for (let i = 0; i < count && (i + 1) * entry <= table.length; i++) {
        const o = i * entry;
        const strx = view.getUint32(o, true);
        const type = table[o + 4];
        const sect = table[o + 5];
        const value = parsed.wide ? Number(view.getBigUint64(o + 8, true)) : view.getUint32(o + 8, true);
        const name = strings && strx < strings.length ? cstring(strings, strx, 512) : '';
        rows.push({ cells: [name, symbolType(type), sect, `0x${value.toString(16)}`] });
    }
    return rows;
}

export async function openDsym(reader: FolderReader, signal: AbortSignal): Promise<Doc> {
    const plistBytes = await reader.readBytes('Contents/Info.plist', { signal, maxBytes: 1024 * 1024 });
    const info = plistBytes ? plistDict(readPlist(plistBytes)) : null;
    const dwarf = (await reader.list('Contents/Resources/DWARF', signal)).filter((e) => !e.isDir);
    if (!info && dwarf.length === 0) throw new ForensicError('notDsym');

    const summary: Array<[string, string]> = [];
    for (const [key, label] of [['CFBundleIdentifier', 'identifier'], ['CFBundleShortVersionString', 'version'], ['CFBundleVersion', 'build']] as const) {
        const v = info ? scalar(info[key]) : '';
        if (v) summary.push([label, v]);
    }
    const sliceRows: Row[] = [];
    const sectionRows: Row[] = [];
    const symbols: Row[] = [];
    for (const file of dwarf.slice(0, 4)) {
        const path = `Contents/Resources/DWARF/${file.name}`;
        const head = await reader.readBytes(path, { signal, range: { start: 0, end: Math.min(HEAD_BYTES, Math.max(file.size, 64)) - 1 } });
        if (!head) continue;
        const slices = slicesOf(head);
        if (!slices) continue;
        for (const slice of slices) {
            const sliceHead = slice.offset === 0 ? head : await reader.readBytes(path, { signal, range: { start: slice.offset, end: slice.offset + HEAD_BYTES - 1 } }).catch(() => null);
            const parsed = sliceHead ? loadCommands(sliceHead) : null;
            sliceRows.push({ cells: [file.name, slice.arch, parsed?.uuid ?? '', parsed?.symtab?.nsyms ?? 0, slice.size || file.size] });
            if (!parsed) continue;
            for (const s of parsed.sections.slice(0, SECTIONS_SHOWN)) sectionRows.push({ cells: [slice.arch, s.segment, s.name, s.size] });
            if (symbols.length === 0) symbols.push(...await symbolRows(reader, path, slice.offset, parsed, signal));
        }
    }
    if (sliceRows.length === 0 && !info) throw new ForensicError('notDsym');
    return {
        format: 'dsym',
        summary,
        sections: [
            section('slices', [col('file'), col('arch'), col('uuid', { mono: true }), col('symbols', { num: true }), col('size', { num: true })], sliceRows),
            section('machSections', [col('arch'), col('segment', { mono: true }), col('name', { mono: true }), col('size', { num: true })], sectionRows),
            section('symbols', [col('name', { mono: true }), col('type'), col('sect', { num: true }), col('value', { mono: true })], symbols),
        ],
        notes: ['dwarfNotDecoded'],
    };
}
