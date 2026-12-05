/**
 * Nintendo stream audio: BRSTM (Wii, `RSTM`), BCSTM (3DS, `CSTM`) and BFSTM (Wii U / Switch, `FSTM`).
 *
 * All three keep one stream header (codec, loop, channels, rate, block layout), one DSP-ADPCM
 * coefficient table per channel, and the samples in blocks that interleave the channels.
 * Codecs read here: PCM8, PCM16 and DSP-ADPCM (GameCube/Wii "DSP": 14 samples per 8-byte frame).
 * BRSTM is big-endian and numbers its offsets from the HEAD chunk; the later two take their byte
 * order from the BOM and chain "sized references" (a u16 type, padding, a u32 offset).
 */

import { FormatError, Rd, startsWithTag } from './bytes';
import type { DecodedAudio } from './decoded';
import { checkSize, type PcmClip } from './pcm';

interface StreamLayout {
    codec: number;
    channels: number;
    rate: number;
    loop: boolean;
    loopStart: number;
    totalFrames: number;
    dataStart: number;
    blockCount: number;
    blockSize: number;
    blockSamples: number;
    lastBlockSize: number;
    lastBlockSamples: number;
    lastBlockPadded: number;
    coefs: Int16Array[];
    /** Per channel: the history at the stream start (hist1, hist2). */
    history: [number, number][];
}

const CODECS = ['PCM8', 'PCM16', 'DSP-ADPCM', 'IMA-ADPCM'];

/** DSP-ADPCM: header byte = scale exponent (low nibble) and coefficient pair (high nibble). */
function decodeDsp(src: Uint8Array, at: number, bytes: number, coefs: Int16Array, h: [number, number], out: Float32Array, o: number, samples: number): number {
    let [h1, h2] = h;
    let done = 0;
    for (let f = 0; f * 8 < bytes && done < samples; f++) {
        const head = src[at + f * 8];
        const scale = 1 << (head & 15);
        const idx = Math.min(7, head >> 4);
        const c1 = coefs[idx * 2], c2 = coefs[idx * 2 + 1];
        for (let i = 0; i < 14 && done < samples; i++) {
            const byte = src[at + f * 8 + 1 + (i >> 1)];
            let nib = i & 1 ? byte & 15 : byte >> 4;
            if (nib >= 8) nib -= 16;
            let v = (nib * scale * 2048 + 1024 + c1 * h1 + c2 * h2) >> 11;
            v = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
            h2 = h1; h1 = v;
            out[o + done++] = v / 32768;
        }
    }
    h[0] = h1; h[1] = h2;
    return done;
}

function decodeStream(bytes: Uint8Array, L: StreamLayout, be: boolean): PcmClip {
    const n = L.totalFrames;
    checkSize(n, L.channels);
    const out = Array.from({ length: L.channels }, () => new Float32Array(n));
    const rd = new Rd(bytes, !be);
    const hist = L.history.map(h => [h[0], h[1]] as [number, number]);
    let pos = L.dataStart;
    let written = 0;
    for (let b = 0; b < L.blockCount && written < n; b++) {
        const last = b === L.blockCount - 1;
        const size = last ? L.lastBlockSize : L.blockSize;
        const padded = last ? L.lastBlockPadded : L.blockSize;
        const samples = Math.min(last ? L.lastBlockSamples : L.blockSamples, n - written);
        for (let c = 0; c < L.channels; c++) {
            const at = pos + c * padded;
            if (at + size > bytes.length) { written = n; break; }
            if (L.codec === 2) decodeDsp(bytes, at, size, L.coefs[c], hist[c], out[c], written, samples);
            else if (L.codec === 1) for (let i = 0; i < samples; i++) out[c][written + i] = rd.s16(at + i * 2) / 32768;
            else for (let i = 0; i < samples; i++) out[c][written + i] = ((bytes[at + i] << 24) >> 24) / 128;
        }
        pos += padded * L.channels;
        written += samples;
    }
    const clip: PcmClip = { sampleRate: L.rate, channels: out };
    if (L.loop && L.loopStart < n) { clip.loopStart = L.loopStart; clip.loopEnd = n; }
    return clip;
}

function describe(format: string, L: StreamLayout): DecodedAudio {
    const info: [string, string][] = [
        ['codec', CODECS[L.codec] ?? String(L.codec)], ['sampleRate', `${L.rate} Hz`], ['channels', String(L.channels)],
        ['frames', String(L.totalFrames)], ['loop', L.loop ? `from ${L.loopStart}` : 'no'], ['blockSize', String(L.blockSize)],
    ];
    if (L.codec > 2) return { format, info, notes: ['codecUnsupported'] };
    return { format, info, clip: undefined, notes: [] };
}

/** The 16 coefficients; the initial history stays 0, as vgmstream does (the first frame carries the real start). */
function readCoefs(rd: Rd, at: number): { coefs: Int16Array; hist: [number, number] } {
    const coefs = new Int16Array(16);
    for (let i = 0; i < 16; i++) coefs[i] = rd.s16(at + i * 2);
    return { coefs, hist: [0, 0] };
}

