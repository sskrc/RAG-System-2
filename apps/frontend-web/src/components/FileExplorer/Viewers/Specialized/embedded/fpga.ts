/**
 * FPGA / CPLD configuration files, as far as their layout is public:
 *
 *   .bit   Xilinx: a field header (design, part, date, time, length), then the bitstream
 *   .rbf   Intel/Altera raw binary: no header at all
 *   .sof / .pof   Intel/Altera object files: the header is not documented, so the strings in it are shown
 *   .jed   JEDEC fuse map (JESD3): text fields ended by `*`, fuses as `L<address> 0101…`
 *   .svf / .xsvf   JTAG programming scripts (SVF text; XSVF binary): the command list
 */

import { hex, hex0x, latin1Text, printableRuns, splitLines } from './format';
import { EmbeddedError } from './error';
import type { MemSegment } from './memoryImage';

export interface CommandRow {
    n: number;
    name: string;
    text: string;
}

export interface FpgaDoc {
    format: 'bit' | 'rbf' | 'sof' | 'pof' | 'jed' | 'svf' | 'xsvf';
    /** Header rows: [key id, value]. */
    info: [string, string][];
    notes: string[];
    /** The configuration bytes, for the memory dump. */
    segments?: MemSegment[];
    /** JEDEC fuses, one byte (0 or 1) each. */
    fuses?: Uint8Array;
    commands?: { total: number; counts: [string, number][]; list: CommandRow[] };
    /** Printable strings found in an object file's header. */
    strings?: string[];
    /** Source text of a JEDEC or SVF file. */
    text?: string;
}

const MAX_DUMP = 16 * 1024 * 1024;
const MAX_FUSES = 8 * 1024 * 1024;
const MAX_COMMANDS = 4000;

function dumpOf(bytes: Uint8Array, notes: string[]): MemSegment[] {
    if (bytes.length > MAX_DUMP) notes.push('dumpCapped');
    return bytes.length ? [{ start: 0, data: bytes.subarray(0, MAX_DUMP) }] : [];
}

const SYNC = [0xaa, 0x99, 0x55, 0x66];

/** Offset of the Xilinx sync word AA 99 55 66 in the first bytes, or -1. */
function findSync(b: Uint8Array): number {
    const n = Math.min(b.length - 4, 1024);
    for (let i = 0; i <= n; i++) {
        if (b[i] === SYNC[0] && b[i + 1] === SYNC[1] && b[i + 2] === SYNC[2] && b[i + 3] === SYNC[3]) return i;
    }
    return -1;
}

function parseBit(b: Uint8Array, truncated: boolean): FpgaDoc {
    const notes: string[] = [];
    const info: [string, string][] = [];
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let dataStart = 0;
    const fieldLen = b.length >= 2 ? dv.getUint16(0, false) : 0;
    const hasHeader = fieldLen === 9 && b.length > 13 && b[2] === 0x0f && b[3] === 0xf0;
    if (hasHeader) {
        let p = 2 + fieldLen + 2; // the 9-byte magic, then a 2-byte count
        const names: Record<string, string> = { a: 'design', b: 'part', c: 'date', d: 'time' };
        let declared: number | null = null;
        while (p < b.length) {
            const tag = String.fromCharCode(b[p]);
            if (tag === 'e') {
                if (p + 5 > b.length) throw new EmbeddedError('truncatedHeader');
                declared = dv.getUint32(p + 1, false);
                dataStart = p + 5;
                break;
            }
            if (!(tag in names) || p + 3 > b.length) throw new EmbeddedError('badHeader');
            const len = dv.getUint16(p + 1, false);
            const raw = latin1Text(b.subarray(p + 3, p + 3 + len)).replace(/\0+$/, '');
            if (tag === 'a') {
                const [design, ...rest] = raw.split(';');
                info.push(['design', design]);
                for (const r of rest) {
                    const eq = r.indexOf('=');
                    info.push([eq > 0 ? r.slice(0, eq) : 'attr', eq > 0 ? r.slice(eq + 1) : r]);
                }
            } else info.push([names[tag], raw]);
            p += 3 + len;
        }
        if (declared === null) throw new EmbeddedError('badHeader');
        info.push(['bitstreamLength', `${declared} B`]);
        if (!truncated && dataStart + declared !== b.length) notes.push('lengthMismatch');
    } else notes.push('rawBitstream');
    const body = b.subarray(dataStart);
    const sync = findSync(body);
    info.push(['syncWord', sync >= 0 ? `AA995566 @ ${hex0x(sync)}` : '-']);
    if (truncated) notes.push('headOnly');
    return { format: 'bit', info, notes, segments: dumpOf(body, notes) };
}

