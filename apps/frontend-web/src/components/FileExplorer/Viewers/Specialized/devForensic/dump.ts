import { Bin, fileSize, hex, printable, unixMs } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// Crash dumps: a Windows minidump (dmp, mdmp; also what Breakpad and Crashpad write
// on every platform) and an ELF core file. Both are read for what they say about
// the crash (the exception, the threads, the modules), not for the memory itself.

const STREAM_NAMES: Record<number, string> = {
    3: 'ThreadList', 4: 'ModuleList', 5: 'MemoryList', 6: 'Exception', 7: 'SystemInfo', 8: 'ThreadExList',
    9: 'Memory64List', 10: 'CommentA', 11: 'CommentW', 12: 'HandleData', 13: 'FunctionTable', 14: 'UnloadedModuleList',
    15: 'MiscInfo', 16: 'MemoryInfoList', 17: 'ThreadInfoList', 18: 'HandleOperationList', 19: 'Token', 21: 'SystemMemoryInfo',
    24: 'ThreadNames', 0x47670001: 'LinuxCpuInfo', 0x47670002: 'LinuxProcStatus', 0x47670003: 'LinuxLsbRelease',
    0x47670004: 'LinuxCmdLine', 0x47670005: 'LinuxEnviron', 0x47670006: 'LinuxAuxv', 0x47670007: 'LinuxMaps',
    0x47670008: 'LinuxDsoDebug',
};

const ARCH: Record<number, string> = { 0: 'x86', 5: 'ARM', 6: 'IA-64', 9: 'x86-64', 12: 'ARM64', 0x8001: 'MIPS', 0x8002: 'Alpha', 0x8003: 'PowerPC' };
const PLATFORM: Record<number, string> = { 0: 'Win32s', 1: 'Windows 9x', 2: 'Windows NT', 0x8000: 'Unix', 0x8101: 'macOS', 0x8102: 'iOS', 0x8201: 'Linux', 0x8202: 'Solaris', 0x8203: 'Android', 0x8204: 'PS3', 0x8205: 'NaCl' };
const EXCEPTIONS: Record<number, string> = {
    0xc0000005: 'ACCESS_VIOLATION', 0xc00000fd: 'STACK_OVERFLOW', 0x80000003: 'BREAKPOINT', 0xc0000094: 'INT_DIVIDE_BY_ZERO',
    0xc000001d: 'ILLEGAL_INSTRUCTION', 0xc0000409: 'STACK_BUFFER_OVERRUN', 0xc0000374: 'HEAP_CORRUPTION', 0xe06d7363: 'C++ EXCEPTION',
    0xc0000025: 'NONCONTINUABLE_EXCEPTION', 0xc0000096: 'PRIV_INSTRUCTION', 0xc000008c: 'ARRAY_BOUNDS_EXCEEDED', 0x80000004: 'SINGLE_STEP',
};
const SIGNALS: Record<number, string> = { 4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 7: 'SIGBUS', 8: 'SIGFPE', 9: 'SIGKILL', 11: 'SIGSEGV', 13: 'SIGPIPE', 15: 'SIGTERM' };

const MAX_LIST = 20000;

/** The first bytes of a minidump (`MDMP`). */
export const isMinidump = (b: Uint8Array): boolean => b.length >= 32 && b[0] === 0x4d && b[1] === 0x44 && b[2] === 0x4d && b[3] === 0x50;

/** An ELF file of type CORE. */
export function isElfCore(b: Uint8Array): boolean {
    return b.length >= 64 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46 && ((b[5] === 1 && b[17] === 0 && b[16] === 4) || (b[5] === 2 && b[16] === 0 && b[17] === 4));
}

function mdString(d: Bin, rva: number): string {
    if (!rva || !d.has(rva, 4)) return '';
    const n = d.u32(rva);
    return d.has(rva + 4, n) ? d.utf16(rva + 4, n) : '';
}

