// GNSS products: RINEX observation / navigation headers with a per-satellite
// count, and SP3 precise orbits (ground tracks of the first satellites).
import { type GeoExtra, type GeoPt, emptyExtra, thin, utf8, isoSeconds } from './types';
import { ecefToGeodetic } from './orbit';

const HEADER_LABELS: [string, string][] = [
    ['RINEX VERSION / TYPE', 'rinexVersion'], ['PGM / RUN BY / DATE', 'program'], ['MARKER NAME', 'marker'], ['MARKER NUMBER', 'markerNumber'],
    ['OBSERVER / AGENCY', 'observer'], ['REC # / TYPE / VERS', 'receiver'], ['ANT # / TYPE', 'antenna'], ['INTERVAL', 'interval'],
    ['TIME OF FIRST OBS', 'firstObs'], ['TIME OF LAST OBS', 'lastObs'],
];

export const readRinex = (bytes: Uint8Array, label: string): GeoExtra => {
    const text = utf8(bytes);
    const lines = text.split(/\r?\n/);
    const first = lines[0] ?? '';
    if (first.startsWith('#') && /^#[a-dA-D][PV]/.test(first)) return readSp3(lines);
    const out = emptyExtra(label, lines.slice(0, 400).join('\n'));
    let end = lines.findIndex(l => l.includes('END OF HEADER'));
    if (end < 0) end = Math.min(lines.length, 60);
    const type = first.slice(20, 21);
    const version = Number(first.slice(0, 9));
    for (let i = 0; i < end; i += 1) {
        const line = lines[i];
        const tag = line.slice(60).trim();
        const hit = HEADER_LABELS.find(([k]) => k === tag);
        if (hit) out.facts.push({ labelKey: hit[1], value: line.slice(0, 60).trim().replace(/\s+/g, ' ') });
        if (tag === 'APPROX POSITION XYZ') {
            const [x, y, z] = line.slice(0, 60).trim().split(/\s+/).map(Number);
            if ([x, y, z].every(Number.isFinite) && (x !== 0 || y !== 0 || z !== 0)) {
                const g = ecefToGeodetic(x / 1000, y / 1000, z / 1000);
                const p: GeoPt = { lat: g.lat, lon: g.lon, alt: g.alt * 1000 };
                out.features.push({ id: 'rinex-station', kind: 'waypoint', name: lines.find(l => l.slice(60).trim() === 'MARKER NAME')?.slice(0, 60).trim() || 'station', points: [p] });
            }
        }
    }
    const counts = new Map<string, number>();
    const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
    let epochs = 0;
    if (type === 'O' && version >= 3) {
        for (let i = end + 1; i < lines.length; i += 1) {
            const l = lines[i];
            if (l[0] === '>') { epochs += 1; continue; }
            if (/^[GRECJIS]\d\d/.test(l)) bump(l.slice(0, 3));
        }
    } else if (type === 'O') {
        // RINEX 2: " yy mm dd hh mm ss.sssssss  f nn" then the satellite list (12 per line), then 5 observations per line.
        const nTypes = Number(lines.slice(0, end).find(l => l.slice(60).trim() === '# / TYPES OF OBSERV')?.slice(0, 6)) || 0;
        const perSat = Math.max(1, Math.ceil(nTypes / 5));
        let i = end + 1;
        while (i < lines.length) {
            const l = lines[i];
            const m = /^ (\d\d) +\d+ +\d+ +\d+ +\d+ +[\d.]+ +(\d) +(\d+)/.exec(l);
            if (!m) { i += 1; continue; }
            epochs += 1;
            const n = Number(m[3]);
            const ids: string[] = [];
            const take = (row: string) => {
                for (let k = 0; k < 12 && ids.length < n; k += 1) {
                    const id = row.slice(32 + k * 3, 35 + k * 3);
                    if (!id.trim()) break;
                    ids.push(id.replace(/^ /, 'G'));
                }
            };
            take(l);
            i += 1;
            while (ids.length < n && i < lines.length) { take(lines[i]); i += 1; }
            ids.forEach(bump);
            i += n * perSat;
        }
    } else if (type === 'N' && version >= 3) {
        for (let i = end + 1; i < lines.length; i += 1) if (/^[GRECJIS]\d\d /.test(lines[i])) bump(lines[i].slice(0, 3));
    }
    if (epochs > 0) out.facts.push({ labelKey: 'epochs', value: String(epochs) });
    if (counts.size > 0) {
        out.tables.push({
            titleKey: type === 'N' ? 'navRecords' : 'obsEpochs',
            headers: ['satellite', 'count'],
            rows: [...counts].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 200).map(([k, v]) => [k, String(v)]),
            totalRows: counts.size,
        });
    } else {
        out.notes.push('headerOnly');
    }
    return out;
};

const readSp3 = (lines: string[]): GeoExtra => {
    const out = emptyExtra('SP3', lines.slice(0, 200).join('\n'));
    const head = lines[0];
    const m = /^#[a-dA-D][PV] *(\d{4}) +(\d+) +(\d+) +(\d+) +(\d+) +([\d.]+) +(\d+) +(\S+) +(\S+)/.exec(head);
    if (m) {
        out.facts.push({ labelKey: 'firstEpoch', value: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')} ${m[4].padStart(2, '0')}:${m[5].padStart(2, '0')}` });
        out.facts.push({ labelKey: 'epochs', value: m[7] });
        out.facts.push({ labelKey: 'refFrame', value: m[9] });
    }
    const tracks = new Map<string, GeoPt[]>();
    let ms = NaN;
    for (const l of lines) {
        if (l[0] === '*') {
            const f = l.slice(1).trim().split(/\s+/).map(Number);
            ms = Date.UTC(f[0], f[1] - 1, f[2], f[3], f[4], Math.floor(f[5]));
        } else if (l[0] === 'P' && Number.isFinite(ms)) {
            const id = l.slice(1, 4);
            const [x, y, z] = l.slice(4).trim().split(/\s+/).slice(0, 3).map(Number);
            if (![x, y, z].every(Number.isFinite) || (x === 0 && y === 0 && z === 0)) continue;
            const g = ecefToGeodetic(x, y, z);
            const list = tracks.get(id) ?? [];
            list.push({ lat: g.lat, lon: g.lon, alt: g.alt * 1000, time: isoSeconds(ms / 1000) });
            tracks.set(id, list);
        }
    }
    let n = 0;
    for (const [id, pts] of tracks) {
        if (n >= 12) break;
        n += 1;
        let seg: GeoPt[] = [];
        const flush = () => { if (seg.length > 1) out.features.push({ id: `sp3-${id}-${out.features.length}`, kind: 'track', name: id, points: thin(seg, 2000) }); seg = []; };
        pts.forEach((p, i) => {
            if (i > 0 && Math.abs(p.lon - pts[i - 1].lon) > 180) flush();
            seg.push(p);
        });
        flush();
    }
    out.tables.push({
        titleKey: 'obsEpochs',
        headers: ['satellite', 'count'],
        rows: [...tracks].map(([k, v]) => [k, String(v.length)]).slice(0, 200),
        totalRows: tracks.size,
    });
    if (tracks.size > 12) out.notes.push('truncated');
    return out;
};
