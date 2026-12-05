// Thermo / Galactic GRAMS SPC (.spc): the new format (version byte 0x4B little
// endian, 0x4C big endian) and the old one (0x4D). `.spc` is also the SNES
// music format, which starts with "SNES-SPC700"; `looksLikeGramsSpc` tells
// them apart for the registry's sniff.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, cstr, fmt, type InfoRow, type Series, type SeriesDoc } from './types';

export function looksLikeGramsSpc(head: Uint8Array): boolean {
    if (head.length < 32) return false;
    // "SNES-SPC700 Sound File Data" belongs to the FM-sound viewer.
    if (head[0] === 0x53 && head[1] === 0x4e && head[2] === 0x45 && head[3] === 0x53) return false;
    const v = head[1];
    if (v !== 0x4b && v !== 0x4c && v !== 0x4d) return false;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (v === 0x4d) {
        const npts = dv.getFloat32(4, true);
        return npts >= 0 && npts < 1e8 && head.length >= 256;
    }
    if (head.length < 512) return false;
    const le = v === 0x4b;
    const npts = dv.getInt32(4, le), nsub = dv.getInt32(24, le);
    return npts >= 0 && npts < 1e8 && nsub >= 0 && nsub < 1e7;
}

const X_TYPES = ['Arbitrary', 'Wavenumber (cm⁻¹)', 'Micrometers (µm)', 'Nanometers (nm)', 'Seconds', 'Minutes', 'Hertz (Hz)', 'Kilohertz (kHz)', 'Megahertz (MHz)', 'm/z', 'ppm', 'Days', 'Years', 'Raman shift (cm⁻¹)', 'eV', '', 'Diode number', 'Channel', 'Degrees', 'Temperature (°F)', 'Temperature (°C)', 'Temperature (K)', 'Data points', 'Milliseconds', 'Microseconds', 'Nanoseconds', 'GHz', 'cm', 'm', 'mm', 'Hours'];
const Y_TYPES = ['Arbitrary intensity', 'Interferogram', 'Absorbance', 'Kubelka-Munk', 'Counts', 'Volts', 'Degrees', 'Milliamps', 'Millimeters', 'Millivolts', 'Log(1/R)', 'Percent', 'Intensity', 'Relative intensity', 'Energy', '', 'Decibel', '', '', 'Temperature (°F)', 'Temperature (°C)', 'Temperature (K)', 'Refractive index', 'Extinction coeff.', 'Real', 'Imaginary', 'Complex'];
const Y_TYPES_HI = ['Transmittance', 'Reflectance', 'Single beam', 'Emission'];
const EXPERIMENTS = ['General', 'Gas chromatogram', 'General chromatogram', 'HPLC', 'FT-IR / FT-NIR / FT-Raman', 'NIR', 'UV-VIS', 'X-ray diffraction', 'Mass spectrum', 'NMR', 'Raman', 'Fluorescence', 'Atomic', 'Chromatography diode array'];

interface Sub { x: ArrayLike<number> | null; y: Float64Array }

function readY(dv: DataView, pos: number, n: number, mode: 'float' | 'i16' | 'i32' | 'old', exp: number, le: boolean): { y: Float64Array; end: number } {
    const y = new Float64Array(n);
    if (mode === 'float') {
        for (let i = 0; i < n; i++) y[i] = dv.getFloat32(pos + i * 4, le);
        return { y, end: pos + n * 4 };
    }
    if (mode === 'i16') {
        const k = 2 ** (exp - 16);
        for (let i = 0; i < n; i++) y[i] = dv.getInt16(pos + i * 2, le) * k;
        return { y, end: pos + n * 2 };
    }
    if (mode === 'old') {
        // Old format: the two 16-bit halves of each 32-bit word are swapped, each half big endian.
        const k = 2 ** (exp - 32);
        for (let i = 0; i < n; i++) {
            const p = pos + i * 4;
            y[i] = ((dv.getUint8(p + 1) << 24) | (dv.getUint8(p) << 16) | (dv.getUint8(p + 3) << 8) | dv.getUint8(p + 2)) * k;
        }
        return { y, end: pos + n * 4 };
    }
    const k = 2 ** (exp - 32);
    for (let i = 0; i < n; i++) y[i] = dv.getInt32(pos + i * 4, le) * k;
    return { y, end: pos + n * 4 };
}

