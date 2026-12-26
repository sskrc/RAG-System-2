/**
 * CAN bus logs as a list of frames: Vector BLF (binary, zlib containers),
 * Vector ASC and PEAK TRC (text). Other objects in a BLF (LIN, FlexRay,
 * Ethernet, text) are only counted by type.
 */

import { unzlibSync } from 'fflate';
import { latin1Text, splitLines } from './format';
import { EmbeddedError } from './error';

export interface CanFrame {
    /** Seconds from the start of the log. */
    t: number;
    channel: number;
    id: number;
    ext: boolean;
    data: Uint8Array;
    dir: '' | 'Rx' | 'Tx';
    fd: boolean;
    rtr: boolean;
}

export interface CanLog {
    format: 'blf' | 'trc' | 'asc';
    frames: CanFrame[];
    /** Frames in the file, which may be more than `frames` holds. */
    total: number;
    /** Objects that are not CAN frames: [type name, count]. */
    other: [string, number][];
    info: [string, string][];
    notes: string[];
}

const MAX_FRAMES = 500_000;
const MAX_INFLATED = 96 * 1024 * 1024;
const FD_LENGTH = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];

const BLF_TYPES: Record<number, string> = {
    2: 'CAN_ERROR', 3: 'CAN_OVERLOAD', 4: 'CAN_STATISTIC', 5: 'APP_TRIGGER', 6: 'ENV_INTEGER', 7: 'ENV_DOUBLE', 8: 'ENV_STRING', 9: 'ENV_DATA',
    11: 'LIN_MESSAGE', 12: 'LIN_CRC_ERROR', 14: 'LIN_RCV_ERROR', 15: 'LIN_SND_ERROR', 16: 'LIN_SLV_TIMEOUT', 20: 'LIN_SLEEP', 21: 'LIN_WAKEUP',
    22: 'MOST_SPY', 29: 'FLEXRAY_DATA', 40: 'J1708_MESSAGE', 65: 'APP_TEXT', 66: 'FLEXRAY_RCVMESSAGE', 71: 'FLEXRAY_STATUS', 72: 'GPS_EVENT',
    73: 'FR_ERROR', 74: 'FR_STATUS', 75: 'FR_STARTCYCLE', 76: 'FR_RCVMESSAGE', 77: 'REALTIMECLOCK', 83: 'LIN_MESSAGE2', 85: 'LIN_SCHED_MODE_CHANGE',
    102: 'ETHERNET_FRAME', 103: 'CAN_FD_ERROR_64', 105: 'AFDX_FRAME', 115: 'CAN_DRIVER_ERROR_EXT',
};

const classicLength = (dlc: number): number => Math.min(dlc, 8);

/* ───────────────────────── BLF ───────────────────────── */

