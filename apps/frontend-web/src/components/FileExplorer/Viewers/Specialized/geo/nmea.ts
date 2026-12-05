// GPS raw logs: NMEA 0183 text (GGA for position and altitude, RMC for speed
// and date) and u-blox UBX binary (NAV-PVT, falling back to NAV-POSLLH).
import { type GeoExtra, type GeoPt, emptyExtra, haversine, thin, utf8, validLatLon, isoSeconds } from './types';
import { formatDuration } from './igc';

const ddmm = (value: string, hemi: string, degDigits: number): number | null => {
    if (value.length < degDigits + 2) return null;
    const deg = Number(value.slice(0, degDigits));
    const min = Number(value.slice(degDigits));
    if (!Number.isFinite(deg) || !Number.isFinite(min)) return null;
    const v = deg + min / 60;
    return hemi === 'S' || hemi === 'W' ? -v : v;
};

const todSeconds = (s: string): number | null => {
    if (s.length < 6) return null;
    const t = Number(s.slice(0, 2)) * 3600 + Number(s.slice(2, 4)) * 60 + Number(s.slice(4));
    return Number.isFinite(t) ? t : null;
};

const checksumOk = (line: string): boolean => {
    const star = line.lastIndexOf('*');
    if (star < 0) return true; // old loggers drop it
    let x = 0;
    for (let i = 1; i < star; i += 1) x ^= line.charCodeAt(i);
    return x === parseInt(line.slice(star + 1, star + 3), 16);
};

interface Fix { p: GeoPt; t: number; sats?: number; speed?: number }

export const looksLikeNmea = (head: Uint8Array): boolean => /^\s*[$!][A-Z]{4}[A-Z0-9]*,/m.test(utf8(head.subarray(0, 4096)));

export const readNmea = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('NMEA', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text);
    const gga: Fix[] = [];
    const rmc: Fix[] = [];
    let date: string | null = null;
    let day = 0;
    let lastT = -1;
    const sentences = new Map<string, number>();
    let bad = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line[0] !== '$') continue;
        if (!checksumOk(line)) { bad += 1; continue; }
        const f = line.slice(0, line.lastIndexOf('*') > 0 ? line.lastIndexOf('*') : undefined).split(',');
        const type = f[0].slice(3);
        sentences.set(type, (sentences.get(type) ?? 0) + 1);
        if (type === 'GGA' && Number(f[6]) > 0) {
            const lat = ddmm(f[2], f[3], 2);
            const lon = ddmm(f[4], f[5], 3);
            let t = todSeconds(f[1]);
            if (lat == null || lon == null || t == null || !validLatLon(lat, lon)) continue;
            if (lastT >= 0 && t + day * 86400 < lastT - 3600) day += 1;
            t += day * 86400;
            lastT = t;
            const alt = Number(f[9]);
            gga.push({ p: { lat, lon, alt: f[9] !== '' && Number.isFinite(alt) ? alt : null }, t, sats: Number(f[7]) });
        } else if (type === 'RMC' && f[2] === 'A') {
            const lat = ddmm(f[3], f[4], 2);
            const lon = ddmm(f[5], f[6], 3);
            const t = todSeconds(f[1]);
            if (lat == null || lon == null || t == null || !validLatLon(lat, lon)) continue;
            if (f[9]?.length === 6 && !date) date = `20${f[9].slice(4, 6)}-${f[9].slice(2, 4)}-${f[9].slice(0, 2)}`;
            rmc.push({ p: { lat, lon }, t, speed: Number(f[7]) * 0.514444 });
        }
    }
    const main = gga.length > 0 ? gga : rmc;
    if (main.length > 0) {
        // The RMC day rollover is its own; relative time is enough for a chart.
        const t0 = main[0].t;
        const kept = thin(main);
        if (date) {
            const base = Date.parse(`${date}T00:00:00Z`) / 1000;
            kept.forEach(k => { k.p.time = isoSeconds(base + k.t); });
        }
        out.features.push({ id: 'nmea-track', kind: 'track', name: 'NMEA', points: kept.map(k => k.p) });
        const alts = kept.filter(k => k.p.alt != null);
        if (alts.length > 1) out.series.push({ id: 'alt', labelKey: 'altitude', unit: 'm', xKind: 'time', xs: alts.map(k => k.t - t0), ys: alts.map(k => k.p.alt as number) });
        const sats = kept.filter(k => k.sats != null && Number.isFinite(k.sats));
        if (sats.length > 1) out.series.push({ id: 'sats', labelKey: 'satellites', unit: '', xKind: 'time', xs: sats.map(k => k.t - t0), ys: sats.map(k => k.sats as number) });
        const spd = thin(rmc, 1500);
        if (spd.length > 1) out.series.push({ id: 'spd', labelKey: 'speed', unit: 'm/s', xKind: 'time', xs: spd.map(k => k.t - t0), ys: spd.map(k => k.speed as number) });
        let dist = 0;
        for (let i = 1; i < main.length; i += 1) dist += haversine(main[i - 1].p, main[i].p);
        out.facts.push({ labelKey: 'fixes', value: String(main.length) });
        out.facts.push({ labelKey: 'duration', value: formatDuration(main[main.length - 1].t - t0) });
        out.facts.push({ labelKey: 'pathLength', value: `${(dist / 1000).toFixed(2)} km` });
        if (date) out.facts.unshift({ labelKey: 'date', value: date });
    }
    out.tables.push({
        titleKey: 'sentences',
        headers: ['type', 'count'],
        rows: [...sentences.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => [k, String(v)]),
    });
    if (bad > 0) out.facts.push({ labelKey: 'badChecksums', value: String(bad) });
    return out;
};

