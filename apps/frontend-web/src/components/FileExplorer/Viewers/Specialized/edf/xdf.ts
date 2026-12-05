/**
 * XDF (Lab Streaming Layer's Extensible Data Format).
 *
 * "XDF:" and then chunks, each `[NumLengthBytes: 1/4/8][Length][Tag: uint16][content]`
 * (Length counts the tag). Tag 1 FileHeader, 2 StreamHeader, 3 Samples, 4 ClockOffset,
 * 5 Boundary, 6 StreamFooter. A stream's header says channel format, count and
 * nominal rate; its samples arrive spread over the file in Samples chunks, with
 * a time stamp stored for some samples and implied (previous + 1/rate) for the rest.
 * https://github.com/sccn/xdf/wiki/Specifications
 *
 * Numeric streams with a nominal rate become channels; string streams
 * (markers) become annotations. The chunk stream has to be read front to back,
 * so the file is decoded once into per-channel arrays (bounded by the byte limit
 * of the caller). Time stamps are used for where a stream starts; inside it
 * samples are taken as evenly spaced at the nominal rate, and clock-offset
 * chunks are not applied.
 *
 * The extension is also an X68000 disk image: `sniffXdf` checks the signature.
 */

import type { EdfAnnotation } from './edfParser';
import {
    MAX_ANNOTATIONS, MAX_CHANNELS, badFile, buildBiosignal, type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';

export function sniffXdf(head: Uint8Array, filename = ''): boolean {
    if (filename && !/\.xdf$/i.test(filename)) return false;
    return head.length >= 5 && head[0] === 0x58 && head[1] === 0x44 && head[2] === 0x46 && head[3] === 0x3a;
}

type Format = 'float32' | 'double64' | 'int8' | 'int16' | 'int32' | 'int64' | 'string';
const SIZES: Record<string, number> = { float32: 4, double64: 8, int8: 1, int16: 2, int32: 4, int64: 8 };

interface Stream {
    id: number;
    name: string;
    type: string;
    format: Format;
    nChannels: number;
    srate: number;
    labels: string[];
    units: string[];
    /** Per channel, growing; numeric streams with a rate only. */
    data: Float32Array[];
    count: number;
    firstTs: number | null;
    lastTs: number | null;
    /** Time stamp of the previous sample, to fill in the implied ones. */
    prevTs: number;
    /** Samples that were not kept (irregular numeric streams, or past the memory limit). */
    skipped: number;
    /** Marker streams: the strings and their time stamps. */
    markers: { ts: number; text: string }[];
    /** ClockOffset chunks: at `time` (the stream's clock) the stream's clock is `value` seconds behind the reference. */
    offsets: { time: number; value: number }[];
}

const xmlText = (xml: string, tag: string): string => {
    const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
    return m ? unXml(m[1].trim()) : '';
};
const unXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function parseStreamHeader(id: number, xml: string): Stream {
    const format = xmlText(xml, 'channel_format') as Format;
    const nChannels = Math.max(0, Math.floor(Number(xmlText(xml, 'channel_count')) || 0));
    if (format !== 'string' && !SIZES[format]) throw badFile(`channel_format = ${format}`);
    if (nChannels > MAX_CHANNELS) throw badFile(`channel_count = ${nChannels}`);
    const labels: string[] = [], units: string[] = [];
    const desc = /<channels>([\s\S]*?)<\/channels>/.exec(xml);
    if (desc) {
        for (const m of desc[1].matchAll(/<channel>([\s\S]*?)<\/channel>/g)) {
            labels.push(xmlText(m[1], 'label'));
            units.push(xmlText(m[1], 'unit'));
        }
    }
    return {
        id, name: xmlText(xml, 'name'), type: xmlText(xml, 'type'), format, nChannels,
        srate: Number(xmlText(xml, 'nominal_srate')) || 0, labels, units,
        data: [], count: 0, firstTs: null, lastTs: null, prevTs: NaN, skipped: 0, markers: [], offsets: [],
    };
}

/** Samples kept at most, over all streams: 4 bytes each in memory. */
const MAX_KEPT_SAMPLES = 48_000_000;
const MAX_OFFSETS = 200_000;
/** A marker's text can be a whole XML document; the list shows the start. */
const MAX_MARKER_TEXT = 160;
const utf8 = new TextDecoder('utf-8');

export async function openXdf(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (!sniffXdf(bytes)) throw badFile('missing "XDF:" signature');
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const streams = new Map<number, Stream>();
    let kept = 0;
    let fileHeader = '';
    let truncated = ctx.main.truncated;

    /** A variable-length integer: one byte for its width (1/4/8), then the value. */
    const varLen = (p: number): { value: number; next: number } | null => {
        if (p >= bytes.length) return null;
        const w = bytes[p];
        if (w === 1) return p + 2 <= bytes.length ? { value: bytes[p + 1], next: p + 2 } : null;
        if (w === 4) return p + 5 <= bytes.length ? { value: v.getUint32(p + 1, true), next: p + 5 } : null;
        if (w === 8) return p + 9 <= bytes.length ? { value: v.getUint32(p + 1, true) + v.getUint32(p + 5, true) * 4294967296, next: p + 9 } : null;
        return null;
    };

    let pos = 4;
    while (pos < bytes.length) {
        const len = varLen(pos);
        if (!len || len.value < 2) { if (!len) truncated = true; break; }
        const chunkEnd = len.next + len.value;
        if (chunkEnd > bytes.length) { truncated = true; break; }
        const tag = v.getUint16(len.next, true);
        const body = len.next + 2;
        if (tag === 1) fileHeader = utf8.decode(bytes.subarray(body, chunkEnd));
        else if (tag === 2 && body + 4 <= chunkEnd) {
            const id = v.getUint32(body, true);
            if (!streams.has(id)) streams.set(id, parseStreamHeader(id, utf8.decode(bytes.subarray(body + 4, chunkEnd))));
        } else if (tag === 4 && body + 20 <= chunkEnd) {
            const s = streams.get(v.getUint32(body, true));
            if (s && s.offsets.length < MAX_OFFSETS) s.offsets.push({ time: v.getFloat64(body + 4, true), value: v.getFloat64(body + 12, true) });
        } else if (tag === 3 && body + 4 <= chunkEnd) {
            const s = streams.get(v.getUint32(body, true));
            const cnt = s ? varLen(body + 4) : null;
            if (s && cnt) {
                let p = cnt.next;
                const regular = s.srate > 0 && s.format !== 'string';
                const keep = regular && s.nChannels > 0;
                for (let i = 0; i < cnt.value && p < chunkEnd; i++) {
                    let ts: number;
                    if (bytes[p] === 8) { ts = v.getFloat64(p + 1, true); p += 9; } else { ts = s.srate > 0 && Number.isFinite(s.prevTs) ? s.prevTs + 1 / s.srate : s.prevTs; p += 1; }
                    s.prevTs = ts;
                    if (Number.isFinite(ts)) { if (s.firstTs === null) s.firstTs = ts; s.lastTs = ts; }
                    if (s.format === 'string') {
                        const parts: string[] = [];
                        for (let c = 0; c < s.nChannels; c++) {
                            const l = varLen(p);
                            if (!l) { p = chunkEnd; break; }
                            parts.push(utf8.decode(bytes.subarray(l.next, l.next + l.value)));
                            p = l.next + l.value;
                        }
                        if (s.markers.length < MAX_ANNOTATIONS) s.markers.push({ ts, text: parts.join(' ') });
                        s.count++;
                        continue;
                    }
                    const size = SIZES[s.format];
                    if (!keep || kept + s.nChannels > MAX_KEPT_SAMPLES) {
                        p += size * s.nChannels; s.skipped++; s.count++;
                        continue;
                    }
                    if (s.data.length === 0) for (let c = 0; c < s.nChannels; c++) s.data.push(new Float32Array(4096));
                    if (s.count >= s.data[0].length) {
                        for (let c = 0; c < s.nChannels; c++) { const g = new Float32Array(s.data[c].length * 2); g.set(s.data[c]); s.data[c] = g; }
                    }
                    for (let c = 0; c < s.nChannels; c++, p += size) {
                        let x: number;
                        switch (s.format) {
                            case 'float32': x = v.getFloat32(p, true); break;
                            case 'double64': x = v.getFloat64(p, true); break;
                            case 'int8': x = v.getInt8(p); break;
                            case 'int16': x = v.getInt16(p, true); break;
                            case 'int32': x = v.getInt32(p, true); break;
                            default: x = Number(v.getBigInt64(p, true));
                        }
                        s.data[c][s.count] = x;
                    }
                    s.count++;
                    kept += s.nChannels;
                }
            }
        }
        pos = chunkEnd;
    }

    const all = [...streams.values()];
    // Streams run on their own clocks; the ClockOffset chunks say how far each is from the reference one.
    // The nearest measurement is used (a fit over the whole file is what the XDF tools do).
    const corrected = (s: Stream, ts: number): number => {
        const o = s.offsets;
        if (!o.length || !Number.isFinite(ts)) return ts;
        // Not sorted: a clock reset makes the stream's own time start over.
        let near = o[0];
        for (const x of o) if (Math.abs(x.time - ts) < Math.abs(near.time - ts)) near = x;
        return ts + near.value;
    };
    for (const s of all) {
        if (s.firstTs !== null) s.firstTs = corrected(s, s.firstTs);
        for (const m of s.markers) m.ts = corrected(s, m.ts);
    }
    // Time zero: the earliest first time stamp among the streams that are shown.
    const shown = all.filter(s => (s.srate > 0 && s.format !== 'string' && s.data.length > 0) || s.markers.length > 0);
    // The marker streams' first time stamp is only theirs once offsets are applied.
    for (const s of shown) if (s.firstTs === null && s.markers.length) s.firstTs = s.markers[0].ts;
    if (shown.length === 0) throw badFile('no stream with samples');
    const t0 = Math.min(...shown.map(s => s.firstTs ?? Infinity).filter(Number.isFinite), Infinity);
    const zero = Number.isFinite(t0) ? t0 : 0;

    const channels: ChannelSpec[] = [];
    const multi = all.filter(s => s.data.length > 0).length > 1;
    for (const s of all) {
        if (!(s.srate > 0 && s.format !== 'string' && s.data.length > 0)) continue;
        const n = Math.min(s.count - s.skipped, s.data[0].length);
        for (let c = 0; c < s.nChannels && channels.length < MAX_CHANNELS; c++) {
            const base = s.labels[c] || `${s.name || 'stream'} ${c + 1}`;
            const arr = s.data[c];
            channels.push({
                label: multi && s.labels[c] ? `${s.name}: ${base}` : base,
                unit: s.units[c] ?? '', transducer: s.type, fs: s.srate, n,
                t0: (s.firstTs ?? zero) - zero,
                samples: (i0, i1) => arr.slice(i0, i1),
            });
        }
    }

    const annotations: EdfAnnotation[] = [];
    let capped = false;
    for (const s of all) {
        for (const m of s.markers) {
            if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break; }
            if (!Number.isFinite(m.ts)) continue;
            const text = m.text.length > MAX_MARKER_TEXT ? `${m.text.slice(0, MAX_MARKER_TEXT)}…` : m.text;
            annotations.push({ onset: m.ts - zero, duration: null, text: all.length > 1 ? `${s.name}: ${text}` : text, record: 0 });
        }
    }

    const summary = all.map(s => `${s.name || `#${s.id}`} (${s.type}, ${s.nChannels} ch, ${s.format}${s.srate > 0 ? `, ${+s.srate.toFixed(3)} Hz` : ', irregular'}, ${s.count})`);
    const created = xmlText(fileHeader, 'datetime');
    const file = buildBiosignal({
        flavor: 'xdf', version: `XDF ${xmlText(fileHeader, 'version') || '1.0'}`, channels, annotations, annotationsCapped: capped,
        patientRaw: created ? `LSL: ${created}` : '',
        recordingRaw: summary.join(' | '),
        truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
