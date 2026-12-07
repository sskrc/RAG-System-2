// Oscilloscope `.wfm` captures: Tektronix WFM#001 / #002 / #003 (explicit and implicit
// dimensions, FastFrame, IQ and digital curves), Rigol DS1000E / DS1000D (a5a5, 8-bit,
// inverted ADC) and Rigol DS1000Z (01ffffff, interleaved lanes). The layouts follow the
// BSD-3 Kaitai descriptions of RigolWFM (scottprahl) and Tektronix's "Reference Waveform
// File Format". Other Rigol series (DS2000, DS4000, DHO) share the extension and are
// not read.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, cstr, fmt, latin1, type InfoRow, type Series, type SeriesDoc } from './types';

const MAX_POINTS = 4_000_000;
/** Points a decimated channel keeps; a 24 M-point record is drawn from every k-th sample. */
const DRAW_POINTS = 2_000_000;
const MAX_FRAMES = 256;

const u8 = (b: Uint8Array, o: number) => (o >= 0 && o < b.length ? b[o] : 0);

/** Which `.wfm` family a head is: Tektronix, Rigol DS1000E or Rigol DS1000Z, or null. */
function wfmFamily(h: Uint8Array): 'tek' | 'rigolE' | 'rigolZ' | null {
    if (h.length < 12) return null;
    if (h[0] === h[1] && (h[0] === 0x0f || h[0] === 0xf0) && h[2] === 0x3a && latin1(h, 3, 8) === 'WFM#0') return 'tek';
    if (h[0] === 0xa5 && h[1] === 0xa5 && h[2] === 0 && h[3] === 0) return 'rigolE';
    if (h[0] === 0x01 && h[1] === 0xff && h[2] === 0xff && h[3] === 0xff && (h[4] === 0xa5 || h[5] === 0xa5)) return 'rigolZ';
    return null;
}

export function looksLikeWfm(head: Uint8Array): boolean {
    return wfmFamily(head) !== null;
}

export function parseWfm(b: Uint8Array): SeriesDoc {
    switch (wfmFamily(b)) {
        case 'tek': return parseTek(b);
        case 'rigolE': return parseRigolE(b);
        case 'rigolZ': return parseRigolZ(b);
        default: throw new SignalError('FORMAT', 'not a supported .wfm');
    }
}

/** Evenly spaced indices: every sample when the record is short, else a stride that keeps `DRAW_POINTS`. */
const strideFor = (n: number) => Math.max(1, Math.ceil(n / DRAW_POINTS));

// ───────────────────────── Tektronix ─────────────────────────

const TEK_FORMAT = ['int16', 'int32', 'uint32', 'uint64', 'float32', 'float64', 'uint8', 'int8'];
const TEK_SIZE = [2, 4, 4, 8, 4, 8, 1, 1];

/** The `tekmeta!` key/value block some captures carry after the curve buffer. */
function tekMeta(b: Uint8Array, from: number, le: boolean): Map<string, string | number> {
    const meta = new Map<string, string | number>();
    const pat = [0x74, 0x65, 0x6b, 0x6d, 0x65, 0x74, 0x61, 0x21];
    let at = -1;
    for (let i = Math.max(0, from); i + pat.length <= b.length; i++) {
        let k = 0;
        while (k < pat.length && b[i + k] === pat[k]) k++;
        if (k === pat.length) { at = i; break; }
    }
    if (at < 0) return meta;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const dec = new TextDecoder('utf-8');
    let o = at + pat.length;
    try {
        const count = Math.min(dv.getUint32(o, le), 4096);
        o += 4;
        for (let i = 0; i < count; i++) {
            const ks = dv.getUint32(o, le); o += 4;
            if (ks > 4096 || o + ks > b.length) break;
            const key = dec.decode(b.subarray(o, o + ks)); o += ks;
            const tag = b[o++];
            if (tag === 1) {
                const vs = dv.getUint32(o, le); o += 4;
                if (vs > 65536 || o + vs > b.length) break;
                meta.set(key, dec.decode(b.subarray(o, o + vs))); o += vs;
            } else if (tag === 2) { meta.set(key, dv.getInt32(o, le)); o += 4; }
            else if (tag === 3) { meta.set(key, dv.getFloat64(o, le)); o += 8; }
            else if (tag === 4) { meta.set(key, dv.getUint32(o, le)); o += 4; }
            else break;
        }
    } catch { /* a truncated block is only metadata */ }
    return meta;
}

