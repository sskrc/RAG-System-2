/**
 * GigaStudio `.gig` extras on top of the DLS reader (dls.ts): the dimension regions of a region
 * (`3lnk` + the `3prg` lists) and the decoder for the samples GigaStudio stores in its own
 * compressed form (the `eWAV` chunk next to `fmt `/`data`).
 *
 * Written from the format's facts (libgig's documentation of the chunk layouts is GPL, so only
 * the layouts were read, no code taken). Compressed frames:
 *   - a frame is 2048 (16-bit) or 256 (24-bit) samples per channel; a stereo frame starts with one
 *     mode byte per channel, a mono one with one byte;
 *   - 16-bit modes: 0 = raw 16-bit, 1 = 8-bit second differences; the mode-1 channel has a 4-byte
 *     head (start value, start delta). Stereo 16-bit channels are interleaved byte by byte;
 *   - 24-bit modes: 2 raw 24-bit, 3 = 16-bit, 4 = 12-bit, 5 = 8-bit third differences; modes 3-5
 *     have a 12-byte head (y, y - previous y, ddy, dddy as 24-bit). A stereo frame holds the left
 *     channel's data, then the right's.
 */

import { FormatError, Rd } from './bytes';
import { checkSize, type PcmClip } from './pcm';

const BYTES_PER_FRAME = [4096, 2052, 768, 524, 396, 268];
const BYTES_NO_HEAD = [4096, 2048, 768, 512, 384, 256];
const HEAD_SIZE = [0, 4, 0, 12, 12, 12];
const BITS_PER_SAMPLE = [16, 8, 24, 16, 12, 8];

const s8 = (v: number) => (v << 24) >> 24;
const s16 = (b: Uint8Array, at: number) => ((b[at] | (b[at + 1] << 8)) << 16) >> 16;
const s24 = (b: Uint8Array, at: number) => ((b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) << 8) >> 8;
const s12lo = (b: Uint8Array, at: number) => (((b[at] | ((b[at + 1] & 15) << 8)) << 20) >> 20);
const s12hi = (b: Uint8Array, at: number) => ((((b[at + 1] >> 4) | (b[at + 2] << 4)) << 20) >> 20);

/** What `ewav` says beyond its version: dithering and how many low bits were cut (24-bit, version 3+). */
function truncatedBits(rd: Rd, ewav: { start: number; size: number }, bits: number, channels: number): number {
    if (ewav.size < 4) return 0;
    const version = rd.u32(ewav.start);
    if (version > 2 && bits === 24) {
        const at = ewav.start + (channels === 2 ? 84 : 64);
        if (at + 4 <= ewav.start + ewav.size) return Math.min(8, rd.u32(at));
    }
    return 0;
}

/** Decodes one compressed gig wave to PCM. `data` is the `data` chunk, `ewav` the `eWAV` chunk. */
export function decodeGigWave(
    bytes: Uint8Array,
    data: { start: number; size: number },
    ewav: { start: number; size: number },
    fmt: { channels: number; bits: number; sampleRate: number },
    loop?: [number, number],
): PcmClip {
    const { channels, bits } = fmt;
    if (channels < 1 || channels > 2 || (bits !== 16 && bits !== 24)) throw new FormatError('unsupported gig wave');
    const rd = new Rd(bytes, true);
    const trunc = truncatedBits(rd, ewav, bits, channels);
    const perFrame = bits === 24 ? 256 : 2048;
    const end = Math.min(bytes.length, data.start + data.size);
    const is24 = bits === 24;

    // First pass: count the frames, so the output is allocated once.
    const frames: { at: number; samples: number; modes: number[]; lastRight: number }[] = [];
    let p = data.start;
    let total = 0;
    for (;;) {
        if (p + channels > end) break;
        const modes: number[] = [];
        for (let c = 0; c < channels; c++) {
            const m = bytes[p + c];
            if (m > 5 || (is24 ? m < 2 : m > 1)) throw new FormatError('unknown compression mode');
            modes.push(m);
        }
        const body = p + channels;
        const frameSize = modes.reduce((a, m) => a + BYTES_PER_FRAME[m], 0);
        const remaining = end - body;
        if (remaining <= frameSize) {
            const head = modes.reduce((a, m) => a + HEAD_SIZE[m], 0);
            const bitsAll = modes.reduce((a, m) => a + BITS_PER_SAMPLE[m], 0);
            const samples = Math.max(0, Math.floor(((remaining - head) * 8) / bitsAll));
            let lastRight = 0;
            if (channels === 2) {
                lastRight = modes[0] === 4 && (samples & 1) ? ((samples + 1) * BITS_PER_SAMPLE[4]) >> 3 : (samples * BITS_PER_SAMPLE[modes[0]]) >> 3;
            }
            frames.push({ at: p, samples, modes, lastRight });
            total += samples;
            break;
        }
        frames.push({ at: p, samples: perFrame, modes, lastRight: 0 });
        total += perFrame;
        p = body + frameSize;
        checkSize(total, channels);
    }
    checkSize(total, channels);

    const scale = is24 ? 1 / 8388608 : 1 / 32768;
    const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(total));
    let w = 0;
    for (const f of frames) {
        let q = f.at + channels;
        const modes = f.modes;
        const heads: number[] = [];
        for (let c = 0; c < channels; c++) {
            heads.push(q);
            q += HEAD_SIZE[modes[c]];
        }
        const dataAt = q;
        const last = f.lastRight > 0 || f.samples !== perFrame;
        const rightAt = channels === 2 ? dataAt + (last ? f.lastRight : BYTES_NO_HEAD[modes[0]]) : 0;
        for (let c = 0; c < channels; c++) {
            const m = modes[c];
            const dst = out[c];
            if (!is24) {
                // 16-bit: bytes of both channels are interleaved, step = bytes of a sample pair.
                const step = channels === 2 ? (2 - modes[0]) + (2 - modes[1]) : 2 - m;
                const src = dataAt + (c === 1 ? 2 - modes[0] : 0);
                if (m === 0) {
                    for (let i = 0; i < f.samples; i++) dst[w + i] = s16(bytes, src + i * step) * scale;
                } else {
                    let y = s16(bytes, heads[c]);
                    let dy = s16(bytes, heads[c] + 2);
                    for (let i = 0; i < f.samples; i++) {
                        dy -= s8(bytes[src + i * step]);
                        y -= dy;
                        dst[w + i] = ((y << 16) >> 16) * scale;
                    }
                }
                continue;
            }
            const src = c === 1 ? rightAt : dataAt;
            if (m === 2) {
                for (let i = 0; i < f.samples; i++) dst[w + i] = (((s24(bytes, src + i * 3) << trunc) << 8) >> 8) * scale;
                continue;
            }
            const h = heads[c];
            let y = s24(bytes, h);
            let dy = y - s24(bytes, h + 3);
            let ddy = s24(bytes, h + 6);
            let dddy = s24(bytes, h + 9);
            for (let i = 0; i < f.samples; i++) {
                const x = m === 3 ? s16(bytes, src + i * 2)
                    : m === 4 ? ((i & 1) ? s12hi(bytes, src + (i >> 1) * 3) : s12lo(bytes, src + (i >> 1) * 3))
                        : s8(bytes[src + i]);
                dddy -= x;
                ddy -= dddy;
                dy = -dy - ddy;
                y += dy;
                dst[w + i] = (((y << trunc) << 8) >> 8) * scale;
            }
        }
        w += f.samples;
    }
    return { sampleRate: fmt.sampleRate, channels: out, loopStart: loop?.[0], loopEnd: loop?.[1] };
}

