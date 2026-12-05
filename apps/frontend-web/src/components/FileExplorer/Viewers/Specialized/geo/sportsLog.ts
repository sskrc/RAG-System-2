// Sports logs: TCX (Training Center), CRS (Garmin course, the same schema),
// PWX (TrainingPeaks) and HRM (Polar, heart rate only).
import { type GeoExtra, type GeoPt, type GeoSeries, emptyExtra, thin, utf8, validLatLon, cumulativeDistance } from './types';
import { formatDuration } from './igc';

interface Sample {
    t: number | null; // seconds from the first sample
    lat?: number;
    lon?: number;
    alt?: number;
    hr?: number;
    cad?: number;
    pwr?: number;
    spd?: number;
}

const parseXml = (text: string): Document => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror')[0]) throw new Error('Invalid XML document');
    return doc;
};

const all = (root: Document | Element, name: string): Element[] => Array.from(root.getElementsByTagNameNS('*', name));
const child = (el: Element, name: string): Element | null =>
    Array.from(el.children).find(c => c.localName === name) ?? null;
const num = (el: Element | null | undefined): number | undefined => {
    const v = el?.textContent?.trim();
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
};

const addSeries = (out: GeoExtra, samples: Sample[], pts: GeoPt[] | null) => {
    const timed = samples.some(s => s.t != null);
    const mk = (id: string, labelKey: string, unit: string, pick: (s: Sample) => number | undefined) => {
        const xs: number[] = [];
        const ys: number[] = [];
        samples.forEach((s, i) => {
            const y = pick(s);
            if (y == null) return;
            xs.push(timed ? (s.t ?? i) : i);
            ys.push(y);
        });
        if (ys.length < 2) return;
        const series: GeoSeries = { id, labelKey, unit, xKind: timed ? 'time' : 'index', xs: thin(xs, 1500), ys: thin(ys, 1500) };
        out.series.push(series);
    };
    // Altitude over distance when the track has a position for each sample.
    if (pts && pts.length === samples.length && pts.some(p => p.alt != null)) {
        const d = cumulativeDistance(pts);
        const xs: number[] = [];
        const ys: number[] = [];
        pts.forEach((p, i) => { if (p.alt != null) { xs.push(d[i]); ys.push(p.alt); } });
        if (ys.length > 1) out.series.push({ id: 'alt', labelKey: 'altitude', unit: 'm', xKind: 'distance', xs: thin(xs, 1500), ys: thin(ys, 1500) });
    } else {
        mk('alt', 'altitude', 'm', s => s.alt);
    }
    mk('hr', 'heartRate', 'bpm', s => s.hr);
    mk('pwr', 'power', 'W', s => s.pwr);
    mk('cad', 'cadence', 'rpm', s => s.cad);
    mk('spd', 'speed', 'm/s', s => s.spd);
};

const finish = (out: GeoExtra, samples: Sample[], name: string, kind: 'track' | 'route') => {
    const pts: GeoPt[] = [];
    const used: Sample[] = [];
    for (const s of samples) {
        if (s.lat != null && s.lon != null && validLatLon(s.lat, s.lon)) {
            pts.push({ lat: s.lat, lon: s.lon, alt: s.alt ?? null });
            used.push(s);
        }
    }
    if (pts.length > 0) out.features.push({ id: 'log-track', kind, name, points: thin(pts) });
    addSeries(out, samples, pts.length === samples.length ? pts : null);
    const t0 = samples.find(s => s.t != null)?.t;
    const t1 = [...samples].reverse().find(s => s.t != null)?.t;
    if (t0 != null && t1 != null && t1 > t0) out.facts.push({ labelKey: 'duration', value: formatDuration(t1 - t0) });
    const hrs = samples.map(s => s.hr).filter((v): v is number => v != null);
    if (hrs.length) {
        out.facts.push({ labelKey: 'avgHeartRate', value: `${Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length)} bpm` });
        out.facts.push({ labelKey: 'maxHeartRate', value: `${Math.max(...hrs)} bpm` });
    }
    out.facts.push({ labelKey: 'samples', value: String(samples.length) });
};

