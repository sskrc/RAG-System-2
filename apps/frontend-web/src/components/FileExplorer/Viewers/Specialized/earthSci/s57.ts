import { type GeoExtra, type GeoFeat, type GeoPt, emptyExtra } from '../geo/types';

// Electronic navigational charts in ISO 8211 (S-57 `.000` base cells): the
// points, lines and areas of every feature, resolved through the node and edge
// records. S-101 cells use other record names; their records are counted and
// the geometry is not drawn.

/** An ISO 8211 file starts with a data descriptive record: 5 digits of length, `3`, `L`. */
export const looksLikeIso8211 = (head: Uint8Array): boolean => head.length >= 24 && head.subarray(0, 5).every(c => c >= 0x30 && c <= 0x39) && head[6] === 0x4c && head[5] >= 0x31 && head[5] <= 0x33;

const OBJECTS: Record<number, string> = {
    1: 'ADMARE', 2: 'AIRARE', 3: 'ACHBRT', 4: 'ACHARE', 5: 'BCNCAR', 6: 'BCNISD', 7: 'BCNLAT', 8: 'BCNSAW', 9: 'BCNSPP', 10: 'BERTHS', 11: 'BRIDGE', 12: 'BUISGL', 13: 'BUAARE', 14: 'BOYCAR', 15: 'BOYINB', 16: 'BOYISD', 17: 'BOYLAT', 18: 'BOYSAW', 19: 'BOYSPP',
    20: 'CBLARE', 21: 'CBLOHD', 22: 'CBLSUB', 23: 'CANALS', 24: 'CANBNK', 25: 'CTSARE', 26: 'CAUSWY', 27: 'CTNARE', 28: 'CHKPNT', 29: 'CGUSTA', 30: 'COALNE', 31: 'CONZNE', 32: 'COSARE', 33: 'CTRPNT', 34: 'CONVYR', 35: 'CRANES', 36: 'CURENT', 37: 'CUSZNE', 38: 'DAMCON', 39: 'DAYMAR',
    40: 'DWRTCL', 41: 'DWRTPT', 42: 'DEPARE', 43: 'DEPCNT', 44: 'DISMAR', 45: 'DOCARE', 46: 'DRGARE', 47: 'DRYDOC', 48: 'DMPGRD', 49: 'DYKCON', 50: 'EXEZNE', 51: 'FAIRWY', 52: 'FNCLNE', 53: 'FERYRT', 54: 'FSHZNE', 55: 'FSHFAC', 56: 'FSHGRD', 57: 'FLODOC', 58: 'FOGSIG', 59: 'FORSTC',
    60: 'FRPARE', 61: 'GATCON', 62: 'GRIDRN', 63: 'HRBARE', 64: 'HRBFAC', 65: 'HULKES', 66: 'ICEARE', 67: 'ICNARE', 68: 'ISTZNE', 69: 'LAKARE', 70: 'LAKSHR', 71: 'LNDARE', 72: 'LNDELV', 73: 'LNDRGN', 74: 'LNDMRK', 75: 'LIGHTS', 76: 'LITFLT', 77: 'LITVES', 78: 'LOCMAG', 79: 'LOKBSN',
    80: 'LOGPON', 81: 'MAGVAR', 82: 'MARCUL', 83: 'MIPARE', 84: 'MORFAC', 85: 'NAVLNE', 86: 'OBSTRN', 87: 'OFSPLF', 88: 'OSPARE', 89: 'OILBAR', 90: 'PILPNT', 91: 'PILBOP', 92: 'PIPARE', 93: 'PIPOHD', 94: 'PIPSOL', 95: 'PONTON', 96: 'PRCARE', 97: 'PRDARE', 98: 'PYLONS', 99: 'RADLNE',
    100: 'RADRNG', 101: 'RADRFL', 102: 'RADSTA', 103: 'RTPBCN', 104: 'RDOCAL', 105: 'RDOSTA', 106: 'RAILWY', 107: 'RAPIDS', 108: 'RCRTCL', 109: 'RECTRC', 110: 'RCTLPT', 111: 'RSCSTA', 112: 'RESARE', 113: 'RETRFL', 114: 'RIVERS', 115: 'RIVBNK', 116: 'ROADWY', 117: 'RUNWAY', 118: 'SNDWAV',
    119: 'SEAARE', 120: 'SPLARE', 121: 'SBDARE', 122: 'SLCONS', 123: 'SISTAT', 124: 'SISTAW', 125: 'SILTNK', 126: 'SLOTOP', 127: 'SLOGRD', 128: 'SMCFAC', 129: 'SOUNDG', 130: 'SPRING', 131: 'SQUARE', 132: 'STSLNE', 133: 'SUBTLN', 134: 'SWPARE', 135: 'TESARE', 143: 'TIDEWY',
    144: 'TOPMAR', 145: 'TSELNE', 146: 'TSSBND', 147: 'TSSCRS', 148: 'TSSLPT', 149: 'TSSRON', 150: 'TSEZNE', 151: 'TUNNEL', 152: 'TWRTPT', 153: 'UWTROC', 154: 'UNSARE', 155: 'VEGATN', 156: 'WATTUR', 157: 'WATFAL', 158: 'WEDKLP', 159: 'WRECKS', 300: 'M_ACCY', 301: 'M_CSCL', 302: 'M_COVR',
    303: 'M_HOPA', 304: 'M_NSYS', 305: 'M_FDAT', 306: 'M_SREL', 307: 'M_SDAT', 308: 'M_VDAT',
};

