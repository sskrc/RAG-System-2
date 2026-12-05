import { unzlibSync } from 'fflate';
import { MAX_FEATURES } from '../geo/limits';
import { type GeoExtra, type GeoFeat, emptyExtra, utf8, validLatLon } from '../geo/types';

// OpenStreetMap data for the map: the XML (.osm), the protocol-buffer blocks
// (.osm.pbf, zlib or raw blobs) and the o5m stream. Every reader returns
// tagged nodes as points, the ways as lines or areas (the first MAX_FEATURES
// that have all their nodes) and the counts; relations are counted only.

const MAX_NODES = 2_000_000;
const MAX_POINTS = 1500;
const AREA_KEYS = new Set(['building', 'landuse', 'natural', 'leisure', 'amenity', 'area', 'shop', 'tourism', 'boundary', 'place']);

type Tags = Record<string, string>;

interface Collector {
    nodes: Map<number, number>;
    lats: number[];
    lons: number[];
    nodeCount: number;
    wayCount: number;
    relationCount: number;
    features: GeoFeat[];
    points: GeoFeat[];
    wayTotal: number;
    skippedWays: number;
    keyCounts: Map<string, number>;
    nodeCapReached: boolean;
}

const newCollector = (): Collector => ({ nodes: new Map(), lats: [], lons: [], nodeCount: 0, wayCount: 0, relationCount: 0, features: [], points: [], wayTotal: 0, skippedWays: 0, keyCounts: new Map(), nodeCapReached: false });

function addNode(c: Collector, id: number, lat: number, lon: number, tags: Tags | null) {
    c.nodeCount++;
    if (c.nodes.size < MAX_NODES) {
        c.nodes.set(id, c.lats.length);
        c.lats.push(lat);
        c.lons.push(lon);
    } else c.nodeCapReached = true;
    if (tags && c.points.length < MAX_POINTS && validLatLon(lat, lon) && (tags.name || tags.amenity || tags.place || tags.shop || tags.tourism || tags.natural)) {
        c.points.push({ id: `n${id}`, kind: 'point', name: tags.name ?? tags.amenity ?? tags.place ?? tags.shop ?? tags.tourism ?? tags.natural ?? null, points: [{ lat, lon }] });
    }
}

function addWay(c: Collector, id: number, refs: number[], tags: Tags) {
    c.wayCount++;
    for (const k of Object.keys(tags)) {
        if (k === 'highway' || k === 'building' || k === 'waterway' || k === 'landuse' || k === 'natural' || k === 'railway' || k === 'leisure' || k === 'amenity') {
            const key = `${k}=${tags[k]}`;
            c.keyCounts.set(key, (c.keyCounts.get(key) ?? 0) + 1);
        }
    }
    if (c.features.length >= MAX_FEATURES) { c.wayTotal++; return; }
    c.wayTotal++;
    const points = [];
    for (const r of refs) {
        const at = c.nodes.get(r);
        if (at === undefined) continue;
        points.push({ lat: c.lats[at], lon: c.lons[at] });
    }
    if (points.length < 2) { c.skippedWays++; return; }
    const closed = refs.length > 3 && refs[0] === refs[refs.length - 1];
    const area = closed && (tags.area === 'yes' || Object.keys(tags).some(k => AREA_KEYS.has(k) && !(k === 'area' && tags.area === 'no')));
    c.features.push({ id: `w${id}`, kind: area ? 'polygon' : 'line', name: tags.name ?? tags.highway ?? tags.building ?? tags.waterway ?? tags.landuse ?? tags.natural ?? null, points, closed: area });
}

