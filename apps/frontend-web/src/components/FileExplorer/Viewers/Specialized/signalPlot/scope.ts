// Oscilloscope captures: Tektronix ISF (an ASCII preamble then a binary or ASCII curve),
// LeCroy .trc (the WAVEDESC template then the samples) and Keysight / Agilent .bin
// (a file header, then per waveform a header and its sample buffers). The Tektronix and
// Rigol .wfm layouts are read by wfm.ts.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, cstr, fmt, latin1, type InfoRow, type Series, type SeriesDoc } from './types';

const MAX_POINTS = 4_000_000;

// ───────────────────────── Tektronix ISF ─────────────────────────

/** A Tektronix waveform preamble: `NR_PT` and a curve or a `WFMPRE` header near the start. */
export function looksLikeIsf(head: Uint8Array): boolean {
    const s = latin1(head, 0, 600);
    return /\b(NR_PT|WFMPRE|BYT_NR|BIT_NR)\b/.test(s) && /;|\r?\n/.test(s) && !s.includes('<?xml');
}

export function parseIsf(b: Uint8Array): SeriesDoc {
    // The curve is `:CURVE #<n><count digits><bytes>` or `:CURVE v1,v2,...`
    const text = latin1(b, 0, Math.min(b.length, 8192));
    const at = text.search(/:CURVE\s*/i);
    if (at < 0) throw new SignalError('FORMAT', 'no CURVE');
    const head = text.slice(0, at);
    const kv = new Map<string, string>();
    for (const part of head.split(/[;\r\n]/)) {
        const m = /^\s*(?::?[A-Za-z]+:)*([A-Za-z_]+)\s+(.*?)\s*$/.exec(part);
        if (m) kv.set(m[1].toUpperCase(), m[2].replace(/^"|"$/g, ''));
    }
    const n = (k: string, d = 0) => {
        const v = parseFloat(kv.get(k) ?? '');
        return Number.isFinite(v) ? v : d;
    };
    const curveStart = at + /:CURVE\s*/i.exec(text.slice(at))![0].length;
    const bytesPer = n('BYT_NR', 1);
    const ascii = (kv.get('ENCDG') ?? 'BINARY').toUpperCase() === 'ASCII';
    const unsigned = (kv.get('BN_FMT') ?? 'RI').toUpperCase() === 'RP';
    const msb = (kv.get('BYT_OR') ?? 'MSB').toUpperCase() === 'MSB';
    let raw: number[] | Float64Array;
    if (ascii) {
        const rest = latin1(b, curveStart, Math.min(b.length, curveStart + 64 * 1024 * 1024));
        raw = rest.split(/[,\s]+/).filter(Boolean).map(Number);
    } else {
        if (b[curveStart] !== 0x23) throw new SignalError('FORMAT', 'curve block marker');
        const digits = b[curveStart + 1] - 0x30;
        const count = digits > 0 ? Number(latin1(b, curveStart + 2, curveStart + 2 + digits)) : 0;
        const dataStart = curveStart + 2 + digits;
        const avail = Math.floor((b.length - dataStart) / bytesPer);
        const total = boundedCount(count > 0 ? count / bytesPer : n('NR_PT'), avail, MAX_POINTS);
        const dv = new DataView(b.buffer, b.byteOffset + dataStart, b.length - dataStart);
        const out = new Float64Array(total);
        for (let i = 0; i < total; i++) {
            const o = i * bytesPer;
            out[i] = bytesPer === 1 ? (unsigned ? dv.getUint8(o) : dv.getInt8(o)) : bytesPer === 2 ? (unsigned ? dv.getUint16(o, !msb) : dv.getInt16(o, !msb)) : dv.getFloat32(o, !msb);
        }
        raw = out;
    }
    const xinc = n('XINCR', 1), xzero = n('XZERO'), ptoff = n('PT_OFF');
    const ymult = n('YMULT', 1), yoff = n('YOFF'), yzero = n('YZERO');
    const x = new Float64Array(raw.length);
    const y = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
        x[i] = xzero + xinc * (i - ptoff);
        y[i] = yzero + ymult * (raw[i] - yoff);
    }
    if (!raw.length) throw new SignalError('EMPTY', 'no samples');
    const info: InfoRow[] = [['Format', 'Tektronix ISF'], ['Waveform', kv.get('WFID') ?? ''], ['Points', String(raw.length)], ['Sample interval', `${fmt(xinc)} ${kv.get('XUNIT') ?? 's'}`], ['Vertical unit', kv.get('YUNIT') ?? ''], ['Encoding', `${ascii ? 'ASCII' : `${bytesPer} byte ${unsigned ? 'unsigned' : 'signed'} ${msb ? 'big' : 'little'} endian`}`]];
    return {
        kind: 'series', format: 'Tektronix ISF', title: kv.get('WFID') ?? 'ISF waveform', select: 'overlay',
        series: [{ name: kv.get('WFID')?.split(',')[0] ?? 'CH', x, y }], xLabel: `time (${kv.get('XUNIT') ?? 's'})`, yLabel: kv.get('YUNIT') ?? '', info: info.filter(r => r[1] !== ''), notes: [],
    };
}