/** The dimensions a region is split by, and the zone of one dimension region along each. */
interface GigDimension { id: number; name: string; bits: number; zones: number; shift: number }

interface GigDimRegion {
    /** Wave pool index (`ptbl` cue number). */
    poolIndex: number;
    /** [label, velocity low, velocity high] parts that make the node's text. */
    zones: { dim: string; zone: number; zones: number }[];
    /** Velocity range this dimension region answers to (the whole range when there is no velocity dimension). */
    velocity: [number, number];
}

const DIM_NAMES: Record<number, string> = {
    0x80: 'channel', 0x81: 'layer', 0x82: 'velocity', 0x83: 'aftertouch', 0x84: 'release', 0x85: 'keyswitch', 0x86: 'roundRobin',
    0x87: 'random', 0x88: 'smartMidi', 0x89: 'roundRobinKey', 0x01: 'cc1', 0x02: 'cc2', 0x04: 'cc4', 0x05: 'cc5', 0x0c: 'cc12', 0x0d: 'cc13',
    0x10: 'cc16', 0x11: 'cc17', 0x12: 'cc18', 0x13: 'cc19', 0x30: 'cc80', 0x31: 'cc81', 0x32: 'cc82', 0x33: 'cc83',
    0x40: 'sustain', 0x41: 'portamento', 0x42: 'sostenuto', 0x43: 'soft', 0x5b: 'cc91', 0x5c: 'cc92', 0x5d: 'cc93', 0x5e: 'cc94', 0x5f: 'cc95',
};

/** Reads a region's `3lnk` (dimension definitions and the wave pool index of every dimension region). */
export function readGigDimensions(rd: Rd, at: number, size: number, major: number): { dims: GigDimension[]; regions: GigDimRegion[] } | null {
    if (size < 8) return null;
    const count = Math.min(rd.u32(at), 256);
    const nDims = major > 2 ? 8 : 5;
    const poolAt = major > 2 ? 68 : 44;
    const dims: GigDimension[] = [];
    let shift = 0;
    for (let i = 0; i < nDims; i++) {
        const o = at + 4 + i * 8;
        if (o + 5 > at + size) break;
        const id = rd.u8(o), bits = rd.u8(o + 1), z = rd.u8(o + 4);
        if (id === 0 || bits === 0) continue;
        dims.push({ id, name: DIM_NAMES[id] ?? `dim${id.toString(16)}`, bits, zones: z || 1 << bits, shift });
        shift += bits;
    }
    const regions: GigDimRegion[] = [];
    for (let i = 0; i < count && at + poolAt + i * 4 + 4 <= at + size; i++) {
        const poolIndex = rd.u32(at + poolAt + i * 4);
        const zones = dims.map(d => ({ dim: d.name, zone: (i >> d.shift) & ((1 << d.bits) - 1), zones: d.zones }));
        let velocity: [number, number] = [0, 127];
        const vd = dims.find(d => d.id === 0x82);
        if (vd) {
            const z = (i >> vd.shift) & ((1 << vd.bits) - 1);
            const span = 128 / vd.zones;
            velocity = [Math.floor(z * span), Math.min(127, Math.floor((z + 1) * span) - 1)];
        }
        regions.push({ poolIndex, zones, velocity });
    }
    return { dims, regions };
}
