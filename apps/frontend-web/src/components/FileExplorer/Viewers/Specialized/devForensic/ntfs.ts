import { Bin, fileSize, filetime, hex } from './bin';
import { ForensicError, MAX_ROWS, col, section, type Doc, type Row } from './model';

// NTFS metadata: the Master File Table (`$MFT`) as a table of files with their paths,
// sizes and timestamps, and the change journal (`$UsnJrnl:$J`, `.usn`) as a table of
// changes. Both are read from the bytes of the extracted file.

const MAX_RECORDS = 1_000_000;

export const isMft = (b: Uint8Array): boolean => b.length >= 1024 && b[0] === 0x46 && b[1] === 0x49 && b[2] === 0x4c && b[3] === 0x45 && b[4] === 0x30 && b[6] === 3;

interface MftEntry { name: string; parent: number; used: boolean; dir: boolean; size: number; created: string; modified: string; recordTime: string; namespace: number }

export function parseMft(bytes: Uint8Array, truncated: boolean): Doc {
    if (!isMft(bytes)) throw new ForensicError('notMft');
    const d0 = new Bin(bytes);
    const recSize = d0.u32(28) === 1024 || d0.u32(28) === 4096 ? d0.u32(28) : 1024;
    const count = Math.min(Math.floor(bytes.length / recSize), MAX_RECORDS);
    const entries: Array<MftEntry | null> = new Array(count).fill(null);
    let used = 0;
    let dirs = 0;
    let deleted = 0;
    const rec = new Uint8Array(recSize);
    for (let n = 0; n < count; n++) {
        rec.set(bytes.subarray(n * recSize, (n + 1) * recSize));
        const d = new Bin(rec);
        if (d.latin1(0, 4) !== 'FILE') continue;
        // Undo the fixups: the last two bytes of each 512-byte sector hold the update sequence number.
        const usaOff = d.u16(4);
        const usaCount = d.u16(6);
        if (usaOff + usaCount * 2 > recSize) continue;
        for (let i = 1; i < usaCount && i * 512 <= recSize; i++) {
            rec[i * 512 - 2] = rec[usaOff + i * 2];
            rec[i * 512 - 1] = rec[usaOff + i * 2 + 1];
        }
        const flags = d.u16(22);
        const e: MftEntry = { name: '', parent: -1, used: (flags & 1) !== 0, dir: (flags & 2) !== 0, size: 0, created: '', modified: '', recordTime: '', namespace: 9 };
        let a = d.u16(20);
        while (a + 24 <= recSize) {
            const type = d.u32(a);
            const len = d.u32(a + 4);
            if (type === 0xffffffff || len < 24 || a + len > recSize) break;
            const resident = d.u8(a + 8) === 0;
            const nameLen = d.u8(a + 9);
            if (resident) {
                const c = a + d.u16(a + 20);
                if (type === 0x10 && c + 32 <= recSize) {
                    e.created = filetime(d.u64(c));
                    e.modified = filetime(d.u64(c + 8));
                    e.recordTime = filetime(d.u64(c + 16));
                } else if (type === 0x30 && c + 66 <= recSize) {
                    const ns = d.u8(c + 65);
                    // Prefer the long Win32 name over the 8.3 one.
                    if (ns !== 2 && (e.namespace === 9 || e.namespace === 2 || ns === 1 || ns === 3)) {
                        e.name = d.utf16(c + 66, d.u8(c + 64) * 2);
                        e.parent = d.u64(c) % 281474976710656;
                        e.namespace = ns;
                    } else if (e.namespace === 9) { e.name = d.utf16(c + 66, d.u8(c + 64) * 2); e.parent = d.u64(c) % 281474976710656; e.namespace = ns; }
                } else if (type === 0x80 && nameLen === 0) e.size = d.u32(a + 16);
            } else if (type === 0x80 && nameLen === 0 && a + 56 <= recSize) e.size = d.u64(a + 48);
            a += len;
        }
        entries[n] = e;
        if (e.used) used++; else deleted++;
        if (e.dir) dirs++;
    }
    const pathOf = (n: number): string => {
        const parts: string[] = [];
        let cur = n;
        for (let depth = 0; depth < 64; depth++) {
            const e = entries[cur];
            if (!e) { parts.push('?'); break; }
            if (cur === 5) break;
            parts.push(e.name || `[${cur}]`);
            if (e.parent === cur || e.parent < 0) break;
            cur = e.parent;
        }
        return `\\${parts.reverse().join('\\')}`;
    };
    const rows: Row[] = [];
    let listed = 0;
    for (let n = 0; n < count; n++) {
        const e = entries[n];
        if (!e || !e.name) continue;
        listed++;
        if (rows.length < MAX_ROWS) rows.push({ cells: [n, pathOf(n), e.dir ? null : e.size, `${e.dir ? 'D' : ''}${e.used ? '' : 'X'}`, e.created, e.modified, e.recordTime] });
    }
    const notes = ['mftNoOffsets'];
    if (truncated) notes.push('headOnly');
    return {
        format: 'mft',
        summary: [['recordSize', String(recSize)], ['records', String(count)], ['inUse', String(used)], ['deleted', String(deleted)], ['directories', String(dirs)], ['size', fileSize(bytes.length)]],
        sections: [section('files', [col('record', { num: true }), col('path', { mono: true }), col('size', { num: true }), col('flags', { mono: true }), col('created', { mono: true }), col('modified', { mono: true }), col('mftModified', { mono: true })], rows, listed)],
        notes,
    };
}

