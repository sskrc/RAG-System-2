/**
 * Audio files from speech research and broadcast tools, decoded to PCM:
 * NIST SPHERE (.sph .nist), IRCAM BICSF (.ircam), Ensoniq PARIS (.paf), Portable Voice Format
 * (.pvf), HTK parameter files (.htk), Audio Visual Research (.avr) and Sound Designer II (.sd2).
 */

import { FormatError, Rd, ascii, cstring, startsWithTag } from './bytes';
import type { DecodedAudio, RawOptions } from './decoded';
import { checkSize, deinterleave, type PcmClip, type RawEncoding } from './pcm';

const SD2_DEFAULT = { rate: 44100, channels: 1 };

function sphere(bytes: Uint8Array): DecodedAudio {
    const headerSize = Number(ascii(bytes, 8, 8).trim());
    if (!Number.isInteger(headerSize) || headerSize < 16 || headerSize > bytes.length) throw new FormatError('SPHERE header size');
    const text = ascii(bytes, 16, headerSize - 16);
    const fields = new Map<string, string>();
    for (const line of text.split('\n')) {
        if (line.startsWith('end_head')) break;
        const m = /^(\S+)\s+-(\w+)\s+(.*)$/.exec(line.trim());
        if (m) fields.set(m[1], m[3].trim());
    }
    const num = (k: string, d: number) => { const v = Number(fields.get(k)); return Number.isFinite(v) && fields.has(k) ? v : d; };
    const nch = num('channel_count', 1);
    const rate = num('sample_rate', 16000);
    const nbytes = num('sample_n_bytes', 2);
    const coding = (fields.get('sample_coding') ?? 'pcm').toLowerCase();
    const order = fields.get('sample_byte_format') ?? '01';
    const info: [string, string][] = [
        ['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['coding', fields.get('sample_coding') ?? 'pcm'],
        ['bytesPerSample', String(nbytes)], ['byteOrder', order === '10' ? 'big-endian' : order === '01' ? 'little-endian' : order],
    ];
    for (const k of ['database_id', 'speaker_id', 'utterance_id', 'recording_date', 'recording_site']) if (fields.has(k)) info.push([k, fields.get(k)!.replace(/^"|"$/g, '')]);
    if (coding.includes('shorten') || coding.includes('wavpack')) return { format: 'NIST SPHERE', info, notes: ['sphereCompressed'] };
    const enc: RawEncoding = coding.startsWith('ulaw') ? 'ulaw' : coding.startsWith('alaw') ? 'alaw'
        : nbytes === 1 ? 's8' : nbytes === 2 ? 's16' : nbytes === 3 ? 's24' : nbytes === 4 ? 's32' : (() => { throw new FormatError(`sample_n_bytes ${nbytes}`); })();
    const count = num('sample_count', 0);
    const end = count > 0 ? Math.min(bytes.length, headerSize + count * nch * nbytes) : bytes.length;
    const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, headerSize, end, enc, nch, order !== '10') };
    return { format: 'NIST SPHERE', info, clip, notes: [] };
}

/** libsndfile's ircam.c: 16-bit PCM, float, A-law, mu-law and 32-bit PCM. */
const IRCAM_PACK: Record<number, RawEncoding> = { 2: 's16', 4: 'f32', 0x10001: 'alaw', 0x20001: 'ulaw', 0x40004: 's32' };

