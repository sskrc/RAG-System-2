// Seismic waveforms: miniSEED 2 and 3 (.mseed .miniseed .seed .mseed3), SAC (.sac) and
// SEG-Y (.segy .sgy). miniSEED decodes Steim-1 / Steim-2 (and plain int16,
// int32, float32, float64) per channel; SEG-Y keeps IBM floats and the
// EBCDIC text header.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, cstr, fmt, latin1, type InfoRow, type Series, type SegyDoc, type SeriesDoc } from './types';

/* ───────────────────────── miniSEED ───────────────────────── */

const MAX_MSEED_SAMPLES = 6_000_000;

/** miniSEED 3 starts `MS` 3. */
const isMiniSeed3 = (head: Uint8Array): boolean => head.length >= 40 && head[0] === 0x4d && head[1] === 0x53 && head[2] === 3;

function looksLikeMiniSeed(head: Uint8Array): boolean {
    if (head.length < 48) return false;
    // sequence number: six ASCII digits (or spaces), then the quality indicator.
    for (let i = 0; i < 6; i++) if (!(head[i] === 0x20 || head[i] === 0 || (head[i] >= 0x30 && head[i] <= 0x39))) return false;
    return 'DRQMVAST'.includes(String.fromCharCode(head[6]));
}

function steimDecode(dv: DataView, start: number, end: number, version: 1 | 2, le: boolean, nSamples: number): number[] {
    const out: number[] = [];
    const diffs: number[] = [];
    let x0 = 0;
    const frames = Math.floor((end - start) / 64);
    for (let f = 0; f < frames; f++) {
        const base = start + f * 64;
        const nib = dv.getUint32(base, le);
        for (let w = 1; w < 16; w++) {
            const code = (nib >>> (30 - 2 * w)) & 3;
            const word = dv.getUint32(base + 4 * w, le);
            const sword = word | 0;
            if (f === 0 && w === 1) { x0 = sword; continue; }
            if (f === 0 && w === 2) continue; // reverse integration constant
            if (code === 0) continue;
            if (version === 1) {
                if (code === 1) for (let k = 3; k >= 0; k--) diffs.push((word >>> (8 * k)) << 24 >> 24);
                else if (code === 2) for (let k = 1; k >= 0; k--) diffs.push((word >>> (16 * k)) << 16 >> 16);
                else diffs.push(sword);
            } else if (code === 1) {
                for (let k = 3; k >= 0; k--) diffs.push((word >>> (8 * k)) << 24 >> 24);
            } else {
                const dnib = word >>> 30;
                const body = word & 0x3fffffff;
                if (code === 2) {
                    if (dnib === 1) diffs.push((body << 2) >> 2);
                    else if (dnib === 2) for (let k = 1; k >= 0; k--) diffs.push(((body >>> (15 * k)) & 0x7fff) << 17 >> 17);
                    else if (dnib === 3) for (let k = 2; k >= 0; k--) diffs.push(((body >>> (10 * k)) & 0x3ff) << 22 >> 22);
                } else if (dnib === 0) {
                    for (let k = 4; k >= 0; k--) diffs.push(((body >>> (6 * k)) & 0x3f) << 26 >> 26);
                } else if (dnib === 1) {
                    for (let k = 5; k >= 0; k--) diffs.push(((body >>> (5 * k)) & 0x1f) << 27 >> 27);
                } else if (dnib === 2) {
                    for (let k = 6; k >= 0; k--) diffs.push(((body >>> (4 * k)) & 0xf) << 28 >> 28);
                }
            }
        }
        if (diffs.length >= nSamples) break;
    }
    let acc = x0;
    for (let i = 0; i < Math.min(diffs.length, nSamples); i++) {
        // diffs[0] relates to the previous record; X0 is the first sample.
        if (i > 0) acc += diffs[i];
        out.push(acc);
    }
    return out;
}

function sampleRate(f: number, m: number): number {
    if (f === 0) return 0;
    if (f > 0 && m > 0) return f * m;
    if (f > 0 && m < 0) return -f / m;
    if (f < 0 && m > 0) return -m / f;
    return 1 / (f * m);
}

