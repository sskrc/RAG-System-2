/**
 * EDF / EDF+ / BDF / BDF+ reader.
 *
 * Layout (https://www.edfplus.info/specs/edf.html, /edfplus.html):
 *
 *   256-byte fixed header, ASCII, space padded
 *     8 version | 80 patient | 80 recording | 8 startdate dd.mm.yy |
 *     8 starttime hh.mm.ss | 8 header bytes | 44 reserved ("EDF+C"/"EDF+D"/"24BIT") |
 *     8 number of data records (-1 = unknown) | 8 record duration [s] | 4 ns
 *   ns × 256 bytes of per-signal fields, stored field by field (all labels,
 *   then all transducers, ...)
 *   data records, each one holding samplesPerRecord[i] samples of signal i in
 *   turn: 16-bit little-endian two's complement (EDF) or 24-bit (BDF).
 *
 * Only the header and the annotation signals are read up front. Trace samples
 * are decoded on demand for the visible time window (`decodeWindow`): records
 * are fixed size, so a sample's byte offset is plain arithmetic.
 */

export type EdfErrorCode =
    | 'BDF_FONT' | 'NOT_EDF' | 'TRUNCATED_HEADER' | 'BAD_HEADER' | 'NO_DATA'
    // The other biosignal formats (biosignal.ts): a companion file that is not next to it, a variant not read.
    | 'MISSING_FILE' | 'UNSUPPORTED';

export class EdfError extends Error {
    readonly code: EdfErrorCode;
    constructor(code: EdfErrorCode, detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.code = code;
    }
}

/** `edf` / `bdf` are read here; the rest are the readers of biosignal.ts, which fill the same model. */
export type EdfFlavor =
    | 'edf' | 'bdf' | 'brainvision' | 'gdf' | 'xdf' | 'wfdb' | 'ishne'
    | 'fif' | 'cnt' | 'abf' | 'smr' | 'acq' | 'plexon' | 'nex' | 'scp' | 'mfer' | 'nirs' | 'eeglab' | 'win' | 'mff';

export interface EdfSignal {
    index: number;
    label: string;
    transducer: string;
    physDim: string;
    physMin: number;
    physMax: number;
    digMin: number;
    digMax: number;
    prefilter: string;
    samplesPerRecord: number;
    reserved: string;
    /** "EDF Annotations" / "BDF Annotations": carries TALs, not samples. */
    isAnnotation: boolean;
    /** physical = digital * gain + offset */
    gain: number;
    offset: number;
    /** Byte offset of this signal's block inside one data record. */
    recordOffset: number;
    /** Samples per second (samplesPerRecord / recordDuration), 0 if duration is 0. */
    fs: number;
}

export interface EdfPatient {
    code: string;
    sex: string;
    birthdate: string;
    name: string;
    extra: string;
}

export interface EdfRecordingInfo {
    startdate: string;
    adminCode: string;
    technician: string;
    equipment: string;
    extra: string;
}

export interface EdfDateTime {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
}

export interface EdfHeader {
    flavor: EdfFlavor;
    /** EDF+ / BDF+ continuity, or null for plain EDF / BDF. */
    plus: 'C' | 'D' | null;
    version: string;
    patientRaw: string;
    recordingRaw: string;
    patient: EdfPatient | null;
    recording: EdfRecordingInfo | null;
    startDateRaw: string;
    startTimeRaw: string;
    start: EdfDateTime | null;
    headerBytes: number;
    reserved: string;
    /** As written in the header (-1 = unknown). */
    numRecordsDeclared: number;
    /** Records actually present in the file (never more than the bytes hold). */
    numRecords: number;
    recordDuration: number;
    ns: number;
    signals: EdfSignal[];
    recordBytes: number;
    bytesPerSample: 2 | 3;
    /** The file holds fewer records than the header declares, or a partial last record. */
    truncated: boolean;
}

