import { type GeoExtra, type GeoFeat, type GeoPt, emptyExtra, latin1, utf8 } from '../geo/types';

// MapInfo interchange: the geometry of a .mif file (Point, Line, Pline, Region,
// Rect, Collection). A longitude/latitude CoordSys is drawn on the map; other
// systems are drawn as a plan. The attributes live in the sibling .mid.

export const looksLikeMif = (head: Uint8Array): boolean => /^\s*Version\s+\d+/im.test(latin1(head.subarray(0, 2048))) && /\b(CoordSys|Columns|Data)\b/i.test(latin1(head.subarray(0, 8192)));

export function readMif(bytes: Uint8Array): GeoExtra {
    const text = /charset\s+"?(WindowsLatin1|Neutral)/i.test(latin1(bytes.subarray(0, 2048))) ? latin1(bytes) : utf8(bytes);
    const lines = text.split(/\r?\n/);
    const out = emptyExtra('MapInfo MIF', text.slice(0, 400000));
    let i = 0;
    let coordSys = '';
    const columns: string[][] = [];
    let version = ''; let delimiter = '';
    for (; i < lines.length; i++) {
        const l = lines[i].trim();
        if (/^data$/i.test(l)) { i++; break; }
        let m: RegExpMatchArray | null;
        if ((m = l.match(/^version\s+(\S+)/i))) version = m[1];
        else if ((m = l.match(/^delimiter\s+"(.*)"/i))) delimiter = m[1];
        else if ((m = l.match(/^coordsys\s+(.*)/i))) coordSys = m[1];
        else if ((m = l.match(/^columns\s+(\d+)/i))) {
            const n = Math.min(Number(m[1]), 1000);
            for (let k = 0; k < n && i + 1 < lines.length; k++) {
                const parts = lines[++i].trim().split(/\s+/);
                columns.push([parts[0], parts.slice(1).join(' ')]);
            }
        }
    }
    const geographic = /earth\s+projection\s+1\s*,/i.test(coordSys) || (/^\s*$/.test(coordSys) && false);
    const planar = !geographic;
    out.planar = planar;
    if (planar) out.notes.push(/nonearth/i.test(coordSys) ? 'planar' : coordSys ? 'unsupportedCrs' : 'noCrs');
    const nums = (s: string) => s.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    const pt = (x: number, y: number): GeoPt => ({ lat: y, lon: x });
    const features: GeoFeat[] = [];
    const counts = new Map<string, number>();
    const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
    const readPoints = (n: number): GeoPt[] => {
        const pts: GeoPt[] = [];
        for (let k = 0; k < n && i < lines.length; k++) { const v = nums(lines[i++]); if (v.length >= 2) pts.push(pt(v[0], v[1])); }
        return pts;
    };
    const keywordRe = /^(point|line|pline|region|rect|roundrect|arc|ellipse|text|multipoint|collection|none)\b/i;
    let guard = 0;
    while (i < lines.length && guard++ < 2_000_000) {
        const l = lines[i].trim();
        const m = l.match(keywordRe);
        if (!m) { i++; continue; }
        i++;
        const kind = m[1].toLowerCase();
        const rest = l.slice(m[0].length);
        bump(kind);
        if (features.length >= 5000 && kind !== 'none') continue;
        const id = `m${features.length}`;
        if (kind === 'point') { const v = nums(rest); if (v.length >= 2) features.push({ id, kind: 'point', points: [pt(v[0], v[1])] }); }
        else if (kind === 'line') { const v = nums(rest); if (v.length >= 4) features.push({ id, kind: 'line', points: [pt(v[0], v[1]), pt(v[2], v[3])] }); }
        else if (kind === 'rect' || kind === 'roundrect') {
            const v = nums(rest);
            if (v.length >= 4) features.push({ id, kind: 'polygon', closed: true, points: [pt(v[0], v[1]), pt(v[2], v[1]), pt(v[2], v[3]), pt(v[0], v[3])] });
        } else if (kind === 'pline') {
            const mm = rest.match(/multiple\s+(\d+)/i);
            const sections = mm ? Number(mm[1]) : 1;
            for (let s = 0; s < sections && i < lines.length; s++) {
                const n = (s === 0 && !mm ? Number(rest.trim().split(/\s+/)[0]) : Number(lines[i++].trim())) || 0;
                const pts = readPoints(n);
                if (pts.length >= 2) features.push({ id: `${id}.${s}`, kind: 'line', points: pts });
            }
        } else if (kind === 'region') {
            const n = Number(rest.trim());
            for (let s = 0; s < n && i < lines.length; s++) {
                const cnt = Number(lines[i++].trim()) || 0;
                const pts = readPoints(cnt);
                if (pts.length >= 3) features.push({ id: `${id}.${s}`, kind: 'polygon', closed: true, points: pts });
            }
        } else if (kind === 'ellipse' || kind === 'arc') {
            const v = nums(rest);
            if (v.length >= 4) {
                const cx = (v[0] + v[2]) / 2; const cy = (v[1] + v[3]) / 2; const rx = Math.abs(v[2] - v[0]) / 2; const ry = Math.abs(v[3] - v[1]) / 2;
                const pts: GeoPt[] = [];
                for (let k = 0; k <= 48; k++) pts.push(pt(cx + rx * Math.cos((k / 48) * 2 * Math.PI), cy + ry * Math.sin((k / 48) * 2 * Math.PI)));
                features.push({ id, kind: kind === 'arc' ? 'line' : 'polygon', closed: kind === 'ellipse', points: pts });
            }
        }
    }
    out.features = features;
    out.facts.push({ labelKey: 'version', value: version });
    if (coordSys) out.facts.push({ labelKey: 'crs', value: coordSys.slice(0, 160) });
    if (delimiter) out.facts.push({ labelKey: 'delimiter', value: delimiter === '\t' ? 'tab' : delimiter });
    out.facts.push({ labelKey: 'objects', value: String([...counts.values()].reduce((a, b) => a + b, 0)) });
    if (counts.size) out.tables.push({ titleKey: 'objectTypes', headers: ['type', 'count'], rows: [...counts.entries()].map(([k, v]) => [k, String(v)]) });
    if (columns.length) out.tables.push({ titleKey: 'attributes', headers: ['name', 'type'], rows: columns });
    return out;
}
