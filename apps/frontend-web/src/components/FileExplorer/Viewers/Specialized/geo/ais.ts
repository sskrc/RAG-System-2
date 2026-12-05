// AIS: NMEA !AIVDM / !AIVDO sentences. The payload is 6-bit armoured; position
// reports (types 1, 2, 3, 18, 19) become one track per ship (MMSI), and the
// static reports (5, 24A) give the name.
import { type GeoExtra, type GeoPt, emptyExtra, thin, utf8, validLatLon } from './types';

const SHIP_TYPES: Record<number, string> = { 30: 'Fishing', 31: 'Towing', 36: 'Sailing', 37: 'Pleasure craft', 52: 'Tug', 60: 'Passenger', 70: 'Cargo', 80: 'Tanker' };
const shipTypeName = (n: number): string => SHIP_TYPES[n] ?? (n >= 60 && n < 70 ? 'Passenger' : n >= 70 && n < 80 ? 'Cargo' : n >= 80 && n < 90 ? 'Tanker' : n > 0 ? String(n) : '');

const unarmor = (payload: string, fill: number): Uint8Array => {
    const bits = new Uint8Array(payload.length * 6);
    for (let i = 0; i < payload.length; i += 1) {
        let v = payload.charCodeAt(i) - 48;
        if (v > 40) v -= 8;
        for (let b = 0; b < 6; b += 1) bits[i * 6 + b] = (v >> (5 - b)) & 1;
    }
    return fill > 0 ? bits.subarray(0, Math.max(0, bits.length - fill)) : bits;
};

const uint = (bits: Uint8Array, start: number, len: number): number => {
    let v = 0;
    for (let i = 0; i < len; i += 1) v = v * 2 + (bits[start + i] ?? 0);
    return v;
};
const sint = (bits: Uint8Array, start: number, len: number): number => {
    const v = uint(bits, start, len);
    return v >= 2 ** (len - 1) ? v - 2 ** len : v;
};
const text6 = (bits: Uint8Array, start: number, chars: number): string => {
    let s = '';
    for (let i = 0; i < chars; i += 1) {
        const v = uint(bits, start + i * 6, 6);
        s += String.fromCharCode(v < 32 ? v + 64 : v);
    }
    return s.replace(/@+$/, '').trim();
};

interface Ship { mmsi: number; name: string; type: string; dest: string; pts: GeoPt[]; msgs: number }

export const readAis = (bytes: Uint8Array): GeoExtra => {
    const text = utf8(bytes);
    const out = emptyExtra('AIS', text.length > 2_000_000 ? text.slice(0, 2_000_000) : text);
    const ships = new Map<number, Ship>();
    const frags = new Map<string, string[]>();
    let sentences = 0;
    const ship = (mmsi: number): Ship => {
        let s = ships.get(mmsi);
        if (!s) { s = { mmsi, name: '', type: '', dest: '', pts: [], msgs: 0 }; ships.set(mmsi, s); }
        return s;
    };
    const handle = (bits: Uint8Array) => {
        if (bits.length < 38) return;
        const type = uint(bits, 0, 6);
        const mmsi = uint(bits, 8, 30);
        const s = ship(mmsi);
        s.msgs += 1;
        let lon = NaN;
        let lat = NaN;
        if ((type === 1 || type === 2 || type === 3) && bits.length >= 116) {
            lon = sint(bits, 61, 28) / 600000;
            lat = sint(bits, 89, 27) / 600000;
        } else if (type === 18 && bits.length >= 112) {
            lon = sint(bits, 57, 28) / 600000;
            lat = sint(bits, 85, 27) / 600000;
        } else if (type === 19 && bits.length >= 144) {
            lon = sint(bits, 61, 28) / 600000;
            lat = sint(bits, 89, 27) / 600000;
        } else if (type === 5 && bits.length >= 420) {
            s.name = text6(bits, 112, 20) || s.name;
            s.type = shipTypeName(uint(bits, 232, 8)) || s.type;
            s.dest = text6(bits, 302, 20) || s.dest;
        } else if (type === 24 && bits.length >= 160 && uint(bits, 38, 2) === 0) {
            s.name = text6(bits, 40, 20) || s.name;
        }
        if (Number.isFinite(lat) && validLatLon(lat, lon) && !(lat === 91 || lon === 181)) s.pts.push({ lat, lon });
    };
    for (const line of text.split(/\r?\n/)) {
        const at = line.search(/![A-Z]{2}VD[MO],/);
        if (at < 0) continue;
        const f = line.slice(at).split('*')[0].split(',');
        if (f.length < 7) continue;
        sentences += 1;
        const total = Number(f[1]);
        const num = Number(f[2]);
        const fill = Number(f[6]) || 0;
        if (total === 1) { handle(unarmor(f[5], fill)); continue; }
        const key = `${f[3]}:${f[4]}`;
        const list = num === 1 ? [] : frags.get(key) ?? [];
        list[num - 1] = f[5];
        frags.set(key, list);
        if (num === total && list.length === total && list.every(x => x != null)) {
            handle(unarmor(list.join(''), fill));
            frags.delete(key);
        }
    }
    const withPts = [...ships.values()].filter(s => s.pts.length > 0).sort((a, b) => b.pts.length - a.pts.length);
    withPts.slice(0, 300).forEach((s) => {
        out.features.push({
            id: `ais-${s.mmsi}`,
            kind: s.pts.length > 1 ? 'track' : 'point',
            name: s.name ? `${s.name} (${s.mmsi})` : String(s.mmsi),
            points: thin(s.pts, 2000),
        });
    });
    out.facts.push({ labelKey: 'sentences', value: String(sentences) });
    out.facts.push({ labelKey: 'ships', value: String(ships.size) });
    out.tables.push({
        titleKey: 'ships',
        headers: ['mmsi', 'name', 'shipType', 'destination', 'positions'],
        rows: [...ships.values()].sort((a, b) => b.msgs - a.msgs).slice(0, 200)
            .map(s => [String(s.mmsi), s.name, s.type, s.dest, String(s.pts.length)]),
        totalRows: ships.size,
    });
    return out;
};