interface Chan {
    id: string;
    rate: number;
    start: number;
    t: number[];
    v: number[];
    records: number;
    encoding: number;
    lastEnd: number;
}

export function parseMiniSeed(b: Uint8Array, filename: string): SeriesDoc {
    if (isMiniSeed3(b)) return parseMiniSeed3(b, filename);
    if (!looksLikeMiniSeed(b)) throw new SignalError('FORMAT', 'not miniSEED');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const chans = new Map<string, Chan>();
    const notes: string[] = [];
    let pos = 0;
    let recLenGuess = 0;
    let total = 0;
    let skipped = 0;
    let unsupported = 0;
    let nrec = 0;
    while (pos + 48 <= b.length && total < MAX_MSEED_SAMPLES && nrec < 400_000) {
        if (!looksLikeMiniSeed(b.subarray(pos, pos + 48))) {
            // Resynchronise on the next plausible record start.
            if (recLenGuess) { pos += recLenGuess; skipped++; continue; }
            pos += 512; skipped++; continue;
        }
        const yearBE = dv.getUint16(pos + 20, false);
        const le = !(yearBE >= 1900 && yearBE <= 2200);
        const g16 = (o: number) => dv.getUint16(pos + o, le);
        const gi16 = (o: number) => dv.getInt16(pos + o, le);
        const year = g16(20), doy = g16(22);
        const nsamp = g16(30);
        const rate = sampleRate(gi16(32), gi16(34));
        const dataOff = g16(44);
        let blk = g16(46);
        let encoding = -1, wordBE = !le, recLen = 0;
        for (let guard = 0; blk > 0 && guard < 32 && pos + blk + 8 <= b.length; guard++) {
            const type = g16(blk), next = g16(blk + 2);
            if (type === 1000) { encoding = b[pos + blk + 4]; wordBE = b[pos + blk + 5] === 1; recLen = 2 ** b[pos + blk + 6]; }
            if (type === 100 && rate === 0) { /* actual sample rate float; unused */ }
            if (!next || next <= blk) break;
            blk = next;
        }
        if (!recLen || recLen < 128 || recLen > 1 << 20) recLen = recLenGuess || 512;
        recLenGuess = recLen;
        const quality = String.fromCharCode(b[pos + 6]);
        const station = cstr(b, pos + 8, 5), loc = cstr(b, pos + 13, 2), cha = cstr(b, pos + 15, 3), net = cstr(b, pos + 18, 2);
        const id = `${net}.${station}.${loc}.${cha}`;
        const end = Math.min(b.length, pos + recLen);
        nrec++;
        if ('DRQM'.includes(quality) && nsamp > 0 && dataOff >= 48 && dataOff < recLen) {
            // BTIME: year, day of year, h, m, s, unused, 0.0001 s
            const sec = b[pos + 24] * 3600 + b[pos + 25] * 60 + b[pos + 26] + g16(28) / 10000;
            const days = Date.UTC(year, 0, 1) / 86400000 + (doy - 1);
            const startT = days * 86400 + sec + dv.getInt32(pos + 40, le) / 10000 * ((b[pos + 36] & 2) === 0 ? 1 : 0);
            let vals: number[] | null = null;
            const n = Math.min(nsamp, MAX_MSEED_SAMPLES - total);
            const wle = !wordBE;
            const dstart = pos + dataOff;
            try {
                if (encoding === 10 || encoding === 11) vals = steimDecode(dv, dstart, end, encoding === 10 ? 1 : 2, wle, n);
                else if (encoding === 1 || encoding === 0 + 100) {
                    vals = []; for (let i = 0; i < n && dstart + 2 * i + 2 <= end; i++) vals.push(dv.getInt16(dstart + 2 * i, wle));
                } else if (encoding === 3) {
                    vals = []; for (let i = 0; i < n && dstart + 4 * i + 4 <= end; i++) vals.push(dv.getInt32(dstart + 4 * i, wle));
                } else if (encoding === 4) {
                    vals = []; for (let i = 0; i < n && dstart + 4 * i + 4 <= end; i++) vals.push(dv.getFloat32(dstart + 4 * i, wle));
                } else if (encoding === 5) {
                    vals = []; for (let i = 0; i < n && dstart + 8 * i + 8 <= end; i++) vals.push(dv.getFloat64(dstart + 8 * i, wle));
                }
            } catch { vals = null; }
            if (!vals) { unsupported++; } else {
                let c = chans.get(id);
                if (!c) { c = { id, rate, start: startT, t: [], v: [], records: 0, encoding, lastEnd: startT }; chans.set(id, c); }
                const dt = rate > 0 ? 1 / rate : 1;
                // A gap or overlap breaks the line (NaN between segments).
                if (c.records > 0 && Math.abs(startT - c.lastEnd) > dt * 1.5) { c.t.push((startT - dt / 2) - c.start); c.v.push(NaN); }
                for (let i = 0; i < vals.length; i++) { c.t.push(startT - c.start + i * dt); c.v.push(vals[i]); }
                c.lastEnd = startT + vals.length * dt;
                c.records++;
                total += vals.length;
            }
        }
        pos += recLen;
    }
    if (skipped) notes.push(`skipped blocks: ${skipped}`);
    return miniSeedDoc(chans, { filename, version: 2, nrec, unsupported, total, notes });
}

