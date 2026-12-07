/**
 * WFDB (PhysioNet): a header, the signal file(s) it names, and optional annotation files.
 *
 *   .hea  text. First line `record nsig fs[/counter] nsamples [hh:mm:ss [dd/mm/yyyy]]`,
 *         then one line per signal
 *         `file format[xN][:skew][+offset] gain[(baseline)][/units] adcres adczero init checksum block description`,
 *         then `#` comment lines (often who the patient is).
 *   .dat  samples of every signal that names it, frame after frame. Formats read:
 *         8 (first differences, from the header's initial value), 16 and 61 (little / big endian), 24, 32, 80, 160,
 *         212, 310 and 311 (three 10-bit samples in four bytes).
 *   .atr  annotations: 16-bit little-endian words, the top 6 bits an annotation code, the low 10 a time step;
 *         codes 59-63 are SKIP / NUM / SUB / CHN / AUX.
 * Multi-segment records are not read.
 * https://physionet.org/physiotools/wag/header-5.htm , annot-5.htm
 *
 * Opening a `.hea` also looks for a `.atr` of the same name; opening a `.atr`
 * finds the `.hea` and overlays the annotations on the signals. `.atr` is also an
 * Atari disk image, so `sniffWfdbAnnotation` is conservative.
 */

import type { EdfAnnotation, EdfDateTime } from './edfParser';
import {
    MAX_ANNOTATIONS, MAX_CHANNELS, badFile, buildBiosignal, dataView, decodeText, extensionOf, findCompanion, missing,
    relativePath, stemOf, unsupported, type ChannelSpec, type LoadedBytes, type OpenContext, type OpenedBiosignal,
} from './biosignal';

// ───────────────────────── annotations ─────────────────────────

const CODE_SYMBOL: Record<number, string> = {
    1: 'N', 2: 'L', 3: 'R', 4: 'a', 5: 'V', 6: 'F', 7: 'J', 8: 'A', 9: 'S', 10: 'E', 11: 'j', 12: '/', 13: 'Q', 14: '~',
    16: '|', 18: 's', 19: 'T', 20: '*', 21: 'D', 22: '"', 23: '=', 24: 'p', 25: 'B', 26: '^', 27: 't', 28: '+', 29: 'u',
    30: '?', 31: '!', 32: '[', 33: ']', 34: 'e', 35: 'n', 36: '@', 37: 'x', 38: 'f', 39: '(', 40: ')', 41: 'r',
};

export interface WfdbAnnotation { sample: number; code: number; aux: string }

const SKIP = 59, NUM = 60, SUB = 61, CHN = 62, AUX = 63;

/**
 * Walk the 16-bit words. `strict` (the sniff) stops at the first thing that is
 * not an annotation file's grammar and says so.
 */
function walkAnnotations(bytes: Uint8Array, limit: number, strict: boolean): { list: WfdbAnnotation[]; ok: boolean } {
    const view = dataView(bytes);
    const list: WfdbAnnotation[] = [];
    const words = bytes.length >> 1;
    let i = 0;
    let time = 0;
    const latin = new TextDecoder('windows-1252');
    while (i < words && list.length < limit) {
        const w = view.getUint16(i * 2, true);
        i++;
        if (w === 0) return { list, ok: true }; // end of file marker
        const code = w >> 10, step = w & 0x3ff;
        if (code === SKIP) {
            if (i + 2 > words) break;
            const hi = view.getUint16(i * 2, true), lo = view.getUint16(i * 2 + 2, true);
            time += ((hi << 16) | lo) | 0;
            i += 2;
        } else if (code === NUM || code === SUB || code === CHN) {
            if (strict && list.length === 0) return { list, ok: false };
        } else if (code === AUX) {
            const last = list[list.length - 1];
            const end = i * 2 + step;
            if (end > bytes.length || (strict && !last)) return { list, ok: !strict && end <= bytes.length };
            if (last) last.aux = latin.decode(bytes.subarray(i * 2, end));
            i += (step + 1) >> 1;
        } else if (code >= 1 && code <= 41 && code !== 15 && code !== 17) {
            time += step;
            list.push({ sample: time, code, aux: '' });
        } else {
            // 0 with a step, 15, 17 and 42..58 are not written by anything common
            if (strict) return { list, ok: false };
            time += step;
        }
    }
    return { list, ok: list.length > 0 };
}

