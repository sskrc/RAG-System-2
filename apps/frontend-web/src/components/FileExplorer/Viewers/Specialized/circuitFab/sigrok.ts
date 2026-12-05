// Logic analyser captures: sigrok sessions (.sr, a zip of metadata and sample
// chunks) and Saleae Logic 2 captures (.sal, a zip of per-channel files). Both
// are turned into VCD text, which the waveform viewer of VCD files draws.

import { strFromU8, unzipSync } from 'fflate';
import { CircuitError, makeTable, type InfoRow, type Table } from './model';
import { formatBytes } from './text';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/**
 * For `.sr` (also Sun raster images, and others) and `.sal`: whether the head is a capture.
 * Both are zips; a sigrok session names `version` and `metadata` among its first entries.
 */
export function isLogicCapture(head: Uint8Array, filename: string): boolean {
    if (!ZIP_MAGIC.every((b, i) => head[i] === b)) return false;
    if (/\.sal$/i.test(filename)) return true;
    const names = new TextDecoder('latin1').decode(head.subarray(0, 4096));
    return names.includes('metadata') && /version|logic-\d|analog-\d/.test(names);
}

export interface CaptureDoc { vcd: Uint8Array | null; info: InfoRow[]; tables: Table[]; notes: string[] }

const MAX_SAMPLES = 200_000_000;
const MAX_VCD_BYTES = 48 * 1024 * 1024;
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

const UNIT: Record<string, number> = { hz: 1, khz: 1e3, mhz: 1e6, ghz: 1e9 };

/** "100 kHz" / "24 MHz" / "1000000" as hertz. */
function parseRate(s: string): number {
    const m = /^\s*([\d.]+)\s*([kMG]?Hz)?/i.exec(s);
    if (!m) return NaN;
    return Number(m[1]) * (m[2] ? UNIT[m[2].toLowerCase()] : 1);
}

/** Short VCD identifiers: `!`, `"`, ... then two characters. */
const vcdId = (i: number): string => (i < 94 ? String.fromCharCode(33 + i) : String.fromCharCode(33 + Math.floor(i / 94) - 1, 33 + (i % 94)));

interface Channel { name: string }

/** Transitions of up to 32 channels sampled at fixed intervals: `sampleAt(i)` is the bit vector at sample i. */
function writeVcd(channels: Channel[], count: number, rate: number, sampleAt: (i: number) => number): { vcd: Uint8Array; cut: boolean } {
    const out: string[] = ['$timescale 1 ps $end', '$scope module capture $end'];
    channels.forEach((c, k) => out.push(`$var wire 1 ${vcdId(k)} ${c.name.replace(/\s+/g, '_') || `ch${k}`} $end`));
    out.push('$upscope $end', '$enddefinitions $end');
    const tickPerSample = 1e12 / rate;
    const width = channels.length;
    let prev = -1, size = 0, cut = false;
    for (let i = 0; i < count; i++) {
        const v = sampleAt(i);
        if (v === prev) continue;
        out.push(i === 0 ? '$dumpvars' : `#${Math.round(i * tickPerSample)}`);
        for (let k = 0; k < width; k++) {
            const bit = (v >>> k) & 1;
            if (prev < 0 || bit !== ((prev >>> k) & 1)) out.push(`${bit}${vcdId(k)}`);
        }
        if (i === 0) out.push('$end');
        prev = v;
        size += 24;
        if (size > MAX_VCD_BYTES) { cut = true; break; }
    }
    out.push(`#${Math.round(count * tickPerSample)}`);
    return { vcd: new TextEncoder().encode(out.join('\n')), cut };
}

export function parseSigrok(bytes: Uint8Array): CaptureDoc {
    let files: Record<string, Uint8Array>;
    try { files = unzipSync(bytes, { filter: f => f.originalSize <= MAX_ENTRY_BYTES }); } catch { throw new CircuitError('ZIP', 'not a zip archive'); }
    const meta = files.metadata ? strFromU8(files.metadata) : '';
    if (!meta) throw new CircuitError('FORMAT', 'no metadata entry');
    const get = (k: string) => new RegExp(`^${k}\\s*=\\s*(.*)$`, 'mi').exec(meta)?.[1].trim() ?? '';
    const rate = parseRate(get('samplerate'));
    const unitsize = Number(get('unitsize')) || 1;
    const total = Number(get('total probes')) || 0;
    const capture = get('capturefile') || 'logic-1';
    const names: Channel[] = Array.from({ length: Math.min(total, unitsize * 8, 32) }, (_, k) => ({ name: get(`probe${k + 1}`) || `D${k}` }));
    const chunks = Object.keys(files).filter(n => n.startsWith(`${capture}-`)).sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop()));
    const analog = Object.keys(files).filter(n => n.startsWith('analog-')).length;
    const notes: string[] = [];
    if (analog > 0) notes.push('ANALOG');
    const info: InfoRow[] = [
        ['sigrokVersion', files.version ? strFromU8(files.version).trim() : get('sigrok version')], ['sampleRate', get('samplerate')], ['probes', String(total)],
        ['unitSize', String(unitsize)], ['chunks', String(chunks.length)], ['size', formatBytes(bytes.length)], ['analogChannels', String(get('total analog') || analog)],
    ];
    const tables = [makeTable('probes', ['index', 'name'], names.map((c, k) => [String(k + 1), c.name]), [0])];
    if (chunks.length === 0 || !Number.isFinite(rate) || rate <= 0 || names.length === 0) return { vcd: null, info, tables, notes };
    let len = 0;
    for (const c of chunks) len += files[c].length;
    const all = new Uint8Array(len);
    let o = 0;
    for (const c of chunks) { all.set(files[c], o); o += files[c].length; }
    const count = Math.min(Math.floor(len / unitsize), MAX_SAMPLES);
    if (count < 1) return { vcd: null, info, tables, notes };
    info.push(['samples', String(count)], ['duration', `${(count / rate).toPrecision(4)} s`]);
    const bytesRead = Math.min(unitsize, 4);
    const sampleAt = (i: number): number => {
        const o = i * unitsize;
        let v = 0;
        for (let b = 0; b < bytesRead; b++) v |= all[o + b] << (8 * b);
        return v >>> 0;
    };
    const { vcd, cut } = writeVcd(names, count, rate, sampleAt);
    if (cut) notes.push('MAX');
    return { vcd, info, tables, notes };
}