function miniSeedDoc(
    chans: Map<string, Chan>, o: { filename: string; version: 2 | 3; nrec: number; unsupported: number; total: number; notes: string[] },
): SeriesDoc {
    const { filename, nrec, unsupported, total, notes } = o;
    if (!chans.size) throw new SignalError(unsupported ? 'UNSUPPORTED' : 'EMPTY', unsupported ? 'encoding' : 'no data records');
    if (unsupported) notes.push(`records with an unsupported encoding: ${unsupported}`);
    if (total >= MAX_MSEED_SAMPLES) notes.push('sample limit reached');

    const list = [...chans.values()];
    const series: Series[] = list.map((c, i) => ({ name: c.id, colorIndex: i, x: c.t, y: c.v }));
    const info: InfoRow[] = [['Format', `miniSEED ${o.version}`], ['Channels', String(list.length)], ['Records', String(nrec)]];
    for (const c of list) {
        const t0 = new Date(c.start * 1000).toISOString().replace('T', ' ').replace('Z', ' UTC');
        info.push([c.id, `${t0} · ${fmt(c.rate)} Hz · ${c.v.filter(x => !Number.isNaN(x)).length} samples · ${encodingName(c.encoding)}`]);
    }
    return {
        kind: 'series', format: 'miniSEED', title: filename, series, select: 'single', xLabel: 'time (s)', yLabel: 'counts', info, notes,
    };
}