function parseWfdbAnnotations(bytes: Uint8Array): WfdbAnnotation[] {
    return walkAnnotations(bytes, MAX_ANNOTATIONS, false).list;
}

/** Head of an `.atr`: does it read as WFDB annotation words (and not an Atari disk image, which starts 0x96 0x02)? */
export function sniffWfdbAnnotation(head: Uint8Array, filename = ''): boolean {
    if (filename && !/\.atr$/i.test(filename)) return false;
    if (head.length < 4) return false;
    if (head[0] === 0x96 && head[1] === 0x02) return false;
    // A sector-sized head cut mid-word is fine; the walk stops at the last whole word.
    const res = walkAnnotations(head.subarray(0, head.length & ~1), 4096, true);
    return res.ok && res.list.length >= 2;
}

// ───────────────────────── header ─────────────────────────

export interface WfdbSignal {
    file: string;
    format: number;
    perFrame: number;
    skew: number;
    byteOffset: number;
    /** ADC units per physical unit. */
    gain: number;
    baseline: number;
    units: string;
    adcRes: number;
    /** The header's initial value: where a first-difference (format 8) signal starts. */
    init: number;
    description: string;
}

export interface WfdbHeader {
    record: string;
    nsig: number;
    fs: number;
    nsamples: number;
    start: EdfDateTime | null;
    signals: WfdbSignal[];
    comments: string[];
}

function parseTimeDate(time: string | undefined, date: string | undefined): EdfDateTime | null {
    const t = time ? /^(\d+):(\d+):(\d+)/.exec(time) : null;
    const d = date ? /^(\d+)\/(\d+)\/(\d+)/.exec(date) : null;
    if (!t || !d) return null;
    const [hour, minute, second] = t.slice(1).map(Number);
    const [day, month, year] = d.slice(1).map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60 || year < 1000) return null;
    return { year, month, day, hour, minute, second };
}

function parseWfdbHeader(text: string): WfdbHeader {
    const comments: string[] = [];
    const lines: string[] = [];
    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.trim();
        if (line.startsWith('#')) comments.push(line.slice(1).trim());
        else if (line) lines.push(line);
    }
    if (lines.length === 0) throw badFile('empty header');
    const rec = lines[0].split(/\s+/);
    const record = rec[0];
    if (record.includes('/')) throw unsupported('multi-segment record');
    const nsig = Number(rec[1]);
    if (!Number.isInteger(nsig) || nsig < 1 || nsig > MAX_CHANNELS) throw badFile(`number of signals = ${rec[1] ?? ''}`);
    const fs = rec[2] ? Number(rec[2].split(/[/(]/)[0]) : 250;
    if (!(fs > 0)) throw badFile(`sampling frequency = ${rec[2] ?? ''}`);
    const nsamples = rec[3] ? Number(rec[3]) || 0 : 0;
    const signals: WfdbSignal[] = [];
    for (let i = 0; i < nsig; i++) {
        const l = lines[1 + i];
        if (!l) throw badFile(`signal line ${i + 1} is missing`);
        const t = l.split(/\s+/);
        const fm = /^(\d+)(?:x(\d+))?(?::(\d+))?(?:\+(\d+))?$/.exec(t[1] ?? '');
        if (!fm) throw badFile(`format = ${t[1] ?? ''}`);
        const gm = /^([-+0-9.eE]*)(?:\((-?\d+)\))?(?:\/(.*))?$/.exec(t[2] ?? '');
        const gainRaw = gm && gm[1] !== '' ? Number(gm[1]) : 0;
        const adcRes = Number(t[3]) || (Number(fm[1]) === 8 ? 8 : 12);
        const adcZero = Number(t[4]) || 0;
        signals.push({
            file: t[0], format: Number(fm[1]), perFrame: fm[2] ? Number(fm[2]) : 1, skew: fm[3] ? Number(fm[3]) : 0,
            byteOffset: fm[4] ? Number(fm[4]) : 0,
            gain: gainRaw > 0 ? gainRaw : 200,
            baseline: gm && gm[2] !== undefined ? Number(gm[2]) : adcZero,
            units: gm?.[3] || 'mV', adcRes, init: Number(t[5]) || 0, description: t.slice(8).join(' '),
        });
    }
    return { record, nsig, fs, nsamples, start: parseTimeDate(rec[4], rec[5] ?? undefined), signals, comments };
}