function parseBlf(bytes: Uint8Array, truncated: boolean): CanLog {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 72 || latin1Text(bytes.subarray(0, 4)) !== 'LOGG') throw new EmbeddedError('notBlf');
    const headerSize = dv.getUint32(4, true);
    const info: [string, string][] = [
        ['application', `${bytes[8]} ${bytes[9]}.${bytes[10]}.${bytes[11]}`],
        ['objectCount', String(dv.getUint32(32, true))],
    ];
    const year = dv.getUint16(40, true);
    if (year > 1900) {
        const p = (o: number) => String(dv.getUint16(o, true)).padStart(2, '0');
        info.push(['start', `${year}-${p(42)}-${p(46)} ${p(48)}:${p(50)}:${p(52)}`]);
    }
    // Containers (type 10) hold the objects; deflated ones are inflated and joined into one stream.
    const parts: Uint8Array[] = [];
    let inflated = 0;
    const notes: string[] = [];
    let p = headerSize;
    while (p + 16 <= bytes.length) {
        if (latin1Text(bytes.subarray(p, p + 4)) !== 'LOBJ') break;
        const hsize = dv.getUint16(p + 4, true);
        const size = dv.getUint32(p + 8, true);
        const type = dv.getUint32(p + 12, true);
        if (size < hsize || p + size > bytes.length) { if (!truncated) notes.push('blfCut'); break; }
        if (type === 10 && size >= hsize + 16) {
            const method = dv.getUint16(p + hsize, true);
            const payload = bytes.subarray(p + hsize + 16, p + size);
            if (method === 2) {
                const want = dv.getUint32(p + hsize + 8, true);
                if (inflated + want > MAX_INFLATED) { notes.push('inflateCapped'); break; }
                try {
                    const out = unzlibSync(payload, { out: new Uint8Array(want) });
                    parts.push(out);
                    inflated += out.length;
                } catch {
                    throw new EmbeddedError('blfInflate');
                }
            } else if (method === 0) {
                parts.push(payload);
                inflated += payload.length;
            } else throw new EmbeddedError('blfCompression');
        }
        p += size + (size % 4);
    }
    const stream = new Uint8Array(inflated);
    let w = 0;
    for (const part of parts) { stream.set(part, w); w += part.length; }
    const sv = new DataView(stream.buffer);

    const frames: CanFrame[] = [];
    const other = new Map<string, number>();
    let total = 0;
    let first: number | null = null;
    let q = 0;
    while (q + 16 <= stream.length) {
        if (stream[q] !== 0x4c || stream[q + 1] !== 0x4f || stream[q + 2] !== 0x42 || stream[q + 3] !== 0x4a) { q++; continue; }
        const hsize = sv.getUint16(q + 4, true);
        const version = sv.getUint16(q + 6, true);
        const size = sv.getUint32(q + 8, true);
        const type = sv.getUint32(q + 12, true);
        if (size < 16 || q + size > stream.length) break;
        let hdr = 16, scale = 1e-9, ts = 0;
        if (version === 1 && q + 32 <= stream.length) {
            const flags = sv.getUint32(q + 16, true);
            ts = Number(sv.getBigUint64(q + 24, true));
            scale = flags & 1 ? 1e-5 : 1e-9;
            hdr = 32;
        } else if (version === 2 && q + 28 <= stream.length) {
            ts = Number(sv.getBigUint64(q + 20, true));
            hdr = 28;
        }
        const o = q + Math.max(hdr, hsize);
        const end = q + size;
        let frame: CanFrame | null = null;
        const sec = ts * scale;
        if ((type === 1 || type === 86) && o + 16 <= end) {
            const flags = stream[o + 2];
            const dlc = stream[o + 3];
            const idAt = o + 4;
            const dataAt = type === 1 ? o + 8 : o + 16;
            const rawId = sv.getUint32(idAt, true);
            frame = {
                t: sec, channel: sv.getUint16(o, true), id: rawId & 0x1fffffff, ext: (rawId & 0x80000000) !== 0,
                data: stream.subarray(dataAt, dataAt + classicLength(dlc)), dir: flags & 1 ? 'Tx' : 'Rx', fd: false, rtr: (flags & 0x80) !== 0,
            };
        } else if (type === 100 && o + 20 <= end) {
            const dlc = stream[o + 3];
            const valid = stream[o + 14] || FD_LENGTH[dlc] || 0;
            const rawId = sv.getUint32(o + 4, true);
            frame = {
                t: sec, channel: sv.getUint16(o, true), id: rawId & 0x1fffffff, ext: (rawId & 0x80000000) !== 0,
                data: stream.subarray(o + 20, o + 20 + Math.min(valid, 64)), dir: stream[o + 2] & 1 ? 'Tx' : 'Rx', fd: (stream[o + 13] & 1) !== 0, rtr: false,
            };
        } else if (type === 101 && o + 40 <= end) {
            const valid = stream[o + 2];
            const rawId = sv.getUint32(o + 4, true);
            frame = {
                t: sec, channel: stream[o], id: rawId & 0x1fffffff, ext: (rawId & 0x80000000) !== 0,
                data: stream.subarray(o + 40, o + 40 + Math.min(valid, 64)), dir: stream[o + 34] ? 'Tx' : 'Rx', fd: true, rtr: false,
            };
        } else if (type !== 10) {
            const name = BLF_TYPES[type] ?? `type ${type}`;
            other.set(name, (other.get(name) ?? 0) + 1);
        }
        if (frame) {
            total++;
            if (first === null) first = frame.t;
            if (frames.length < MAX_FRAMES) frames.push(frame);
        }
        q += size + (size % 4);
    }
    if (first !== null) for (const f of frames) f.t -= first;
    if (total > frames.length) notes.push('framesCapped');
    if (truncated) notes.push('headOnly');
    return { format: 'blf', frames, total, other: [...other], info, notes };
}