/** miniSEED 3: a 40-byte little-endian header, the source id, JSON extra headers, then the payload (Steim words are big-endian). */
function parseMiniSeed3(b: Uint8Array, filename: string): SeriesDoc {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const chans = new Map<string, Chan>();
    const notes: string[] = [];
    let pos = 0, total = 0, unsupported = 0, nrec = 0;
    while (pos + 40 <= b.length && total < MAX_MSEED_SAMPLES && nrec < 400_000) {
        if (b[pos] !== 0x4d || b[pos + 1] !== 0x53 || b[pos + 2] !== 3) { notes.push('stopped at a block that is not a record'); break; }
        const nsec = dv.getUint32(pos + 4, true), year = dv.getUint16(pos + 8, true), doy = dv.getUint16(pos + 10, true);
        const encoding = b[pos + 15];
        const rateField = dv.getFloat64(pos + 16, true);
        const nsamp = dv.getUint32(pos + 24, true);
        const sidLen = b[pos + 33], extraLen = dv.getUint16(pos + 34, true), dataLen = dv.getUint32(pos + 36, true);
        const dataAt = pos + 40 + sidLen + extraLen;
        if (dataAt + dataLen > b.length) { notes.push('cut short'); break; }
        const id = new TextDecoder().decode(b.subarray(pos + 40, pos + 40 + sidLen)).replace(/^FDSN:/, '');
        const rate = rateField >= 0 ? rateField : rateField === 0 ? 0 : -1 / rateField;
        const startT = (Date.UTC(year, 0, 1) / 86400000 + (doy - 1)) * 86400 + b[pos + 12] * 3600 + b[pos + 13] * 60 + b[pos + 14] + nsec / 1e9;
        nrec++;
        const n = Math.min(nsamp, MAX_MSEED_SAMPLES - total);
        let vals: number[] | null = null;
        try {
            const end = dataAt + dataLen;
            if (encoding === 10 || encoding === 11) vals = steimDecode(dv, dataAt, end, encoding === 10 ? 1 : 2, false, n);
            else if (encoding === 1) { vals = []; for (let i = 0; i < n && dataAt + 2 * i + 2 <= end; i++) vals.push(dv.getInt16(dataAt + 2 * i, true)); }
            else if (encoding === 3) { vals = []; for (let i = 0; i < n && dataAt + 4 * i + 4 <= end; i++) vals.push(dv.getInt32(dataAt + 4 * i, true)); }
            else if (encoding === 4) { vals = []; for (let i = 0; i < n && dataAt + 4 * i + 4 <= end; i++) vals.push(dv.getFloat32(dataAt + 4 * i, true)); }
            else if (encoding === 5) { vals = []; for (let i = 0; i < n && dataAt + 8 * i + 8 <= end; i++) vals.push(dv.getFloat64(dataAt + 8 * i, true)); }
        } catch { vals = null; }
        if (nsamp > 0 && encoding !== 0) {
            if (!vals) unsupported++;
            else {
                let c = chans.get(id);
                if (!c) { c = { id, rate, start: startT, t: [], v: [], records: 0, encoding, lastEnd: startT }; chans.set(id, c); }
                const dt = rate > 0 ? 1 / rate : 1;
                if (c.records > 0 && Math.abs(startT - c.lastEnd) > dt * 1.5) { c.t.push((startT - dt / 2) - c.start); c.v.push(NaN); }
                for (let i = 0; i < vals.length; i++) { c.t.push(startT - c.start + i * dt); c.v.push(vals[i]); }
                c.lastEnd = startT + vals.length * dt;
                c.records++;
                total += vals.length;
            }
        }
        pos = dataAt + dataLen;
    }
    return miniSeedDoc(chans, { filename, version: 3, nrec, unsupported, total, notes });
}

function encodingName(e: number): string {
    return ({ 0: 'ASCII', 1: 'int16', 3: 'int32', 4: 'float32', 5: 'float64', 10: 'Steim-1', 11: 'Steim-2' } as Record<number, string>)[e] ?? `encoding ${e}`;
}

/* ───────────────────────── SAC ───────────────────────── */

const IFTYPE = ['', 'time series', 'spectral (real/imag)', 'spectral (amp/phase)', 'general XY', 'volume'];

/** The alphanumeric SAC form (text lines of 5 values) as the binary layout. */
function sacAsciiToBinary(b: Uint8Array): Uint8Array | null {
    const lines = latin1(b, 0, Math.min(b.length, MAX_MSEED_SAMPLES * 16)).split(/\r\n|\r|\n/);
    if (lines.length < 30) return null;
    const nums = (from: number, count: number) => lines.slice(from, from + count).join(' ').trim().split(/\s+/).map(Number);
    const floats = nums(0, 14), ints = nums(14, 8);
    if (floats.length !== 70 || ints.length !== 40 || [...floats, ...ints].some(v => Number.isNaN(v))) return null;
    const data = lines.slice(30).join(' ').trim().split(/\s+/).filter(Boolean).map(Number);
    const out = new Uint8Array(632 + data.length * 4);
    const dv = new DataView(out.buffer);
    floats.forEach((v, i) => dv.setFloat32(i * 4, v, true));
    ints.forEach((v, i) => dv.setInt32(280 + i * 4, v, true));
    for (let l = 0; l < 8; l++) {
        const text = (lines[22 + l] ?? '').padEnd(24, ' ');
        for (let k = 0; k < 24; k++) out[440 + l * 24 + k] = text.charCodeAt(k) & 0xff;
    }
    data.forEach((v, i) => dv.setFloat32(632 + i * 4, v, true));
    return out;
}