// ───────────────────────── samples ─────────────────────────

const SUPPORTED = new Set([8, 16, 61, 24, 32, 80, 160, 212, 310, 311]);

/** Frames (one sample of each signal) a signal file of `bytes` holds, `nsf` signals wide. */
function framesIn(format: number, bytes: number, nsf: number): number {
    switch (format) {
        case 212: return Math.floor((bytes * 2) / 3 / nsf);
        case 310: case 311: return Math.floor((bytes >> 2) * 3 / nsf);
        case 8: return Math.floor(bytes / nsf);
        case 80: case 160: return Math.floor(bytes / (format === 80 ? 1 : 2) / nsf);
        case 24: return Math.floor(bytes / 3 / nsf);
        case 32: return Math.floor(bytes / 4 / nsf);
        default: return Math.floor(bytes / 2 / nsf);
    }
}

/** A format 8 signal: signed byte differences, summed from the initial value. */
function integrateDifferences(view: DataView, base: number, nsf: number, slot: number, count: number, init: number): Int32Array {
    const out = new Int32Array(count);
    let acc = init;
    for (let i = 0; i < count; i++) {
        acc += view.getInt8(base + i * nsf + slot);
        out[i] = acc;
    }
    return out;
}

/** The raw (ADC) value of signal `slot` of `nsf` in a file, at frame `i`. */
function rawSample(view: DataView, base: number, format: number, nsf: number, slot: number, i: number): number {
    const g = i * nsf + slot;
    switch (format) {
        case 16: return view.getInt16(base + g * 2, true);
        case 61: return view.getInt16(base + g * 2, false);
        case 80: return view.getUint8(base + g) - 128;
        case 160: return view.getUint16(base + g * 2, true) - 32768;
        case 24: { const p = base + g * 3; return ((view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getUint8(p + 2) << 16)) << 8) >> 8; }
        case 32: return view.getInt32(base + g * 4, true);
        case 310: case 311: { // three 10-bit samples in four bytes (two's complement)
            const p = base + (Math.floor(g / 3) << 2);
            const b0 = view.getUint8(p), b1 = view.getUint8(p + 1), b2 = view.getUint8(p + 2), b3 = view.getUint8(p + 3);
            const k = g % 3;
            let v: number;
            if (format === 311) v = k === 0 ? b0 | ((b1 & 0x03) << 8) : k === 1 ? (b1 >> 2) | ((b2 & 0x0f) << 6) : (b2 >> 4) | ((b3 & 0x3f) << 4);
            else v = k === 0 ? (b0 >> 1) | ((b1 & 0x07) << 7) : k === 1 ? (b2 >> 1) | ((b3 & 0x07) << 7) : (b1 >> 3) | ((b3 & 0xf8) << 2);
            return v > 511 ? v - 1024 : v;
        }
        default: { // 212: two 12-bit samples in three bytes
            const p = base + (g >> 1) * 3;
            const b0 = view.getUint8(p), b1 = view.getUint8(p + 1), b2 = view.getUint8(p + 2);
            const v = g & 1 ? b2 | ((b1 & 0xf0) << 4) : b0 | ((b1 & 0x0f) << 8);
            return (v << 20) >> 20;
        }
    }
}