export function parseMinidump(bytes: Uint8Array): Doc {
    const d = new Bin(bytes);
    if (!isMinidump(bytes)) throw new ForensicError('notDump');
    const nStreams = d.u32(8);
    const dirRva = d.u32(12);
    if (!d.has(dirRva, nStreams * 12) || nStreams > 4096) throw new ForensicError('badStructure');
    const dir = new Map<number, { size: number; rva: number }>();
    const streamRows: Row[] = [];
    for (let i = 0; i < nStreams; i++) {
        const o = dirRva + i * 12;
        const type = d.u32(o);
        const size = d.u32(o + 4);
        const rva = d.u32(o + 8);
        dir.set(type, { size, rva });
        const text = type >= 0x47670001 && type <= 0x47670008 && d.has(rva, size) ? new TextDecoder().decode(bytes.subarray(rva, rva + Math.min(size, 200000))) : undefined;
        streamRows.push({ cells: [STREAM_NAMES[type] ?? `0x${hex(type, 8)}`, type, size, rva], detail: text });
    }
    const summary: Array<[string, string]> = [
        ['timestamp', unixMs(d.u32(20) * 1000)],
        ['streams', String(nStreams)],
    ];
    const sections = [];
    const notes: string[] = [];

    const sys = dir.get(7);
    if (sys && d.has(sys.rva, 24)) {
        const arch = d.u16(sys.rva);
        const platform = d.u32(sys.rva + 20);
        const csd = mdString(d, d.u32(sys.rva + 24));
        summary.push(['arch', ARCH[arch] ?? String(arch)], ['cpus', String(d.u8(sys.rva + 6))],
            ['os', `${PLATFORM[platform] ?? `0x${hex(platform)}`} ${d.u32(sys.rva + 8)}.${d.u32(sys.rva + 12)}.${d.u32(sys.rva + 16)}${csd ? ` ${csd}` : ''}`]);
    }
    const exc = dir.get(6);
    if (exc && d.has(exc.rva, 32)) {
        const code = d.u32(exc.rva + 8);
        const addr = d.u64(exc.rva + 24);
        const label = EXCEPTIONS[code] ?? SIGNALS[code];
        summary.push(['exception', `0x${hex(code, 8)}${label ? ` ${label}` : ''}`], ['exceptionAddress', `0x${hex(addr)}`], ['crashThread', String(d.u32(exc.rva))]);
    }
    // Threads, with names from ThreadNames when the dump has them.
    const names = new Map<number, string>();
    const tn = dir.get(24);
    if (tn && d.has(tn.rva, 4)) {
        const n = Math.min(d.u32(tn.rva), 100000);
        for (let i = 0; i < n && d.has(tn.rva + 4 + i * 12, 12); i++) names.set(d.u32(tn.rva + 4 + i * 12), mdString(d, d.u64(tn.rva + 8 + i * 12)));
    }
    const tl = dir.get(3);
    if (tl && d.has(tl.rva, 4)) {
        const n = Math.min(d.u32(tl.rva), MAX_LIST);
        const rows: Row[] = [];
        for (let i = 0; i < n && d.has(tl.rva + 4 + i * 48, 48); i++) {
            const o = tl.rva + 4 + i * 48;
            const id = d.u32(o);
            rows.push({ cells: [id, names.get(id) ?? '', `0x${hex(d.u64(o + 16))}`, `0x${hex(d.u64(o + 24))}`, d.u32(o + 32), d.u32(o + 4)] });
        }
        summary.push(['threads', String(rows.length)]);
        sections.push(section('threads', [col('id', { num: true }), col('name'), col('teb', { mono: true }), col('stackStart', { mono: true }), col('stackSize', { num: true }), col('suspend', { num: true })], rows));
    }
    const ml = dir.get(4);
    if (ml && d.has(ml.rva, 4)) {
        const n = Math.min(d.u32(ml.rva), MAX_LIST);
        const rows: Row[] = [];
        for (let i = 0; i < n && d.has(ml.rva + 4 + i * 108, 108); i++) {
            const o = ml.rva + 4 + i * 108;
            const ms = d.u32(o + 24 + 8);
            const ls = d.u32(o + 24 + 12);
            const version = ms || ls ? `${ms >>> 16}.${ms & 0xffff}.${ls >>> 16}.${ls & 0xffff}` : '';
            rows.push({ cells: [mdString(d, d.u32(o + 20)), `0x${hex(d.u64(o))}`, d.u32(o + 8), version, unixMs(d.u32(o + 16) * 1000)] });
        }
        summary.push(['modules', String(rows.length)]);
        sections.push(section('modules', [col('name', { mono: true }), col('base', { mono: true }), col('size', { num: true }), col('version'), col('timestamp')], rows));
    }
    const mem = dir.get(5);
    if (mem && d.has(mem.rva, 4)) summary.push(['memoryRanges', String(d.u32(mem.rva))]);
    const mem64 = dir.get(9);
    if (mem64 && d.has(mem64.rva, 16)) summary.push(['memoryRanges', String(d.u64(mem64.rva))]);
    if (!tl && !ml) notes.push('dumpNoLists');
    sections.push(section('streams', [col('name'), col('type', { num: true }), col('size', { num: true }), col('offset', { num: true })], streamRows));
    return { format: 'minidump', summary, sections, notes };
}

// --- ELF core ------------------------------------------------------------------