export function parseSac(input: Uint8Array, filename: string): SeriesDoc {
    let b = input;
    if (b.length > 30 && b[0] === 0x20 && /^\s*-?\d/.test(latin1(b, 0, 16))) b = sacAsciiToBinary(b) ?? b;
    if (b.length < 632) throw new SignalError('TRUNCATED', 'SAC header');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    // NVHDR (word 76) is 6 or 7; the byte order that makes it so is the file's.
    let le = false;
    let nvhdr = dv.getInt32(304, false);
    if (!(nvhdr >= 1 && nvhdr <= 9)) { le = true; nvhdr = dv.getInt32(304, true); }
    if (!(nvhdr >= 1 && nvhdr <= 9)) throw new SignalError('FORMAT', 'not SAC');
    const f = (w: number) => dv.getFloat32(w * 4, le);
    const iw = (w: number) => dv.getInt32(w * 4, le);
    const delta = f(0), begin = f(5);
    const npts = iw(79), ftype = iw(85);
    const even = iw(105) !== 0;
    const n = boundedCount(npts, Math.floor((b.length - 632) / 4 / (ftype === 1 && even ? 1 : 2)), MAX_MSEED_SAMPLES);
    if (n === 0) throw new SignalError('EMPTY', 'no samples');
    const arr = (idx: number) => {
        const out = new Float64Array(n);
        const at = 632 + idx * npts * 4;
        for (let i = 0; i < n; i++) out[i] = dv.getFloat32(at + 4 * i, le);
        return out;
    };
    const kstnm = cstr(b, 440, 8), kcmpnm = cstr(b, 600, 8), knetwk = cstr(b, 608, 8), kevnm = cstr(b, 448, 16);
    const series: Series[] = [];
    let xLabel = 'time (s)';
    const yLabel = 'amplitude';
    const first = arr(0);
    const evenX = (): Float64Array => { const x = new Float64Array(n); for (let i = 0; i < n; i++) x[i] = begin + i * delta; return x; };
    if (ftype === 1 || ftype === 0) {
        const x = even ? evenX() : (() => arr(1))();
        series.push({ name: [knetwk, kstnm, kcmpnm].filter(s => s && s !== '-12345').join('.') || filename, colorIndex: 0, x, y: first });
    } else if (ftype === 4 && !even) {
        series.push({ name: filename, colorIndex: 0, x: arr(1), y: first });
        xLabel = 'x';
    } else if (ftype === 2 || ftype === 3) {
        const x = evenX();
        series.push({ name: ftype === 2 ? 'real' : 'amplitude', colorIndex: 0, x, y: first }, { name: ftype === 2 ? 'imaginary' : 'phase', colorIndex: 1, x, y: arr(1) });
        xLabel = 'frequency (Hz)';
    } else {
        series.push({ name: filename, colorIndex: 0, x: evenX(), y: first });
    }
    const stamp = (() => {
        const y = iw(70), d = iw(71);
        if (y < 1900 || y > 2200 || d < 1) return '';
        const t = Date.UTC(y, 0, 1) + (d - 1) * 86400000 + (iw(72) * 3600 + iw(73) * 60 + iw(74)) * 1000 + iw(75);
        return new Date(t).toISOString().replace('T', ' ').replace('Z', ' UTC');
    })();
    const info: InfoRow[] = [['Format', `SAC (header v${nvhdr}, ${le ? 'little' : 'big'} endian)`], ['Type', IFTYPE[ftype] ?? String(ftype)]];
    if (knetwk && knetwk !== '-12345') info.push(['Network', knetwk]);
    if (kstnm && kstnm !== '-12345') info.push(['Station', kstnm]);
    if (kcmpnm && kcmpnm !== '-12345') info.push(['Component', kcmpnm]);
    if (kevnm && kevnm !== '-12345') info.push(['Event', kevnm]);
    if (stamp) info.push(['Reference time', stamp]);
    info.push(['Samples', String(npts)], ['Sampling interval (s)', fmt(delta)], ['Begin (s)', fmt(begin)], ['End (s)', fmt(f(6))]);
    const geo = (label: string, w: number) => { const v = f(w); if (v !== -12345 && Number.isFinite(v)) info.push([label, fmt(v)]); };
    geo('Station latitude', 31); geo('Station longitude', 32); geo('Station elevation (m)', 33);
    geo('Event latitude', 35); geo('Event longitude', 36); geo('Event depth (km)', 38); geo('Magnitude', 39);
    geo('Distance (km)', 50); geo('Azimuth', 51); geo('Back azimuth', 52);
    geo('Component azimuth', 57); geo('Component incidence', 58);
    const picks: [string, number][] = [['O', 7], ['A', 8], ...Array.from({ length: 10 }, (_, i) => [`T${i}`, 10 + i] as [string, number])];
    for (const [k, w] of picks) { const v = f(w); if (v !== -12345 && Number.isFinite(v)) info.push([`Pick ${k} (s)`, fmt(v)]); }
    return { kind: 'series', format: 'SAC', title: filename, series, select: 'overlay', xLabel, yLabel, info, notes: [] };
}