/* ───────────────────────── text logs ───────────────────────── */

const bytesOf = (tokens: string[], radix: number, count: number): Uint8Array => {
    const out: number[] = [];
    for (let i = 0; i < count && i < tokens.length && i < 64; i++) {
        const v = parseInt(tokens[i], radix);
        if (Number.isNaN(v)) break;
        out.push(v & 0xff);
    }
    return Uint8Array.from(out);
};

/** Vector ASC. Classic frames and CAN FD frames are read; other lines are counted. */
function parseAsc(bytes: Uint8Array, truncated: boolean): CanLog {
    const frames: CanFrame[] = [];
    const other = new Map<string, number>();
    const info: [string, string][] = [];
    const notes: string[] = [];
    let radix = 16;
    let total = 0;
    for (const raw of splitLines(latin1Text(bytes))) {
        const line = raw.trim();
        if (!line) continue;
        if (/^date\s/i.test(line)) { info.push(['start', line.slice(5).trim()]); continue; }
        const base = /^base\s+(hex|dec)/i.exec(line);
        if (base) { radix = base[1].toLowerCase() === 'hex' ? 16 : 10; continue; }
        if (/^(\/\/|internal|Begin|End)/i.test(line)) continue;
        const tk = line.split(/\s+/);
        const t = Number(tk[0]);
        if (Number.isNaN(t)) continue;
        const idOf = (s: string) => ({ id: parseInt(s.replace(/x$/i, ''), radix) || 0, ext: /x$/i.test(s) });
        if (tk[1] === 'CANFD') {
            // t CANFD ch dir id [name] brs esi dlc len data…
            const dir = tk[3] === 'Tx' ? 'Tx' : 'Rx';
            const { id, ext } = idOf(tk[4] ?? '0');
            let k = 5;
            if (!/^[01]$/.test(tk[k] ?? '')) k++;
            const dlc = parseInt(tk[k + 2] ?? '0', 16);
            const len = parseInt(tk[k + 3] ?? '0', radix === 16 ? 16 : 10) || FD_LENGTH[dlc] || 0;
            total++;
            if (frames.length < MAX_FRAMES) frames.push({ t, channel: Number(tk[2]) || 0, id, ext, data: bytesOf(tk.slice(k + 4), radix, len), dir, fd: true, rtr: false });
            continue;
        }
        const channel = Number(tk[1]);
        if (!Number.isNaN(channel) && (tk[4] === 'd' || tk[4] === 'r' || tk[3] === 'd' || tk[3] === 'r')) {
            // t ch id dir d dlc data…   (the direction word sits before the d/r)
            const { id, ext } = idOf(tk[2]);
            const kind = tk[4] ?? '';
            const rtr = kind === 'r';
            const dlc = parseInt(tk[5] ?? '0', 16);
            total++;
            if (frames.length < MAX_FRAMES) frames.push({ t, channel, id, ext, data: rtr ? new Uint8Array(0) : bytesOf(tk.slice(6), radix, classicLength(dlc)), dir: tk[3] === 'Tx' ? 'Tx' : 'Rx', fd: false, rtr });
            continue;
        }
        const kind = (Number.isNaN(Number(tk[1])) ? tk[1] : tk[2]) ?? '?';
        other.set(kind, (other.get(kind) ?? 0) + 1);
    }
    if (total > frames.length) notes.push('framesCapped');
    if (truncated) notes.push('headOnly');
    return { format: 'asc', frames, total, other: [...other], info, notes };
}