export const readTcx = (bytes: Uint8Array, label: 'TCX' | 'CRS'): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra(label, text);
    const doc = parseXml(text);
    const points = all(doc, 'Trackpoint');
    let t0: number | null = null;
    const samples: Sample[] = points.map((tp) => {
        const time = child(tp, 'Time')?.textContent?.trim();
        const ms = time ? Date.parse(time) : NaN;
        let t: number | null = null;
        if (Number.isFinite(ms)) { if (t0 == null) t0 = ms; t = (ms - t0) / 1000; }
        const pos = child(tp, 'Position');
        const ext = all(tp, 'TPX')[0];
        return {
            t,
            lat: num(pos && child(pos, 'LatitudeDegrees')),
            lon: num(pos && child(pos, 'LongitudeDegrees')),
            alt: num(child(tp, 'AltitudeMeters')),
            hr: num(child(tp, 'HeartRateBpm') && child(child(tp, 'HeartRateBpm')!, 'Value')),
            cad: num(child(tp, 'Cadence')) ?? (ext ? num(child(ext, 'RunCadence')) : undefined),
            pwr: ext ? num(child(ext, 'Watts')) : undefined,
            spd: ext ? num(child(ext, 'Speed')) : undefined,
        };
    });
    const act = all(doc, 'Activity')[0];
    const course = all(doc, 'Course')[0];
    const name = child(course ?? doc.documentElement, 'Name')?.textContent?.trim() || act?.getAttribute('Sport') || label;
    finish(out, samples, name, label === 'CRS' ? 'route' : 'track');
    if (act?.getAttribute('Sport')) out.facts.unshift({ labelKey: 'sport', value: act.getAttribute('Sport')! });
    const laps = all(doc, 'Lap');
    if (laps.length > 0) {
        out.tables.push({
            titleKey: 'laps',
            headers: ['#', 'time', 'distance', 'calories', 'avgHr', 'maxHr'],
            rows: laps.slice(0, 200).map((lap, i) => [
                String(i + 1),
                formatDuration(num(child(lap, 'TotalTimeSeconds')) ?? 0),
                `${((num(child(lap, 'DistanceMeters')) ?? 0) / 1000).toFixed(2)} km`,
                String(num(child(lap, 'Calories')) ?? ''),
                String(num(child(lap, 'AverageHeartRateBpm') && child(child(lap, 'AverageHeartRateBpm')!, 'Value')) ?? ''),
                String(num(child(lap, 'MaximumHeartRateBpm') && child(child(lap, 'MaximumHeartRateBpm')!, 'Value')) ?? ''),
            ]),
            totalRows: laps.length,
        });
    }
    // Course points (turn cues) are waypoints.
    all(doc, 'CoursePoint').forEach((cp, i) => {
        const pos = child(cp, 'Position');
        const lat = num(pos && child(pos, 'LatitudeDegrees'));
        const lon = num(pos && child(pos, 'LongitudeDegrees'));
        if (lat != null && lon != null && validLatLon(lat, lon)) {
            out.features.push({ id: `cp-${i}`, kind: 'waypoint', name: child(cp, 'Name')?.textContent?.trim() || child(cp, 'PointType')?.textContent?.trim() || `CP ${i + 1}`, points: [{ lat, lon }] });
        }
    });
    return out;
};

export const readPwx = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('PWX', text);
    const doc = parseXml(text);
    const samples: Sample[] = all(doc, 'sample').map(s => ({
        t: num(child(s, 'timeoffset')) ?? null,
        lat: num(child(s, 'lat')),
        lon: num(child(s, 'lon')),
        alt: num(child(s, 'alt')),
        hr: num(child(s, 'hr')),
        cad: num(child(s, 'cad')),
        pwr: num(child(s, 'pwr')),
        spd: num(child(s, 'spd')),
    }));
    const workout = all(doc, 'workout')[0];
    const title = (workout && child(workout, 'title')?.textContent?.trim()) || (workout && child(workout, 'sportType')?.textContent?.trim()) || 'PWX';
    finish(out, samples, title, 'track');
    const when = workout && child(workout, 'time')?.textContent?.trim();
    if (when) out.facts.unshift({ labelKey: 'date', value: when });
    const sport = workout && child(workout, 'sportType')?.textContent?.trim();
    if (sport) out.facts.unshift({ labelKey: 'sport', value: sport });
    return out;
};

export const readHrm = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('HRM', text);
    const lines = text.split(/\r?\n/);
    let section = '';
    const params = new Map<string, string>();
    const samples: Sample[] = [];
    let interval = 1;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const sec = /^\[(.+)\]$/.exec(line);
        if (sec) { section = sec[1]; continue; }
        if (section === 'Params') {
            const eq = line.indexOf('=');
            if (eq > 0) params.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
            const iv = Number(params.get('Interval'));
            if (Number.isFinite(iv) && iv > 0) interval = iv;
        } else if (section === 'HRData') {
            const cols = line.split(/\s+/).map(Number);
            if (Number.isFinite(cols[0])) {
                samples.push({ t: samples.length * interval, hr: cols[0] });
            }
        }
    }
    // Interval 238 and its kin (200 and up) mark R-R data: the column is the gap between beats in ms, not a rate.
    if (interval >= 100) {
        const ys = samples.map(x => x.hr as number);
        out.series.push({ id: 'rr', labelKey: 'rrInterval', unit: 'ms', xKind: 'index', xs: thin(ys.map((_, i) => i), 1500), ys: thin(ys, 1500) });
        out.facts.push({ labelKey: 'samples', value: String(samples.length) });
    } else {
        finish(out, samples, 'HRM', 'track');
    }
    for (const k of ['Version', 'Monitor', 'Date', 'StartTime', 'Length', 'Interval']) {
        const v = params.get(k);
        if (v) out.facts.unshift({ labelKey: `hrm${k}`, value: v });
    }
    out.notes.push('noPosition');
    return out;
};
