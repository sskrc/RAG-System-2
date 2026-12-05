/**
 * MFER (`.mfer`, `.mwf`; ISO 11073-91064, "Medical waveform Format Encoding
 * Rules"): a stream of tag-length-value items. A tag is one byte; the length is
 * one byte, or, when bit 7 is set, the number of length bytes that follow; tag
 * 63 (channel context) carries a channel number first and holds nested items of
 * one-byte length. Header items give the number of channels (5), samples per
 * channel and block (4), the number of blocks (6), the sample type (10), the
 * sampling interval or rate (11), the resolution and its unit (12) and the
 * offset (13); the waveform (30) follows as blocks of channel after channel.
 * The AHA-compressed type 9 is not decoded. The layout follows the MFER
 * reader of BioSig (A. Schloegl) and the standard's tag table.
 */

import {
    badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfDateTime } from './edfParser';

const UNITS = ['V', 'mmHg', 'Pa', 'cmH2O', 'mmHg/s', 'dyn', 'N', '%', '°C', '/min', '/s', 'Ω', 'A', 'rpm', 'W', 'dB', 'kg', 'J', 'dyn·s/m²/cm⁵', 'l', 'l/s', 'l/min', 'cd'];

/** MFER sample types: bytes and reader. */
const TYPES: Record<number, { size: number; get: (v: DataView, p: number, le: boolean) => number }> = {
    0: { size: 2, get: (v, p, le) => v.getInt16(p, le) },
    1: { size: 2, get: (v, p, le) => v.getUint16(p, le) },
    2: { size: 4, get: (v, p, le) => v.getInt32(p, le) },
    3: { size: 1, get: (v, p) => v.getUint8(p) },
    4: { size: 2, get: (v, p, le) => v.getUint16(p, le) },
    5: { size: 1, get: (v, p) => v.getInt8(p) },
    6: { size: 4, get: (v, p, le) => v.getUint32(p, le) },
    7: { size: 4, get: (v, p, le) => v.getFloat32(p, le) },
    8: { size: 8, get: (v, p, le) => v.getFloat64(p, le) },
};

const LEADS: Record<number, string> = {
    0: 'unspecified', 1: 'I', 2: 'II', 3: 'V1', 4: 'V2', 5: 'V3', 6: 'V4', 7: 'V5', 8: 'V6', 9: 'V7', 10: 'V2R', 11: 'V3R',
    12: 'V4R', 13: 'V5R', 14: 'V6R', 15: 'V7R', 16: 'X', 17: 'Y', 18: 'Z', 19: 'CC5', 20: 'CM5', 21: 'LA', 22: 'RA', 23: 'LL',
    61: 'III', 62: 'aVR', 63: 'aVL', 64: 'aVF', 65: '-aVR', 66: 'V8', 67: 'V9', 68: 'V8R', 69: 'V9R',
};

interface ChannelInfo { type?: number; fs?: number; scale?: number; unit?: number; spr?: number; label?: string; lead?: number }

