/** Decoded audio, and the conversions between sample layouts. */

import { FormatError } from './bytes';

/** One decoded sound: a Float32 array per channel in [-1, 1]. Loop points are in sample frames. */
export interface PcmClip {
    sampleRate: number;
    channels: Float32Array[];
    loopStart?: number;
    loopEnd?: number;
}

/** Most samples (all channels together) one decoded clip may hold: 160 MB of floats. */
const MAX_DECODED_SAMPLES = 40_000_000;

export const clipFrames = (c: PcmClip) => c.channels[0]?.length ?? 0;
export const clipSeconds = (c: PcmClip) => (c.sampleRate > 0 ? clipFrames(c) / c.sampleRate : 0);

export function checkSize(frames: number, channels: number): void {
    if (!Number.isFinite(frames) || frames < 0 || frames * channels > MAX_DECODED_SAMPLES) throw new FormatError('too large');
}

export function peakOf(c: PcmClip): number {
    let p = 0;
    for (const ch of c.channels) for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > p) p = a; }
    return p;
}

/** Min and max per bin over the mix of all channels: `[min0, max0, min1, max1, ...]`. */
export function peaksOf(c: PcmClip, bins: number): Float32Array {
    const n = clipFrames(c);
    const out = new Float32Array(bins * 2);
    if (n === 0 || bins <= 0) return out;
    const nch = c.channels.length;
    for (let b = 0; b < bins; b++) {
        const from = Math.floor((b * n) / bins);
        const to = Math.max(from + 1, Math.floor(((b + 1) * n) / bins));
        let lo = Infinity, hi = -Infinity;
        for (let i = from; i < to && i < n; i++) {
            let v = 0;
            for (let k = 0; k < nch; k++) v += c.channels[k][i];
            v /= nch;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        out[b * 2] = lo === Infinity ? 0 : lo;
        out[b * 2 + 1] = hi === -Infinity ? 0 : hi;
    }
    return out;
}

export type RawEncoding = 'u8' | 's8' | 's16' | 's24' | 's32' | 'f32' | 'f64' | 'ulaw' | 'alaw';

const bytesPerSample = (enc: RawEncoding): number => (
    enc === 'u8' || enc === 's8' || enc === 'ulaw' || enc === 'alaw' ? 1 : enc === 's16' ? 2 : enc === 's24' ? 3 : enc === 'f64' ? 8 : 4
);

function ulaw(b: number): number {
    const u = ~b & 0xff;
    const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
    return ((u & 0x80) ? 0x84 - t : t - 0x84) / 32768;
}

function alaw(b: number): number {
    const a = b ^ 0x55;
    let t = (a & 0x0f) << 4;
    const seg = (a & 0x70) >> 4;
    if (seg === 0) t += 8;
    else { t += 0x108; t <<= seg - 1; }
    return ((a & 0x80) ? t : -t) / 32768;
}

/** Interleaved raw samples to one array per channel. `start` and `end` are byte offsets into `bytes`. */
export function deinterleave(
    bytes: Uint8Array, start: number, end: number, enc: RawEncoding, nch: number, le: boolean,
): Float32Array[] {
    const bps = bytesPerSample(enc);
    const stop = Math.min(end, bytes.length);
    const frames = Math.max(0, Math.floor((stop - start) / (bps * nch)));
    checkSize(frames, nch);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = Array.from({ length: nch }, () => new Float32Array(frames));
    let p = start;
    for (let i = 0; i < frames; i++) {
        for (let c = 0; c < nch; c++) {
            let v: number;
            switch (enc) {
                case 'u8': v = (bytes[p] - 128) / 128; break;
                case 's8': v = ((bytes[p] << 24) >> 24) / 128; break;
                case 's16': v = dv.getInt16(p, le) / 32768; break;
                case 's24': {
                    const b0 = bytes[p], b1 = bytes[p + 1], b2 = bytes[p + 2];
                    const x = le ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
                    v = ((x << 8) >> 8) / 8388608;
                    break;
                }
                case 's32': v = dv.getInt32(p, le) / 2147483648; break;
                case 'f32': v = dv.getFloat32(p, le); break;
                case 'f64': v = dv.getFloat64(p, le); break;
                case 'ulaw': v = ulaw(bytes[p]); break;
                default: v = alaw(bytes[p]);
            }
            out[c][i] = v;
            p += bps;
        }
    }
    return out;
}

/** The browser's own decoder (Ogg Vorbis inside an sf3, a sibling .wav of an .sfz, ...). */
/** The result is at the decoder's own rate (44.1 kHz), so a caller's loop points scale by `clip.sampleRate / originalRate`. */
export async function decodeWithWebAudio(bytes: Uint8Array): Promise<PcmClip> {
    const Ctor: typeof OfflineAudioContext | undefined =
        typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : (globalThis as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Ctor) throw new FormatError('no Web Audio');
    const ctx = new Ctor(1, 1, 44100);
    const copy = bytes.slice().buffer as ArrayBuffer;
    const buf = await ctx.decodeAudioData(copy);
    checkSize(buf.length, buf.numberOfChannels);
    const channels: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c).slice());
    return { sampleRate: buf.sampleRate, channels };
}
