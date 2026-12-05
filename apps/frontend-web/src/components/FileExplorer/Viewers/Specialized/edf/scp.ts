/**
 * SCP-ECG (`.scp`, EN 1064 / ISO 11073-91064): a 6-byte head (CRC, size), then
 * numbered sections of a 16-byte header and their data, found through the
 * pointer table of section 0. Section 1 holds the patient and recording tags,
 * section 3 the leads (first and last sample of each), section 6 the rhythm
 * data: an amplitude multiplier in nV, the sample interval in microseconds,
 * and per lead a byte string coded with the default Huffman-like table, a
 * table of section 2, or plain 16-bit integers, optionally as first or second
 * differences. Files that use reference-beat subtraction or bimodal
 * compression are reported, not decoded. The decoding follows the standard as
 * implemented in the ECGToolkit (Thoraxcentrum Erasmus MC, Apache-2.0).
 */

import {
    badFile, buildBiosignal, dataView, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfDateTime } from './edfParser';
import { joinInfo, memoryChannel } from './bioCommon';

const LEAD_NAMES: Record<number, string> = {
    1: 'I', 2: 'II', 3: 'V1', 4: 'V2', 5: 'V3', 6: 'V4', 7: 'V5', 8: 'V6', 9: 'V7', 10: 'V2R', 11: 'V3R', 12: 'V4R',
    13: 'V5R', 14: 'V6R', 15: 'V7R', 16: 'X', 17: 'Y', 18: 'Z', 19: 'CC5', 20: 'CM5', 21: 'LA', 22: 'RA', 23: 'LL',
    61: 'III', 62: 'aVR', 63: 'aVL', 64: 'aVF', 65: '-aVR', 66: 'V8', 67: 'V9', 68: 'V8R', 69: 'V9R',
};

interface Hit { prefix: number; entire: number; mode: number; value: number; code: number }

const DEFAULT_TABLE_MARK = 19999;

/** The default coding: a unary count of ones, a sign bit, and a 9-bit escape for large values. */
function decodeDefault(buf: Uint8Array, offset: number, nbytes: number, length: number, diff: number): Int16Array {
    const out = new Int16Array(length);
    const end = offset + nbytes;
    const bit = (p: number) => (buf[p >> 3] >> (7 - (p & 7))) & 1;
    let cur = offset << 3, t = 0;
    const MAX = 9;
    while ((cur >> 3) < end && t < length) {
        let count = cur;
        const cmax = cur + MAX;
        while (cur < cmax && (cur >> 3) < end && bit(cur)) cur++;
        count = cur - count;
        if (count !== MAX) cur++;
        if ((cur >> 3) >= end) break;
        if (count >= MAX) {
            const short = bit(cur) === 0;
            cur++;
            const start = cur, stop = cur + (short ? 8 : 16);
            if ((stop >> 3) >= end) break;
            count = 0;
            for (; cur < stop; cur++) {
                count = (count << 1) | bit(cur);
                if (start === cur && count !== 0) count = -1;
            }
        } else if (count !== 0) {
            if (bit(cur)) count = -count;
            cur++;
        }
        out[t] = integrate(out, t, count, diff);
        t++;
    }
    return out;
}

function decodeTables(buf: Uint8Array, offset: number, nbytes: number, length: number, diff: number, tables: Hit[][]): Int16Array | null {
    const out = new Int16Array(length);
    const end = offset + nbytes;
    const bit = (p: number) => (buf[p >> 3] >> (7 - (p & 7))) & 1;
    let cur = offset << 3, t = 0, sel = 0;
    let guard = 0;
    while ((cur >> 3) < end && t < length && guard++ < length * 4 + 1000) {
        const table = tables[sel];
        if (!table || table.length === 0) return null;
        const readMax = Math.max(...table.map(h => h.prefix));
        let hit: Hit | null = null;
        let bits = 0;
        for (let read = 0; read < readMax && ((cur + read) >> 3) < buf.length && !hit; read++) {
            bits = (bits << 1) | bit(cur + read);
            hit = table.find(h => h.prefix === read + 1 && h.code === bits) ?? null;
        }
        if (!hit) return null;
        if (((cur + hit.entire) >> 3) >= end) break;
        if (hit.mode === 0) { sel = hit.value - 1; cur += hit.prefix; continue; }
        let code = 0;
        for (let k = 0, s = cur + hit.prefix; k < hit.entire - hit.prefix; k++) {
            code = (code << 1) | bit(s + k);
            if (k === 0 && code !== 0) code = -1;
        }
        code += hit.value;
        out[t] = integrate(out, t, code, diff);
        cur += hit.entire;
        t++;
    }
    return out;
}