export async function openWfdb(ctx: OpenContext): Promise<OpenedBiosignal> {
    const ext = extensionOf(ctx.filename);
    let heaBytes: LoadedBytes;
    if (ext === 'hea') heaBytes = ctx.main;
    else {
        const found = await findCompanion(ctx, ['hea'], 1 << 20);
        if (!found) throw missing(`${stemOf(ctx.filename)}.hea`);
        heaBytes = found.data;
    }
    const h = parseWfdbHeader(decodeText(heaBytes.bytes));
    for (const s of h.signals) {
        if (!SUPPORTED.has(s.format)) throw unsupported(`WFDB format ${s.format}`);
        if (s.perFrame !== 1) throw unsupported('more than one sample per frame');
    }

    // Each signal file once, with how many signals share it.
    const dirOf = ctx.filename.includes('/') ? ctx.filename.slice(0, ctx.filename.lastIndexOf('/') + 1) : '';
    const files = new Map<string, { data: LoadedBytes; slots: number[] }>();
    const slotOf: number[] = [];
    const names = [...new Set(h.signals.map(s => s.file))];
    let budget = ctx.maxBytes;
    for (const name of names) {
        const data = await ctx.sibling(dirOf + relativePath(name), Math.max(budget, 1));
        if (!data) throw missing(name);
        budget -= data.bytes.length;
        files.set(name, { data, slots: [] });
    }
    h.signals.forEach((s, i) => { const f = files.get(s.file)!; slotOf[i] = f.slots.length; f.slots.push(i); });

    const channels: ChannelSpec[] = h.signals.map((s, i) => {
        const f = files.get(s.file)!;
        const nsf = f.slots.length;
        const view = dataView(f.data.bytes);
        const avail = framesIn(s.format, Math.max(0, f.data.bytes.length - s.byteOffset), nsf);
        const n = Math.max(0, (h.nsamples > 0 ? Math.min(h.nsamples, avail) : avail) - s.skew);
        const slot = slotOf[i];
        const gain = 1 / s.gain;
        const offset = -s.baseline / s.gain;
        const half = 2 ** (s.adcRes - 1);
        const total = n + s.skew;
        let summed: Int32Array | null = null;
        const rawAt = (k: number): number => {
            if (s.format !== 8) return rawSample(view, s.byteOffset, s.format, nsf, slot, k);
            summed ??= integrateDifferences(view, s.byteOffset, nsf, slot, total, s.init);
            return summed[k];
        };
        return {
            label: s.description || `Signal ${i + 1}`, unit: s.units, transducer: s.file,
            fs: h.fs, n, gain, offset, digMin: -half, digMax: half - 1,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let k = i0, j = 0; k < i1; k++, j++) out[j] = rawAt(k + s.skew) * gain + offset;
                return out;
            },
        };
    });

    // Annotations: the file opened, or a `.atr` of the same name.
    let atr: LoadedBytes | null = null;
    if (ext === 'atr') atr = ctx.main;
    else atr = (await findCompanion(ctx, ['atr'], 16 << 20))?.data ?? null;
    const annotations: EdfAnnotation[] = [];
    if (atr) {
        for (const a of parseWfdbAnnotations(atr.bytes)) {
            const sym = CODE_SYMBOL[a.code] ?? `#${a.code}`;
            annotations.push({ onset: a.sample / h.fs, duration: null, text: a.aux ? `${sym} ${a.aux}` : sym, record: 0 });
        }
    }

    const anyTruncated = [...files.values()].some(f => f.data.truncated);
    const file = buildBiosignal({
        flavor: 'wfdb', version: `WFDB ${h.record}`, channels, annotations,
        annotationsCapped: annotations.length >= MAX_ANNOTATIONS,
        start: h.start, patientRaw: h.comments.join(' / '),
        recordingRaw: [...new Set(h.signals.map(s => `${s.file} (${s.format})`))].join(', '),
        truncated: anyTruncated, headerBytes: heaBytes.bytes.length,
    });
    return { file, headOnly: anyTruncated };
}
