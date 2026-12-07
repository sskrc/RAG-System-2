// Satellite ground tracks: TLE / 3LE, OMM (XML, JSON or key-value) and OEM
// (CCSDS state-vector ephemeris).
//
// TLE and OMM tracks are SGP4 / SDP4 (satellite.js, the propagator the element
// sets are fitted for; positions are TEME, turned to latitude, longitude and
// height with the Earth's rotation at that instant). The library loads with
// the first TLE or OMM file (a dynamic import), so the page's first load and
// the sniff for the other geo formats do not carry it.
import type { SatRec } from 'satellite.js';
import { type GeoExtra, type GeoPt, emptyExtra, thin, utf8, isoSeconds } from './types';
import { formatDuration } from './igc';

const MU = 398600.4418; // km^3/s^2
const RE = 6378.137;
const F = 1 / 298.257223563;
const RAD = Math.PI / 180;
const MAX_SATS = 40;

interface Elements {
    name: string;
    id: string;
    epochMs: number;
    incl: number;
    raan: number;
    ecc: number;
    argp: number;
    ma: number;
    /** rad/s */
    n: number;
    /** The element set as read, for SGP4: the two TLE lines, or the OMM fields. */
    tle?: [string, string];
    omm?: Record<string, string>;
}

const gmst = (ms: number): number => {
    const jd = ms / 86400000 + 2440587.5;
    const d = jd - 2451545.0;
    const deg = 280.46061837 + 360.98564736629 * d;
    return (((deg % 360) + 360) % 360) * RAD;
};

export const ecefToGeodetic = (x: number, y: number, z: number): { lat: number; lon: number; alt: number } => {
    const e2 = F * (2 - F);
    const p = Math.hypot(x, y);
    let lat = Math.atan2(z, p * (1 - e2));
    let alt = 0;
    for (let i = 0; i < 6; i += 1) {
        const s = Math.sin(lat);
        const n = RE / Math.sqrt(1 - e2 * s * s);
        alt = p / Math.cos(lat) - n;
        lat = Math.atan2(z, p * (1 - (e2 * n) / (n + alt)));
    }
    return { lat: lat / RAD, lon: Math.atan2(y, x) / RAD, alt };
};

const eciToEcef = (x: number, y: number, z: number, ms: number): [number, number, number] => {
    const g = gmst(ms);
    const c = Math.cos(g);
    const s = Math.sin(g);
    return [c * x + s * y, -s * x + c * y, z];
};

type SatelliteJs = typeof import('satellite.js');

/** SGP4's SatRec for one element set; null when the set cannot be initialised. */
const satrecOf = (sat: SatelliteJs, el: Elements): SatRec | null => {
    try {
        if (el.tle) return sat.twoline2satrec(el.tle[0], el.tle[1]);
        const o = el.omm ?? {};
        return sat.json2satrec({
            ...o,
            OBJECT_NAME: o.OBJECT_NAME ?? el.name,
            OBJECT_ID: o.OBJECT_ID ?? '',
            NORAD_CAT_ID: o.NORAD_CAT_ID ?? (el.id || '0'),
            MEAN_MOTION_DOT: o.MEAN_MOTION_DOT ?? '0',
            MEAN_MOTION_DDOT: o.MEAN_MOTION_DDOT ?? '0',
            BSTAR: o.BSTAR ?? '0',
        } as unknown as Parameters<SatelliteJs['json2satrec']>[0]);
    } catch {
        return null;
    }
};

/** The sub-satellite point at `ms` by SGP4, or null where the propagator fails (a decayed orbit). */
const pointAt = (sat: SatelliteJs, rec: SatRec, ms: number): GeoPt | null => {
    const date = new Date(ms);
    const pv = sat.propagate(rec, date);
    if (!pv) return null;
    const g = sat.eciToGeodetic(pv.position, sat.gstime(date));
    return { lat: sat.degreesLat(g.latitude), lon: sat.degreesLong(g.longitude), alt: g.height * 1000, time: isoSeconds(ms / 1000) };
};