/* ───────────────────────── SEG-Y ───────────────────────── */

const EBCDIC_PUNCT: Record<number, string> = {
    0x40: ' ', 0x4a: '¢', 0x4b: '.', 0x4c: '<', 0x4d: '(', 0x4e: '+', 0x4f: '|', 0x50: '&', 0x5a: '!', 0x5b: '$', 0x5c: '*', 0x5d: ')', 0x5e: ';', 0x5f: '¬',
    0x60: '-', 0x61: '/', 0x6a: '¦', 0x6b: ',', 0x6c: '%', 0x6d: '_', 0x6e: '>', 0x6f: '?', 0x79: '`', 0x7a: ':', 0x7b: '#', 0x7c: '@', 0x7d: "'", 0x7e: '=', 0x7f: '"',
    0xa1: '~', 0xb0: '^', 0xba: '[', 0xbb: ']', 0xc0: '{', 0xd0: '}', 0xe0: '\\',
};
const EBCDIC = (() => {
    const t: string[] = new Array(256).fill('.');
    for (const [k, v] of Object.entries(EBCDIC_PUNCT)) t[Number(k)] = v;
    const run = (start: number, s: string) => { for (let i = 0; i < s.length; i++) t[start + i] = s[i]; };
    run(0x81, 'abcdefghi'); run(0x91, 'jklmnopqr'); run(0xa2, 'stuvwxyz');
    run(0xc1, 'ABCDEFGHI'); run(0xd1, 'JKLMNOPQR'); run(0xe2, 'STUVWXYZ'); run(0xf0, '0123456789');
    return t;
})();

/** The 3200-byte textual header as 40 lines of 80 characters. */
function segyTextHeader(b: Uint8Array): string {
    const n = Math.min(3200, b.length);
    let ebcdic = 0, ascii = 0;
    for (let i = 0; i < n; i++) { if (b[i] === 0x40) ebcdic++; else if (b[i] === 0x20) ascii++; }
    const isE = ebcdic > ascii;
    let s = '';
    for (let i = 0; i < n; i++) {
        const c = b[i];
        s += isE ? EBCDIC[c] : (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : ' ');
        if ((i + 1) % 80 === 0) s += '\n';
    }
    return s.replace(/[ ]+$/gm, '').trimEnd();
}

const FORMATS: Record<number, { name: string; size: number }> = {
    1: { name: 'IBM float32', size: 4 }, 2: { name: 'int32', size: 4 }, 3: { name: 'int16', size: 2 }, 5: { name: 'IEEE float32', size: 4 },
    6: { name: 'IEEE float64', size: 8 }, 8: { name: 'int8', size: 1 }, 10: { name: 'uint32', size: 4 }, 11: { name: 'uint16', size: 2 }, 16: { name: 'uint8', size: 1 },
};

const MAX_SEGY_SAMPLES = 16_000_000;