// ---------------------------------------------------------------------------
// u-blox UBX
// ---------------------------------------------------------------------------

const UBX_NAMES: Record<string, string> = {
    '01:07': 'NAV-PVT', '01:02': 'NAV-POSLLH', '01:03': 'NAV-STATUS', '01:35': 'NAV-SAT', '01:30': 'NAV-SVINFO',
    '01:04': 'NAV-DOP', '01:12': 'NAV-VELNED', '01:21': 'NAV-TIMEUTC', '02:15': 'RXM-RAWX', '02:13': 'RXM-SFRBX',
    '0A:04': 'MON-VER', '0A:09': 'MON-HW', '05:01': 'ACK-ACK', '05:00': 'ACK-NAK', '06:00': 'CFG-PRT', '0D:01': 'TIM-TP',
};

export const readUbx = (bytes: Uint8Array): GeoExtra => {
    const out = emptyExtra('UBX');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const counts = new Map<string, number>();
    const pvt: Fix[] = [];
    const llh: Fix[] = [];
    let i = 0;
    let bad = 0;
    while (i + 8 <= bytes.length) {
        if (bytes[i] !== 0xB5 || bytes[i + 1] !== 0x62) { i += 1; continue; }
        const cls = bytes[i + 2];
        const id = bytes[i + 3];
        const len = dv.getUint16(i + 4, true);
        if (i + 8 + len > bytes.length) break;
        let a = 0;
        let b = 0;
        for (let k = i + 2; k < i + 6 + len; k += 1) { a = (a + bytes[k]) & 0xFF; b = (b + a) & 0xFF; }
        if (a !== bytes[i + 6 + len] || b !== bytes[i + 7 + len]) { bad += 1; i += 2; continue; }
        const key = `${cls.toString(16).padStart(2, '0').toUpperCase()}:${id.toString(16).padStart(2, '0').toUpperCase()}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const p = i + 6;
        if (cls === 0x01 && id === 0x07 && len >= 92 && bytes[p + 20] >= 2) {
            const lon = dv.getInt32(p + 24, true) * 1e-7;
            const lat = dv.getInt32(p + 28, true) * 1e-7;
            const t = Date.UTC(dv.getUint16(p + 4, true), bytes[p + 6] - 1, bytes[p + 7], bytes[p + 8], bytes[p + 9], bytes[p + 10]) / 1000;
            if (validLatLon(lat, lon)) {
                pvt.push({ p: { lat, lon, alt: dv.getInt32(p + 36, true) / 1000, time: isoSeconds(t) }, t, sats: bytes[p + 23], speed: dv.getInt32(p + 60, true) / 1000 });
            }
        } else if (cls === 0x01 && id === 0x02 && len >= 28) {
            const lon = dv.getInt32(p + 4, true) * 1e-7;
            const lat = dv.getInt32(p + 8, true) * 1e-7;
            if (validLatLon(lat, lon) && (lat !== 0 || lon !== 0)) llh.push({ p: { lat, lon, alt: dv.getInt32(p + 16, true) / 1000 }, t: dv.getUint32(p, true) / 1000 });
        }
        i += 8 + len;
    }
    const main = pvt.length > 0 ? pvt : llh;
    if (main.length > 0) {
        const t0 = main[0].t;
        const kept = thin(main);
        out.features.push({ id: 'ubx-track', kind: 'track', name: 'UBX', points: kept.map(k => k.p) });
        out.series.push({ id: 'alt', labelKey: 'altitude', unit: 'm', xKind: 'time', xs: kept.map(k => k.t - t0), ys: kept.map(k => k.p.alt as number) });
        if (pvt.length > 0) {
            out.series.push({ id: 'sats', labelKey: 'satellites', unit: '', xKind: 'time', xs: kept.map(k => k.t - t0), ys: kept.map(k => k.sats ?? 0) });
            out.series.push({ id: 'spd', labelKey: 'speed', unit: 'm/s', xKind: 'time', xs: kept.map(k => k.t - t0), ys: kept.map(k => k.speed ?? 0) });
        }
        out.facts.push({ labelKey: 'fixes', value: String(main.length) });
        out.facts.push({ labelKey: 'duration', value: formatDuration(main[main.length - 1].t - t0) });
    }
    if (bad > 0) out.facts.push({ labelKey: 'badChecksums', value: String(bad) });
    out.tables.push({
        titleKey: 'ubxMessages',
        headers: ['type', 'count'],
        rows: [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 40)
            .map(([k, v]) => [UBX_NAMES[k] ? `${UBX_NAMES[k]} (${k})` : k, String(v)]),
    });
    out.rawText = [...counts.entries()].map(([k, v]) => `${UBX_NAMES[k] ?? k}\t${v}`).join('\n');
    if (main.length === 0) out.notes.push('noNavFix');
    return out;
};
