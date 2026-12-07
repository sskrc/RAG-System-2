import { decompress as zstdDecompress } from 'fzstd';
import { Bin, fileSize, unixMs } from './bin';
import { ForensicError, MAX_ROWS, col, section, type Doc, type Row } from './model';

// A systemd journal file (`.journal`): the header, and the log entries with their
// fields (MESSAGE, PRIORITY, _SYSTEMD_UNIT, ...). Both layouts are read (the
// regular one and the compact one of systemd 252 and later). A field value that
// is compressed with ZSTD is decompressed; XZ and LZ4 ones are marked, not read.

export const isJournal = (b: Uint8Array): boolean => b.length >= 8 && b[0] === 0x4c && b[1] === 0x50 && b[2] === 0x4b && b[3] === 0x53 && b[4] === 0x48 && b[5] === 0x48 && b[6] === 0x52 && b[7] === 0x48;

const PRIORITIES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const STATES = ['offline', 'online', 'archived'];
const MAX_FIELD = 16 * 1024;

export function parseJournal(bytes: Uint8Array, truncated: boolean): Doc {
    if (!isJournal(bytes)) throw new ForensicError('notJournal');
    const d = new Bin(bytes);
    const incompatible = d.u32(12);
    const compact = (incompatible & 16) !== 0;
    const headerSize = d.u64(88);
    if (headerSize < 208 || headerSize > 4096) throw new ForensicError('badStructure');
    const nEntries = d.u64(152);
    const summary: Array<[string, string]> = [
        ['state', STATES[d.u8(16)] ?? String(d.u8(16))],
        ['machineId', d.hex(40, 16)],
        ['bootId', d.hex(56, 16)],
        ['entries', String(nEntries)],
        ['first', unixMs(d.u64(184) / 1000)],
        ['last', unixMs(d.u64(192) / 1000)],
        ['size', fileSize(d.u64(96) + headerSize)],
        ['layout', `${compact ? 'compact' : 'regular'}${incompatible & 1 ? ', XZ' : ''}${incompatible & 2 ? ', LZ4' : ''}${incompatible & 8 ? ', ZSTD' : ''}`],
    ];
    const dataAt = new Map<number, [number, number, number]>();
    const entries: Array<{ at: number; items: number[] }> = [];
    let total = 0;
    let p = headerSize;
    while (p + 16 <= bytes.length) {
        const type = d.u8(p);
        const flags = d.u8(p + 1);
        const size = d.u64(p + 8);
        if (size < 16 || type > 7) break;
        if (p + size > bytes.length) break;
        if (type === 1) {
            const payload = p + (compact ? 72 : 64);
            if (payload <= p + size) dataAt.set(p, [payload, p + size - payload, flags]);
        } else if (type === 3) {
            total++;
            if (entries.length < MAX_ROWS) {
                const per = compact ? 4 : 16;
                const n = Math.floor((size - 64) / per);
                const items: number[] = [];
                for (let i = 0; i < Math.min(n, 256); i++) items.push(compact ? d.u32(p + 64 + i * 4) : d.u64(p + 64 + i * 16));
                entries.push({ at: p, items });
            }
        }
        p += (size + 7) & ~7;
    }
    let compressedSkipped = false;
    const field = (offset: number): string => {
        const rec = dataAt.get(offset);
        if (!rec) return '';
        const [start, len, flags] = rec;
        if (flags & 4) {
            try {
                // The payload starts with the uncompressed size (u64), then the ZSTD frame.
                return new TextDecoder().decode(zstdDecompress(bytes.subarray(start + 8, start + len)).subarray(0, MAX_FIELD));
            } catch {
                return '(compressed)';
            }
        }
        if (flags & 3) { compressedSkipped = true; return '(compressed)'; }
        return new TextDecoder().decode(bytes.subarray(start, start + Math.min(len, MAX_FIELD)));
    };
    const rows: Row[] = entries.map(e => {
        const fields = e.items.map(field).filter(f => f.includes('='));
        const get = (name: string) => fields.find(f => f.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
        const prio = Number(get('PRIORITY'));
        return {
            cells: [
                unixMs(d.u64(e.at + 24) / 1000),
                get('PRIORITY') === '' ? '' : PRIORITIES[prio] ?? get('PRIORITY'),
                get('_SYSTEMD_UNIT') || get('SYSLOG_IDENTIFIER') || get('_COMM'),
                get('MESSAGE').replace(/\n/g, ' ').slice(0, 400),
            ],
            detail: fields.map(f => (f.length > 2000 ? `${f.slice(0, 2000)}…` : f)).join('\n'),
        };
    });
    const notes: string[] = [];
    if (truncated) notes.push('headOnly');
    if (compressedSkipped) notes.push('journalCompressed');
    return {
        format: 'journal',
        summary,
        sections: [section('entries', [col('time', { mono: true }), col('priority'), col('unit'), col('message')], rows, total)],
        notes,
    };
}