function ircam(bytes: Uint8Array): DecodedAudio {
    // The magic is 0x0n A3 64 in the file's own byte order: `64 A3 0n 00` little-endian, `00 0n A3 64` big-endian.
    const le = bytes[0] === 0x64 && bytes[1] === 0xa3 && bytes[3] === 0;
    const be = bytes[0] === 0 && bytes[2] === 0xa3 && bytes[3] === 0x64;
    if (!le && !be) throw new FormatError('not IRCAM');
    const rd = new Rd(bytes, le);
    const rate = Math.round(rd.f32(4)), nch = rd.u32(8), pack = rd.u32(12);
    const enc = IRCAM_PACK[pack];
    if (!enc) throw new FormatError(`packmode ${pack}`);
    if (nch < 1 || nch > 64 || rate < 1) throw new FormatError('bad header');
    const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, 1024, bytes.length, enc, nch, le) };
    return { format: 'IRCAM BICSF', info: [['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['encoding', enc], ['byteOrder', le ? 'little-endian' : 'big-endian']], clip, notes: [] };
}

function paris(bytes: Uint8Array): DecodedAudio {
    const big = startsWithTag(bytes, ' paf');
    if (!big && !startsWithTag(bytes, 'fap ')) throw new FormatError('not PARIS');
    const rd = new Rd(bytes, !big);
    const rate = rd.u32(12), format = rd.u32(16), nch = rd.u32(20);
    if (nch < 1 || nch > 2 || rate < 1) throw new FormatError('bad header');
    const info: [string, string][] = [['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['encoding', ['16-bit', '24-bit', '8-bit'][format] ?? String(format)], ['byteOrder', big ? 'big-endian' : 'little-endian']];
    if (format === 1) return { format: 'Ensoniq PARIS', info, notes: ['parisPacked24'] };
    const enc: RawEncoding = format === 2 ? 's8' : 's16';
    const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, 2048, bytes.length, enc, nch, !big) };
    return { format: 'Ensoniq PARIS', info, clip, notes: [] };
}

function pvf(bytes: Uint8Array): DecodedAudio {
    if (!startsWithTag(bytes, 'PVF1')) throw new FormatError('not PVF');
    const nl1 = bytes.indexOf(10, 4);
    const nl2 = bytes.indexOf(10, nl1 + 1);
    if (nl1 < 0 || nl2 < 0 || nl2 > 128) throw new FormatError('PVF header');
    const [nch, rate, bits] = ascii(bytes, nl1 + 1, nl2 - nl1 - 1).trim().split(/\s+/).map(Number);
    const enc: RawEncoding | null = bits === 8 ? 's8' : bits === 16 ? 's16' : bits === 32 ? 's32' : null;
    if (!enc || !(nch >= 1 && nch <= 8) || !(rate >= 1)) throw new FormatError('PVF fields');
    const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, nl2 + 1, bytes.length, enc, nch, false) };
    return { format: 'Portable Voice Format', info: [['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['bits', String(bits)]], clip, notes: [] };
}

function avr(bytes: Uint8Array): DecodedAudio {
    if (!startsWithTag(bytes, '2BIT')) throw new FormatError('not AVR');
    const rd = new Rd(bytes, false);
    const name = cstring(bytes, 4, 8);
    const nch = rd.u16(12) === 0 ? 1 : 2;
    const bits = rd.u16(14);
    const signed = rd.u16(16) !== 0;
    const rate = rd.u32(22) & 0xffffff;
    const frames = rd.u32(26);
    const loopStart = rd.u32(30), loopEnd = rd.u32(34);
    const enc: RawEncoding | null = bits === 8 ? (signed ? 's8' : 'u8') : bits === 16 ? 's16' : null;
    if (!enc || rate < 1) throw new FormatError('AVR fields');
    const channels = deinterleave(bytes, 128, bytes.length, enc, nch, false);
    if (!signed && bits === 16) for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] = ch[i] >= 0 ? ch[i] - 1 : ch[i] + 1;
    const clip: PcmClip = { sampleRate: rate, channels };
    if (loopEnd > loopStart && loopEnd <= frames) { clip.loopStart = loopStart; clip.loopEnd = loopEnd; }
    return { format: 'Audio Visual Research', info: [['name', name], ['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['bits', String(bits)], ['signed', String(signed)]], clip, notes: [] };
}

function sd2(bytes: Uint8Array, opts: RawOptions): DecodedAudio {
    const rate = opts.rate ?? SD2_DEFAULT.rate, nch = opts.channels ?? SD2_DEFAULT.channels;
    const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, 0, bytes.length, 's16', nch, false) };
    return { format: 'Sound Designer II', info: [['sampleRate', `${rate} Hz`], ['channels', String(nch)], ['encoding', '16-bit big-endian (assumed)']], clip, notes: ['sd2Assumed'] };
}

const HTK_KINDS = ['WAVEFORM', 'LPC', 'LPREFC', 'LPCEPSTRA', 'LPDELCEP', 'IREFC', 'MFCC', 'FBANK', 'MELSPEC', 'USER', 'DISCRETE', 'PLP', 'ANON'];
const HTK_QUALIFIERS: [number, string][] = [[0x40, '_E'], [0x80, '_N'], [0x100, '_D'], [0x200, '_A'], [0x400, '_C'], [0x800, '_Z'], [0x1000, '_K'], [0x2000, '_0'], [0x4000, '_V'], [0x8000, '_T']];

function htk(bytes: Uint8Array): DecodedAudio {
    const rd = new Rd(bytes, false);
    const nSamples = rd.s32(0), periodUnits = rd.s32(4), sampSize = rd.u16(8), parm = rd.u16(10);
    const base = parm & 0x3f;
    if (nSamples < 0 || periodUnits <= 0 || sampSize < 1 || base >= HTK_KINDS.length) throw new FormatError('not HTK');
    const period = periodUnits * 1e-7;
    const compressed = (parm & 0x400) !== 0;
    const kind = HTK_KINDS[base] + HTK_QUALIFIERS.filter(([bit]) => parm & bit).map(([, s]) => s).join('');
    const info: [string, string][] = [['kind', kind], ['frames', String(nSamples)], ['period', `${(period * 1000).toFixed(3)} ms`], ['vectorBytes', String(sampSize)]];
    if (base === 0) {
        const rate = Math.round(1 / period);
        const enc: RawEncoding = sampSize === 4 ? 'f32' : 's16';
        const clip: PcmClip = { sampleRate: rate, channels: deinterleave(bytes, 12, 12 + nSamples * sampSize, enc, 1, false) };
        info.push(['sampleRate', `${rate} Hz`]);
        return { format: 'HTK', info, clip, notes: [] };
    }
    const dims = compressed ? sampSize / 2 : sampSize / 4;
    if (!Number.isInteger(dims) || dims < 1 || dims > 4096) throw new FormatError('HTK vector size');
    // A compressed file opens with two float vectors (scale A, offset B) counted as four frames.
    const frames = compressed ? nSamples - 4 : nSamples;
    if (frames < 0) throw new FormatError('HTK frame count');
    let at = 12;
    let A: Float32Array | null = null, B: Float32Array | null = null;
    if (compressed) {
        A = new Float32Array(dims); B = new Float32Array(dims);
        for (let i = 0; i < dims; i++) { A[i] = rd.f32(at + i * 4); B[i] = rd.f32(at + (dims + i) * 4); }
        at += dims * 8;
    }
    const avail = Math.floor((bytes.length - at) / sampSize);
    const n = Math.min(frames, avail);
    checkSize(n * dims, 1);
    const data = new Float32Array(n * dims);
    for (let i = 0; i < n; i++) {
        for (let d = 0; d < dims; d++) {
            data[i * dims + d] = compressed ? (rd.s16(at + i * sampSize + d * 2) + B![d]) / A![d] : rd.f32(at + i * sampSize + d * 4);
        }
    }
    info.push(['dimensions', String(dims)]);
    return { format: 'HTK', info, features: { frames: n, dims, data, period, kind }, notes: [] };
}

export function decodeResearchAudio(bytes: Uint8Array, ext: string, opts: RawOptions = {}): DecodedAudio {
    switch (ext) {
        case 'sph': case 'nist': return sphere(bytes);
        case 'ircam': return ircam(bytes);
        case 'paf': return paris(bytes);
        case 'pvf': return pvf(bytes);
        case 'htk': return htk(bytes);
        case 'avr': return avr(bytes);
        case 'sd2': return sd2(bytes, opts);
        default: throw new FormatError(`unknown ${ext}`);
    }
}