/** Splits a track where the longitude wraps, so the line does not cross the map. */
const splitAtAntimeridian = (pts: GeoPt[]): GeoPt[][] => {
    const segs: GeoPt[][] = [[]];
    pts.forEach((p, i) => {
        if (i > 0 && Math.abs(p.lon - pts[i - 1].lon) > 180) segs.push([]);
        segs[segs.length - 1].push(p);
    });
    return segs.filter(s => s.length > 1);
};

// --- parsers ---------------------------------------------------------------

const tleEpoch = (s: string): number => {
    const yy = Number(s.slice(18, 20));
    const day = Number(s.slice(20, 32));
    const year = yy < 57 ? 2000 + yy : 1900 + yy;
    return Date.UTC(year, 0, 1) + (day - 1) * 86400000;
};

const parseTle = (text: string): Elements[] => {
    const lines = text.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim() !== '');
    const out: Elements[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (!/^1 \d{5}/.test(lines[i]) || !/^2 \d{5}/.test(lines[i + 1] ?? '')) continue;
        const l1 = lines[i];
        const l2 = lines[i + 1];
        const prev = lines[i - 1];
        const name = prev && !/^[12] \d{5}/.test(prev) ? prev.replace(/^0 /, '').trim() : '';
        const n = Number(l2.slice(52, 63));
        if (!Number.isFinite(n) || n <= 0) continue;
        out.push({
            name: name || `NORAD ${l1.slice(2, 7).trim()}`,
            id: l1.slice(2, 7).trim(),
            epochMs: tleEpoch(l1),
            incl: Number(l2.slice(8, 16)) * RAD,
            raan: Number(l2.slice(17, 25)) * RAD,
            ecc: Number(`0.${l2.slice(26, 33).trim()}`),
            argp: Number(l2.slice(34, 42)) * RAD,
            ma: Number(l2.slice(43, 51)) * RAD,
            n: (n * 2 * Math.PI) / 86400,
            tle: [l1, l2],
        });
        i += 1;
    }
    return out;
};

const fromKv = (kv: Map<string, string>): Elements | null => {
    const g = (k: string) => Number(kv.get(k));
    const epochText = kv.get('EPOCH') ?? '';
    const epoch = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(epochText) ? epochText : `${epochText}Z`);
    const mm = g('MEAN_MOTION');
    if (!Number.isFinite(epoch) || !Number.isFinite(mm) || mm <= 0) return null;
    return {
        name: kv.get('OBJECT_NAME') ?? '',
        id: kv.get('NORAD_CAT_ID') ?? kv.get('OBJECT_ID') ?? '',
        epochMs: epoch,
        incl: g('INCLINATION') * RAD,
        raan: g('RA_OF_ASC_NODE') * RAD,
        ecc: g('ECCENTRICITY'),
        argp: g('ARG_OF_PERICENTER') * RAD,
        ma: g('MEAN_ANOMALY') * RAD,
        n: (mm * 2 * Math.PI) / 86400,
        omm: Object.fromEntries(kv),
    };
};