function finish(c: Collector, label: string, extra: { generator?: string; bbox?: string; rawText: string }): GeoExtra {
    const out = emptyExtra(label, extra.rawText);
    out.features = [...c.features, ...c.points];
    out.facts.push({ labelKey: 'nodes', value: c.nodeCount.toLocaleString() });
    out.facts.push({ labelKey: 'ways', value: c.wayCount.toLocaleString() });
    out.facts.push({ labelKey: 'relations', value: c.relationCount.toLocaleString() });
    if (extra.generator) out.facts.push({ labelKey: 'program', value: extra.generator });
    if (extra.bbox) out.facts.push({ labelKey: 'bounds', value: extra.bbox });
    const top = [...c.keyCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
    if (top.length) out.tables.push({ titleKey: 'osmTags', headers: ['tag', 'count'], rows: top.map(([k, v]) => [k, String(v)]) });
    if (c.wayTotal > c.features.length + c.skippedWays || c.nodeCapReached) out.notes.push('truncated');
    return out;
}

// ---------------------------------------------------------------- XML

export function readOsmXml(bytes: Uint8Array): GeoExtra {
    const text = utf8(bytes);
    const c = newCollector();
    const re = /<(node|way|relation|nd|tag)\b([^>]*?)(\/?)>|<\/(node|way|relation)>/g;
    const attrRe = /([\w:]+)="([^"]*)"/g;
    const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const attrs = (s: string) => { const o: Record<string, string> = {}; let m: RegExpExecArray | null; attrRe.lastIndex = 0; while ((m = attrRe.exec(s))) o[m[1]] = unescape(m[2]); return o; };
    let cur: { type: string; a: Record<string, string>; refs: number[]; tags: Tags } | null = null;
    const close = () => {
        if (!cur) return;
        if (cur.type === 'node') {
            const lat = Number(cur.a.lat); const lon = Number(cur.a.lon);
            if (Number.isFinite(lat) && Number.isFinite(lon)) addNode(c, Number(cur.a.id), lat, lon, Object.keys(cur.tags).length ? cur.tags : null);
        } else if (cur.type === 'way') addWay(c, Number(cur.a.id), cur.refs, cur.tags);
        else c.relationCount++;
        cur = null;
    };
    let generator = '';
    const bounds = /<bounds\b([^>]*)\/?>/.exec(text.slice(0, 4000));
    const root = /<osm\b([^>]*)>/.exec(text.slice(0, 4000));
    if (root) generator = attrs(root[1]).generator ?? '';
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        if (m[4]) { close(); continue; }
        const [, kind, rest, selfClose] = m;
        if (kind === 'node' || kind === 'way' || kind === 'relation') {
            close();
            cur = { type: kind, a: attrs(rest), refs: [], tags: {} };
            if (selfClose) close();
        } else if (cur && kind === 'nd') {
            cur.refs.push(Number(attrs(rest).ref));
        } else if (cur && kind === 'tag') {
            const a = attrs(rest);
            if (a.k !== undefined) cur.tags[a.k] = a.v ?? '';
        }
    }
    close();
    let bbox: string | undefined;
    if (bounds) { const a = attrs(bounds[1]); if (a.minlat) bbox = `${a.minlat},${a.minlon} - ${a.maxlat},${a.maxlon}`; }
    return finish(c, 'OSM XML', { generator, bbox, rawText: text.slice(0, 400000) });
}

// ---------------------------------------------------------------- PBF

/** A protocol-buffer reader over one message. Varints are read as numbers (exact up to 2^53). */
class Pb {
    pos: number;
    constructor(readonly b: Uint8Array, start = 0, readonly end = b.length) { this.pos = start; }
    get done() { return this.pos >= this.end; }
    varint(): number {
        let lo = 0; let hi = 0; let shift = 0;
        for (let i = 0; i < 10; i++) {
            const byte = this.b[this.pos++];
            if (shift < 28) lo |= (byte & 0x7f) << shift;
            else if (shift < 32) { lo |= (byte & 0x7f) << shift; hi |= (byte & 0x7f) >> (32 - shift); }
            else hi |= (byte & 0x7f) << (shift - 32);
            if (!(byte & 0x80)) break;
            shift += 7;
        }
        return (hi >>> 0) * 4294967296 + (lo >>> 0);
    }
    sint(): number { const v = this.varint(); return v % 2 === 0 ? v / 2 : -(v + 1) / 2; }
    bytes(): Uint8Array { const n = this.varint(); const s = this.pos; this.pos += n; return this.b.subarray(s, s + n); }
    skip(wire: number) {
        if (wire === 0) this.varint();
        else if (wire === 1) this.pos += 8;
        else if (wire === 2) { const n = this.varint(); this.pos += n; }
        else if (wire === 5) this.pos += 4;
        else throw new Error('protobuf wire type');
    }
    packedVarints(signed: boolean, limit = 10_000_000): number[] {
        const sub = new Pb(this.bytes());
        const out: number[] = [];
        while (!sub.done && out.length < limit) out.push(signed ? sub.sint() : sub.varint());
        return out;
    }
}

const textOf = (b: Uint8Array) => new TextDecoder('utf-8').decode(b);