export interface EdfAnnotation {
    /** Seconds from the header start time. */
    onset: number;
    duration: number | null;
    text: string;
    record: number;
}

export interface EdfFile {
    bytes: Uint8Array;
    header: EdfHeader;
    /** Start time (s, from the header start time) of every data record. */
    recordStarts: Float64Array;
    annotations: EdfAnnotation[];
    /** More annotations than MAX_ANNOTATIONS were present; the rest were dropped. */
    annotationsCapped: boolean;
    /** End of the last record, seconds. */
    duration: number;
    /** Signals that carry samples (annotation channels removed). */
    dataSignals: EdfSignal[];
    /**
     * A reader of another format (biosignal.ts) decodes its own window; an EDF
     * leaves this out and `decodeWindow` does the record arithmetic.
     */
    read?: (sig: EdfSignal, tStart: number, tEnd: number) => Segment[];
}

const MAX_ANNOTATIONS = 50_000;
const MAX_SIGNALS = 4096;

// ───────────────────────── sniffing ─────────────────────────

export type SniffResult = 'edf' | 'bdf' | 'bdf-font' | 'unknown';

/** Decide what the first bytes are. `.bdf` is also the Glyph Bitmap Distribution Format. */
export function sniffEdf(bytes: Uint8Array): SniffResult {
    if (bytes.length >= 8 && bytes[0] === 0xff && ascii(bytes, 1, 7) === 'BIOSEMI') return 'bdf';
    // Font: plain text starting with STARTFONT (after an optional BOM / whitespace).
    let i = 0;
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
    while (i < bytes.length && i < 64 && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
    if (ascii(bytes, i, 9) === 'STARTFONT') return 'bdf-font';
    if (bytes.length >= 8 && bytes[0] === 0x30 && /^0 *$/.test(ascii(bytes, 0, 8))) return 'edf';
    return 'unknown';
}

// ───────────────────────── header ─────────────────────────

function ascii(b: Uint8Array, off: number, len: number): string {
    let s = '';
    const end = Math.min(b.length, off + len);
    for (let i = off; i < end; i++) s += String.fromCharCode(b[i]);
    return s;
}

const field = (b: Uint8Array, off: number, len: number) => ascii(b, off, len).trim();

function num(s: string, what: string): number {
    const v = Number(s.trim().replace(',', '.'));
    if (!Number.isFinite(v) || s.trim() === '') throw new EdfError('BAD_HEADER', `${what} = "${s}"`);
    return v;
}

/** EDF+ subfield: "X" means unknown, underscores stand for spaces. */
const sub = (s: string | undefined) => (!s || s === 'X' ? '' : s.replace(/_/g, ' '));

export function parsePatient(raw: string): EdfPatient {
    const p = raw.trim().split(/\s+/);
    return { code: sub(p[0]), sex: sub(p[1]), birthdate: sub(p[2]), name: sub(p[3]), extra: p.slice(4).map(sub).join(' ') };
}

function parseRecordingInfo(raw: string): EdfRecordingInfo | null {
    const p = raw.trim().split(/\s+/);
    if (p[0] !== 'Startdate') return null;
    return { startdate: sub(p[1]), adminCode: sub(p[2]), technician: sub(p[3]), equipment: sub(p[4]), extra: p.slice(5).map(sub).join(' ') };
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "dd.mm.yy" + "hh.mm.ss", with EDF's 1985 clipping; an EDF+ "Startdate dd-MMM-yyyy" wins for the year. */
export function parseStart(dateRaw: string, timeRaw: string, recording: EdfRecordingInfo | null): EdfDateTime | null {
    const d = dateRaw.split(/[^0-9a-zA-Z]+/);
    const tm = timeRaw.split(/[^0-9]+/).map(Number);
    let day = Number(d[0]), month = Number(d[1]);
    let year = Number(d[2]);
    if (Number.isFinite(year) && d[2] && /^\d+$/.test(d[2])) year = year >= 85 ? 1900 + year : 2000 + year;
    else year = NaN;
    const full = recording?.startdate.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if (full) {
        const m = MONTHS.indexOf(full[2].toUpperCase());
        if (m >= 0) { day = Number(full[1]); month = m + 1; year = Number(full[3]); }
    }
    const [hour, minute, second] = tm;
    if (![day, month, year, hour, minute, second].every(Number.isFinite)) return null;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
    return { year, month, day, hour, minute, second };
}

export function parseHeader(bytes: Uint8Array): EdfHeader {
    const kind = sniffEdf(bytes);
    if (kind === 'bdf-font') throw new EdfError('BDF_FONT');
    if (kind === 'unknown') throw new EdfError('NOT_EDF');
    if (bytes.length < 256) throw new EdfError('TRUNCATED_HEADER');
    const flavor: EdfFlavor = kind;

    const version = kind === 'bdf' ? 'BIOSEMI' : field(bytes, 0, 8);
    const patientRaw = field(bytes, 8, 80);
    const recordingRaw = field(bytes, 88, 80);
    const startDateRaw = field(bytes, 168, 8);
    const startTimeRaw = field(bytes, 176, 8);
    const headerBytesField = field(bytes, 184, 8);
    const reserved = field(bytes, 192, 44);
    const numRecordsDeclared = num(field(bytes, 236, 8), 'number of data records');
    const recordDuration = num(field(bytes, 244, 8), 'duration of a data record');
    const ns = num(field(bytes, 252, 4), 'number of signals');
    if (!Number.isInteger(ns) || ns < 1 || ns > MAX_SIGNALS) throw new EdfError('BAD_HEADER', `ns = ${ns}`);
    if (recordDuration < 0) throw new EdfError('BAD_HEADER', `duration = ${recordDuration}`);

    const expectedHeader = 256 * (ns + 1);
    if (bytes.length < expectedHeader) throw new EdfError('TRUNCATED_HEADER');
    let headerBytes = Number(headerBytesField);
    // A wrong "header bytes" field is common in hand-written files; the layout is fixed anyway.
    if (!Number.isFinite(headerBytes) || headerBytes !== expectedHeader) headerBytes = expectedHeader;

    const plusTag = reserved.slice(0, 5).toUpperCase();
    const plus: 'C' | 'D' | null =
        plusTag === 'EDF+C' || plusTag === 'BDF+C' ? 'C' : plusTag === 'EDF+D' || plusTag === 'BDF+D' ? 'D' : null;

    const bytesPerSample: 2 | 3 = flavor === 'bdf' ? 3 : 2;
    let off = 256;
    const col = (len: number) => {
        const out: string[] = [];
        for (let i = 0; i < ns; i++) out.push(field(bytes, off + i * len, len));
        off += ns * len;
        return out;
    };
    const labels = col(16), transducers = col(80), dims = col(8);
    const pmin = col(8), pmax = col(8), dmin = col(8), dmax = col(8);
    const prefilters = col(80), spr = col(8), sres = col(32);

    const signals: EdfSignal[] = [];
    let recOff = 0;
    for (let i = 0; i < ns; i++) {
        const label = labels[i];
        const isAnnotation = plus !== null && /^(EDF|BDF) Annotations$/i.test(label);
        const samplesPerRecord = num(spr[i], `samples in record (${label})`);
        if (!Number.isInteger(samplesPerRecord) || samplesPerRecord < 0) throw new EdfError('BAD_HEADER', `samples = ${spr[i]}`);
        // Annotation channels routinely carry junk ranges; they are never scaled.
        const physMin = isAnnotation ? -1 : num(pmin[i], `physical minimum (${label})`);
        const physMax = isAnnotation ? 1 : num(pmax[i], `physical maximum (${label})`);
        const digMin = isAnnotation ? -32768 : num(dmin[i], `digital minimum (${label})`);
        const digMax = isAnnotation ? 32767 : num(dmax[i], `digital maximum (${label})`);
        const gain = digMax !== digMin ? (physMax - physMin) / (digMax - digMin) : 1;
        const offset = physMax - gain * digMax;
        signals.push({
            index: i, label, transducer: transducers[i], physDim: dims[i],
            physMin, physMax, digMin, digMax, prefilter: prefilters[i],
            samplesPerRecord, reserved: sres[i], isAnnotation, gain, offset,
            recordOffset: recOff,
            fs: recordDuration > 0 ? samplesPerRecord / recordDuration : 0,
        });
        recOff += samplesPerRecord * bytesPerSample;
    }
    const recordBytes = recOff;

    const available = recordBytes > 0 ? Math.floor((bytes.length - headerBytes) / recordBytes) : 0;
    const partial = recordBytes > 0 && (bytes.length - headerBytes) % recordBytes !== 0;
    let numRecords = numRecordsDeclared >= 0 ? Math.min(numRecordsDeclared, available) : available;
    if (numRecords < 0) numRecords = 0;
    const truncated = (numRecordsDeclared >= 0 && available < numRecordsDeclared) || (numRecordsDeclared < 0 && partial);

    const patient = plus ? parsePatient(patientRaw) : null;
    const recording = plus ? parseRecordingInfo(recordingRaw) : null;
    return {
        flavor, plus, version, patientRaw, recordingRaw, patient, recording,
        startDateRaw, startTimeRaw, start: parseStart(startDateRaw, startTimeRaw, recording),
        headerBytes, reserved, numRecordsDeclared, numRecords, recordDuration, ns, signals,
        recordBytes, bytesPerSample, truncated,
    };
}

// ───────────────────────── TAL (EDF+ annotations) ─────────────────────────

export interface Tal {
    onset: number;
    duration: number | null;
    texts: string[];
}

const utf8 = new TextDecoder('utf-8');

/**
 * Time-stamped Annotation Lists inside one annotation-signal block:
 *   +onset [0x15 duration] 0x14 text 0x14 [text 0x14 ...] 0x00
 * The block is padded with 0x00 after the last TAL.
 */
export function parseTals(block: Uint8Array): Tal[] {
    const out: Tal[] = [];
    let i = 0;
    const n = block.length;
    while (i < n) {
        while (i < n && block[i] === 0) i++;
        if (i >= n) break;
        let end = i;
        while (end < n && block[end] !== 0) end++;
        const tal = parseOneTal(block.subarray(i, end));
        if (tal) out.push(tal);
        i = end + 1;
    }
    return out;
}

function parseOneTal(b: Uint8Array): Tal | null {
    const first20 = b.indexOf(0x14);
    if (first20 < 0) return null;
    const head = ascii(b, 0, first20);
    const [onsetS, durS] = head.split('\x15');
    if (!/^[+-]\d+(\.\d*)?$/.test(onsetS)) return null;
    const onset = Number(onsetS);
    const duration = durS !== undefined && durS !== '' && Number.isFinite(Number(durS)) ? Number(durS) : null;
    const texts: string[] = [];
    let s = first20 + 1;
    for (let k = s; k <= b.length; k++) {
        if (k === b.length || b[k] === 0x14) {
            texts.push(utf8.decode(b.subarray(s, k)));
            s = k + 1;
        }
    }
    // Every text is closed by 0x14, which leaves one empty entry after the last.
    if (texts.length && texts[texts.length - 1] === '') texts.pop();
    return { onset, duration, texts };
}

// ───────────────────────── whole file ─────────────────────────

/** Header + annotations + record start times. Samples stay in `bytes`. */
export function openEdf(input: ArrayBuffer | Uint8Array): EdfFile {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const header = parseHeader(bytes);
    const { numRecords, recordDuration, recordBytes, headerBytes, bytesPerSample } = header;
    const annSignals = header.signals.filter(s => s.isAnnotation);
    const dataSignals = header.signals.filter(s => !s.isAnnotation && s.samplesPerRecord > 0);

    const recordStarts = new Float64Array(numRecords);
    for (let r = 0; r < numRecords; r++) recordStarts[r] = r * recordDuration;

    const annotations: EdfAnnotation[] = [];
    let annotationsCapped = false;
    if (annSignals.length) {
        const tk = new Float64Array(numRecords).fill(NaN);
        for (let r = 0; r < numRecords; r++) {
            const base = headerBytes + r * recordBytes;
            annSignals.forEach((sig, si) => {
                const start = base + sig.recordOffset;
                const block = bytes.subarray(start, start + sig.samplesPerRecord * bytesPerSample);
                const tals = parseTals(block);
                tals.forEach((tal, ti) => {
                    let texts = tal.texts;
                    // The first TAL of the first annotation signal keeps time: its first text is empty.
                    if (si === 0 && ti === 0 && texts.length > 0 && texts[0] === '') {
                        tk[r] = tal.onset;
                        texts = texts.slice(1);
                    } else if (si === 0 && ti === 0 && texts.length === 0) {
                        tk[r] = tal.onset;
                    }
                    for (const text of texts) {
                        if (text === '') continue;
                        if (annotations.length >= MAX_ANNOTATIONS) { annotationsCapped = true; continue; }
                        annotations.push({ onset: tal.onset, duration: tal.duration, text, record: r });
                    }
                });
            });
        }
        if (header.plus === 'D') {
            // Record start times from the time-keeping TALs; a missing one follows its predecessor.
            let ok = true;
            for (let r = 0; r < numRecords; r++) {
                const v = Number.isFinite(tk[r]) ? tk[r] : r === 0 ? 0 : recordStarts[r - 1] + recordDuration;
                if (r > 0 && v < recordStarts[r - 1] + recordDuration - 1e-6) { ok = false; break; }
                recordStarts[r] = v;
            }
            if (!ok) for (let r = 0; r < numRecords; r++) recordStarts[r] = r * recordDuration;
        } else if (numRecords > 0 && Number.isFinite(tk[0]) && tk[0] !== 0) {
            // EDF+C: the first record may start a fraction of a second after the header's clock.
            const t0 = tk[0];
            for (let r = 0; r < numRecords; r++) recordStarts[r] = t0 + r * recordDuration;
        }
        annotations.sort((a, b) => a.onset - b.onset);
    }

    const duration = numRecords > 0 ? recordStarts[numRecords - 1] + recordDuration : 0;
    return { bytes, header, recordStarts, annotations, annotationsCapped, duration, dataSignals };
}

// ───────────────────────── samples ─────────────────────────

export interface Segment {
    /** Time of data[0], seconds from the header start. */
    t0: number;
    fs: number;
    data: Float32Array;
}

/** First record whose end is after t (records sorted by start). */
function firstRecordEndingAfter(starts: Float64Array, dur: number, t: number): number {
    let lo = 0, hi = starts.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] + dur <= t) lo = mid + 1; else hi = mid;
    }
    return lo;
}