function parseRbf(b: Uint8Array, truncated: boolean): FpgaDoc {
    const notes: string[] = [];
    if (truncated) notes.push('headOnly');
    const sync = findSync(b);
    const info: [string, string][] = [['size', `${b.length} B`]];
    if (sync >= 0) info.push(['syncWord', `AA995566 @ ${hex0x(sync)}`]);
    info.push(['firstBytes', Array.from(b.subarray(0, 16), v => hex(v, 2)).join(' ')]);
    notes.push('noHeader');
    return { format: 'rbf', info, notes, segments: dumpOf(b, notes) };
}

function parseObject(b: Uint8Array, format: 'sof' | 'pof', truncated: boolean): FpgaDoc {
    const notes: string[] = ['undocumentedHeader'];
    if (truncated) notes.push('headOnly');
    const magic = b.subarray(0, 4);
    const printable = Array.from(magic).every(v => v >= 0x20 && v < 0x7f);
    const info: [string, string][] = [
        ['size', `${b.length} B`],
        ['magic', printable ? latin1Text(magic) : Array.from(magic, v => hex(v, 2)).join(' ')],
    ];
    return { format, info, notes, strings: printableRuns(b.subarray(0, 16384), 5, 30), segments: dumpOf(b, notes) };
}

/** JEDEC fuse list. The transmission checksum after the ETX is not checked. */
function parseJed(b: Uint8Array, truncated: boolean): FpgaDoc {
    const text = latin1Text(b);
    const stx = text.indexOf('\x02');
    const etx = text.indexOf('\x03');
    const body = text.slice(stx >= 0 ? stx + 1 : 0, etx >= 0 ? etx : undefined);
    const fields = body.split('*');
    const notes: string[] = [];
    const info: [string, string][] = [];
    let count = 0, pins = 0, defaultBit = 0, security = '', declaredSum: number | null = null;
    const header = fields[0].trim();
    const noteFields: string[] = [];
    const lFields: string[] = [];
    for (let i = 1; i < fields.length; i++) {
        const f = fields[i].replace(/^\s+/, '');
        const c = f[0];
        if (c === 'Q' && f[1] === 'F') count = parseInt(f.slice(2), 10) || 0;
        else if (c === 'Q' && f[1] === 'P') pins = parseInt(f.slice(2), 10) || 0;
        else if (c === 'F') defaultBit = f[1] === '1' ? 1 : 0;
        else if (c === 'G') security = f.slice(1).trim();
        else if (c === 'C') declaredSum = parseInt(f.slice(1).trim(), 16);
        else if (c === 'N') noteFields.push(f.slice(1).trim());
        else if (c === 'L') lFields.push(f);
    }
    if (count <= 0) throw new EmbeddedError('noFuseCount');
    if (count > MAX_FUSES) { count = MAX_FUSES; notes.push('fusesCapped'); }
    const fuses = new Uint8Array(count);
    if (defaultBit) fuses.fill(1);
    for (const f of lFields) {
        const m = /^L\s*(\d+)\s*([01\s]*)$/.exec(f);
        if (!m) continue;
        let addr = parseInt(m[1], 10);
        for (const ch of m[2]) {
            if (ch === '0' || ch === '1') {
                if (addr < count) fuses[addr] = ch === '1' ? 1 : 0;
                addr++;
            }
        }
    }
    let ones = 0, sum = 0;
    for (let i = 0; i < count; i++) {
        // JESD3: the fuses packed eight to a byte, the first one lowest, summed modulo 2^16.
        if (fuses[i]) { ones++; sum += 1 << (i & 7); }
    }
    sum &= 0xffff;
    info.push(['fuseCount', String(count)]);
    if (pins) info.push(['pins', String(pins)]);
    info.push(['fuseDefault', String(defaultBit)]);
    info.push(['fuseOnes', `${ones} / ${count - ones}`]);
    if (security) info.push(['security', security]);
    if (declaredSum !== null && !Number.isNaN(declaredSum)) {
        info.push(['fuseChecksum', `${hex(declaredSum, 4)} (${hex(sum, 4)})`]);
        if (declaredSum !== sum) notes.push('fuseChecksumBad');
    }
    for (const line of splitLines(header).map(l => l.trim()).filter(Boolean).slice(0, 4)) info.push(['header', line]);
    for (const n of noteFields.slice(0, 12)) info.push(['note', n.replace(/\s+/g, ' ')]);
    if (truncated) notes.push('headOnly');
    return { format: 'jed', info, notes, fuses, text };
}