export function readOsmPbf(bytes: Uint8Array): GeoExtra {
    const c = newCollector();
    let generator = '';
    let bbox: string | undefined;
    let p = 0;
    let blocks = 0;
    while (p + 4 <= bytes.length && blocks < 100000) {
        const hlen = (bytes[p] << 24 | bytes[p + 1] << 16 | bytes[p + 2] << 8 | bytes[p + 3]) >>> 0;
        if (hlen === 0 || hlen > 65536 || p + 4 + hlen > bytes.length) break;
        const hdr = new Pb(bytes, p + 4, p + 4 + hlen);
        let type = ''; let dataSize = 0;
        while (!hdr.done) {
            const tag = hdr.varint();
            const f = tag >> 3; const w = tag & 7;
            if (f === 1 && w === 2) type = textOf(hdr.bytes());
            else if (f === 3 && w === 0) dataSize = hdr.varint();
            else hdr.skip(w);
        }
        const bodyStart = p + 4 + hlen;
        if (dataSize <= 0 || bodyStart + dataSize > bytes.length) break;
        const blob = new Pb(bytes, bodyStart, bodyStart + dataSize);
        let raw: Uint8Array | null = null;
        while (!blob.done) {
            const tag = blob.varint();
            const f = tag >> 3; const w = tag & 7;
            if (f === 1 && w === 2) raw = blob.bytes();
            else if (f === 3 && w === 2) raw = unzlibSync(blob.bytes());
            else blob.skip(w);
        }
        p = bodyStart + dataSize;
        blocks++;
        if (!raw) continue;
        if (type === 'OSMHeader') {
            const h = new Pb(raw);
            while (!h.done) {
                const tag = h.varint();
                const f = tag >> 3; const w = tag & 7;
                if (f === 16 && w === 2) generator = textOf(h.bytes());
                else if (f === 1 && w === 2) {
                    const bb = new Pb(h.bytes());
                    const v: Record<number, number> = {};
                    while (!bb.done) { const t2 = bb.varint(); if ((t2 & 7) === 0) v[t2 >> 3] = bb.sint(); else bb.skip(t2 & 7); }
                    bbox = `${(v[4] / 1e9).toFixed(5)},${(v[1] / 1e9).toFixed(5)} - ${(v[3] / 1e9).toFixed(5)},${(v[2] / 1e9).toFixed(5)}`;
                } else h.skip(w);
            }
        } else if (type === 'OSMData') readPrimitiveBlock(c, raw);
        if (c.features.length >= MAX_FEATURES && c.nodes.size >= MAX_NODES) break;
    }
    return finish(c, 'OSM PBF', { generator, bbox, rawText: `OSM PBF ${blocks} blocks\n${generator}` });
}

function readPrimitiveBlock(c: Collector, raw: Uint8Array) {
    const blk = new Pb(raw);
    const strings: string[] = [];
    const groups: Uint8Array[] = [];
    let gran = 100; let latOff = 0; let lonOff = 0;
    while (!blk.done) {
        const tag = blk.varint();
        const f = tag >> 3; const w = tag & 7;
        if (f === 1 && w === 2) { const st = new Pb(blk.bytes()); while (!st.done) { const t2 = st.varint(); if ((t2 >> 3) === 1) strings.push(textOf(st.bytes())); else st.skip(t2 & 7); } }
        else if (f === 2 && w === 2) groups.push(blk.bytes());
        else if (f === 17 && w === 0) gran = blk.varint();
        else if (f === 19 && w === 0) latOff = blk.sint();
        else if (f === 20 && w === 0) lonOff = blk.sint();
        else blk.skip(w);
    }
    const tagsOf = (keys: number[], vals: number[]): Tags => { const t: Tags = {}; for (let i = 0; i < keys.length; i++) t[strings[keys[i]] ?? ''] = strings[vals[i]] ?? ''; return t; };
    const toDeg = (off: number, v: number) => (off + gran * v) / 1e9;
    for (const g of groups) {
        const grp = new Pb(g);
        while (!grp.done) {
            const tag = grp.varint();
            const f = tag >> 3; const w = tag & 7;
            if (w !== 2) { grp.skip(w); continue; }
            const body = grp.bytes();
            if (f === 2) {
                const d = new Pb(body);
                let ids: number[] = []; let lats: number[] = []; let lons: number[] = []; let kv: number[] = [];
                while (!d.done) {
                    const t2 = d.varint();
                    const f2 = t2 >> 3; const w2 = t2 & 7;
                    if (f2 === 1 && w2 === 2) ids = d.packedVarints(true);
                    else if (f2 === 8 && w2 === 2) lats = d.packedVarints(true);
                    else if (f2 === 9 && w2 === 2) lons = d.packedVarints(true);
                    else if (f2 === 10 && w2 === 2) kv = d.packedVarints(false);
                    else d.skip(w2);
                }
                let id = 0; let la = 0; let lo = 0; let k = 0;
                for (let i = 0; i < ids.length; i++) {
                    id += ids[i]; la += lats[i]; lo += lons[i];
                    let tags: Tags | null = null;
                    if (kv.length) {
                        while (k < kv.length && kv[k] !== 0) { tags ??= {}; tags[strings[kv[k]] ?? ''] = strings[kv[k + 1]] ?? ''; k += 2; }
                        k++;
                    }
                    addNode(c, id, toDeg(latOff, la), toDeg(lonOff, lo), tags);
                }
            } else if (f === 1) {
                const n = new Pb(body);
                let id = 0; let keys: number[] = []; let vals: number[] = []; let la = 0; let lo = 0;
                while (!n.done) {
                    const t2 = n.varint();
                    const f2 = t2 >> 3; const w2 = t2 & 7;
                    if (f2 === 1 && w2 === 0) id = n.sint();
                    else if (f2 === 2 && w2 === 2) keys = n.packedVarints(false);
                    else if (f2 === 3 && w2 === 2) vals = n.packedVarints(false);
                    else if (f2 === 8 && w2 === 0) la = n.sint();
                    else if (f2 === 9 && w2 === 0) lo = n.sint();
                    else n.skip(w2);
                }
                addNode(c, id, toDeg(latOff, la), toDeg(lonOff, lo), keys.length ? tagsOf(keys, vals) : null);
            } else if (f === 3) {
                const wy = new Pb(body);
                let id = 0; let keys: number[] = []; let vals: number[] = []; let refs: number[] = [];
                while (!wy.done) {
                    const t2 = wy.varint();
                    const f2 = t2 >> 3; const w2 = t2 & 7;
                    if (f2 === 1 && w2 === 0) id = wy.varint();
                    else if (f2 === 2 && w2 === 2) keys = wy.packedVarints(false);
                    else if (f2 === 3 && w2 === 2) vals = wy.packedVarints(false);
                    else if (f2 === 8 && w2 === 2) refs = wy.packedVarints(true);
                    else wy.skip(w2);
                }
                let acc = 0;
                addWay(c, id, refs.map(r => (acc += r)), tagsOf(keys, vals));
            } else if (f === 4) c.relationCount++;
        }
    }
}

