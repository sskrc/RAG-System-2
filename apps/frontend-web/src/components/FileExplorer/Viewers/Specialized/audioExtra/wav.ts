/** RIFF walking, and WAV / AIFF decoding to PCM (what an impulse response or a Wwise .wem holds). */

import { FormatError, Rd, startsWithTag } from './bytes';
import { checkSize, deinterleave, type PcmClip, type RawEncoding } from './pcm';

export interface RiffChunk {
    id: string;
    /** Offset of the chunk's data. */
    start: number;
    size: number;
    /** For `LIST` / `RIFF`: the form type that opens the data. */
    form?: string;
}

/** The chunks laid end to end in [start, end): `LIST` and `RIFF` carry their form type, and their children start 4 bytes in. */
export function riffChunks(bytes: Uint8Array, start: number, end: number, le = true): RiffChunk[] {
    const rd = new Rd(bytes, le);
    const out: RiffChunk[] = [];
    let p = start;
    const stop = Math.min(end, bytes.length);
    while (p + 8 <= stop && out.length < 100000) {
        const id = rd.tag(p);
        const size = rd.u32(p + 4);
        const dataStart = p + 8;
        const avail = Math.min(size, Math.max(0, stop - dataStart));
        const chunk: RiffChunk = { id, start: dataStart, size: avail };
        if ((id === 'LIST' || id === 'RIFF' || id === 'RIFX') && avail >= 4) chunk.form = rd.tag(dataStart);
        out.push(chunk);
        p = dataStart + size + (size & 1);
    }
    return out;
}

export interface WavFormat {
    tag: number;
    channels: number;
    sampleRate: number;
    bytesPerSec: number;
    blockAlign: number;
    bits: number;
    /** The extensible format's real tag, when `tag` is 0xFFFE. */
    subTag: number;
    extra: Uint8Array;
}

export function parseFmt(bytes: Uint8Array, at: number, size: number): WavFormat {
    const rd = new Rd(bytes, true);
    if (size < 14) throw new FormatError('fmt too short');
    const tag = rd.u16(at);
    const fmt: WavFormat = {
        tag, channels: rd.u16(at + 2), sampleRate: rd.u32(at + 4), bytesPerSec: rd.u32(at + 8),
        blockAlign: rd.u16(at + 12), bits: size >= 16 ? rd.u16(at + 14) : 8, subTag: tag, extra: new Uint8Array(0),
    };
    if (size >= 18) {
        const cb = rd.u16(at + 16);
        fmt.extra = bytes.subarray(at + 18, Math.min(bytes.length, at + 18 + Math.min(cb, size - 18)));
        if (tag === 0xfffe && cb >= 22 && size >= 40) fmt.subTag = rd.u16(at + 24);
    }
    return fmt;
}

export function codecName(tag: number): string {
    switch (tag) {
        case 0x0001: return 'PCM';
        case 0x0002: return 'MS ADPCM (Wwise IMA in a .wem)';
        case 0x0003: return 'IEEE float';
        case 0x0006: return 'A-law';
        case 0x0007: return 'mu-law';
        case 0x0011: return 'IMA ADPCM';
        case 0x0069: return 'Wwise IMA ADPCM';
        case 0x0161: return 'WMA';
        case 0x3039: return 'Wwise Opus';
        case 0x3040: return 'Wwise Opus (new)';
        case 0xfffe: return 'PCM (extensible / Wwise)';
        case 0xffff: return 'Vorbis (Wwise)';
        default: return `0x${tag.toString(16).padStart(4, '0')}`;
    }
}

const MS_COEF1 = [256, 512, 0, 192, 240, 460, 392];
const MS_COEF2 = [0, -256, 0, 64, 0, -208, -232];
const MS_ADAPT = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];

/** Microsoft ADPCM, blocks of `blockAlign` bytes. */
function decodeMsAdpcm(bytes: Uint8Array, start: number, end: number, fmt: WavFormat): Float32Array[] {
    const nch = fmt.channels;
    const block = fmt.blockAlign;
    if (nch < 1 || nch > 2 || block < 7 * nch) throw new FormatError('MS ADPCM layout');
    const rd = new Rd(bytes, true);
    const blocks = Math.floor((Math.min(end, bytes.length) - start) / block);
    const perBlock = Math.floor(((block - 7 * nch) * 2) / nch) + 2;
    checkSize(blocks * perBlock, nch);
    const out = Array.from({ length: nch }, () => new Float32Array(blocks * perBlock));
    const clamp = (v: number) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);
    for (let b = 0; b < blocks; b++) {
        const p = start + b * block;
        const pred = [], delta = [], s1 = [], s2 = [];
        for (let c = 0; c < nch; c++) pred.push(Math.min(6, bytes[p + c]));
        for (let c = 0; c < nch; c++) delta.push(rd.s16(p + nch + 2 * c));
        for (let c = 0; c < nch; c++) s1.push(rd.s16(p + 3 * nch + 2 * c));
        for (let c = 0; c < nch; c++) s2.push(rd.s16(p + 5 * nch + 2 * c));
        let o = b * perBlock;
        for (let c = 0; c < nch; c++) { out[c][o] = s2[c] / 32768; out[c][o + 1] = s1[c] / 32768; }
        o += 2;
        const q = p + 7 * nch;
        const nibbles = (block - 7 * nch) * 2;
        for (let i = 0; i < nibbles; i++) {
            const c = nch === 2 ? i & 1 : 0;
            const byte = bytes[q + (i >> 1)];
            const nib = i & 1 ? byte & 15 : byte >> 4;
            const signed = nib >= 8 ? nib - 16 : nib;
            const pr = (s1[c] * MS_COEF1[pred[c]] + s2[c] * MS_COEF2[pred[c]]) >> 8;
            const v = clamp(pr + signed * delta[c]);
            s2[c] = s1[c]; s1[c] = v;
            delta[c] = Math.max(16, (MS_ADAPT[nib] * delta[c]) >> 8);
            out[c][o + (nch === 2 ? i >> 1 : i)] = v / 32768;
        }
    }
    return out;
}