const SVF_SHIFT = new Set(['SIR', 'SDR', 'HIR', 'HDR', 'TIR', 'TDR']);

/** SVF: `;`-ended commands, `//` and `!` comments. */
function parseSvf(b: Uint8Array, truncated: boolean): FpgaDoc {
    const text = latin1Text(b);
    const notes: string[] = [];
    const counts = new Map<string, number>();
    const list: CommandRow[] = [];
    const comments: string[] = [];
    let total = 0, tck = 0, seconds = 0, freq = '';
    let buf = '';
    const flush = (stmt: string) => {
        const s = stmt.trim().replace(/\s+/g, ' ');
        if (!s) return;
        total++;
        const name = s.split(' ')[0].toUpperCase();
        counts.set(name, (counts.get(name) ?? 0) + 1);
        if (name === 'RUNTEST') {
            const t = /([0-9.eE+-]+)\s+TCK/i.exec(s);
            const sec = /([0-9.eE+-]+)\s+SEC/i.exec(s);
            if (t) tck += Number(t[1]) || 0;
            if (sec) seconds += Number(sec[1]) || 0;
        } else if (name === 'FREQUENCY') freq = s.slice(10).trim();
        if (list.length < MAX_COMMANDS) {
            const shift = SVF_SHIFT.has(name) ? /^\w+ (\d+)/.exec(s) : null;
            list.push({ n: total, name, text: shift ? `${s.slice(0, 160)}${s.length > 160 ? ' …' : ''}` : s.slice(0, 160) });
        }
    };
    for (const line of splitLines(text)) {
        const bang = line.indexOf('!');
        const slash = line.indexOf('//');
        const cut = [bang, slash].filter(i => i >= 0).sort((x, y) => x - y)[0];
        const code = cut === undefined ? line : line.slice(0, cut);
        if (cut !== undefined && comments.length < 12) {
            const c = line.slice(cut).replace(/^(!|\/\/)+\s*/, '').trim();
            if (c) comments.push(c);
        }
        let rest = code;
        let semi = rest.indexOf(';');
        while (semi >= 0) {
            flush(buf + ' ' + rest.slice(0, semi));
            buf = '';
            rest = rest.slice(semi + 1);
            semi = rest.indexOf(';');
        }
        buf += ' ' + rest;
    }
    if (total === 0) throw new EmbeddedError('noCommands');
    const info: [string, string][] = [['commands', String(total)]];
    if (freq) info.push(['frequency', freq]);
    if (tck) info.push(['runtestTck', String(tck)]);
    if (seconds) info.push(['runtestSec', String(Number(seconds.toPrecision(6)))]);
    for (const c of comments) info.push(['comment', c]);
    if (truncated) notes.push('headOnly');
    return {
        format: 'svf', info, notes, text,
        commands: { total, counts: [...counts].sort((x, y) => y[1] - x[1]), list },
    };
}

