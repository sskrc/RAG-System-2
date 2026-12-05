// SIMA survey data (.sim, .sima, .apa): CSV records of coordinate points (A01)
// and parcels (D00 ... B01 ... D99). X is north and Y is east, in a Japan plane
// rectangular system whose zone the file rarely names, so it is drawn as a plan.
import { type GeoExtra, emptyExtra } from './types';
import { type RawFeat, placeFeatures } from './place';
import { MAX_FEATURES } from './limits';

const decode = (bytes: Uint8Array): string => {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
    } catch {
        return new TextDecoder('shift_jis').decode(bytes);
    }
};

export const readSima = (bytes: Uint8Array): GeoExtra => {
    const text = decode(bytes);
    const out = emptyExtra('SIMA', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text);
    const byNo = new Map<string, { name: string; x: number; y: number; z: number | null }>();
    const parcels: { name: string; refs: string[] }[] = [];
    let current: { name: string; refs: string[] } | null = null;
    let title = '';
    for (const line of text.split(/\r?\n/)) {
        const f = line.split(',').map(s => s.trim());
        switch (f[0]) {
            case 'G00': title = f[2] ?? ''; break;
            case 'A01': {
                const x = Number(f[3]);
                const y = Number(f[4]);
                const z = f[5] !== undefined && f[5] !== '' ? Number(f[5]) : NaN;
                if (Number.isFinite(x) && Number.isFinite(y)) byNo.set(f[1], { name: f[2] ?? '', x, y, z: Number.isFinite(z) ? z : null });
                break;
            }
            case 'D00': current = { name: f[2] || f[1] || '', refs: [] }; break;
            case 'B01': if (current) current.refs.push(f[1]); break;
            case 'D99': if (current) { parcels.push(current); current = null; } break;
        }
    }
    const raw: RawFeat[] = [];
    parcels.slice(0, MAX_FEATURES).forEach((p, i) => {
        const coords = p.refs.map(r => byNo.get(r)).filter((v): v is NonNullable<typeof v> => v != null).map(v => [v.y, v.x]);
        if (coords.length >= 2) raw.push({ id: `parcel-${i}`, kind: coords.length >= 3 ? 'polygon' : 'line', name: p.name, coords });
    });
    for (const [no, v] of byNo) {
        if (raw.length >= MAX_FEATURES) break;
        raw.push({ id: `pt-${no}`, kind: 'waypoint', name: v.name || no, coords: [v.z != null ? [v.y, v.x, v.z] : [v.y, v.x]] });
    }
    const placed = placeFeatures(raw, null, true);
    out.features = placed.features;
    out.planar = true;
    out.notes.push('simaPlane');
    if (title) out.facts.push({ labelKey: 'title', value: title });
    out.facts.push({ labelKey: 'points', value: String(byNo.size) });
    out.facts.push({ labelKey: 'parcels', value: String(parcels.length) });
    out.tables.push({
        titleKey: 'points',
        headers: ['no', 'name', 'x', 'y', 'z'],
        rows: [...byNo].slice(0, 300).map(([no, v]) => [no, v.name, v.x.toFixed(3), v.y.toFixed(3), v.z != null ? v.z.toFixed(3) : '']),
        totalRows: byNo.size,
    });
    return out;
};