const parseOmm = (text: string): Elements[] => {
    const t = text.trim();
    const sats: Elements[] = [];
    if (t.startsWith('[') || t.startsWith('{')) {
        const json = JSON.parse(t) as unknown;
        for (const o of Array.isArray(json) ? json : [json]) {
            const kv = new Map(Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
            const e = fromKv(kv);
            if (e) sats.push(e);
        }
        return sats;
    }
    if (t.startsWith('<')) {
        const doc = new DOMParser().parseFromString(t, 'application/xml');
        if (doc.getElementsByTagName('parsererror')[0]) throw new Error('Invalid XML document');
        for (const omm of Array.from(doc.getElementsByTagNameNS('*', 'omm'))) {
            const kv = new Map<string, string>();
            for (const el of Array.from(omm.getElementsByTagNameNS('*', '*'))) {
                if (el.children.length === 0 && el.textContent) kv.set(el.localName, el.textContent.trim());
            }
            const e = fromKv(kv);
            if (e) sats.push(e);
        }
        return sats;
    }
    // KVN: blocks of KEY = value, a new OBJECT_NAME starts the next satellite.
    let kv = new Map<string, string>();
    const flush = () => { const e = fromKv(kv); if (e) sats.push(e); kv = new Map(); };
    for (const line of t.split(/\r?\n/)) {
        const m = /^\s*([A-Z_0-9]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m) continue;
        if (m[1] === 'OBJECT_NAME' && kv.has('MEAN_MOTION')) flush();
        kv.set(m[1], m[2]);
    }
    flush();
    return sats;
};

const trackOf = (sat: SatelliteJs, rec: SatRec, el: Elements, centerMs: number): GeoPt[] => {
    const period = (2 * Math.PI) / el.n; // s
    const steps = 240;
    const from = centerMs - period;
    const to = centerMs + period;
    const pts: GeoPt[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const p = pointAt(sat, rec, from + ((to - from) * i) / steps);
        if (p) pts.push(p);
    }
    return pts;
};

const finishElements = async (label: string, rawText: string, sats: Elements[]): Promise<GeoExtra> => {
    const out = emptyExtra(label, rawText);
    if (sats.length === 0) throw new Error('no element sets');
    const sat = await import('satellite.js');
    const now = Date.now();
    let drawn = 0;
    sats.slice(0, MAX_SATS).forEach((el, idx) => {
        const rec = satrecOf(sat, el);
        if (!rec) return;
        // A set decades old says nothing about now: show the orbit around its own epoch.
        const stale = Math.abs(now - el.epochMs) > 60 * 86400000;
        const center = stale ? el.epochMs : now;
        const segs = splitAtAntimeridian(trackOf(sat, rec, el, center));
        segs.forEach((s, i) => out.features.push({ id: `sat-${idx}-${i}`, kind: 'track', name: el.name, points: s }));
        const mid = pointAt(sat, rec, center);
        if (mid) out.features.push({ id: `sat-${idx}-now`, kind: 'waypoint', name: `${el.name} ${stale ? '(epoch)' : '(now)'}`, points: [mid] });
        drawn += 1;
    });
    if (drawn === 0) throw new Error('SGP4 could not propagate any element set');
    const el0 = sats[0];
    out.facts.push({ labelKey: 'satellites', value: String(sats.length) });
    out.facts.push({ labelKey: 'epoch', value: isoSeconds(el0.epochMs / 1000) });
    out.facts.push({ labelKey: 'period', value: formatDuration((2 * Math.PI) / el0.n) });
    out.facts.push({ labelKey: 'inclination', value: `${(el0.incl / RAD).toFixed(2)}°` });
    out.facts.push({ labelKey: 'apogeePerigee', value: `${Math.round(Math.cbrt(MU / (el0.n ** 2)) * (1 + el0.ecc) - RE)} / ${Math.round(Math.cbrt(MU / (el0.n ** 2)) * (1 - el0.ecc) - RE)} km` });
    if (sats.length > MAX_SATS) out.notes.push('truncated');
    out.tables.push({
        titleKey: 'satellites',
        headers: ['name', 'noradId', 'epoch', 'inclination', 'period', 'eccentricity'],
        rows: sats.slice(0, 200).map(e => [e.name, e.id, isoSeconds(e.epochMs / 1000), `${(e.incl / RAD).toFixed(2)}`, `${((2 * Math.PI) / e.n / 60).toFixed(1)} min`, e.ecc.toFixed(5)]),
        totalRows: sats.length,
    });
    // A satellite's own altitude through the shown window.
    const first = out.features.filter(f => f.id.startsWith('sat-0-') && f.kind === 'track').flatMap(f => f.points);
    if (first.length > 1) {
        const t0 = Date.parse(first[0].time ?? '') / 1000;
        out.series.push({ id: 'alt', labelKey: 'altitude', unit: 'km', xKind: 'time', xs: first.map(p => Date.parse(p.time ?? '') / 1000 - t0), ys: first.map(p => (p.alt ?? 0) / 1000) });
    }
    return out;
};

export const readTle = (bytes: Uint8Array, label: 'TLE' | '3LE'): Promise<GeoExtra> => {
    const text = utf8(bytes);
    return finishElements(label, text.length > 2_000_000 ? text.slice(0, 2_000_000) : text, parseTle(text));
};

export const readOmm = (bytes: Uint8Array): Promise<GeoExtra> => {
    const text = utf8(bytes);
    return finishElements('OMM', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text, parseOmm(text));
};

// --- OEM -------------------------------------------------------------------

const oemTime = (s: string): number => {
    const doy = /^(\d{4})-(\d{3})T(.*)$/.exec(s);
    const iso = doy ? `${new Date(Date.UTC(Number(doy[1]), 0, Number(doy[2]))).toISOString().slice(0, 10)}T${doy[3]}` : s;
    return Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
};

export const readOem = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('OEM', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text);
    const meta = new Map<string, string>();
    const states: { ms: number; r: [number, number, number]; v: [number, number, number] }[] = [];
    let inMeta = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === 'META_START') { inMeta = true; continue; }
        if (line === 'META_STOP') { inMeta = false; continue; }
        if (inMeta) {
            const m = /^([A-Z_]+)\s*=\s*(.*)$/.exec(line);
            if (m && !meta.has(m[1])) meta.set(m[1], m[2].trim());
            continue;
        }
        const f = line.split(/\s+/);
        if (f.length >= 7 && /^\d{4}-/.test(f[0])) {
            const ms = oemTime(f[0]);
            const n = f.slice(1, 7).map(Number);
            if (Number.isFinite(ms) && n.every(Number.isFinite)) states.push({ ms, r: [n[0], n[1], n[2]], v: [n[3], n[4], n[5]] });
        }
    }
    const frame = (meta.get('REF_FRAME') ?? '').toUpperCase();
    const earthFixed = /ITRF|ECEF|EFG|GTOD|TOD_EARTH/.test(frame);
    const centre = (meta.get('CENTER_NAME') ?? 'EARTH').toUpperCase();
    out.facts.push({ labelKey: 'objectName', value: meta.get('OBJECT_NAME') ?? '' });
    out.facts.push({ labelKey: 'centre', value: centre });
    out.facts.push({ labelKey: 'refFrame', value: frame });
    out.facts.push({ labelKey: 'states', value: String(states.length) });
    if (states.length > 1) {
        out.facts.push({ labelKey: 'duration', value: formatDuration((states[states.length - 1].ms - states[0].ms) / 1000) });
    }
    if (centre !== 'EARTH') { out.notes.push('notEarth'); return out; }
    const pts: GeoPt[] = thin(states, 4000).map((s) => {
        const [x, y, z] = earthFixed ? s.r : eciToEcef(s.r[0], s.r[1], s.r[2], s.ms);
        const g = ecefToGeodetic(x, y, z);
        return { lat: g.lat, lon: g.lon, alt: g.alt * 1000, time: isoSeconds(s.ms / 1000) };
    });
    const name = meta.get('OBJECT_NAME') ?? 'OEM';
    splitAtAntimeridian(pts).forEach((s, i) => out.features.push({ id: `oem-${i}`, kind: 'track', name, points: s }));
    if (pts.length === 1) out.features.push({ id: 'oem-0', kind: 'point', name, points: pts });
    if (pts.length > 1) {
        const t0 = Date.parse(pts[0].time ?? '') / 1000;
        out.series.push({ id: 'alt', labelKey: 'altitude', unit: 'km', xKind: 'time', xs: pts.map(p => Date.parse(p.time ?? '') / 1000 - t0), ys: pts.map(p => (p.alt ?? 0) / 1000) });
    }
    if (!earthFixed && !/EME2000|J2000|ICRF|GCRF|TEME|MOD|TOD/.test(frame)) out.notes.push('frameGuess');
    return out;
};
