/**
 * BrainVision Core Data Format: three files that belong together.
 *
 *   .vhdr  INI text: DataFile=, MarkerFile=, DataFormat, DataOrientation,
 *          NumberOfChannels, SamplingInterval (µs), BinaryFormat, [Channel Infos]
 *   .eeg   the samples, no header: INT_16 / UINT_16 / IEEE_FLOAT_32, either
 *          MULTIPLEXED (one frame per time point) or VECTORIZED (a channel after a channel)
 *   .vmrk  markers: Mk<n>=Type,Description,Position,Size,Channel[,Date]
 *
 * Whichever of the three is opened, the other two are looked up next to it.
 * Samples are decoded per window straight out of the .eeg bytes.
 * https://www.brainproducts.com/download/specification-of-brainvision-core-data-format-1-0/
 */

import type { EdfAnnotation, EdfDateTime } from './edfParser';
import {
    MAX_ANNOTATIONS, MAX_CHANNELS, badFile, buildBiosignal, dataView, decodeText, extensionOf, findCompanion, missing,
    relativePath, unsupported, type ChannelSpec, type LoadedBytes, type OpenContext, type OpenedBiosignal,
} from './biosignal';

type Ini = Map<string, Map<string, string>>;

/** `[Section]` headers and `Key=Value` lines; `;` starts a comment line. Section and key names are case-insensitive. */
function parseIni(text: string): Ini {
    const out: Ini = new Map();
    let cur = new Map<string, string>();
    out.set('', cur);
    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith(';')) continue;
        const sec = /^\[(.*)\]$/.exec(line);
        if (sec) {
            const name = sec[1].trim().toLowerCase();
            cur = out.get(name) ?? new Map();
            out.set(name, cur);
            continue;
        }
        const eq = line.indexOf('=');
        if (eq > 0) cur.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
    }
    return out;
}

/** BrainVision writes a comma inside a name as `\1`. */
const unescapeCommas = (s: string) => s.replace(/\\1/g, ',');

export interface VhdrChannel { name: string; reference: string; resolution: number; unit: string }

export interface Vhdr {
    dataFile: string;
    markerFile: string;
    binary: boolean;
    multiplexed: boolean;
    bigEndian: boolean;
    format: 'INT_16' | 'UINT_16' | 'IEEE_FLOAT_32';
    nChannels: number;
    /** Samples per second. */
    fs: number;
    dataPoints: number;
    channels: VhdrChannel[];
}

function parseVhdr(bytes: Uint8Array): Vhdr {
    const text = decodeText(bytes);
    if (!/^\s*Brain Vision Data Exchange Header File/i.test(text)) throw badFile('not a BrainVision header');
    const ini = parseIni(text);
    const common = ini.get('common infos') ?? new Map<string, string>();
    const bin = ini.get('binary infos') ?? new Map<string, string>();
    const nChannels = Number(common.get('numberofchannels'));
    if (!Number.isInteger(nChannels) || nChannels < 1 || nChannels > MAX_CHANNELS) throw badFile(`NumberOfChannels = ${common.get('numberofchannels') ?? ''}`);
    const interval = Number(common.get('samplinginterval'));
    if (!(interval > 0)) throw badFile(`SamplingInterval = ${common.get('samplinginterval') ?? ''}`);
    const fmt = (bin.get('binaryformat') ?? 'INT_16').toUpperCase();
    if (fmt !== 'INT_16' && fmt !== 'UINT_16' && fmt !== 'IEEE_FLOAT_32') throw unsupported(`BinaryFormat=${fmt}`);
    const chInfos = ini.get('channel infos') ?? new Map<string, string>();
    const channels: VhdrChannel[] = [];
    for (let i = 1; i <= nChannels; i++) {
        const parts = (chInfos.get(`ch${i}`) ?? '').split(',');
        const resolution = Number(parts[2]);
        channels.push({
            name: unescapeCommas(parts[0] || '') || `Ch${i}`,
            reference: unescapeCommas(parts[1] ?? ''),
            resolution: Number.isFinite(resolution) && resolution !== 0 ? resolution : 1,
            unit: (parts[3] ?? '').trim() || 'µV',
        });
    }
    return {
        dataFile: relativePath(common.get('datafile') ?? ''),
        markerFile: relativePath(common.get('markerfile') ?? ''),
        binary: (common.get('dataformat') ?? 'BINARY').toUpperCase() === 'BINARY',
        multiplexed: (common.get('dataorientation') ?? 'MULTIPLEXED').toUpperCase() !== 'VECTORIZED',
        bigEndian: (bin.get('usebigendianorder') ?? 'NO').toUpperCase() === 'YES',
        format: fmt,
        nChannels, fs: 1e6 / interval,
        dataPoints: Number(common.get('datapoints')) || 0,
        channels,
    };
}

export interface VmrkMarker {
    type: string;
    description: string;
    /** 1-based index of the data point. */
    position: number;
    size: number;
    channel: number;
    date: string;
}