/**
 * Physical samples of one signal in [tStart, tEnd), as runs of contiguous
 * records. A plain / EDF+C file gives a single segment; EDF+D gaps split it.
 */
export function decodeWindow(file: EdfFile, sig: EdfSignal, tStart: number, tEnd: number): Segment[] {
    if (file.read) return sig.isAnnotation || !(tEnd > tStart) ? [] : file.read(sig, tStart, tEnd);
    const h = file.header;
    const dur = h.recordDuration;
    const spr = sig.samplesPerRecord;
    if (sig.isAnnotation || spr <= 0 || dur <= 0 || !(tEnd > tStart)) return [];
    const fs = spr / dur;
    const starts = file.recordStarts;
    const eps = 1e-9;

    type Run = { r: number; k0: number; k1: number };
    const groups: { t0: number; runs: Run[]; count: number }[] = [];
    let cur: { t0: number; runs: Run[]; count: number } | null = null;
    let prevEndT = NaN;
    let prevEndedFull = false;
    for (let r = firstRecordEndingAfter(starts, dur, tStart); r < starts.length && starts[r] < tEnd; r++) {
        const rs = starts[r];
        const k0 = Math.max(0, Math.ceil((tStart - rs) * fs - eps));
        const k1 = Math.min(spr, Math.ceil((tEnd - rs) * fs - eps));
        if (k1 <= k0) continue;
        const contiguous = cur && prevEndedFull && k0 === 0 && Math.abs(rs - prevEndT) <= 1e-6 * Math.max(1, dur);
        if (!contiguous) {
            cur = { t0: rs + k0 / fs, runs: [], count: 0 };
            groups.push(cur);
        }
        cur!.runs.push({ r, k0, k1 });
        cur!.count += k1 - k0;
        prevEndT = rs + dur;
        prevEndedFull = k1 === spr;
    }

    const bytes = file.bytes;
    const bps = h.bytesPerSample;
    const { gain, offset } = sig;
    return groups.map(g => {
        const data = new Float32Array(g.count);
        let j = 0;
        for (const { r, k0, k1 } of g.runs) {
            let p = h.headerBytes + r * h.recordBytes + sig.recordOffset + k0 * bps;
            if (bps === 2) {
                for (let k = k0; k < k1; k++, p += 2) {
                    const v = (bytes[p] | (bytes[p + 1] << 8)) << 16 >> 16;
                    data[j++] = v * gain + offset;
                }
            } else {
                for (let k = k0; k < k1; k++, p += 3) {
                    const v = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8 >> 8;
                    data[j++] = v * gain + offset;
                }
            }
        }
        return { t0: g.t0, fs, data };
    });
}