// ───────────────────────── LeCroy ─────────────────────────

const LECROY_AT = 64;

function lecroyBase(head: Uint8Array): number {
    const s = latin1(head, 0, Math.min(head.length, LECROY_AT + 8));
    return s.indexOf('WAVEDESC');
}

export function looksLikeLecroy(head: Uint8Array): boolean {
    return lecroyBase(head) >= 0;
}

export function parseLecroy(b: Uint8Array): SeriesDoc {
    const base = lecroyBase(b);
    if (base < 0 || b.length < base + 346) throw new SignalError('TRUNCATED', 'WAVEDESC');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const le = dv.getUint16(base + 34, true) === 1; // COMM_ORDER: 0 high byte first, 1 low byte first
    const i32 = (o: number) => dv.getInt32(base + o, le);
    const i16 = (o: number) => dv.getInt16(base + o, le);
    const f32 = (o: number) => dv.getFloat32(base + o, le);
    const f64 = (o: number) => dv.getFloat64(base + o, le);
    const word = i16(32) === 1;
    const descLen = i32(36), userText = i32(40), resDesc = i32(44), trig = i32(48), ris = i32(52), res1 = i32(56), arr1 = i32(60);
    const dataStart = base + descLen + userText + resDesc + trig + ris + res1;
    if (descLen < 346 || arr1 <= 0 || dataStart + 1 > b.length) throw new SignalError('FORMAT', 'WAVEDESC sizes');
    const bytes = word ? 2 : 1;
    const total = boundedCount(arr1 / bytes, (b.length - dataStart) / bytes, MAX_POINTS);
    const gain = f32(156), offset = f32(160), dt = f32(176), t0 = f64(180);
    const segments = Math.max(1, Math.min(i32(144), 16));
    const perSeg = Math.floor(total / segments);
    const vUnit = cstr(b, base + 196, 48), hUnit = cstr(b, base + 244, 48);
    const series: Series[] = [];
    for (let s = 0; s < segments; s++) {
        const x = new Float64Array(perSeg);
        const y = new Float64Array(perSeg);
        for (let i = 0; i < perSeg; i++) {
            const o = dataStart + (s * perSeg + i) * bytes;
            const raw = word ? dv.getInt16(o, le) : dv.getInt8(o);
            x[i] = t0 + dt * i;
            y[i] = gain * raw - offset;
        }
        series.push({ name: segments > 1 ? `segment ${s + 1}` : (cstr(b, base + 96, 16) || 'CH'), x, y });
    }
    const info: InfoRow[] = [
        ['Format', 'LeCroy waveform (.trc)'], ['Instrument', cstr(b, base + 76, 16)], ['Trace', cstr(b, base + 96, 16)], ['Points', String(total)],
        ['Sample interval', `${fmt(dt)} ${hUnit || 's'}`], ['Vertical gain', `${fmt(gain)} ${vUnit}`], ['Segments', String(segments)], ['Bits', String(i16(172))],
    ];
    if (!perSeg) throw new SignalError('EMPTY', 'no samples');
    return { kind: 'series', format: 'LeCroy waveform', title: cstr(b, base + 76, 16) || 'LeCroy', select: segments > 1 ? 'single' : 'overlay', series, xLabel: `time (${hUnit || 's'})`, yLabel: vUnit, info: info.filter(r => r[1] !== ''), notes: [] };
}