function brstm(bytes: Uint8Array): { L: StreamLayout; be: boolean } {
    const rd = new Rd(bytes, false);
    if (rd.u16(4) !== 0xfeff) throw new FormatError('BRSTM byte order mark');
    const head = rd.u32(0x10);
    if (rd.tag(head) !== 'HEAD') throw new FormatError('no HEAD chunk');
    const base = head + 8;
    const p1 = base + rd.u32(head + 0x0c), p3 = base + rd.u32(head + 0x1c);
    const codec = rd.u8(p1), loop = rd.u8(p1 + 1) !== 0, channels = rd.u8(p1 + 2);
    if (channels < 1 || channels > 16) throw new FormatError('channel count');
    const coefs: Int16Array[] = [], history: [number, number][] = [];
    if (codec === 2) {
        const count = rd.u8(p3);
        for (let c = 0; c < Math.min(count, channels); c++) {
            const info = base + rd.u32(p3 + 4 + c * 8 + 4);
            const r = readCoefs(rd, base + rd.u32(info + 4));
            coefs.push(r.coefs); history.push(r.hist);
        }
        if (coefs.length < channels) throw new FormatError('missing coefficient tables');
    }
    return {
        be: true,
        L: {
            codec, channels, loop, rate: rd.u16(p1 + 4), loopStart: rd.u32(p1 + 8), totalFrames: rd.u32(p1 + 0x0c), dataStart: rd.u32(p1 + 0x10),
            blockCount: rd.u32(p1 + 0x14), blockSize: rd.u32(p1 + 0x18), blockSamples: rd.u32(p1 + 0x1c), lastBlockSize: rd.u32(p1 + 0x20),
            lastBlockSamples: rd.u32(p1 + 0x24), lastBlockPadded: rd.u32(p1 + 0x28), coefs, history,
        },
    };
}

/** BCSTM and BFSTM: find INFO and DATA through the header's reference table. */
function cfstm(bytes: Uint8Array): { L: StreamLayout; be: boolean } {
    const bom = (bytes[4] << 8) | bytes[5];
    const be = bom === 0xfeff;
    if (!be && bom !== 0xfffe) throw new FormatError('byte order mark');
    const rd = new Rd(bytes, !be);
    const nBlocks = rd.u16(0x10);
    let info = -1, data = -1;
    for (let i = 0; i < Math.min(nBlocks, 8); i++) {
        const at = 0x14 + i * 12;
        const type = rd.u16(at), off = rd.u32(at + 4);
        if (type === 0x4000) info = off; else if (type === 0x4002) data = off;
    }
    if (info < 0 || data < 0 || rd.tag(info) !== 'INFO' || rd.tag(data) !== 'DATA') throw new FormatError('no INFO / DATA block');
    const base = info + 8;
    const s = base + rd.u32(info + 12);
    const codec = rd.u8(s), loop = rd.u8(s + 1) !== 0, channels = rd.u8(s + 2);
    if (channels < 1 || channels > 16) throw new FormatError('channel count');
    const dataRef = rd.u32(s + 0x34);
    const coefs: Int16Array[] = [], history: [number, number][] = [];
    if (codec === 2) {
        const table = base + rd.u32(info + 0x1c);
        const count = rd.u32(table);
        for (let c = 0; c < Math.min(count, channels); c++) {
            const entry = table + rd.u32(table + 4 + c * 8 + 4);
            const r = readCoefs(rd, entry + rd.u32(entry + 4));
            coefs.push(r.coefs); history.push(r.hist);
        }
        if (coefs.length < channels) throw new FormatError('missing coefficient tables');
    }
    return {
        be,
        L: {
            codec, channels, loop, rate: rd.u32(s + 4), loopStart: rd.u32(s + 8), totalFrames: rd.u32(s + 0x0c), dataStart: data + 8 + dataRef,
            blockCount: rd.u32(s + 0x10), blockSize: rd.u32(s + 0x14), blockSamples: rd.u32(s + 0x18), lastBlockSize: rd.u32(s + 0x1c),
            lastBlockSamples: rd.u32(s + 0x20), lastBlockPadded: rd.u32(s + 0x24), coefs, history,
        },
    };
}

export function decodeNintendoStream(bytes: Uint8Array, ext: string): DecodedAudio {
    let r: { L: StreamLayout; be: boolean };
    let format: string;
    if (ext === 'brstm' && startsWithTag(bytes, 'RSTM')) { r = brstm(bytes); format = 'BRSTM'; }
    else if (ext === 'bcstm' && startsWithTag(bytes, 'CSTM')) { r = cfstm(bytes); format = 'BCSTM'; }
    else if (ext === 'bfstm' && (startsWithTag(bytes, 'FSTM') || startsWithTag(bytes, 'FSTP'))) { r = cfstm(bytes); format = 'BFSTM'; }
    else throw new FormatError('not a Nintendo stream');
    const d = describe(format, r.L);
    if (r.L.codec <= 2) d.clip = decodeStream(bytes, r.L, r.be);
    return d;
}