interface Rec { fields: Map<string, Uint8Array[]> }

function* records(b: Uint8Array): Generator<Rec> {
    let p = 0;
    while (p + 24 <= b.length) {
        const len = Number(String.fromCharCode(...b.subarray(p, p + 5)));
        if (!Number.isFinite(len) || len < 24 || p + len > b.length) break;
        const base = Number(String.fromCharCode(...b.subarray(p + 12, p + 17)));
        const lenSize = b[p + 20] - 0x30; const posSize = b[p + 21] - 0x30; const tagSize = b[p + 23] - 0x30;
        const fields = new Map<string, Uint8Array[]>();
        let d = p + 24;
        const entry = tagSize + lenSize + posSize;
        while (d + entry <= p + base && b[d] !== 0x1e) {
            const tag = String.fromCharCode(...b.subarray(d, d + tagSize));
            const flen = Number(String.fromCharCode(...b.subarray(d + tagSize, d + tagSize + lenSize)));
            const fpos = Number(String.fromCharCode(...b.subarray(d + tagSize + lenSize, d + entry)));
            const data = b.subarray(p + base + fpos, p + base + fpos + flen);
            const list = fields.get(tag);
            if (list) list.push(data); else fields.set(tag, [data]);
            d += entry;
        }
        yield { fields };
        p += len;
    }
}

const le = (b: Uint8Array, o: number, n: number) => { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 256 + b[o + i]; return v; };
const s32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getInt32(0, true);
/** The characters before the first ISO 8211 field or unit terminator. */
const text = (b: Uint8Array) => {
    let end = 0;
    while (end < b.length && b[end] !== 0x1e && b[end] !== 0x1f) end++;
    return new TextDecoder('latin1').decode(b.subarray(0, end));
};

interface Edge { begin: number; end: number; pts: GeoPt[] }