function parseTek(b: Uint8Array): SeriesDoc {
    const le = b[0] === 0x0f;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const version = Number(latin1(b, 8, 10));
    if (!(version >= 1 && version <= 3)) throw new SignalError('UNSUPPORTED', `WFM#00${version}`);
    if (b.length < 78 + 400) throw new SignalError('TRUNCATED', 'header');
    const bpp = b[15] || 2;
    const curveBuf = dv.getInt32(16, le);
    const label = cstr(b, 40, 32);
    const frames = version >= 2 ? Math.min(dv.getUint32(72, le) + 1, MAX_FRAMES + 1) : 1;
    const totalFrames = version >= 2 ? dv.getUint32(72, le) + 1 : 1;
    const H = 78;
    const dataType = dv.getInt32(H + 44, le);
    const curveRefCount = dv.getUint32(H + 64, le);
    const expSize = version === 3 ? 160 : 156;
    const impSize = version === 3 ? 136 : 132;
    const E1 = H + (version >= 2 ? 90 : 88);
    const I1 = E1 + 2 * expSize;
    const TB = I1 + 2 * impSize;
    const U = TB + 24;
    const C = U + 24;
    if (C + 30 > b.length || curveBuf <= 0 || curveBuf > b.length) throw new SignalError('TRUNCATED', 'curve');

    const scale = dv.getFloat64(E1, le), offset = dv.getFloat64(E1 + 8, le);
    const fmtCode = dv.getInt32(E1 + 72, le);
    const yUnits = cstr(b, E1 + 20, 20);
    const userScale = dv.getFloat64(E1 + 100, le);
    const dt = dv.getFloat64(I1, le), t0 = dv.getFloat64(I1 + 8, le);
    const xUnits = cstr(b, I1 + 20, 20);
    if (!(fmtCode >= 0 && fmtCode < TEK_SIZE.length)) throw new SignalError('UNSUPPORTED', `sample format ${fmtCode}`);
    const size = TEK_SIZE[fmtCode];

    const curveAt = (k: number) => (k === 0 ? C : curveBuf - (totalFrames - 1) * 54 + (totalFrames - 1) * 24 + (k - 1) * 30);
    const end0 = dv.getUint32(C + 26, le);
    const sample = (o: number): number => {
        switch (fmtCode) {
            case 0: return dv.getInt16(o, le);
            case 1: return dv.getInt32(o, le);
            case 2: return dv.getUint32(o, le);
            case 3: return Number(dv.getBigUint64(o, le));
            case 4: return dv.getFloat32(o, le);
            case 5: return dv.getFloat64(o, le);
            case 6: return b[o];
            default: return dv.getInt8(o);
        }
    };

    const metaFrom = curveBuf + end0 * totalFrames;
    const meta = tekMeta(b, Math.min(metaFrom, b.length), le);
    const digital = dataType === 6 || [...meta.keys()].some(k => /^d[0-7]$/.test(k));
    const iq = [...meta.keys()].some(k => k.startsWith('IQ_'));

    const series: Series[] = [];
    let points = 0;
    for (let k = 0; k < frames; k++) {
        const co = curveAt(k);
        if (co + 30 > b.length) break;
        const ds = dv.getUint32(co + 14, le), pe = dv.getUint32(co + 18, le);
        const base = curveBuf + k * end0;
        const start = base + ds;
        let n = Math.floor((pe - ds) / bpp);
        if (pe <= ds) n = Math.floor(dv.getUint32(C + 18, le) / bpp) - Math.floor(dv.getUint32(C + 14, le) / bpp);
        n = boundedCount(n, Math.floor((b.length - start) / size), MAX_POINTS);
        if (n <= 0) break;
        points = n;
        const step = strideFor(n);
        const prefix = totalFrames > 1 ? `frame ${k + 1}` : label || 'CH1';
        if (digital) {
            const names: string[] = [];
            for (let bit = 0; bit < 8; bit++) names.push(typeof meta.get(`d${bit}`) === 'string' && meta.get(`d${bit}`) ? `d${bit} ${meta.get(`d${bit}`)}` : `d${bit}`);
            const live = names.map((_, bit) => meta.has(`d${bit}`));
            const lines = live.some(Boolean) ? live : names.map(() => true);
            for (let bit = 0; bit < 8; bit++) {
                if (!lines[bit]) continue;
                const m = Math.ceil(n / step);
                const x = new Float64Array(m), y = new Float64Array(m);
                for (let i = 0, j = 0; i < n; i += step, j++) { x[j] = t0 + dt * i; y[j] = (b[start + i] >> bit) & 1; }
                series.push({ name: totalFrames > 1 ? `${prefix} ${names[bit]}` : names[bit], x, y });
            }
        } else if (iq) {
            const pairs = Math.floor(n / 2);
            const st = strideFor(pairs);
            const m = Math.ceil(pairs / st);
            for (const [name, lane] of [['I', 0], ['Q', 1]] as const) {
                const x = new Float64Array(m), y = new Float64Array(m);
                for (let i = 0, j = 0; i < pairs; i += st, j++) { x[j] = t0 + dt * i; y[j] = scale * sample(start + (2 * i + lane) * size) + offset; }
                series.push({ name: totalFrames > 1 ? `${prefix} ${name}` : name, x, y });
            }
            points = pairs;
        } else {
            const m = Math.ceil(n / step);
            const x = new Float64Array(m), y = new Float64Array(m);
            for (let i = 0, j = 0; i < n; i += step, j++) { x[j] = t0 + dt * i; y[j] = scale * sample(start + i * size) + offset; }
            series.push({ name: prefix, x, y });
        }
    }
    if (!series.length) throw new SignalError('EMPTY', 'no samples');

    const gmt = dv.getInt32(U + 20, le);
    const info: InfoRow[] = [
        ['Format', `Tektronix WFM#00${version} (${le ? 'little' : 'big'} endian)`], ['Label', label],
        ['Mode', digital ? 'digital lines' : iq ? 'I/Q' : 'analog'],
        ['Points', String(points)], ['Frames', String(totalFrames)],
        ['Sample interval', `${fmt(dt)} ${xUnits || 's'}`], ['Start', `${fmt(t0)} ${xUnits || 's'}`],
        ['Vertical scale', `${fmt(scale)} ${yUnits}/count`], ['Vertical offset', `${fmt(offset)} ${yUnits}`],
        ['Volts per division', userScale ? fmt(userScale) : ''], ['Sample format', `${TEK_FORMAT[fmtCode]} (${bpp} byte)`],
        ['Curves in file', String(curveRefCount)],
    ];
    if (gmt > 0) info.push(['Trigger time', new Date(gmt * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')]);
    for (const [k, v] of meta) info.push([k, typeof v === 'number' ? fmt(v) : v]);
    const notes: string[] = [];
    if (totalFrames > frames) notes.push(`first ${frames} of ${totalFrames} frames`);
    if (curveRefCount > 1) notes.push('only the first curve is drawn');
    return {
        kind: 'series', format: `Tektronix WFM#00${version}`, title: label || 'Tektronix waveform',
        select: series.length > 1 && totalFrames > 1 ? 'single' : 'overlay', series,
        xLabel: `time (${xUnits || 's'})`, yLabel: digital ? 'level' : yUnits, info: info.filter(r => r[1] !== ''), notes,
    };
}

// ───────────────────────── Rigol DS1000E / DS1000D ─────────────────────────

function parseRigolE(b: Uint8Array): SeriesDoc {
    if (b.length < 276) throw new SignalError('TRUNCATED', 'header');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const rollStop = dv.getUint32(20, true);
    const ch1Tmp = dv.getUint32(28, true);
    const ch2Tmp = dv.getUint32(232, true);
    const ch = [0, 1].map(i => {
        const c = 34 + 24 * i;
        const probe = dv.getFloat32(c + 10, true);
        const scaleMeasured = dv.getInt32(c + 18, true), shiftMeasured = dv.getInt16(c + 22, true);
        const voltScale = 1e-6 * scaleMeasured * probe / 25;
        return { enabled: b[c + 15] !== 0, inverted: b[c + 16] !== 0, probe, voltScale, voltOffset: shiftMeasured * voltScale, perDiv: 1e-6 * scaleMeasured * probe };
    });
    const timeOffset = 1e-12 * Number(dv.getBigInt64(112, true));
    const timeScale = 1e-12 * Number(dv.getBigInt64(104, true));
    const rate = dv.getFloat32(100, true);
    if (!(rate > 0) || !Number.isFinite(rate)) throw new SignalError('FORMAT', 'sample rate');
    const spp = 1 / rate;
    const skip = rollStop === 0 ? 0 : rollStop + 2;
    // A DS1000D carries a logic-analyzer block (its enabled-channel mask is set); its codes centre on 127, the E's on 125.
    const isD = dv.getUint16(122, true) !== 0;
    const mid = isD ? 127 : 125;
    const depth1 = ch1Tmp;
    const depth2 = ch[1].enabled && ch2Tmp === 0 ? ch1Tmp : ch2Tmp;
    const series: Series[] = [];
    let pos = 276;
    const depths = [depth1, depth2];
    const info: InfoRow[] = [['Format', isD ? 'Rigol DS1000D' : 'Rigol DS1000E'], ['Sample rate', `${fmt(rate)} Hz`], ['Time base', `${fmt(timeScale)} s/div`], ['Time offset', `${fmt(timeOffset)} s`]];
    for (let i = 0; i < 2; i++) {
        if (!ch[i].enabled) continue;
        const n = boundedCount(depths[i] - skip, b.length - pos, MAX_POINTS);
        const step = strideFor(n);
        const m = Math.ceil(n / step);
        const x = new Float64Array(m), y = new Float64Array(m);
        const start = timeOffset - depths[i] * spp / 2;
        for (let k = 0, j = 0; k < n; k += step, j++) {
            x[j] = start + k * spp;
            y[j] = ch[i].voltScale * (mid - b[pos + k]) - ch[i].voltOffset;
        }
        series.push({ name: `CH${i + 1}`, x, y });
        info.push([`CH${i + 1}`, `${fmt(ch[i].perDiv)} V/div, probe ${fmt(ch[i].probe)}x${ch[i].inverted ? ', inverted' : ''}, ${n} points`]);
        pos += n + skip;
    }
    if (!series.length) throw new SignalError('EMPTY', 'no enabled channel');
    return { kind: 'series', format: isD ? 'Rigol DS1000D' : 'Rigol DS1000E', title: 'Rigol DS1000 waveform', select: 'overlay', series, xLabel: 'time (s)', yLabel: 'V', info, notes: [] };
}

// ───────────────────────── Rigol DS1000Z ─────────────────────────

const Z_PROBE = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

function parseRigolZ(b: Uint8Array): SeriesDoc {
    if (b.length < 276) throw new SignalError('TRUNCATED', 'header');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const model = cstr(b, 8, 20), firmware = cstr(b, 28, 20);
    const psPerDiv = Number(dv.getBigUint64(64, true));
    const psOffset = Number(dv.getBigInt64(72, true));
    const mask = b[88];
    const enabled = [0, 1, 2, 3].map(i => (mask & (1 << i)) !== 0);
    const depth = dv.getUint32(116, true);
    const rate = dv.getFloat32(120, true) * 1e9;
    if (!(rate > 0) || !Number.isFinite(rate)) throw new SignalError('FORMAT', 'sample rate');
    const count = enabled.filter(Boolean).length;
    const total = count === 0 ? 1 : count;
    const stride = total === 3 ? 4 : total;
    const hSize = dv.getUint32(256, true), hOff = dv.getUint32(260, true);
    const dataStart = hOff + hSize;
    const pointsAll = Math.floor(depth / stride);
    const points = boundedCount(pointsAll, Math.floor((b.length - dataStart) / stride), Number.MAX_SAFE_INTEGER);
    if (dataStart > b.length || points <= 0) throw new SignalError('TRUNCATED', 'samples');
    const spp = 1 / rate;
    const timeOffset = psOffset * 1e-12;
    const sp3 = firmware === '00.04.04.SP3' && total === 2;
    const series: Series[] = [];
    const info: InfoRow[] = [['Format', 'Rigol DS1000Z'], ['Model', model], ['Firmware', firmware], ['Sample rate', `${fmt(rate)} Hz`], ['Memory depth', String(depth)], ['Time base', `${fmt(psPerDiv * 1e-12)} s/div`], ['Time offset', `${fmt(timeOffset)} s`]];
    const step = strideFor(points);
    const m = Math.ceil(points / step);
    for (let c = 0; c < 4; c++) {
        if (!enabled[c]) continue;
        const o = 124 + 28 * c;
        const scale = dv.getFloat32(o + 8, true), shift = dv.getFloat32(o + 12, true);
        const inverted = b[o + 16] !== 0;
        const probe = Z_PROBE[b[o + 4]] ?? 1000;
        const perDiv = inverted ? -scale : scale;
        const bias = sp3 ? (shift < 0 ? perDiv / 5 : 0) : perDiv;
        // 25 counts per division: the scope's own CSV steps by scale / 25 per count. The vertical offset
        // keeps RigolWFM's bias (one division); it is only approximate (see the note below).
        const yScale = perDiv / 25, yOffset = shift - bias;
        let lane = 0;
        if (stride === 2) lane = enabled.slice(0, c).some(Boolean) ? 0 : 1;
        else if (stride === 4) lane = 4 - (c + 1);
        const x = new Float64Array(m), y = new Float64Array(m);
        const start = timeOffset - points * spp / 2;
        for (let k = 0, j = 0; k < points; k += step, j++) {
            x[j] = start + k * spp;
            y[j] = yScale * (u8(b, dataStart + k * stride + lane) - 127) - yOffset;
        }
        series.push({ name: `CH${c + 1}`, x, y });
        info.push([`CH${c + 1}`, `${fmt(Math.abs(scale))} V/div, probe ${fmt(probe)}x${inverted ? ', inverted' : ''}`]);
    }
    if (!series.length) throw new SignalError('EMPTY', 'no enabled channel');
    const notes = [...(step > 1 ? [`every ${step}th of ${points} points drawn`] : []), 'vertical offset is approximate'];
    return { kind: 'series', format: 'Rigol DS1000Z', title: model || 'Rigol DS1000Z waveform', select: 'overlay', series, xLabel: 'time (s)', yLabel: 'V', info: info.filter(r => r[1] !== ''), notes };
}
