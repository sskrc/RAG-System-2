/**
 * The biosignal formats that are not EDF (BrainVision, GDF, XDF, WFDB, ISHNE)
 * read into the same model as an EDF, so EdfPreview draws, filters and pages
 * them without knowing which file it is looking at.
 *
 * A reader hands over its channels as "n samples at fs from t0, and a function
 * that gives physical values for [i0, i1)"; `buildBiosignal` wraps them in the
 * `EdfFile` shape (a synthetic header, one `read` hook that cuts a window out
 * of a channel). Samples are decoded per window, as the EDF reader does: a
 * reader keeps the file's bytes and converts only what is on screen. XDF is the
 * exception, a chunk stream that can only be read front to back, so its reader
 * decodes once and the window is a slice.
 */

import type { EdfAnnotation, EdfDateTime, EdfFile, EdfFlavor, EdfSignal, Segment } from './edfParser';
import { EdfError } from './edfParser';

/** The bytes of one file as far as they were read. */
export interface LoadedBytes {
    bytes: Uint8Array;
    /** The file has more bytes than were read. */
    truncated: boolean;
}

export interface OpenContext {
    /** The file that was opened, e.g. `rest.eeg`. */
    filename: string;
    main: LoadedBytes;
    /**
     * A file in the same folder (`rest.vhdr`), at most `limit` bytes of it, or
     * null when it is not there. `path` is relative to the opened file.
     */
    sibling(path: string, limit: number): Promise<LoadedBytes | null>;
    /** Bytes of sample data a reader may hold at once. */
    maxBytes: number;
}

export interface OpenedBiosignal {
    file: EdfFile;
    /** Only the head of a file was read, because of `maxBytes`. */
    headOnly: boolean;
}

export interface ChannelSpec {
    label: string;
    unit: string;
    transducer?: string;
    prefilter?: string;
    /** Samples per second; a channel without a rate is left out. */
    fs: number;
    n: number;
    /** Time of the first sample, seconds from the recording start. */
    t0?: number;
    /** physical = digital * gain + offset: for the header table and the auto-scale floor. */
    gain?: number;
    offset?: number;
    digMin?: number;
    digMax?: number;
    /** Physical values of samples [i0, i1), 0 <= i0 <= i1 <= n. */
    samples: (i0: number, i1: number) => Float32Array;
}

export interface BuildInput {
    flavor: EdfFlavor;
    version: string;
    channels: ChannelSpec[];
    annotations?: EdfAnnotation[];
    annotationsCapped?: boolean;
    start?: EdfDateTime | null;
    /** Free text for the Header tab: who and what was recorded. */
    patientRaw?: string;
    recordingRaw?: string;
    /** The file ends before the header says it should. */
    truncated?: boolean;
    headerBytes?: number;
}

export const MAX_ANNOTATIONS = 50_000;
export const MAX_CHANNELS = 4096;