const MACHINES: Record<number, string> = { 3: 'x86', 8: 'MIPS', 20: 'PowerPC', 21: 'PowerPC64', 40: 'ARM', 62: 'x86-64', 183: 'AArch64', 243: 'RISC-V', 22: 'S390' };

export function parseElfCore(bytes: Uint8Array): Doc {
    if (!isElfCore(bytes)) throw new ForensicError('notDump');
    const is64 = bytes[4] === 2;
    const d = new Bin(bytes, bytes[5] === 1);
    const phoff = is64 ? d.u64(32) : d.u32(28);
    const phentsize = d.u16(is64 ? 54 : 42);
    const phnum = d.u16(is64 ? 56 : 44);
    const machine = d.u16(18);
    const word = is64 ? 8 : 4;
    const rd = (o: number) => (is64 ? d.u64(o) : d.u32(o));
    const loads: Row[] = [];
    const notes: Array<{ off: number; size: number }> = [];
    let loadBytes = 0;
    for (let i = 0; i < Math.min(phnum, 65535); i++) {
        const o = phoff + i * phentsize;
        if (!d.has(o, phentsize)) break;
        const type = d.u32(o);
        const flags = is64 ? d.u32(o + 4) : d.u32(o + 24);
        const off = is64 ? d.u64(o + 8) : d.u32(o + 4);
        const vaddr = is64 ? d.u64(o + 16) : d.u32(o + 8);
        const filesz = is64 ? d.u64(o + 32) : d.u32(o + 16);
        const memsz = is64 ? d.u64(o + 40) : d.u32(o + 20);
        if (type === 4) notes.push({ off, size: filesz });
        else if (type === 1) {
            loadBytes += filesz;
            if (loads.length < MAX_LIST) loads.push({ cells: [`0x${hex(vaddr)}`, memsz, filesz, `${flags & 4 ? 'r' : '-'}${flags & 2 ? 'w' : '-'}${flags & 1 ? 'x' : '-'}`] });
        }
    }
    const summary: Array<[string, string]> = [['arch', `${MACHINES[machine] ?? machine} ${is64 ? '64-bit' : '32-bit'}`]];
    let threads = 0;
    let signal = 0;
    const files: Row[] = [];
    const notesOut: string[] = [];
    for (const n of notes) {
        let p = n.off;
        const end = n.off + n.size;
        while (d.has(p, 12) && p + 12 <= end) {
            const namesz = d.u32(p);
            const descsz = d.u32(p + 4);
            const type = d.u32(p + 8);
            const name = d.cstr(p + 12, namesz);
            const desc = p + 12 + ((namesz + 3) & ~3);
            if (!d.has(desc, descsz)) break;
            if (name === 'CORE') {
                if (type === 1) {
                    threads++;
                    if (threads === 1 && descsz >= 16) signal = d.u32(desc);
                    if (threads === 1 && is64 && descsz >= 36) summary.push(['pid', String(d.u32(desc + 32))]);
                } else if (type === 3 && is64 && descsz >= 136) {
                    summary.push(['command', printable(d.cstr(desc + 40, 16))], ['arguments', printable(d.cstr(desc + 56, 80)).trim()]);
                } else if (type === 0x46494c45 && descsz >= word * 2) {
                    const count = Math.min(rd(desc), 100000);
                    const table = desc + word * 2;
                    let sp = table + count * word * 3;
                    for (let i = 0; i < count && d.has(table + i * word * 3, word * 3); i++) {
                        const o = table + i * word * 3;
                        const path = d.cstr(sp, 4096);
                        sp += path.length + 1;
                        if (files.length < MAX_LIST) files.push({ cells: [path, `0x${hex(rd(o))}`, rd(o + word) - rd(o), rd(o + word * 2) * 4096] });
                    }
                }
            }
            p = desc + ((descsz + 3) & ~3);
        }
    }
    if (signal) summary.push(['signal', `${signal}${SIGNALS[signal] ? ` ${SIGNALS[signal]}` : ''}`]);
    summary.push(['threads', String(threads)], ['segments', String(loads.length)], ['memoryInFile', fileSize(loadBytes)]);
    if (notes.length === 0 || threads === 0) notesOut.push('coreNoNotes');
    const sections = [];
    if (files.length > 0) sections.push(section('mappedFiles', [col('path', { mono: true }), col('base', { mono: true }), col('size', { num: true }), col('offset', { num: true })], files));
    sections.push(section('segments', [col('address', { mono: true }), col('memSize', { num: true }), col('fileSize', { num: true }), col('flags', { mono: true })], loads));
    return { format: 'elfCore', summary, sections, notes: notesOut };
}

