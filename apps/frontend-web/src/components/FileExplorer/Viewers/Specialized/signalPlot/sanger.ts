// Sanger sequencing traces: ABIF (.ab1 .abi .fsa) and SCF (.scf).
// Both end up as four (or five) colour traces over sample index, plus the
// base calls placed on the trace and their quality values.

import { boundedCount } from '../../Common/parseLimits';
import { baseColor, seriesColor } from './palette';
import { SignalError, cstr, latin1, type BaseCall, type InfoRow, type Series, type SeriesDoc } from './types';

const BASES = ['G', 'A', 'T', 'C'];

/* ───────────────────────── ABIF ───────────────────────── */

interface AbifEntry {
    name: string;
    number: number;
    type: number;
    elemSize: number;
    count: number;
    size: number;
    /** Offset of the data in the file (or of the 4 inline bytes). */
    offset: number;
}

const abifKey = (name: string, n: number) => `${name}${n}`;

function readDir(b: Uint8Array, dv: DataView): Map<string, AbifEntry> {
    const dirName = latin1(b, 6, 10);
    const count = dv.getInt32(18, false);
    const off = dv.getInt32(26, false);
    if (dirName !== 'tdir' || count <= 0 || off < 0) throw new SignalError('FORMAT', 'ABIF directory');
    const n = boundedCount(count, Math.floor((b.length - off) / 28), 100_000);
    if (n === 0) throw new SignalError('TRUNCATED', 'ABIF directory is outside the file');
    const out = new Map<string, AbifEntry>();
    for (let i = 0; i < n; i++) {
        const p = off + i * 28;
        const e: AbifEntry = {
            name: latin1(b, p, p + 4),
            number: dv.getInt32(p + 4, false),
            type: dv.getInt16(p + 8, false),
            elemSize: dv.getInt16(p + 10, false),
            count: dv.getInt32(p + 12, false),
            size: dv.getInt32(p + 16, false),
            offset: dv.getInt32(p + 20, false),
        };
        // Up to 4 bytes live in the offset field itself.
        if (e.size <= 4) e.offset = p + 20;
        out.set(abifKey(e.name, e.number), e);
    }
    return out;
}

function abifRange(e: AbifEntry, b: Uint8Array): [number, number] | null {
    if (e.offset < 0 || e.size < 0 || e.offset + e.size > b.length) return null;
    return [e.offset, e.offset + e.size];
}

function abifNumbers(dir: Map<string, AbifEntry>, b: Uint8Array, dv: DataView, name: string, n: number): number[] | null {
    const e = dir.get(abifKey(name, n));
    if (!e || !abifRange(e, b)) return null;
    const count = boundedCount(e.count, e.elemSize > 0 ? Math.floor(e.size / e.elemSize) : 0, 5_000_000);
    const out: number[] = new Array(count);
    for (let i = 0; i < count; i++) {
        const p = e.offset + i * e.elemSize;
        switch (e.type) {
            case 1: out[i] = dv.getUint8(p); break;
            case 2: out[i] = dv.getInt8(p); break;
            case 3: out[i] = dv.getUint16(p, false); break;
            case 4: out[i] = dv.getInt16(p, false); break;
            case 5: out[i] = dv.getInt32(p, false); break;
            case 7: out[i] = dv.getFloat32(p, false); break;
            case 8: out[i] = dv.getFloat64(p, false); break;
            default: return null;
        }
    }
    return out;
}

function abifString(dir: Map<string, AbifEntry>, b: Uint8Array, name: string, n: number): string | null {
    const e = dir.get(abifKey(name, n));
    if (!e) return null;
    const r = abifRange(e, b);
    if (!r) return null;
    // pString (18) has a length byte first; cString (19) and char (2) do not.
    if (e.type === 18) return latin1(b, r[0] + 1, Math.min(r[1], r[0] + 1 + b[r[0]])).trim();
    if (e.type === 2 || e.type === 19) return cstr(b, r[0], r[1] - r[0]);
    return null;
}