/** The EDF model for channels a reader can decode. */
export function buildBiosignal(input: BuildInput): EdfFile {
    const chans = input.channels.filter(c => c.fs > 0 && c.n > 0).slice(0, MAX_CHANNELS);
    const signals: EdfSignal[] = chans.map((c, index) => {
        const gain = c.gain && Number.isFinite(c.gain) ? c.gain : 1;
        const offset = c.offset ?? 0;
        const digMin = c.digMin ?? -1;
        const digMax = c.digMax ?? 1;
        return {
            index, label: c.label, transducer: c.transducer ?? '', physDim: c.unit,
            physMin: digMin * gain + offset, physMax: digMax * gain + offset, digMin, digMax,
            prefilter: c.prefilter ?? '', samplesPerRecord: c.n, reserved: '', isAnnotation: false,
            gain, offset, recordOffset: 0, fs: c.fs,
        };
    });
    let duration = 0;
    for (const c of chans) duration = Math.max(duration, (c.t0 ?? 0) + c.n / c.fs);
    // Markers past the last sample do not stretch the recording (XDF clock resets put some there).
    if (chans.length === 0) for (const a of input.annotations ?? []) duration = Math.max(duration, a.onset + (a.duration ?? 0));

    const read = (sig: EdfSignal, tStart: number, tEnd: number): Segment[] => {
        const c = chans[sig.index];
        if (!c) return [];
        const t0 = c.t0 ?? 0;
        const eps = 1e-9;
        const i0 = Math.max(0, Math.ceil((tStart - t0) * c.fs - eps));
        const i1 = Math.min(c.n, Math.ceil((tEnd - t0) * c.fs - eps));
        if (i1 <= i0) return [];
        return [{ t0: t0 + i0 / c.fs, fs: c.fs, data: c.samples(i0, i1) }];
    };

    const annotations = (input.annotations ?? []).slice().sort((a, b) => a.onset - b.onset);
    return {
        bytes: new Uint8Array(0),
        header: {
            flavor: input.flavor, plus: null, version: input.version,
            patientRaw: input.patientRaw ?? '', recordingRaw: input.recordingRaw ?? '', patient: null, recording: null,
            startDateRaw: '', startTimeRaw: '', start: input.start ?? null,
            headerBytes: input.headerBytes ?? 0, reserved: '',
            // The window reader has no records; one stretch the length of the recording keeps the shared checks satisfied.
            numRecordsDeclared: 1, numRecords: 1, recordDuration: duration, ns: signals.length, signals,
            recordBytes: 0, bytesPerSample: 2, truncated: Boolean(input.truncated),
        },
        recordStarts: new Float64Array([0]),
        annotations,
        annotationsCapped: Boolean(input.annotationsCapped),
        duration,
        dataSignals: signals,
        read,
    };
}

// ───────────────────────── helpers shared by the readers ─────────────────────────

export const extensionOf = (filename: string): string => {
    const base = filename.split('/').pop() ?? filename;
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
};

/** `a/rest.eeg` -> `a/rest` (the folder part stays: it is relative to the same place). */
export const stemOf = (filename: string): string => {
    const base = filename.split('/').pop() ?? filename;
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
};

/**
 * A companion of the opened file: its stem plus each extension in turn, in the
 * case the opened file's own extension is written in first.
 */
export async function findCompanion(
    ctx: OpenContext, extensions: string[], limit: number,
): Promise<{ name: string; data: LoadedBytes } | null> {
    const own = ctx.filename.split('/').pop() ?? ctx.filename;
    const upper = /[A-Z]/.test(own.slice(own.lastIndexOf('.') + 1)) && !/[a-z]/.test(own.slice(own.lastIndexOf('.') + 1));
    const stem = stemOf(ctx.filename);
    for (const ext of extensions) {
        for (const e of upper ? [ext.toUpperCase(), ext] : [ext, ext.toUpperCase()]) {
            const name = `${stem}.${e}`;
            const data = await ctx.sibling(name, limit);
            if (data) return { name, data };
        }
    }
    return null;
}

/** A path a header names (`DataFile=..\\a.eeg`) as a path relative to the header's folder. */
export const relativePath = (ref: string): string => ref.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const latin1 = new TextDecoder('windows-1252');

/** Header text: UTF-8 when it is valid UTF-8, else Windows-1252 (older BrainVision / WFDB files). */
export function decodeText(bytes: Uint8Array): string {
    let b = bytes;
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
    try {
        return utf8Strict.decode(b);
    } catch {
        return latin1.decode(b);
    }
}

export const dataView = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Characters of a fixed-width ASCII field, up to the first NUL, trimmed. */
export function fixedText(b: Uint8Array, off: number, len: number, latin = true): string {
    let end = off;
    const stop = Math.min(b.length, off + len);
    while (end < stop && b[end] !== 0) end++;
    return (latin ? latin1 : new TextDecoder('utf-8')).decode(b.subarray(off, end)).trim();
}

export const missing = (name: string) => new EdfError('MISSING_FILE', name);
export const unsupported = (what: string) => new EdfError('UNSUPPORTED', what);
export const badFile = (what: string) => new EdfError('BAD_HEADER', what);