// ---------------------------------------------------------------- o5m

export function readO5m(bytes: Uint8Array): GeoExtra {
    const c = newCollector();
    let p = 0;
    const table: { k: string; v: string }[] = [];
    let idN = 0; let idW = 0; let lat = 0; let lon = 0; let ts = 0; let ref = 0;
    const reset = () => { table.length = 0; idN = 0; idW = 0; lat = 0; lon = 0; ts = 0; ref = 0; };
    let q = 0; let end = 0;
    const uvar = (): number => { let v = 0; let m = 1; for (let i = 0; i < 10 && q < end; i++) { const b = bytes[q++]; v += (b & 0x7f) * m; m *= 128; if (!(b & 0x80)) break; } return v; };
    const svar = (): number => { const v = uvar(); return v % 2 === 0 ? v / 2 : -(v + 1) / 2; };
    const cstr = (): string => { const s = q; while (q < end && bytes[q] !== 0) q++; const t = textOf(bytes.subarray(s, q)); q++; return t; };
    const pair = (author: boolean): { k: string; v: string } => {
        if (bytes[q] === 0) {
            q++;
            let entry: { k: string; v: string };
            if (author) { const uid = uvar(); q++; entry = { k: String(uid), v: cstr() }; } else { const k = cstr(); entry = { k, v: cstr() }; }
            if (table.length >= 15000) table.shift();
            table.push(entry);
            return entry;
        }
        const n = uvar();
        return table[table.length - n] ?? { k: '', v: '' };
    };
    const version = () => {
        const v = uvar();
        if (v === 0) return;
        ts += svar();
        if (ts !== 0) { svar(); pair(true); }
    };
    const tagsUntil = (): Tags => { const t: Tags = {}; while (q < end) { const e = pair(false); t[e.k] = e.v; } return t; };
    let generatorBytes = 0;
    while (p < bytes.length) {
      const type = bytes[p++];
      if (type === 0xff) { reset(); continue; }
      if (type === 0xfe) break;
      if (type >= 0xf0) continue;
      let len = 0; let m = 1; let k = p;
      for (let i = 0; i < 10 && k < bytes.length; i++) { const b = bytes[k++]; len += (b & 0x7f) * m; m *= 128; if (!(b & 0x80)) break; }
      q = k; end = Math.min(bytes.length, k + len);
      p = end;
      try {
        if (type === 0x10) {
            idN += svar(); version();
            lon += svar(); lat += svar();
            const t = q < end ? tagsUntil() : null;
            addNode(c, idN, lat / 1e7, lon / 1e7, t && Object.keys(t).length ? t : null);
        } else if (type === 0x11) {
            idW += svar(); version();
            const refLen = uvar();
            const refEnd = q + refLen;
            const refs: number[] = [];
            const saveEnd = end;
            end = refEnd;
            while (q < refEnd && refs.length < 100000) { ref += svar(); refs.push(ref); }
            end = saveEnd;
            q = refEnd;
            addWay(c, idW, refs, tagsUntil());
        } else if (type === 0x12) {
            c.relationCount++;
            svar(); version();
        } else if (type === 0xe0) generatorBytes = len;
      } catch { /* a damaged dataset is skipped */ }
    }
    return finish(c, 'o5m', { rawText: `o5m, header ${generatorBytes} bytes` });
}