// ───────────────────────── Keysight / Agilent .bin ─────────────────────────

export function looksLikeKeysight(head: Uint8Array): boolean {
    if (head.length < 12 || head[0] !== 0x41 || head[1] !== 0x47) return false;
    const digit = (c: number) => c >= 0x30 && c <= 0x39;
    if (!digit(head[2]) || !digit(head[3])) return false;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const waves = dv.getInt32(8, true);
    return dv.getInt32(4, true) > 12 && waves >= 1 && waves <= 4096;
}

const KS_UNITS = ['', 'V', 's', '', 'A', 'dB', 'Hz'];

export function parseKeysight(b: Uint8Array): SeriesDoc {
    if (!looksLikeKeysight(b)) throw new SignalError('FORMAT', 'not an Agilent/Keysight file');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const waves = dv.getInt32(8, true);
    let o = 12;
    const series: Series[] = [];
    const info: InfoRow[] = [['Format', `Keysight / Agilent binary (version ${latin1(b, 2, 4)})`], ['Waveforms', String(waves)]];
    for (let w = 0; w < waves && o + 140 <= b.length; w++) {
        const hdr = dv.getInt32(o, true);
        const buffers = dv.getInt32(o + 8, true);
        const points = dv.getInt32(o + 12, true);
        const xInc = dv.getFloat64(o + 28, true), xOrg = dv.getFloat64(o + 36, true);
        const xUnit = KS_UNITS[dv.getInt32(o + 44, true)] ?? '', yUnit = KS_UNITS[dv.getInt32(o + 48, true)] ?? '';
        const label = cstr(b, o + 100, 16) || `waveform ${w + 1}`;
        const date = cstr(b, o + 52, 16), time = cstr(b, o + 68, 16);
        if (w === 0 && date) info.push(['Date', `${date} ${time}`.trim()]);
        info.push([label, `${points} points, ${fmt(xInc)} ${xUnit} per point`]);
        let p = o + hdr;
        for (let k = 0; k < buffers && p + 12 <= b.length; k++) {
            const bufHdr = dv.getInt32(p, true);
            const type = dv.getInt16(p + 4, true);
            const bpp = dv.getInt16(p + 6, true);
            const size = dv.getInt32(p + 8, true);
            const n = boundedCount(points, Math.floor(Math.max(0, Math.min(size, b.length - p - bufHdr)) / Math.max(1, bpp)), MAX_POINTS);
            if ((type >= 1 && type <= 3 && bpp === 4) || (type === 5 && bpp === 1)) {
                const x = new Float64Array(n);
                const y = new Float64Array(n);
                for (let i = 0; i < n; i++) {
                    x[i] = xOrg + xInc * i;
                    y[i] = bpp === 4 ? dv.getFloat32(p + bufHdr + i * 4, true) : dv.getUint8(p + bufHdr + i);
                }
                series.push({ name: `${label}${type === 2 ? ' (max)' : type === 3 ? ' (min)' : ''}${yUnit ? ` [${yUnit}]` : ''}`, x, y });
            }
            p += bufHdr + Math.max(0, size);
        }
        o = p;
    }
    if (!series.length) throw new SignalError('EMPTY', 'no waveform buffers');
    return { kind: 'series', format: 'Keysight / Agilent', title: 'Oscilloscope waveform', select: 'overlay', series, xLabel: 'time (s)', yLabel: '', info, notes: [] };
}