function decodeRaw(buf: Uint8Array, offset: number, nbytes: number, length: number, diff: number): Int16Array {
    const out = new Int16Array(length);
    const v = dataView(buf);
    const n = Math.min(length, Math.floor(nbytes / 2));
    for (let t = 0; t < n; t++) out[t] = integrate(out, t, v.getInt16(offset + 2 * t, true), diff);
    return out;
}

function integrate(out: Int16Array, t: number, code: number, diff: number): number {
    if (diff === 1) return t === 0 ? code : code + out[t - 1];
    if (diff === 2) return t < 2 ? code : code + (out[t - 1] << 1) - out[t - 2];
    return code;
}

export async function openScp(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length < 40) throw badFile('too short for SCP-ECG');
    const v = dataView(bytes);
    const declared = v.getUint32(2, true);
    if (declared < 40 || declared > bytes.length + 64 || v.getUint16(8, true) !== 0) throw badFile('the head is not an SCP-ECG head (size / section 0 header)');
    const s0len = v.getUint32(10, true);
    const sections = new Map<number, { at: number; len: number }>();
    for (let p = 22; p + 10 <= 6 + s0len && p + 10 <= bytes.length; p += 10) {
        const id = v.getUint16(p, true), len = v.getUint32(p + 2, true), index = v.getUint32(p + 6, true);
        if (len > 0 && index > 0 && index - 1 + len <= bytes.length + 16) sections.set(id, { at: index - 1, len });
    }
    const sec = (id: number) => {
        const s = sections.get(id);
        return s && s.at + 16 <= bytes.length ? { data: s.at + 16, end: Math.min(bytes.length, s.at + s.len) } : null;
    };
    const s3 = sec(3), s6 = sec(6);
    if (!s3 || !s6) throw badFile('lead definition (section 3) or rhythm data (section 6) is missing');
    const nLeads = bytes[s3.data], flags = bytes[s3.data + 1];
    if (nLeads < 1 || nLeads > 64 || s3.data + 2 + 9 * nLeads > s3.end) throw badFile(`leads = ${nLeads}`);
    if (flags & 1) throw unsupported('this SCP-ECG file stores reference-beat subtraction (sections 4 and 5), which is not decoded');
    const leads = Array.from({ length: nLeads }, (_, i) => {
        const o = s3.data + 2 + 9 * i;
        return { start: v.getUint32(o, true), end: v.getUint32(o + 4, true), id: bytes[o + 8] };
    });

    const avm = v.getUint16(s6.data, true), interval = v.getUint16(s6.data + 2, true);
    const diff = bytes[s6.data + 4], bimodal = bytes[s6.data + 5];
    if (bimodal) throw unsupported('this SCP-ECG file uses bimodal compression, which is not decoded');
    if (!(interval > 0) || diff > 2) throw badFile(`sample interval ${interval}, difference mode ${diff}`);
    const fs = 1e6 / interval;
    let dataAt = s6.data + 6 + 2 * nLeads;
    if (dataAt > s6.end) throw badFile('rhythm data are cut short');

    // Section 2: no table (plain integers), the default table (19999), or custom tables.
    const s2 = sec(2);
    let mode: 'raw' | 'default' | 'tables' = 'default';
    let tables: Hit[][] = [];
    if (s2) {
        const n = v.getUint16(s2.data, true);
        if (n === 0) mode = 'raw';
        else if (n !== DEFAULT_TABLE_MARK) {
            mode = 'tables';
            let p = s2.data + 2;
            for (let t = 0; t < n; t++) {
                const count = v.getUint16(p, true);
                p += 2;
                const table: Hit[] = [];
                for (let k = 0; k < count && p + 9 <= s2.end; k++, p += 9) {
                    const prefix = bytes[p];
                    let raw = v.getUint32(p + 5, true), code = 0;
                    for (let b = 0; b < prefix; b++) { code = (code << 1) | (raw & 1); raw >>>= 1; }
                    table.push({ prefix, entire: bytes[p + 1], mode: bytes[p + 2], value: v.getInt16(p + 3, true), code });
                }
                tables.push(table);
            }
        }
    } else {
        tables = [];
    }

    const channels: ChannelSpec[] = [];
    let first = true;
    for (let i = 0; i < nLeads; i++) {
        const len = v.getUint16(s6.data + 6 + 2 * i, true);
        const samples = leads[i].end - leads[i].start + 1;
        if (samples < 1 || samples > 20_000_000 || dataAt + len > s6.end) { dataAt += len; continue; }
        const decoded = mode === 'raw' ? decodeRaw(bytes, dataAt, len, samples, diff)
            : mode === 'tables' ? decodeTables(bytes, dataAt, len, samples, diff, tables)
                : decodeDefault(bytes, dataAt, len, samples, diff);
        dataAt += len;
        if (!decoded) { if (first) throw unsupported('the Huffman table of this file could not be applied'); continue; }
        first = false;
        const scale = avm / 1000;
        const values = Float32Array.from(decoded, x => x * scale);
        channels.push(memoryChannel(LEAD_NAMES[leads[i].id] ?? `lead ${leads[i].id}`, 'µV', fs, values, {
            t0: (leads[i].start - 1) / fs, gain: scale, digMin: -32768, digMax: 32767,
        }));
    }
    if (channels.length === 0) throw unsupported('no lead could be decoded');

    // Section 1: patient and recording tags (tag u8, length u16, value).
    const tags = new Map<number, Uint8Array>();
    const s1 = sec(1);
    if (s1) {
        for (let p = s1.data; p + 3 <= s1.end;) {
            const tag = bytes[p], len = v.getUint16(p + 1, true);
            if (tag === 255) break;
            tags.set(tag, bytes.subarray(p + 3, Math.min(s1.end, p + 3 + len)));
            p += 3 + len;
        }
    }
    const str = (tag: number) => new TextDecoder('latin1').decode(tags.get(tag) ?? new Uint8Array(0)).replace(/\0.*$/s, '').trim();
    let start: EdfDateTime | null = null;
    const d = tags.get(25), tm = tags.get(26);
    if (d && d.length >= 4) {
        const year = d[0] | (d[1] << 8);
        if (year >= 1980 && d[2] >= 1 && d[2] <= 12 && d[3] >= 1 && d[3] <= 31) {
            start = { year, month: d[2], day: d[3], hour: tm?.[0] ?? 0, minute: tm?.[1] ?? 0, second: tm?.[2] ?? 0 };
        }
    }
    const sexCode = tags.get(8)?.[0];
    const file = buildBiosignal({
        flavor: 'scp', version: `SCP-ECG ${(bytes[20] / 10).toFixed(1)}`, channels, start,
        patientRaw: joinInfo([[str(1), str(0)].filter(Boolean).join(' '), str(2) && `(${str(2)})`, sexCode === 1 ? 'male' : sexCode === 2 ? 'female' : '']),
        recordingRaw: joinInfo([str(14), `${mode === 'default' ? 'default' : mode === 'raw' ? 'no' : 'custom'} Huffman table`, diff ? `${diff === 1 ? 'first' : 'second'} differences` : '']),
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