export function parseSpc(b: Uint8Array, filename: string): SeriesDoc {
    if (!looksLikeGramsSpc(b)) throw new SignalError('FORMAT', 'not GRAMS SPC');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const ver = b[1];
    const flags = b[0];
    const tsprec = (flags & 1) !== 0, tmulti = (flags & 4) !== 0, talabs = (flags & 32) !== 0, txyxys = (flags & 64) !== 0, txvals = (flags & 128) !== 0;
    const subs: Sub[] = [];
    const notes: string[] = [];
    let xType: number, yType: number, first: number, last: number, npts: number, nsub: number, comment: string, catxt: string;
    let experiment = 0;
    let when = '';

    if (ver === 0x4d) {
        const le = true;
        npts = Math.floor(dv.getFloat32(4, le));
        first = dv.getFloat32(8, le);
        last = dv.getFloat32(12, le);
        xType = b[16];
        yType = b[17];
        const gexp = dv.getUint16(2, le);
        comment = cstr(b, 64, 130);
        catxt = cstr(b, 194, 30);
        const year = dv.getUint16(18, le);
        if (year) when = `${year & 0x0fff}-${String(b[20]).padStart(2, '0')}-${String(b[21]).padStart(2, '0')}`;
        let pos = 224;
        for (;;) {
            if (pos + 32 > b.length || subs.length >= 4096) break;
            const subexp = b[pos + 1];
            const subnpts = dv.getInt32(pos + 16, le);
            const pts = subnpts > 0 ? subnpts : npts;
            const n = boundedCount(pts, Math.floor((b.length - pos - 32) / 4), 8_000_000);
            if (n === 0) break;
            let p = pos + 32;
            let x: Float64Array | null = null;
            if (txyxys) {
                const ex = subexp > 0 && subexp < 128 ? subexp : gexp;
                x = new Float64Array(n);
                for (let i = 0; i < n; i++) x[i] = dv.getInt32(p + i * 4, le) * 2 ** (ex - 32);
                p += n * 4;
            }
            const isFloat = subexp === 128;
            const ex = subexp > 0 && subexp < 128 ? subexp : gexp;
            if (p + n * 4 > b.length) break;
            const r = readY(dv, p, n, isFloat ? 'float' : 'old', ex, le);
            subs.push({ x, y: r.y });
            pos = r.end;
            if (pos >= b.length) break;
        }
        nsub = subs.length;
        npts = subs[0]?.y.length ?? npts;
    } else {
        const le = ver === 0x4b;
        const fexp = b[3];
        npts = dv.getInt32(4, le);
        first = dv.getFloat64(8, le);
        last = dv.getFloat64(16, le);
        nsub = dv.getInt32(24, le);
        xType = b[28];
        yType = b[29];
        experiment = b[2];
        const d = dv.getUint32(32, le);
        if (d) when = `${d >>> 20}-${String((d >>> 16) & 15).padStart(2, '0')}-${String((d >>> 11) & 31).padStart(2, '0')} ${String((d >>> 6) & 31).padStart(2, '0')}:${String(d & 63).padStart(2, '0')}`;
        comment = cstr(b, 88, 130);
        catxt = b.slice(218, 248).reduce((s, c) => s + (c === 0 ? '\0' : String.fromCharCode(c)), '');
        let pos = 512;
        let gx: Float64Array | null = null;
        if (txvals && !txyxys) {
            const n = boundedCount(npts, Math.floor((b.length - pos) / 4), 8_000_000);
            gx = new Float64Array(n);
            for (let i = 0; i < n; i++) gx[i] = dv.getFloat32(pos + i * 4, le);
            pos += n * 4;
        }
        const total = boundedCount(nsub, 1_000_000, 4096);
        for (let s = 0; s < Math.max(1, total); s++) {
            if (pos + 32 > b.length) break;
            const subexp = b[pos + 1];
            const subnpts = dv.getInt32(pos + 16, le);
            const pts = txyxys && subnpts > 0 ? subnpts : npts;
            const n = boundedCount(pts, Math.floor((b.length - pos - 32) / 2), 8_000_000);
            if (n === 0) break;
            let p = pos + 32;
            const floating = fexp === 128 || (fexp === 0 && subexp === 128);
            let ex = tmulti ? subexp : fexp;
            if (!(ex > 0 && ex < 128)) ex = fexp > 0 && fexp < 128 ? fexp : 0;
            const w = floating || !tsprec ? 4 : 2;
            let x: ArrayLike<number> | null = gx;
            if (txyxys) {
                if (p + n * 4 > b.length) break;
                const xs = new Float64Array(n);
                for (let i = 0; i < n; i++) xs[i] = dv.getInt32(p + i * 4, le) * 2 ** (ex - 32);
                x = xs;
                p += n * 4;
            }
            if (p + n * w > b.length) { notes.push('truncated'); break; }
            const r = readY(dv, p, n, floating ? 'float' : tsprec ? 'i16' : 'i32', ex, le);
            subs.push({ x, y: r.y });
            pos = r.end;
        }
    }
    if (!subs.length) throw new SignalError('EMPTY', 'no subfiles');

    const labels = talabs ? catxt.split('\0') : [];
    const xName = labels[0] || X_TYPES[xType & 0x7f] || X_TYPES[0];
    const yName = labels[1] || (yType < Y_TYPES.length ? Y_TYPES[yType] : yType >= 128 && yType < 132 ? Y_TYPES_HI[yType - 128] : '') || 'y';
    const series: Series[] = subs.slice(0, 128).map((s, i) => {
        const n = s.y.length;
        let x = s.x;
        if (!x) {
            const gen = new Float64Array(n);
            const dx = n > 1 ? (last - first) / (n - 1) : 0;
            for (let k = 0; k < n; k++) gen[k] = first + k * dx;
            x = gen;
        }
        return { name: subs.length > 1 ? `#${i + 1}` : filename, colorIndex: i, x, y: s.y };
    });
    const info: InfoRow[] = [['Format', `GRAMS SPC (${ver === 0x4b ? 'new' : ver === 0x4c ? 'new, big endian' : 'old'})`]];
    if (comment) info.push(['Comment', comment]);
    if (when) info.push(['Date', when]);
    if (ver !== 0x4d) info.push(['Experiment', EXPERIMENTS[experiment] ?? String(experiment)]);
    info.push(['X axis', xName], ['Y axis', yName], ['Points', String(series[0].y.length)], ['Subfiles', String(nsub)]);
    info.push(['X range', `${fmt(first)} – ${fmt(last)}`]);
    const xl = xName.toLowerCase();
    return {
        kind: 'series', format: 'SPC', title: filename, series, select: series.length > 1 ? 'single' : 'overlay',
        xLabel: xName, yLabel: yName, xReverse: xl.includes('cm') && (xType === 1 || xType === 13), info, notes,
    };
}
