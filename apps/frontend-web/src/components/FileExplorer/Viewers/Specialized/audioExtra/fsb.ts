/**
 * FMOD sound banks (.fsb): FSB5 (FMOD Studio) and FSB4 (FMOD Ex). A header, one header per sound
 * (rate, channels, length, data offset, and for FSB5 optional extra chunks such as the loop), a name
 * table, then the sounds' data. PCM (8/16/24/32-bit and float) and FMOD's IMA ADPCM are decoded to
 * PCM; Vorbis (it needs FMOD's own setup-header table, which cannot ship here), MPEG, GC ADPCM, XMA, CELT and
 * the console codecs are listed with their codec and not played.
 */

import { FormatError, Rd, cstring, startsWithTag, MAX_ITEMS } from './bytes';
import type { ContainerItem, DecodedAudio } from './decoded';
import { checkSize, deinterleave, type PcmClip, type RawEncoding } from './pcm';

const FSB5_RATES: Record<number, number> = { 0: 4000, 1: 8000, 2: 11000, 3: 11025, 4: 16000, 5: 22050, 6: 24000, 7: 32000, 8: 44100, 9: 48000 };
const FSB5_CODECS = ['none', 'PCM8', 'PCM16', 'PCM24', 'PCM32', 'PCM float', 'GC ADPCM', 'IMA ADPCM', 'VAG', 'HE-VAG', 'XMA', 'MPEG', 'CELT', 'ATRAC9', 'xWMA', 'Vorbis'];
const FSB5_PCM: Record<number, RawEncoding> = { 1: 's8', 2: 's16', 3: 's24', 4: 's32', 5: 'f32' };

/** IMA ADPCM: 36-byte blocks per channel (a 4-byte state, then 32 bytes of nibbles) make 64 samples. */
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const STEP_MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];
const IMA_BLOCK = 36;
const IMA_SAMPLES = 64;

function decodeIma(src: Uint8Array, channels: number, frames: number): Float32Array[] {
    checkSize(frames, channels);
    const out = Array.from({ length: channels }, () => new Float32Array(frames));
    const blocks = Math.ceil(frames / IMA_SAMPLES);
    for (let b = 0; b < blocks; b++) {
        for (let c = 0; c < channels; c++) {
            const at = (b * channels + c) * IMA_BLOCK;
            if (at + IMA_BLOCK > src.length) return out;
            let pred = ((src[at] | (src[at + 1] << 8)) << 16) >> 16;
            let idx = Math.min(88, src[at + 2]);
            for (let k = 0; k < IMA_SAMPLES && b * IMA_SAMPLES + k < frames; k++) {
                const byte = src[at + 4 + (k >> 1)];
                const n = k & 1 ? byte >> 4 : byte & 15;
                const step = STEPS[idx];
                let diff = step >> 3;
                if (n & 1) diff += step >> 2;
                if (n & 2) diff += step >> 1;
                if (n & 4) diff += step;
                pred += n & 8 ? -diff : diff;
                pred = pred > 32767 ? 32767 : pred < -32768 ? -32768 : pred;
                idx = Math.max(0, Math.min(88, idx + STEP_MOVE[n & 7]));
                out[c][b * IMA_SAMPLES + k] = pred / 32768;
            }
        }
    }
    return out;
}

interface Sound { name: string; codec: string; mode: number; rate: number; channels: number; frames: number; start: number; end: number; loop?: [number, number] }

function parseFsb5(bytes: Uint8Array): { sounds: Sound[]; info: [string, string][] } {
    const rd = new Rd(bytes, true);
    if (bytes.length < 60) throw new FormatError('truncated');
    const version = rd.u32(4), count = rd.u32(8), shSize = rd.u32(12), nameSize = rd.u32(16), dataSize = rd.u32(20), mode = rd.u32(24);
    const headerSize = version === 0 ? 64 : 60;
    if (count > MAX_ITEMS * 20 || headerSize + shSize > bytes.length) throw new FormatError('bad header');
    const dataStart = headerSize + shSize + nameSize;
    const sounds: Sound[] = [];
    let p = headerSize;
    const offsets: number[] = [];
    const limit = Math.min(count, MAX_ITEMS);
    for (let i = 0; i < limit; i++) {
        const lo = rd.u32(p), hi = rd.u32(p + 4);
        p += 8;
        let more = (lo & 1) === 1;
        let rate = FSB5_RATES[(lo >>> 1) & 15] ?? 44100;
        let channels = ((lo >>> 5) & 1) + 1;
        const offset = (((lo >>> 6) | ((hi & 3) << 26)) >>> 0) * 16;
        const frames = (hi >>> 2) >>> 0;
        let loop: [number, number] | undefined;
        while (more) {
            const c = rd.u32(p);
            const size = (c >>> 1) & 0xffffff, type = c >>> 25;
            more = (c & 1) === 1;
            if (type === 1 && size >= 1) channels = rd.u8(p + 4);
            else if (type === 2 && size >= 4) rate = rd.u32(p + 4);
            else if (type === 3 && size >= 8) loop = [rd.u32(p + 4), rd.u32(p + 8)];
            p += 4 + size;
        }
        offsets.push(offset);
        sounds.push({ name: String(i), codec: FSB5_CODECS[mode] ?? `mode ${mode}`, mode, rate, channels, frames, start: dataStart + offset, end: 0, loop });
    }
    const dataEnd = Math.min(bytes.length, dataStart + dataSize);
    sounds.forEach((s, i) => { s.end = i + 1 < sounds.length ? dataStart + offsets[i + 1] : dataEnd; });
    if (nameSize > 0) {
        const nt = headerSize + shSize;
        for (let i = 0; i < sounds.length && nt + i * 4 + 4 <= bytes.length; i++) {
            const at = nt + rd.u32(nt + i * 4);
            if (at < bytes.length && at < nt + nameSize) sounds[i].name = cstring(bytes, at, Math.min(256, bytes.length - at)) || sounds[i].name;
        }
    }
    return {
        sounds,
        info: [['fsbVersion', `FSB5 (${version})`], ['sounds', String(count)], ['codec', FSB5_CODECS[mode] ?? `mode ${mode}`], ['dataSize', String(dataSize)]],
    };
}