export function readS57(bytes: Uint8Array): GeoExtra {
    const out = emptyExtra('S-57 ENC');
    let comf = 10_000_000;
    const nodes = new Map<number, GeoPt[]>();
    const edges = new Map<number, Edge>();
    interface Feat { prim: number; obj: number; spatial: { rcnm: number; rcid: number; ornt: number; usag: number }[]; name: string | null }
    const feats: Feat[] = [];
    const counts = new Map<string, number>();
    const tagCount = new Map<string, number>();
    let dataset = '';
    let first = true;
    for (const rec of records(bytes)) {
        if (first) { first = false; continue; } // the descriptive record
        for (const tag of rec.fields.keys()) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
        const dsid = rec.fields.get('DSID')?.[0];
        if (dsid && dsid.length > 12) {
            dataset = text(dsid.subarray(10));
        }
        const dspm = rec.fields.get('DSPM')?.[0];
        if (dspm && dspm.length >= 20) comf = le(dspm, 16, 4) || comf;
        const vrid = rec.fields.get('VRID')?.[0];
        if (vrid && vrid.length >= 8) {
            const rcnm = vrid[0]; const rcid = le(vrid, 1, 4);
            const sg2d = rec.fields.get('SG2D')?.[0];
            const pts: GeoPt[] = [];
            if (sg2d) for (let o = 0; o + 8 <= sg2d.length; o += 8) pts.push({ lat: s32(sg2d, o) / comf, lon: s32(sg2d, o + 4) / comf });
            const sg3d = rec.fields.get('SG3D')?.[0];
            if (sg3d) for (let o = 0; o + 12 <= sg3d.length; o += 12) pts.push({ lat: s32(sg3d, o) / comf, lon: s32(sg3d, o + 4) / comf, alt: s32(sg3d, o + 8) / 10 });
            if (rcnm === 110 || rcnm === 120) nodes.set(rcid, pts);
            else if (rcnm === 130) {
                const vrpt = rec.fields.get('VRPT')?.[0];
                let begin = -1; let end = -1;
                if (vrpt && vrpt.length >= 20) { begin = le(vrpt, 1, 4); end = le(vrpt, 11, 4); }
                edges.set(rcid, { begin, end, pts });
            }
            continue;
        }
        const frid = rec.fields.get('FRID')?.[0];
        if (frid && frid.length >= 12) {
            const prim = frid[5]; const obj = le(frid, 8, 2);
            const spatial: Feat['spatial'] = [];
            const fspt = rec.fields.get('FSPT')?.[0];
            if (fspt) for (let o = 0; o + 8 <= fspt.length; o += 8) spatial.push({ rcnm: fspt[o], rcid: le(fspt, o + 1, 4), ornt: fspt[o + 5], usag: fspt[o + 6] });
            let name: string | null = null;
            const attf = rec.fields.get('ATTF')?.[0];
            if (attf) {
                for (let o = 0; o + 3 <= attf.length;) {
                    const code = le(attf, o, 2);
                    let e = o + 2;
                    while (e < attf.length && attf[e] !== 0x1f && attf[e] !== 0x1e) e++;
                    if (code === 116) name = text(attf.subarray(o + 2, e));
                    o = e + 1;
                }
            }
            feats.push({ prim, obj, spatial, name });
            const cls = OBJECTS[obj] ?? `OBJL ${obj}`;
            counts.set(cls, (counts.get(cls) ?? 0) + 1);
        }
    }
    if (feats.length === 0 && nodes.size === 0 && edges.size === 0) {
        // S-101 or another ISO 8211 product: count the records by field name
        out.notes.push('s101NoGeometry');
        out.facts.push({ labelKey: 'recordFields', value: [...tagCount.entries()].map(([k, v]) => `${k} x${v}`).join(', ') });
        out.rawText = out.facts.map(f => `${f.labelKey}: ${f.value}`).join('\n');
        out.label = 'S-101 / ISO 8211';
        return out;
    }
    const edgeCoords = (id: number, reverse: boolean): GeoPt[] => {
        const e = edges.get(id);
        if (!e) return [];
        const a = nodes.get(e.begin)?.[0]; const z = nodes.get(e.end)?.[0];
        const pts = [...(a ? [a] : []), ...e.pts, ...(z ? [z] : [])];
        return reverse ? pts.reverse() : pts;
    };
    const features: GeoFeat[] = [];
    for (let i = 0; i < feats.length && features.length < 5000; i++) {
        const f = feats[i];
        const label = OBJECTS[f.obj] ?? `OBJL ${f.obj}`;
        const name = f.name ? `${label} ${f.name}` : label;
        if (f.prim === 1) {
            const sp = f.spatial[0];
            for (const p of (sp && nodes.get(sp.rcid)) ?? []) features.push({ id: `f${i}.${features.length}`, kind: 'point', name, points: [p] });
        } else if (f.prim === 2) {
            const pts: GeoPt[] = [];
            for (const sp of f.spatial) if (sp.rcnm === 130) pts.push(...edgeCoords(sp.rcid, sp.ornt === 2));
            if (pts.length >= 2) features.push({ id: `f${i}`, kind: 'line', name, points: pts });
        } else if (f.prim === 3) {
            let ring: GeoPt[] = [];
            let ringIdx = 0;
            const flush = (hole: boolean) => {
                if (ring.length >= 3) features.push({ id: `f${i}.${ringIdx++}`, kind: 'polygon', closed: true, name: hole ? `${name} (hole)` : name, points: ring });
                ring = [];
            };
            let prevUsage = 1;
            for (const sp of f.spatial) {
                if (sp.rcnm !== 130) continue;
                if (sp.usag !== prevUsage && ring.length) flush(prevUsage === 2);
                prevUsage = sp.usag;
                ring.push(...edgeCoords(sp.rcid, sp.ornt === 2));
            }
            flush(prevUsage === 2);
        }
    }
    out.features = features;
    out.facts.push({ labelKey: 'title', value: dataset });
    out.facts.push({ labelKey: 'objects', value: String(feats.length) });
    out.facts.push({ labelKey: 'nodes', value: String(nodes.size) });
    out.facts.push({ labelKey: 'edges', value: String(edges.size) });
    out.tables.push({ titleKey: 'objectTypes', headers: ['type', 'count'], rows: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)]) });
    out.rawText = out.facts.map(f => `${f.labelKey}: ${f.value}`).join('\n');
    return out;
}