// --- USN journal -----------------------------------------------------------------

const REASONS: Array<[number, string]> = [
    [0x1, 'DATA_OVERWRITE'], [0x2, 'DATA_EXTEND'], [0x4, 'DATA_TRUNCATION'], [0x10, 'NAMED_DATA_OVERWRITE'], [0x20, 'NAMED_DATA_EXTEND'], [0x40, 'NAMED_DATA_TRUNCATION'],
    [0x100, 'FILE_CREATE'], [0x200, 'FILE_DELETE'], [0x400, 'EA_CHANGE'], [0x800, 'SECURITY_CHANGE'], [0x1000, 'RENAME_OLD_NAME'], [0x2000, 'RENAME_NEW_NAME'],
    [0x4000, 'INDEXABLE_CHANGE'], [0x8000, 'BASIC_INFO_CHANGE'], [0x10000, 'HARD_LINK_CHANGE'], [0x20000, 'COMPRESSION_CHANGE'], [0x40000, 'ENCRYPTION_CHANGE'],
    [0x80000, 'OBJECT_ID_CHANGE'], [0x100000, 'REPARSE_POINT_CHANGE'], [0x200000, 'STREAM_CHANGE'], [0x80000000, 'CLOSE'],
];

/** The offset of the first USN record (the journal is sparse: its start is zeros), or -1. */
function firstUsnRecord(b: Uint8Array): number {
    const d = new Bin(b);
    for (let p = 0; p + 64 <= Math.min(b.length, 1 << 24); p += 8) {
        if (d.u32(p) === 0) continue;
        const size = d.u32(p);
        const major = d.u16(p + 4);
        return size >= 60 && size < 4096 && (major === 2 || major === 3 || major === 4) && d.u16(p + 6) === 0 ? p : -1;
    }
    return -1;
}

export const isUsn = (b: Uint8Array): boolean => firstUsnRecord(b.subarray(0, Math.min(b.length, 1 << 20))) >= 0;

export function parseUsn(bytes: Uint8Array, truncated: boolean): Doc {
    const start = firstUsnRecord(bytes);
    if (start < 0) throw new ForensicError('notUsn');
    const d = new Bin(bytes);
    const rows: Row[] = [];
    let total = 0;
    let p = start;
    let first = '';
    let last = '';
    while (p + 60 <= bytes.length) {
        const size = d.u32(p);
        if (size === 0) { p += 8; continue; }
        const major = d.u16(p + 4);
        if (size < 60 || size > 65536 || (major !== 2 && major !== 3) || p + size > bytes.length) { p += 8; continue; }
        const v3 = major === 3;
        const time = filetime(d.u64(p + (v3 ? 48 : 32)));
        const reason = d.u32(p + (v3 ? 56 : 40));
        const nameLen = d.u16(p + (v3 ? 72 : 56));
        const nameOff = d.u16(p + (v3 ? 74 : 58));
        total++;
        first ||= time;
        last = time;
        if (rows.length < MAX_ROWS) {
            const reasons = REASONS.filter(([m]) => (reason & m) !== 0).map(([, n]) => n).join(' | ');
            rows.push({ cells: [d.u64(p + (v3 ? 40 : 24)), time, d.utf16(p + nameOff, nameLen), reasons || `0x${hex(reason)}`, d.u64(p + 8) % 281474976710656, d.u64(p + (v3 ? 24 : 16)) % 281474976710656] });
        }
        p += (size + 7) & ~7;
    }
    return {
        format: 'usn',
        summary: [['records', String(total)], ['first', first], ['last', last]],
        sections: [section('changes', [col('usn', { num: true }), col('time', { mono: true }), col('name', { mono: true }), col('reasons'), col('fileRecord', { num: true }), col('parentRecord', { num: true })], rows, total)],
        notes: truncated ? ['headOnly'] : [],
    };
}