const XSVF_NAMES: Record<number, string> = {
    0: 'XCOMPLETE', 1: 'XTDOMASK', 2: 'XSIR', 3: 'XSDR', 4: 'XRUNTEST', 7: 'XREPEAT', 8: 'XSDRSIZE', 9: 'XSDRTDO',
    10: 'XSETSDRMASKS', 11: 'XSDRINC', 12: 'XSDRB', 13: 'XSDRC', 14: 'XSDRE', 15: 'XSDRTDOB', 16: 'XSDRTDOC',
    17: 'XSDRTDOE', 18: 'XSTATE', 19: 'XENDIR', 20: 'XENDDR', 21: 'XSIR2', 22: 'XCOMMENT', 23: 'XWAIT',
};

/** XSVF: one opcode byte, then operands whose sizes come from XSDRSIZE. Reading stops at an opcode it does not know. */
function parseXsvf(b: Uint8Array, truncated: boolean): FpgaDoc {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const counts = new Map<string, number>();
    const list: CommandRow[] = [];
    const notes: string[] = [];
    let p = 0, total = 0, sdrBytes = 0, sdrBits = 0, stopped = false;
    const u32 = (o: number) => (o + 4 <= b.length ? dv.getUint32(o, false) : 0);
    while (p < b.length) {
        const op = b[p];
        const name = XSVF_NAMES[op];
        if (!name) { stopped = true; break; }
        const at = p;
        let size = 1;
        let detail = '';
        switch (op) {
            case 0: break;
            case 1: case 3: case 12: case 13: case 14: size = 1 + sdrBytes; break;
            case 9: case 15: case 16: case 17: size = 1 + sdrBytes * 2; break;
            case 10: size = 1 + sdrBytes * 2; break;
            case 11: size = 1 + sdrBytes + 1 + (b[p + 1 + sdrBytes] ?? 0) * sdrBytes; break;
            case 2: { const bits = b[p + 1] ?? 0; size = 2 + Math.ceil(bits / 8); detail = `${bits} bit`; break; }
            case 21: { const bits = (b[p + 1] << 8) | b[p + 2]; size = 3 + Math.ceil(bits / 8); detail = `${bits} bit`; break; }
            case 4: size = 5; detail = String(u32(p + 1)); break;
            case 8: sdrBits = u32(p + 1); sdrBytes = Math.ceil(sdrBits / 8); size = 5; detail = `${sdrBits} bit`; break;
            case 7: case 18: case 19: case 20: size = 2; detail = String(b[p + 1] ?? ''); break;
            case 23: size = 7; break;
            case 22: {
                let q = p + 1;
                while (q < b.length && b[q] !== 0) q++;
                size = q - p + 1;
                detail = latin1Text(b.subarray(p + 1, q)).slice(0, 160);
                break;
            }
            default: break;
        }
        total++;
        counts.set(name, (counts.get(name) ?? 0) + 1);
        if (list.length < MAX_COMMANDS) list.push({ n: total, name, text: `@${hex(at, 0)}${detail ? ` ${detail}` : ''}` });
        p += size;
        if (op === 0) break;
    }
    if (total === 0) throw new EmbeddedError('noCommands');
    if (stopped) notes.push('xsvfUnknownOpcode');
    if (truncated) notes.push('headOnly');
    return {
        format: 'xsvf', info: [['commands', String(total)], ['size', `${b.length} B`]], notes,
        commands: { total, counts: [...counts].sort((x, y) => y[1] - x[1]), list },
    };
}

export function parseFpga(bytes: Uint8Array, filename: string, truncated: boolean): FpgaDoc {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'bit': return parseBit(bytes, truncated);
        case 'rbf': return parseRbf(bytes, truncated);
        case 'sof': return parseObject(bytes, 'sof', truncated);
        case 'pof': return parseObject(bytes, 'pof', truncated);
        case 'jed': return parseJed(bytes, truncated);
        case 'svf': return parseSvf(bytes, truncated);
        case 'xsvf': return parseXsvf(bytes, truncated);
        default: throw new EmbeddedError('unsupported');
    }
}
