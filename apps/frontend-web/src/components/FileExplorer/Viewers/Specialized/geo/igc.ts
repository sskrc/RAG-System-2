// IGC flight log (FAI): B records are the fixes, H records the header, C records the declared task.
import { type GeoExtra, type GeoPt, emptyExtra, haversine, thin, utf8, pad2 } from './types';

const coord = (deg: string, min: string, hemi: string): number => {
    const v = Number(deg) + Number(min) / 60000;
    return hemi === 'S' || hemi === 'W' ? -v : v;
};

const parseLat = (s: string) => coord(s.slice(0, 2), s.slice(2, 7), s[7]);
const parseLon = (s: string) => coord(s.slice(0, 3), s.slice(3, 8), s[8]);

export const looksLikeIgc = (head: Uint8Array): boolean => {
    const text = utf8(head.subarray(0, 2048));
    return /^A[A-Z0-9]{3}/.test(text) && /^[BH]/m.test(text);
};

export const readIgc = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('IGC', text);
    const lines = text.split(/\r?\n/);
    const fixes: { p: GeoPt; t: number; press: number | null; gps: number | null }[] = [];
    const task: GeoPt[] = [];
    let date = '';
    let day = 0;
    let lastT = -1;
    const header = new Map<string, string>();
    let recorder = '';

    for (const line of lines) {
        const c = line[0];
        if (c === 'A' && !recorder) recorder = line.slice(1).trim();
        else if (c === 'H') {
            const m = /^H[FOPS]([A-Z]{3})(?:[A-Z]*)?:?(.*)$/.exec(line);
            if (!m) continue;
            const key = m[1];
            let val = m[2].trim();
            if (key === 'DTE') {
                const d = /(\d{2})(\d{2})(\d{2})/.exec(val);
                if (d) { date = `20${d[3]}-${d[2]}-${d[1]}`; val = date; }
            }
            if (!header.has(key)) header.set(key, val);
        } else if (c === 'C' && line.length >= 18 && /^C\d{7}[NS]\d{8}[EW]/.test(line)) {
            const lat = parseLat(line.slice(1, 9));
            const lon = parseLon(line.slice(9, 18));
            if (lat !== 0 || lon !== 0) task.push({ lat, lon, name: line.slice(18).trim() || null });
        } else if (c === 'B' && line.length >= 35 && /^B\d{6}\d{7}[NS]\d{8}[EW]/.test(line)) {
            const hh = Number(line.slice(1, 3));
            const mm = Number(line.slice(3, 5));
            const ss = Number(line.slice(5, 7));
            let t = hh * 3600 + mm * 60 + ss;
            if (lastT >= 0 && t + day * 86400 < lastT - 3600) day += 1; // midnight crossing
            t += day * 86400;
            lastT = t;
            const lat = parseLat(line.slice(7, 15));
            const lon = parseLon(line.slice(15, 24));
            const valid = line[24] === 'A';
            const press = Number(line.slice(25, 30));
            const gps = Number(line.slice(30, 35));
            if (!valid && gps === 0 && press === 0) continue;
            const base = date ? Date.parse(`${date}T00:00:00Z`) / 1000 : null;
            fixes.push({
                p: {
                    lat, lon,
                    alt: Number.isFinite(gps) && gps !== 0 ? gps : Number.isFinite(press) ? press : null,
                    time: base != null ? new Date((base + t) * 1000).toISOString().replace('.000Z', 'Z') : `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`,
                },
                t,
                press: Number.isFinite(press) ? press : null,
                gps: Number.isFinite(gps) && gps !== 0 ? gps : null,
            });
        }
    }

    if (fixes.length > 0) {
        const kept = thin(fixes);
        out.features.push({ id: 'igc-track', kind: 'track', name: header.get('PLT') || header.get('GTY') || 'IGC', points: kept.map(f => f.p) });
        const t0 = fixes[0].t;
        const xs = kept.map(f => f.t - t0);
        const press = kept.map(f => f.press);
        const gps = kept.map(f => f.gps);
        const series = (id: string, labelKey: string, ys: (number | null)[]) => {
            const px: number[] = [];
            const py: number[] = [];
            ys.forEach((y, i) => { if (y != null) { px.push(xs[i]); py.push(y); } });
            if (py.length > 1) out.series.push({ id, labelKey, unit: 'm', xKind: 'time', xs: px, ys: py });
        };
        series('gps', 'gpsAltitude', gps);
        series('press', 'pressureAltitude', press);
        let dist = 0;
        for (let i = 1; i < fixes.length; i += 1) dist += haversine(fixes[i - 1].p, fixes[i].p);
        const alts = fixes.map(f => f.gps ?? f.press).filter((v): v is number => v != null);
        if (alts.length) {
            out.facts.push({ labelKey: 'maxAltitude', value: `${Math.max(...alts)} m` });
            out.facts.push({ labelKey: 'minAltitude', value: `${Math.min(...alts)} m` });
        }
        out.facts.push({ labelKey: 'duration', value: formatDuration(fixes[fixes.length - 1].t - t0) });
        out.facts.push({ labelKey: 'pathLength', value: `${(dist / 1000).toFixed(1)} km` });
    }
    task.forEach((p, i) => out.features.push({ id: `igc-task-${i}`, kind: 'waypoint', name: p.name || `TP${i}`, points: [p] }));
    if (task.length > 1) out.features.push({ id: 'igc-task-line', kind: 'route', name: 'Task', points: task });

    const names: Record<string, string> = { PLT: 'pilot', GTY: 'glider', GID: 'gliderId', DTE: 'date', CID: 'competition' };
    for (const [k, labelKey] of Object.entries(names)) {
        const v = header.get(k);
        if (v) out.facts.unshift({ labelKey, value: v });
    }
    if (recorder) out.facts.push({ labelKey: 'recorder', value: recorder });
    return out;
};

export const formatDuration = (sec: number): string => {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${pad2(m)}m ${pad2(s % 60)}s` : `${m}m ${pad2(s % 60)}s`;
};
