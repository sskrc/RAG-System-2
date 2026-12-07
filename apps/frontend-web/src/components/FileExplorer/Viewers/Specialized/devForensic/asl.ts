import { Bin, printable, unixMs } from './bin';
import { ForensicError, MAX_ROWS, col, section, type Doc, type Row } from './model';

// An Apple System Log database (`.asl`, big-endian "ASL DB"): the records of the
// linked list with their time, level, sender, facility, message and extra fields.

export const isAsl = (b: Uint8Array): boolean => b.length >= 64 && b[0] === 0x41 && b[1] === 0x53 && b[2] === 0x4c && b[3] === 0x20 && b[4] === 0x44 && b[5] === 0x42 && b[6] === 0;

const LEVELS = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];

export function parseAsl(bytes: Uint8Array): Doc {
    if (!isAsl(bytes)) throw new ForensicError('notAsl');
    const d = new Bin(bytes, false);
    /** A string reference: stored inline (top byte 0x80 | length) or as an offset to a string record. */
    const str = (at: number): string => {
        const top = d.u8(at);
        if (top & 0x80) return printable(d.latin1(at + 1, top & 0x7f));
        const off = d.u64(at);
        if (off === 0 || !d.has(off, 6)) return '';
        const len = d.u32(off + 2);
        return printable(new TextDecoder().decode(bytes.subarray(off + 6, off + 6 + Math.max(0, Math.min(len - 1, 1 << 16)))));
    };
    const rows: Row[] = [];
    const seen = new Set<number>();
    let total = 0;
    let p = d.u64(16);
    let first = '';
    let last = '';
    while (p > 0 && d.has(p, 114) && !seen.has(p) && total < 2_000_000) {
        seen.add(p);
        const next = d.u64(p + 6);
        const time = unixMs(d.u64(p + 22) * 1000 + Math.floor(d.u32(p + 30) / 1e6));
        const level = d.u16(p + 34);
        const kv = Math.min(Math.floor(d.u32(p + 62) / 2), 512); // counts the 64-bit words: a key and a value each
        total++;
        first ||= time;
        last = time;
        if (rows.length < MAX_ROWS) {
            const fields: string[] = [];
            for (let i = 0; i < kv && d.has(p + 114 + i * 16, 16); i++) fields.push(`${str(p + 114 + i * 16)} = ${str(p + 122 + i * 16)}`);
            const sender = str(p + 74);
            rows.push({
                cells: [time, LEVELS[level] ?? String(level), sender, str(p + 82), d.u32(p + 38), str(p + 90).replace(/\n/g, ' ').slice(0, 400)],
                detail: [`host = ${str(p + 66)}`, `sender = ${sender}`, `pid = ${d.u32(p + 38)}  uid = ${d.u32(p + 42)}  gid = ${d.u32(p + 46)}`, ...fields].join('\n'),
            });
        }
        p = next;
    }
    return {
        format: 'asl',
        summary: [['version', String(d.u32(12))], ['records', String(total)], ['first', first], ['last', last]],
        sections: [section('records', [col('time', { mono: true }), col('level'), col('sender'), col('facility'), col('pid', { num: true }), col('message')], rows, total)],
        notes: [],
    };
}