/** Gaps (EDF+D) between records inside [tStart, tEnd), as [from, to] pairs. */
export function gapsInWindow(file: EdfFile, tStart: number, tEnd: number): [number, number][] {
    const out: [number, number][] = [];
    const s = file.recordStarts, dur = file.header.recordDuration;
    if (file.header.plus !== 'D' || s.length < 2) return out;
    for (let r = Math.max(1, firstRecordEndingAfter(s, dur, tStart)); r < s.length && s[r - 1] + dur < tEnd; r++) {
        const a = s[r - 1] + dur, b = s[r];
        if (b - a > 1e-6 && b > tStart) out.push([Math.max(a, tStart), Math.min(b, tEnd)]);
    }
    return out;
}

// ───────────────────────── formatting helpers ─────────────────────────

/** "uV" → "µV", as EDF files spell it in ASCII. */
export const prettyUnit = (u: string) => u.replace(/^u(?=[A-Za-z])/, 'µ');

/** Seconds since midnight of the start time, or null if the header has none. */
export const startSecondOfDay = (h: EdfHeader): number | null =>
    h.start ? h.start.hour * 3600 + h.start.minute * 60 + h.start.second : null;

/** hh:mm:ss[.f] for a seconds count; days wrap for clock times. */
export function formatClock(sec: number, digits = 0, wrap = true): string {
    let s = sec;
    if (wrap) s = ((s % 86400) + 86400) % 86400;
    const neg = s < 0;
    s = Math.abs(s);
    const scale = 10 ** digits;
    const rounded = Math.round(s * scale) / scale;
    const hh = Math.floor(rounded / 3600);
    const mm = Math.floor((rounded % 3600) / 60);
    const ss = rounded - hh * 3600 - mm * 60;
    const ssStr = digits > 0 ? ss.toFixed(digits).padStart(3 + digits, '0') : String(Math.floor(ss)).padStart(2, '0');
    return `${neg ? '-' : ''}${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${ssStr}`;
}

export function formatDate(d: EdfDateTime): string {
    return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}