function parseVmrk(bytes: Uint8Array): VmrkMarker[] {
    const ini = parseIni(decodeText(bytes));
    const out: VmrkMarker[] = [];
    for (const [key, value] of ini.get('marker infos') ?? []) {
        if (!/^mk\d+$/.test(key)) continue;
        const p = value.split(',');
        out.push({
            type: unescapeCommas(p[0] ?? ''), description: unescapeCommas(p[1] ?? ''),
            position: Number(p[2]) || 1, size: Number(p[3]) || 1, channel: Number(p[4]) || 0, date: (p[5] ?? '').trim(),
        });
        if (out.length >= MAX_ANNOTATIONS) break;
    }
    return out;
}

/** `yyyymmddhhmmssuuuuuu` of a "New Segment" marker. */
function parseMarkerDate(s: string): EdfDateTime | null {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(s);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || hour > 23 || minute > 59 || second > 60) return null;
    return { year, month, day, hour, minute, second };
}

const BYTES = { INT_16: 2, UINT_16: 2, IEEE_FLOAT_32: 4 } as const;

export async function openBrainVision(ctx: OpenContext): Promise<OpenedBiosignal> {
    const ext = extensionOf(ctx.filename);
    // The header is the key to the others.
    let vhdrBytes: LoadedBytes;
    if (ext === 'vhdr') vhdrBytes = ctx.main;
    else {
        const found = await findCompanion(ctx, ['vhdr'], 1 << 20);
        if (!found) throw missing(`${ctx.filename.replace(/\.[^./]+$/, '')}.vhdr`);
        vhdrBytes = found.data;
    }
    const h = parseVhdr(vhdrBytes.bytes);
    if (!h.binary) throw unsupported('DataFormat=ASCII');

    let eeg: LoadedBytes;
    if (ext === 'eeg') eeg = ctx.main;
    else {
        if (!h.dataFile) throw badFile('DataFile is empty');
        const data = await ctx.sibling(h.dataFile, ctx.maxBytes);
        if (!data) throw missing(h.dataFile);
        eeg = data;
    }

    let markers: VmrkMarker[] = [];
    if (ext === 'vmrk') markers = parseVmrk(ctx.main.bytes);
    else if (h.markerFile) {
        const m = await ctx.sibling(h.markerFile, 16 << 20);
        if (m) markers = parseVmrk(m.bytes);
    }

    const bps = BYTES[h.format];
    const frames = Math.floor(eeg.bytes.length / (bps * h.nChannels));
    const n = h.dataPoints > 0 ? Math.min(h.dataPoints, frames) : frames;
    if (n < 1) throw badFile('no samples in the data file');
    const view = dataView(eeg.bytes);
    const little = !h.bigEndian;
    const readOne = (p: number): number => {
        switch (h.format) {
            case 'INT_16': return view.getInt16(p, little);
            case 'UINT_16': return view.getUint16(p, little);
            default: return view.getFloat32(p, little);
        }
    };

    const channels: ChannelSpec[] = h.channels.map((ch, c) => ({
        label: ch.name,
        unit: ch.unit,
        transducer: ch.reference ? `ref ${ch.reference}` : '',
        fs: h.fs, n,
        gain: ch.resolution,
        digMin: h.format === 'INT_16' ? -32768 : h.format === 'UINT_16' ? 0 : -1000,
        digMax: h.format === 'INT_16' ? 32767 : h.format === 'UINT_16' ? 65535 : 1000,
        samples: (i0, i1) => {
            const out = new Float32Array(i1 - i0);
            const r = ch.resolution;
            if (h.multiplexed) {
                const stride = h.nChannels * bps;
                for (let i = i0, p = (i0 * h.nChannels + c) * bps, j = 0; i < i1; i++, j++, p += stride) out[j] = readOne(p) * r;
            } else {
                for (let i = i0, p = (c * n + i0) * bps, j = 0; i < i1; i++, j++, p += bps) out[j] = readOne(p) * r;
            }
            return out;
        },
    }));

    let start: EdfDateTime | null = null;
    const annotations: EdfAnnotation[] = [];
    for (const m of markers) {
        if (!start && /new segment/i.test(m.type)) start = parseMarkerDate(m.date);
        const text = [m.type, m.description].filter(Boolean).join(': ') || '—';
        annotations.push({
            onset: (m.position - 1) / h.fs,
            duration: m.size > 1 ? m.size / h.fs : null,
            text, record: 0,
        });
    }

    const file = buildBiosignal({
        flavor: 'brainvision', version: 'BrainVision 1.0', channels, annotations,
        annotationsCapped: markers.length >= MAX_ANNOTATIONS,
        start,
        recordingRaw: `${h.format}, ${h.multiplexed ? 'multiplexed' : 'vectorized'}`,
        truncated: eeg.truncated,
        headerBytes: vhdrBytes.bytes.length,
    });
    return { file, headOnly: eeg.truncated };
}