const FSB4_IMA = 0x00400000;
const FSB4_MPEG = 0x00000200;
const FSB4_GC = 0x02000000;
const FSB4_VAG = 0x00100000;
const FSB4_UNSIGNED = 0x00000002;

function fsb4Codec(mode: number): string {
    if (mode & FSB4_IMA) return 'IMA ADPCM';
    if (mode & FSB4_MPEG) return 'MPEG';
    if (mode & FSB4_GC) return 'GC ADPCM';
    if (mode & FSB4_VAG) return 'VAG';
    if (mode & 0x08) return 'PCM8';
    if (mode & 0x10) return 'PCM16';
    return `mode ${mode.toString(16)}`;
}

function parseFsb4(bytes: Uint8Array): { sounds: Sound[]; info: [string, string][] } {
    const rd = new Rd(bytes, true);
    if (bytes.length < 48) throw new FormatError('truncated');
    const count = rd.u32(4), shSize = rd.u32(8), dataSize = rd.u32(12), version = rd.u32(16);
    if (count > MAX_ITEMS * 20 || 48 + shSize > bytes.length) throw new FormatError('bad header');
    const sounds: Sound[] = [];
    let p = 48;
    let data = 48 + shSize;
    for (let i = 0; i < Math.min(count, MAX_ITEMS); i++) {
        const size = rd.u16(p);
        if (size < 80) throw new FormatError('bad sound header');
        const mode = rd.u32(p + 0x30);
        const compressed = rd.u32(p + 0x24);
        sounds.push({
            name: cstring(bytes, p + 2, 30) || String(i), codec: fsb4Codec(mode), mode, rate: rd.u32(p + 0x34), channels: rd.u16(p + 0x3e) || (mode & 0x40 ? 2 : 1),
            frames: rd.u32(p + 0x20), start: data, end: Math.min(bytes.length, data + compressed),
        });
        data += compressed;
        p += size;
    }
    return { sounds, info: [['fsbVersion', `FSB4 (${version.toString(16)})`], ['sounds', String(count)], ['dataSize', String(dataSize)]] };
}

function decoderFor(bytes: Uint8Array, s: Sound, fsb4: boolean): (() => PcmClip) | undefined {
    const part = () => bytes.subarray(s.start, s.end);
    const clipOf = (channels: Float32Array[]): PcmClip => {
        const clip: PcmClip = { sampleRate: s.rate, channels };
        if (s.loop && s.loop[1] > s.loop[0]) { clip.loopStart = s.loop[0]; clip.loopEnd = s.loop[1] + 1; }
        return clip;
    };
    if (fsb4) {
        if (s.mode & FSB4_IMA) return () => clipOf(decodeIma(part(), s.channels, s.frames));
        if (s.mode & (FSB4_MPEG | FSB4_GC | FSB4_VAG)) return undefined;
        const enc: RawEncoding | null = s.mode & 0x10 ? 's16' : s.mode & 0x08 ? (s.mode & FSB4_UNSIGNED ? 'u8' : 's8') : null;
        return enc ? () => clipOf(deinterleave(bytes, s.start, s.end, enc, s.channels, true)) : undefined;
    }
    if (s.mode === 7) return () => clipOf(decodeIma(part(), s.channels, s.frames));
    const enc = FSB5_PCM[s.mode];
    return enc ? () => clipOf(deinterleave(bytes, s.start, s.end, enc, s.channels, true)) : undefined;
}

export function describeFsb(bytes: Uint8Array): DecodedAudio {
    const fsb4 = startsWithTag(bytes, 'FSB4');
    if (!fsb4 && !startsWithTag(bytes, 'FSB5')) throw new FormatError('not an FSB');
    const { sounds, info } = fsb4 ? parseFsb4(bytes) : parseFsb5(bytes);
    const items: ContainerItem[] = sounds.map((s, i) => ({
        id: String(i), name: s.name, codec: s.codec, sampleRate: s.rate, channels: s.channels,
        seconds: s.rate > 0 ? s.frames / s.rate : null, size: Math.max(0, s.end - s.start), decode: decoderFor(bytes, s, fsb4),
    }));
    return { format: fsb4 ? 'FMOD FSB4' : 'FMOD FSB5', info, items, notes: items.some(i => !i.decode) ? ['fsbNotDecoded'] : [] };
}