/** The RIFF/WAVE at the start of `bytes` as PCM; PCM, float, A-law, mu-law and MS ADPCM. */
export function decodeWav(bytes: Uint8Array): { clip: PcmClip; fmt: WavFormat } {
    if (!startsWithTag(bytes, 'RIFF') && !startsWithTag(bytes, 'RF64') || !startsWithTag(bytes, 'WAVE', 8)) throw new FormatError('not a WAVE file');
    const chunks = riffChunks(bytes, 12, bytes.length);
    const fc = chunks.find(c => c.id === 'fmt ');
    const dc = chunks.find(c => c.id === 'data');
    if (!fc || !dc) throw new FormatError('missing fmt or data');
    const fmt = parseFmt(bytes, fc.start, fc.size);
    if (fmt.channels < 1 || fmt.channels > 64 || fmt.sampleRate < 1) throw new FormatError('bad fmt');
    // Wwise writes plain PCM under the extensible tag with a short fmt chunk (no GUID).
    const tag = fmt.subTag === 0xfffe ? 0x0001 : fmt.subTag;
    const end = dc.start + dc.size;
    let channels: Float32Array[];
    if (tag === 0x0002) channels = decodeMsAdpcm(bytes, dc.start, end, fmt);
    else {
        let enc: RawEncoding;
        if (tag === 0x0001) enc = fmt.bits === 8 ? 'u8' : fmt.bits === 16 ? 's16' : fmt.bits === 24 ? 's24' : fmt.bits === 32 ? 's32' : (() => { throw new FormatError(`PCM ${fmt.bits} bit`); })();
        else if (tag === 0x0003) enc = fmt.bits === 64 ? 'f64' : 'f32';
        else if (tag === 0x0006) enc = 'alaw';
        else if (tag === 0x0007) enc = 'ulaw';
        else throw new FormatError(`codec ${codecName(tag)}`);
        channels = deinterleave(bytes, dc.start, end, enc, fmt.channels, true);
    }
    return { clip: { sampleRate: fmt.sampleRate, channels }, fmt };
}

/** 80-bit IEEE extended, as AIFF writes its sample rate. */
function extended(bytes: Uint8Array, at: number): number {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 10);
    const exp = dv.getUint16(0, false) & 0x7fff;
    const hi = dv.getUint32(2, false), lo = dv.getUint32(6, false);
    if (exp === 0 && hi === 0 && lo === 0) return 0;
    return (hi * 2 ** 32 + lo) * 2 ** (exp - 16383 - 63);
}

/** AIFF and AIFF-C (big-endian PCM, `sowt` little-endian, `fl32` / `fl64`, `ulaw`, `alaw`). */
export function decodeAiff(bytes: Uint8Array): PcmClip {
    const isAifc = startsWithTag(bytes, 'AIFC', 8);
    if (!startsWithTag(bytes, 'FORM') || !(isAifc || startsWithTag(bytes, 'AIFF', 8))) throw new FormatError('not an AIFF file');
    const rd = new Rd(bytes, false);
    const chunks = riffChunks(bytes, 12, bytes.length, false);
    const comm = chunks.find(c => c.id === 'COMM');
    const ssnd = chunks.find(c => c.id === 'SSND');
    if (!comm || !ssnd || comm.size < 18) throw new FormatError('missing COMM or SSND');
    const nch = rd.u16(comm.start);
    const bits = rd.u16(comm.start + 6);
    const rate = Math.round(extended(bytes, comm.start + 8));
    const comp = isAifc && comm.size >= 22 ? rd.tag(comm.start + 18) : 'NONE';
    if (nch < 1 || nch > 64 || rate < 1) throw new FormatError('bad COMM');
    let enc: RawEncoding, le = false;
    switch (comp.toLowerCase()) {
        case 'none': enc = bits <= 8 ? 's8' : bits <= 16 ? 's16' : bits <= 24 ? 's24' : 's32'; break;
        case 'sowt': enc = bits <= 16 ? 's16' : bits <= 24 ? 's24' : 's32'; le = true; break;
        case 'fl32': enc = 'f32'; break;
        case 'fl64': enc = 'f64'; break;
        case 'ulaw': enc = 'ulaw'; break;
        case 'alaw': enc = 'alaw'; break;
        default: throw new FormatError(`AIFF-C ${comp}`);
    }
    const offset = rd.u32(ssnd.start);
    const channels = deinterleave(bytes, ssnd.start + 8 + offset, ssnd.start + ssnd.size, enc, nch, le);
    return { sampleRate: rate, channels };
}