export function parseSegy(b: Uint8Array, filename: string): SegyDoc {
    if (b.length < 3600) throw new SignalError('TRUNCATED', 'SEG-Y headers');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    // The format code (1-16) fixes the byte order.
    let le = false;
    let code = dv.getInt16(3224, false);
    if (!(code >= 1 && code <= 16)) { le = true; code = dv.getInt16(3224, true); }
    if (!(code >= 1 && code <= 16)) throw new SignalError('FORMAT', 'format code');
    const fmtInfo = FORMATS[code];
    if (!fmtInfo) throw new SignalError('UNSUPPORTED', `format code ${code}`);
    let ns = dv.getUint16(3220, le);
    let dtUs = dv.getUint16(3216, le);
    const nExt = dv.getInt16(3504, le);
    const start = 3600 + (nExt > 0 ? nExt * 3200 : 0);
    if (start + 240 > b.length) throw new SignalError('EMPTY', 'no traces');
    if (ns === 0) ns = dv.getUint16(start + 114, le);
    if (dtUs === 0) dtUs = dv.getUint16(start + 116, le);
    if (ns === 0) throw new SignalError('FORMAT', 'samples per trace');
    const traceBytes = 240 + ns * fmtInfo.size;
    const available = Math.floor((b.length - start) / traceBytes);
    const traces = boundedCount(available, available, Math.max(1, Math.floor(MAX_SEGY_SAMPLES / ns)));
    if (traces === 0) throw new SignalError('EMPTY', 'no traces');
    const data = new Float32Array(traces * ns);
    const read = (p: number): number => {
        switch (code) {
            case 1: {
                const w = dv.getUint32(p, le);
                if (w === 0) return 0;
                const sign = w >>> 31 ? -1 : 1;
                const exp = (w >>> 24) & 0x7f;
                const frac = (w & 0xffffff) / 16777216;
                return sign * frac * 16 ** (exp - 64);
            }
            case 2: return dv.getInt32(p, le);
            case 3: return dv.getInt16(p, le);
            case 5: return dv.getFloat32(p, le);
            case 6: return dv.getFloat64(p, le);
            case 8: return dv.getInt8(p);
            case 10: return dv.getUint32(p, le);
            case 11: return dv.getUint16(p, le);
            default: return dv.getUint8(p);
        }
    };
    for (let t = 0; t < traces; t++) {
        const base = start + t * traceBytes + 240;
        for (let i = 0; i < ns; i++) {
            const v = read(base + i * fmtInfo.size);
            data[t * ns + i] = Number.isFinite(v) ? v : 0;
        }
    }
    // Clip at the 98th percentile of |amplitude| from a thin sample, so one spike does not wash the section out.
    const step = Math.max(1, Math.floor(data.length / 50_000));
    const sample: number[] = [];
    for (let i = 0; i < data.length; i += step) sample.push(Math.abs(data[i]));
    sample.sort((a, c) => a - c);
    let clip = sample[Math.floor(sample.length * 0.98)] || sample[sample.length - 1] || 1;
    if (!(clip > 0)) clip = 1;
    const delay = dv.getInt16(start + 108, le) / 1000;
    const notes: string[] = [];
    if (traces < available) notes.push(`traces ${traces} / ${available}`);
    const unit = dv.getInt16(3254, le);
    const info: InfoRow[] = [
        ['Format', `SEG-Y (${le ? 'little' : 'big'} endian)`], ['Sample format', fmtInfo.name], ['Traces', String(traces)], ['Samples per trace', String(ns)],
        ['Sample interval (µs)', String(dtUs)], ['Trace length (s)', fmt((ns * dtUs) / 1e6)], ['Delay (s)', fmt(delay)],
        ['Units', unit === 1 ? 'metres' : unit === 2 ? 'feet' : '—'],
    ];
    const tt = dv.getInt16(3228, le);
    if (tt > 0 && tt < 10) info.push(['Trace sorting code', String(tt)]);
    if (nExt !== 0) info.push(['Extended text headers', String(nExt)]);
    info.push(['Amplitude clip (98 %)', fmt(clip)]);
    return { kind: 'segy', format: 'SEG-Y', title: filename, traces, samples: ns, dt: dtUs / 1e6, delay, data, clip, textHeader: segyTextHeader(b), info, notes };
}