export async function openMfer(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 16) throw badFile('too short for MFER');
    const v = dataView(bytes);
    // The preamble is tag 64 (0x40) of length 32: "@ " + "  MFER ...".
    if (!(bytes[0] === 0x40 && bytes[1] === 0x20 && fixedText(bytes, 2, 32).includes('MFER'))) throw badFile('missing the "@  MFER" preamble');

    let little = false;
    let nCh = 1, spr = 0, nBlocks = 0, type = 0, fs = 1000, scale = 1e-6, unit = 0, offset = 0;
    let dataAt = -1, dataLen = 0;
    let version = '';
    const texts: string[] = [];
    let patient = '', pid = '';
    let start: EdfDateTime | null = null;
    const perChannel = new Map<number, ChannelInfo>();

    const uint = (p: number, n: number, le = little) => {
        let x = 0;
        for (let i = 0; i < n; i++) x = le ? x + bytes[p + i] * 2 ** (8 * i) : x * 256 + bytes[p + i];
        return x;
    };
    const sint = (p: number, n: number) => {
        const x = uint(p, n);
        return x >= 2 ** (8 * n - 1) ? x - 2 ** (8 * n) : x;
    };
    const quantity = (p: number, len: number): { unit: number; value: number } => ({
        unit: bytes[p], value: uint(p + 2, len - 2) * 10 ** ((bytes[p + 1] << 24) >> 24),
    });

    let pos = 0;
    let guard = 0;
    while (pos < bytes.length && guard++ < 1_000_000) {
        const tag = bytes[pos++];
        if (tag === 255) break;
        let channel = -1;
        if (tag === 63) {
            channel = bytes[pos] & 0x7f;
            while (bytes[pos++] & 0x80) channel = (channel << 7) + (bytes[pos] & 0x7f);
        }
        if (pos >= bytes.length) break;
        let len = bytes[pos++];
        let infinite = false;
        if (tag === 63 && len === 0x80) { infinite = true; len = 0; }
        else if (len & 0x80) {
            const n = len & 0x7f;
            if (n > 4 || pos + n > bytes.length) break;
            len = uint(pos, n, false);
            pos += n;
        }
        const at = pos;
        if (!infinite && at + len > bytes.length && tag !== 30) break;
        switch (tag) {
            case 1: if (len > 0) little = bytes[at + len - 1] !== 0; break;
            case 2: if (len === 3) version = `${bytes[at]}.${bytes[at + 1]}`; break;
            case 4: spr = uint(at, Math.min(len, 4)); break;
            case 5: if (len > 0) nCh = uint(at, Math.min(len, 4)); break;
            case 6: nBlocks = uint(at, Math.min(len, 4)); break;
            case 10: type = bytes[at]; break;
            case 11:
                if (len >= 3 && len <= 6) {
                    const q = quantity(at, len);
                    fs = q.value > 0 ? (q.unit === 1 ? 1 / q.value : q.value) : fs;
                }
                break;
            case 12: if (len >= 3 && len <= 6) { const q = quantity(at, len); unit = q.unit; scale = q.value; } break;
            case 13: if (len > 0 && len <= 8) offset = sint(at, Math.min(len, 4)); break;
            case 23: texts.push(fixedText(bytes, at, Math.min(len, 128)).replace(/\^/g, ' ')); break;
            case 129: patient = fixedText(bytes, at, Math.min(len, 64)).replace(/\^/g, ' '); break;
            case 130: pid = fixedText(bytes, at, Math.min(len, 64)); break;
            case 131:
                if (len >= 7) {
                    const year = uint(at, 2);
                    if (year >= 1980 && year < 2200) start = { year, month: bytes[at + 2], day: bytes[at + 3], hour: bytes[at + 4], minute: bytes[at + 5], second: bytes[at + 6] };
                }
                break;
            case 30:
                dataAt = at;
                dataLen = Math.min(len, bytes.length - at);
                break;
            case 63: {
                const info = perChannel.get(channel) ?? {};
                const end = Math.min(bytes.length, at + len);
                for (let p = at; p + 2 <= end;) {
                    const t2 = bytes[p], l2 = bytes[p + 1];
                    const a2 = p + 2;
                    if (a2 + l2 > end) break;
                    if (t2 === 4 && l2 > 0 && l2 <= 4) info.spr = uint(a2, l2);
                    else if (t2 === 9 && l2 > 0) { info.label = fixedText(bytes, a2, l2); }
                    else if (t2 === 10 && l2 === 1) info.type = bytes[a2];
                    else if (t2 === 11 && l2 >= 3 && l2 <= 6) { const q = quantity(a2, l2); if (q.value > 0) info.fs = q.unit === 1 ? 1 / q.value : q.value; }
                    else if (t2 === 12 && l2 >= 3 && l2 <= 6) { const q = quantity(a2, l2); info.unit = q.unit; info.scale = q.value; }
                    else if (t2 === 13 && l2 === 1) info.lead = bytes[a2];
                    p = a2 + l2;
                }
                perChannel.set(channel, info);
                break;
            }
            default: break;
        }
        pos = infinite ? pos : at + len;
        if (tag === 30) break;
    }
    if (dataAt < 0) throw badFile('no waveform data item (tag 30)');
    if (nCh < 1 || nCh > 1024) throw badFile(`channels = ${nCh}`);
    if (type === 9) throw unsupported('AHA-compressed MFER waveform data is not decoded');
    const base = TYPES[type];
    if (!base) throw unsupported(`sample type ${type}`);
    if (spr < 1) spr = 1;
    const blockBytes = nCh * spr * base.size;
    const blocks = Math.max(1, Math.min(nBlocks || Math.floor(dataLen / blockBytes), Math.floor(dataLen / blockBytes)));
    if (blocks < 1) throw badFile('the waveform item is shorter than one block');
    const n = blocks * spr;
    const dv = v;
    const channels: ChannelSpec[] = [];
    for (let c = 0; c < nCh; c++) {
        const info = perChannel.get(c) ?? {};
        const sc = info.scale ?? scale, u = info.unit ?? unit;
        const t = TYPES[info.type ?? type] ?? base;
        const physical = UNITS[u] ?? '';
        const volts = physical === 'V';
        const factor = sc * (volts ? 1e6 : 1);
        channels.push({
            label: info.label || LEADS[info.lead ?? -1] || `ch${c + 1}`, unit: volts ? 'µV' : physical, fs: info.fs ?? fs, n,
            gain: factor, offset: offset * factor, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0; i < i1; i++) {
                    const b = Math.floor(i / spr), s = i - b * spr;
                    const p = dataAt + b * blockBytes + (c * spr + s) * t.size;
                    out[i - i0] = (t.get(dv, p, little) + offset) * factor;
                }
                return out;
            },
        });
    }
    const file = buildBiosignal({
        flavor: 'mfer', version: `MFER${version ? ` ${version}` : ''}`, channels, start,
        patientRaw: [patient, pid && `(${pid})`].filter(Boolean).join(' '),
        recordingRaw: texts.join(' · '),
        truncated: ctx.main.truncated || dataLen < blocks * blockBytes,
    });
    return { file, headOnly: ctx.main.truncated };
}