/** PEAK TRC, versions 1.x (fixed columns by version) and 2.x (`$COLUMNS`). */
function parseTrc(bytes: Uint8Array, truncated: boolean): CanLog {
    const frames: CanFrame[] = [];
    const other = new Map<string, number>();
    const info: [string, string][] = [];
    const notes: string[] = [];
    let version = 1.1;
    let columns: string[] | null = null;
    let total = 0;
    for (const raw of splitLines(latin1Text(bytes))) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith(';')) {
            const fv = /^;\$FILEVERSION=([\d.]+)/.exec(line);
            if (fv) { version = Number(fv[1]); info.push(['version', fv[1]]); }
            const col = /^;\$COLUMNS=(.*)$/.exec(line);
            if (col) columns = col[1].split(',').map(s => s.trim());
            const st = /^;\$STARTTIME=([\d.]+)/.exec(line);
            if (st) info.push(['start', new Date((Number(st[1]) - 25569) * 86400000).toISOString().replace('T', ' ').slice(0, 19)]);
            continue;
        }
        const tk = line.split(/\s+/);
        if (!(version >= 2 ? /^\d+$/.test(tk[0]) : tk[0].endsWith(')'))) continue;
        let t = 0, channel = 1, id = 0, dir: CanFrame['dir'] = '', len = 0, data: string[] = [], type = 'DT';
        if (version >= 2) {
            const cols = columns ?? (version >= 2.1 ? ['N', 'O', 'T', 'B', 'I', 'd', 'R', 'L', 'D'] : ['N', 'O', 'T', 'I', 'd', 'L', 'D']);
            cols.forEach((c, i) => {
                const v = tk[i] ?? '';
                if (c === 'O') t = Number(v) / 1000;
                else if (c === 'T') type = v;
                else if (c === 'B') channel = Number(v) || 0;
                else if (c === 'I') id = parseInt(v, 16) || 0;
                else if (c === 'd') dir = v === 'Tx' ? 'Tx' : 'Rx';
                else if (c === 'L') len = Number(v) || 0;
                else if (c === 'D') data = tk.slice(i);
            });
        } else {
            t = Number(tk[1]) / 1000;
            if (version < 1.2) { id = parseInt(tk[2], 16); len = Number(tk[3]); data = tk.slice(4); }
            else if (version < 1.3) { channel = Number(tk[2]); id = parseInt(tk[3], 16); len = Number(tk[4]); data = tk.slice(5); }
            else { channel = Number(tk[2]); dir = tk[3] === 'Tx' ? 'Tx' : 'Rx'; id = parseInt(tk[4], 16); len = Number(tk[6]); data = tk.slice(7); }
        }
        if (type !== 'DT' && type !== 'FD' && type !== 'RR') {
            other.set(type, (other.get(type) ?? 0) + 1);
            continue;
        }
        total++;
        if (frames.length < MAX_FRAMES) frames.push({ t, channel, id: id || 0, ext: id > 0x7ff, data: type === 'RR' ? new Uint8Array(0) : bytesOf(data, 16, len), dir, fd: type === 'FD', rtr: type === 'RR' });
    }
    if (!total && !other.size) throw new EmbeddedError('notTrc');
    if (frames.length) { const t0 = frames[0].t; for (const f of frames) f.t -= t0; }
    if (total > frames.length) notes.push('framesCapped');
    if (truncated) notes.push('headOnly');
    return { format: 'trc', frames, total, other: [...other], info, notes };
}

export function parseCanLog(bytes: Uint8Array, filename: string, truncated: boolean): CanLog {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'blf') return parseBlf(bytes, truncated);
    if (ext === 'trc') return parseTrc(bytes, truncated);
    return parseAsc(bytes, truncated);
}

/** `.trc` that is a PEAK trace: the head holds `;$FILEVERSION`. */
export const looksLikePeakTrace = (head: Uint8Array): boolean => /^;\$FILEVERSION=/m.test(latin1Text(head.subarray(0, 4096)));

/** `.asc` that is a Vector log: `date …` and `base hex|dec` lines near the top. */
export function looksLikeVectorAsc(head: Uint8Array): boolean {
    const lines = splitLines(latin1Text(head.subarray(0, 4096))).slice(0, 30);
    return lines.some(l => /^date\s/i.test(l)) && lines.some(l => /^base\s+(hex|dec)\b/i.test(l));
}
