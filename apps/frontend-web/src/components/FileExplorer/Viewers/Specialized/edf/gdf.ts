/**
 * GDF (BioSig's General Data Format), versions 1.x and 2.x.
 *
 * A fixed 256-byte header, 256 bytes per channel of channel fields (stored
 * field by field, like EDF), then data records of
 * `nSamples[c]` samples per channel in turn, then an event table.
 * 1.x has the data-record length as two uint32 (numerator / denominator) and
 * the channel scaling as int64 digital limits; 2.x keeps its header length in
 * units of 256 bytes at offset 184 and has a physical-unit code per channel.
 * The layout follows BioSig's TR_GDF (https://pub.ist.ac.at/~schloegl/matlab/eeg/gdf4/TR_GDF.pdf)
 * and MNE-Python's reader.
 *
 * The file can share its `.gdf` extension with a GUESS graph, so `sniffGdf`
 * looks for the "GDF " signature first.
 */

import type { EdfAnnotation, EdfDateTime } from './edfParser';
import {
    MAX_ANNOTATIONS, MAX_CHANNELS, badFile, buildBiosignal, dataView, fixedText, unsupported,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';

/** Head of a GDF file: "GDF 1.25", "GDF 2.20". */
export function sniffGdf(head: Uint8Array, filename = ''): boolean {
    if (filename && !/\.gdf$/i.test(filename)) return false;
    if (head.length < 8) return false;
    return head[0] === 0x47 && head[1] === 0x44 && head[2] === 0x46 && head[3] === 0x20
        && head[4] >= 0x30 && head[4] <= 0x39 && head[5] === 0x2e;
}

/** GDF type codes: size and reader. 255+ are bit-packed types, not read. */
const TYPES: Record<number, { size: number; get: (v: DataView, p: number) => number }> = {
    1: { size: 1, get: (v, p) => v.getInt8(p) },
    2: { size: 1, get: (v, p) => v.getUint8(p) },
    3: { size: 2, get: (v, p) => v.getInt16(p, true) },
    4: { size: 2, get: (v, p) => v.getUint16(p, true) },
    5: { size: 4, get: (v, p) => v.getInt32(p, true) },
    6: { size: 4, get: (v, p) => v.getUint32(p, true) },
    7: { size: 8, get: (v, p) => Number(v.getBigInt64(p, true)) },
    8: { size: 8, get: (v, p) => Number(v.getBigUint64(p, true)) },
    16: { size: 4, get: (v, p) => v.getFloat32(p, true) },
    17: { size: 8, get: (v, p) => v.getFloat64(p, true) },
};

/** GDF 2.x physical-dimension codes seen in practice. */
const UNIT_CODES: Record<number, string> = { 0: '', 512: '', 4256: 'V', 4274: 'mV', 4275: 'µV', 4276: 'nV' };

/** A 2.x timestamp: days since year 0, in 2^-32 days. */
function fromGdfTime(v: bigint): EdfDateTime | null {
    if (v === 0n) return null;
    const days = Number(v) / 2 ** 32 - 719529; // 1970-01-01 is day 719529
    const d = new Date(Math.round(days * 86400000));
    if (Number.isNaN(d.getTime())) return null;
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

/** 1.x: "YYYYMMDDhhmmsscc". */
function parseGdf1Time(s: string): EdfDateTime | null {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(s);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
    return { year, month, day, hour, minute, second };
}

export async function openGdf(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (!sniffGdf(bytes)) throw badFile('missing "GDF " signature');
    if (bytes.length < 256) throw badFile('header is cut short');
    const v = dataView(bytes);
    const version = fixedText(bytes, 0, 8);
    const number = Number(version.slice(4));
    const v2 = number >= 1.9;

    let patient: string, recording: string, start: EdfDateTime | null;
    let headerBytes: number, nRecDeclared: number, nChan: number, recNum: number, recDen: number;
    if (!v2) {
        patient = fixedText(bytes, 8, 80);
        recording = fixedText(bytes, 88, 80);
        start = parseGdf1Time(fixedText(bytes, 168, 16));
        headerBytes = Number(v.getBigInt64(184, true));
        nRecDeclared = Number(v.getBigInt64(236, true));
        recNum = v.getUint32(244, true); recDen = v.getUint32(248, true);
        nChan = v.getUint32(252, true);
    } else {
        patient = fixedText(bytes, 8, 66);
        recording = fixedText(bytes, 88, 64);
        start = fromGdfTime(v.getBigUint64(168, true));
        headerBytes = v.getUint16(184, true) * 256;
        nRecDeclared = Number(v.getBigInt64(236, true));
        recNum = v.getUint32(244, true); recDen = v.getUint32(248, true);
        nChan = v.getUint16(252, true);
    }
    if (!Number.isInteger(nChan) || nChan < 1 || nChan > MAX_CHANNELS) throw badFile(`channels = ${nChan}`);
    const recLen = recNum > 0 ? recNum / (recDen > 0 ? recDen : 1) : 1;
    const expected = 256 * (nChan + 1);
    // A wrong header length is not worth failing for: the channel block has a fixed size.
    if (!Number.isSafeInteger(headerBytes) || headerBytes !== expected) headerBytes = expected;
    if (bytes.length < headerBytes) throw badFile('header is cut short');

    // Channel fields, field by field.
    let off = 256;
    const take = (size: number) => { const o = off; off += size * nChan; return o; };
    const oLabel = take(16);
    const oTransducer = take(80);
    let oUnits1 = 0, oUnits2 = 0;
    if (!v2) oUnits1 = take(8); else { take(6); oUnits2 = take(2); }
    const oPmin = take(8), oPmax = take(8), oDmin = take(8), oDmax = take(8);
    let oPre = 0, oLow = 0, oHigh = 0, oNotch = 0;
    if (!v2) oPre = take(80); else { take(68); oLow = take(4); oHigh = take(4); oNotch = take(4); }
    const oSamples = take(4), oType = take(4);

    interface Chan { label: string; transducer: string; unit: string; nspr: number; type: number; recOff: number; pmin: number; pmax: number; dmin: number; dmax: number; prefilter: string }
    const chans: Chan[] = [];
    let recordBytes = 0;
    for (let c = 0; c < nChan; c++) {
        const type = v.getInt32(oType + 4 * c, true);
        const t = TYPES[type];
        if (!t) throw unsupported(`GDF data type ${type}`);
        const nspr = v.getInt32(oSamples + 4 * c, true);
        if (nspr < 0 || nspr > 1 << 24) throw badFile(`samples per record = ${nspr}`);
        let pmin: number, pmax: number, dmin: number, dmax: number, unit: string, prefilter: string;
        if (!v2) {
            pmin = v.getFloat64(oPmin + 8 * c, true); pmax = v.getFloat64(oPmax + 8 * c, true);
            dmin = Number(v.getBigInt64(oDmin + 8 * c, true)); dmax = Number(v.getBigInt64(oDmax + 8 * c, true));
            unit = fixedText(bytes, oUnits1 + 8 * c, 8);
            prefilter = fixedText(bytes, oPre + 80 * c, 80);
        } else {
            pmin = v.getFloat64(oPmin + 8 * c, true); pmax = v.getFloat64(oPmax + 8 * c, true);
            dmin = v.getFloat64(oDmin + 8 * c, true); dmax = v.getFloat64(oDmax + 8 * c, true);
            const code = v.getUint16(oUnits2 + 2 * c, true);
            unit = UNIT_CODES[code] ?? `[${code}]`;
            const f = (o: number) => v.getFloat32(o + 4 * c, true);
            const parts: string[] = [];
            if (Number.isFinite(f(oHigh)) && f(oHigh) > 0) parts.push(`HP ${+f(oHigh).toFixed(3)} Hz`);
            if (Number.isFinite(f(oLow)) && f(oLow) > 0) parts.push(`LP ${+f(oLow).toFixed(3)} Hz`);
            if (Number.isFinite(f(oNotch)) && f(oNotch) > 0) parts.push(`notch ${+f(oNotch).toFixed(3)} Hz`);
            prefilter = parts.join(' ');
        }
        chans.push({
            label: fixedText(bytes, oLabel + 16 * c, 16) || `Ch${c + 1}`, transducer: fixedText(bytes, oTransducer + 80 * c, 80),
            unit, nspr, type, recOff: recordBytes, pmin, pmax, dmin, dmax, prefilter,
        });
        recordBytes += nspr * t.size;
    }
    if (recordBytes <= 0) throw badFile('empty data record');

    const available = Math.floor((bytes.length - headerBytes) / recordBytes);
    const nRec = nRecDeclared >= 0 ? Math.min(nRecDeclared, available) : available;
    const truncated = ctx.main.truncated || (nRecDeclared >= 0 && available < nRecDeclared);

    const specs: ChannelSpec[] = chans.map(ch => {
        const t = TYPES[ch.type];
        const dspan = ch.dmax - ch.dmin;
        const gain = dspan !== 0 && ch.pmax !== ch.pmin ? (ch.pmax - ch.pmin) / dspan : 1;
        const offset = dspan !== 0 && ch.pmax !== ch.pmin ? ch.pmin - gain * ch.dmin : 0;
        return {
            label: ch.label, unit: ch.unit, transducer: ch.transducer, prefilter: ch.prefilter,
            fs: ch.nspr / recLen, n: ch.nspr * nRec,
            gain, offset, digMin: ch.dmin, digMax: ch.dmax,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                let r = Math.floor(i0 / ch.nspr), k = i0 - r * ch.nspr;
                let p = headerBytes + r * recordBytes + ch.recOff + k * t.size;
                for (let j = 0; j < out.length; j++) {
                    out[j] = t.get(v, p) * gain + offset;
                    if (++k === ch.nspr) { k = 0; r++; p = headerBytes + r * recordBytes + ch.recOff; } else p += t.size;
                }
                return out;
            },
        };
    });

    // Event table, right after the data (not there when only the head was read).
    const annotations: EdfAnnotation[] = [];
    let capped = false;
    const maxFs = Math.max(0, ...specs.map(s => s.fs));
    const etp = headerBytes + nRecDeclared * recordBytes;
    if (nRecDeclared >= 0 && !ctx.main.truncated && etp + 8 <= bytes.length) {
        const mode = bytes[etp];
        let n: number, sr: number;
        if (number < 1.94) {
            sr = bytes[etp + 1] | (bytes[etp + 2] << 8) | (bytes[etp + 3] << 16);
            n = v.getUint32(etp + 4, true);
        } else {
            n = bytes[etp + 1] | (bytes[etp + 2] << 8) | (bytes[etp + 3] << 16);
            sr = v.getFloat32(etp + 4, true);
        }
        const rate = sr > 0 && Number.isFinite(sr) ? sr : maxFs;
        const hasExtra = mode === 3;
        const need = 8 + n * (hasExtra ? 12 : 6);
        if (rate > 0 && (mode === 1 || mode === 3) && etp + need <= bytes.length) {
            const posO = etp + 8, typO = posO + 4 * n, chnO = typO + 2 * n, durO = chnO + 2 * n;
            for (let i = 0; i < n; i++) {
                if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break; }
                const typ = v.getUint16(typO + 2 * i, true);
                const dur = hasExtra ? v.getUint32(durO + 4 * i, true) : 0;
                const chn = hasExtra ? v.getUint16(chnO + 2 * i, true) : 0;
                annotations.push({
                    onset: (v.getUint32(posO + 4 * i, true) - 1) / rate,
                    duration: dur > 1 ? dur / rate : null,
                    text: `0x${typ.toString(16).padStart(4, '0')}${chn > 0 && chn <= nChan ? ` (${chans[chn - 1].label})` : ''}`,
                    record: 0,
                });
            }
        }
    }

    const file = buildBiosignal({
        flavor: 'gdf', version, channels: specs, annotations, annotationsCapped: capped, start,
        patientRaw: patient, recordingRaw: recording, truncated, headerBytes,
    });
    return { file, headOnly: ctx.main.truncated };
}