/* ───────────────────────── Saleae Logic 2 (.sal) ───────────────────────── */

const SALEAE_MAGIC = '<SALEAE>';

export function parseSaleae(bytes: Uint8Array): CaptureDoc {
    let files: Record<string, Uint8Array>;
    try { files = unzipSync(bytes, { filter: f => f.originalSize <= MAX_ENTRY_BYTES }); } catch { throw new CircuitError('ZIP', 'not a zip archive'); }
    const entries = Object.entries(files);
    if (entries.length === 0) throw new CircuitError('EMPTY', 'empty archive');
    const info: InfoRow[] = [['entries', String(entries.length)], ['size', formatBytes(bytes.length)]];
    const rows = entries.map(([n, d]) => [n, formatBytes(d.length)]);
    const tables: Table[] = [makeTable('archiveEntries', ['name', 'size'], rows)];
    const metaKey = Object.keys(files).find(n => /(^|\/)meta\.json$/i.test(n));
    if (metaKey) {
        try {
            const flat: string[][] = [];
            const walk = (v: unknown, path: string, depth: number) => {
                if (flat.length >= 200 || depth > 4) return;
                if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, path ? `${path}.${k}` : k, depth + 1);
                else flat.push([path, String(v)]);
            };
            walk(JSON.parse(strFromU8(files[metaKey])), '', 0);
            tables.push(makeTable('metadata', ['key', 'value'], flat));
        } catch { /* not JSON */ }
    }
    // Digital channels: `<SALEAE>`, version, type (0 = digital), initial state, begin, end, count, then transition times in seconds.
    const channels: { name: string; initial: number; times: Float64Array }[] = [];
    for (const [name, data] of entries.filter(e => /digital[-_]?\d+\.bin$/i.test(e[0])).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
        if (data.length < 44 || new TextDecoder('latin1').decode(data.subarray(0, 8)) !== SALEAE_MAGIC) continue;
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (dv.getUint32(12, true) !== 0) continue;
        const n = Number(dv.getBigUint64(36, true));
        if (n < 0 || 44 + n * 8 > data.length) continue;
        const times = new Float64Array(n);
        for (let i = 0; i < n; i++) times[i] = dv.getFloat64(44 + i * 8, true);
        channels.push({ name: name.replace(/^.*\//, '').replace(/\.bin$/i, ''), initial: dv.getUint32(16, true), times });
    }
    if (channels.length === 0) return { vcd: null, info, tables, notes: ['NODECODE'] };
    const events: { t: number; k: number; v: number }[] = [];
    channels.forEach((c, k) => { let v = c.initial; for (const t of c.times) { v ^= 1; events.push({ t, k, v }); } });
    events.sort((a, b) => a.t - b.t);
    const out: string[] = ['$timescale 1 ps $end', '$scope module capture $end'];
    channels.forEach((c, k) => out.push(`$var wire 1 ${vcdId(k)} ${c.name} $end`));
    out.push('$upscope $end', '$enddefinitions $end', '$dumpvars');
    channels.forEach((c, k) => out.push(`${c.initial}${vcdId(k)}`));
    out.push('$end');
    let last = -1;
    for (const e of events.slice(0, 2_000_000)) {
        const tick = Math.round(e.t * 1e12);
        if (tick !== last) { out.push(`#${tick}`); last = tick; }
        out.push(`${e.v}${vcdId(e.k)}`);
    }
    info.push(['channels', String(channels.length)], ['transitions', String(events.length)]);
    return { vcd: new TextEncoder().encode(out.join('\n')), info, tables, notes: events.length > 2_000_000 ? ['MAX'] : [] };
}