function abifDate(dir: Map<string, AbifEntry>, b: Uint8Array, dv: DataView, name: string, n: number): string | null {
    const e = dir.get(abifKey(name, n));
    if (!e || e.type !== 10 || !abifRange(e, b)) return null;
    const y = dv.getInt16(e.offset, false), m = b[e.offset + 2], d = b[e.offset + 3];
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function looksLikeAbif(head: Uint8Array): boolean {
    return head.length >= 34 && head[0] === 0x41 && head[1] === 0x42 && head[2] === 0x49 && head[3] === 0x46;
}

export function parseAbif(b: Uint8Array, filename: string): SeriesDoc {
    if (!looksLikeAbif(b)) throw new SignalError('FORMAT', 'not ABIF');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const dir = readDir(b, dv);
    const version = dv.getInt16(4, false);

    // Analysed traces (DATA 9-12) when present, the raw ones (DATA 1-4) otherwise.
    const chan = (nums: number[]) => nums.map(n => abifNumbers(dir, b, dv, 'DATA', n));
    let traces = chan([9, 10, 11, 12]);
    let analysed = true;
    if (traces.some(t => !t || t.length === 0)) { traces = chan([1, 2, 3, 4]); analysed = false; }
    // Fragment-analysis files (.fsa) may carry a fifth (size standard) trace.
    const fifth = analysed ? abifNumbers(dir, b, dv, 'DATA', 105) : abifNumbers(dir, b, dv, 'DATA', 5);
    if (traces.some(t => !t || t.length === 0)) throw new SignalError('EMPTY', 'no trace data');

    const fwo = (abifString(dir, b, 'FWO_', 1) ?? 'GATC').toUpperCase();
    const order = fwo.length >= 4 ? fwo.slice(0, 4).split('') : BASES;
    const series: Series[] = traces.map((t, i) => ({
        name: order[i] ?? `ch${i + 1}`,
        color: baseColor(order[i] ?? 'N'),
        x: Array.from({ length: t!.length }, (_, k) => k),
        y: t!,
    }));
    if (fifth && fifth.length === traces[0]!.length) series.push({ name: 'STD', color: seriesColor(4), x: Array.from({ length: fifth.length }, (_, k) => k), y: fifth });

    // Base calls: the edited set (PBAS 2) wins over the instrument's (PBAS 1).
    const set = dir.has('PBAS2') && dir.has('PLOC2') ? 2 : 1;
    const seq = abifString(dir, b, 'PBAS', set) ?? '';
    const loc = abifNumbers(dir, b, dv, 'PLOC', set) ?? [];
    const qual = abifNumbers(dir, b, dv, 'PCON', set) ?? [];
    const bases: BaseCall[] = [];
    const nb = Math.min(seq.length, loc.length);
    for (let i = 0; i < nb; i++) bases.push({ x: loc[i], base: seq[i], qual: qual.length > i ? qual[i] : -1 });

    const info: InfoRow[] = [['Format', `ABIF ${(version / 100).toFixed(2)}`]];
    const add = (k: string, v: string | null) => { if (v) info.push([k, v]); };
    add('Sample', abifString(dir, b, 'SMPL', 1));
    add('Tube', abifString(dir, b, 'TUBE', 1));
    add('Machine', abifString(dir, b, 'MCHN', 1));
    add('Model', abifString(dir, b, 'MODL', 1));
    add('Run name', abifString(dir, b, 'RUNN', 1));
    add('Run date', abifDate(dir, b, dv, 'RUND', 1));
    add('Dye set', abifString(dir, b, 'DyeN', 1) ?? abifString(dir, b, 'DySN', 1));
    add('Base order', fwo);
    add('Comment', abifString(dir, b, 'CMNT', 1));
    add('Polymer', abifString(dir, b, 'GTyp', 1));
    info.push(['Samples', String(series[0].y.length)], ['Bases', String(bases.length)]);
    info.push(['Trace data', analysed ? 'DATA 9-12 (analysed)' : 'DATA 1-4 (raw)']);
    if (qual.length) {
        const q20 = qual.filter(q => q >= 20).length;
        info.push(['Bases Q20+', `${q20} (${((q20 / qual.length) * 100).toFixed(1)} %)`]);
    }

    return {
        kind: 'series', format: 'ABIF', title: abifString(dir, b, 'SMPL', 1) || filename, series, select: 'overlay',
        xLabel: 'sample', yLabel: 'signal', bases, info, notes: [],
    };
}

/* ───────────────────────── SCF ───────────────────────── */

export function looksLikeScf(head: Uint8Array): boolean {
    return head.length >= 128 && head[0] === 0x2e && head[1] === 0x73 && head[2] === 0x63 && head[3] === 0x66;
}

export function parseScf(b: Uint8Array, filename: string): SeriesDoc {
    if (!looksLikeScf(b)) throw new SignalError('FORMAT', 'not SCF');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u32 = (o: number) => dv.getUint32(o, false);
    const nSamples = u32(4), sampOff = u32(8), nBases = u32(12), basesOff = u32(24);
    const commentsSize = u32(28), commentsOff = u32(32);
    const version = latin1(b, 36, 40);
    const sampleSize = u32(40) === 1 ? 1 : 2;
    const v3 = parseFloat(version) >= 3;
    const ns = boundedCount(nSamples, Math.floor((b.length - sampOff) / (4 * sampleSize)), 4_000_000);
    if (ns === 0) throw new SignalError('EMPTY', 'no samples');
    const nbase = boundedCount(nBases, Math.floor((b.length - basesOff) / 12), 1_000_000);

    const trace: number[][] = [[], [], [], []]; // A C G T
    const getSample = (p: number) => (sampleSize === 1 ? dv.getInt8(p) : dv.getInt16(p, false));
    const getUnsigned = (p: number) => (sampleSize === 1 ? dv.getUint8(p) : dv.getUint16(p, false));
    if (v3) {
        for (let c = 0; c < 4; c++) {
            const arr = new Array<number>(ns);
            const base = sampOff + c * ns * sampleSize;
            for (let i = 0; i < ns; i++) arr[i] = getSample(base + i * sampleSize);
            // Two passes of delta decoding.
            for (let pass = 0; pass < 2; pass++) {
                let acc = 0;
                for (let i = 0; i < ns; i++) { acc += arr[i]; arr[i] = acc; }
            }
            trace[c] = arr;
        }
    } else {
        for (let c = 0; c < 4; c++) trace[c] = new Array<number>(ns);
        for (let i = 0; i < ns; i++) for (let c = 0; c < 4; c++) trace[c][i] = getUnsigned(sampOff + (i * 4 + c) * sampleSize);
    }

    const bases: BaseCall[] = [];
    const probIndex: Record<string, number> = { A: 0, C: 1, G: 2, T: 3 };
    if (v3) {
        const peakAt = basesOff, probAt = basesOff + 4 * nbase, charAt = basesOff + 8 * nbase;
        for (let i = 0; i < nbase; i++) {
            const ch = String.fromCharCode(b[charAt + i]).toUpperCase();
            const pi = probIndex[ch];
            bases.push({ x: u32(peakAt + 4 * i), base: ch, qual: pi === undefined ? 0 : b[probAt + pi * nbase + i] });
        }
    } else {
        for (let i = 0; i < nbase; i++) {
            const p = basesOff + i * 12;
            const ch = String.fromCharCode(b[p + 8]).toUpperCase();
            const pi = probIndex[ch];
            bases.push({ x: u32(p), base: ch, qual: pi === undefined ? 0 : b[p + 4 + pi] });
        }
    }

    const names = ['A', 'C', 'G', 'T'];
    const series: Series[] = names.map((n, c) => ({
        name: n, color: baseColor(n), x: Array.from({ length: ns }, (_, k) => k), y: trace[c],
    }));
    const comments = commentsSize > 0 && commentsOff + commentsSize <= b.length ? latin1(b, commentsOff, commentsOff + commentsSize).replace(/\0/g, '') : '';
    const info: InfoRow[] = [['Format', `SCF ${version.trim()}`], ['Samples', String(ns)], ['Bases', String(bases.length)]];
    for (const line of comments.split('\n')) {
        const m = /^([^=]+)=(.*)$/.exec(line.trim());
        if (m) info.push([m[1].trim(), m[2].trim()]);
    }
    return { kind: 'series', format: 'SCF', title: filename, series, select: 'overlay', xLabel: 'sample', yLabel: 'signal', bases, info, notes: [] };
}
