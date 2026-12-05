import { type EarthDoc, type PointCloud, emptyDoc, fmtNum } from './types';

// Point clouds: ASPRS LAS (1.0-1.4, point formats 0-10; the LAZ compression is
// not read), ASTM E57 (compressed-vector scans with fixed-width fields, the
// usual writer output), PTS and PTX text. A cloud keeps at most MAX_POINTS
// points, taken evenly from the whole file.

const MAX_POINTS = 600_000;

const isTextDigit = (c: number) => (c >= 0x30 && c <= 0x39) || c === 0x2d || c === 0x2b || c === 0x2e;

export const isLas = (head: Uint8Array): boolean => head.length >= 4 && head[0] === 0x4c && head[1] === 0x41 && head[2] === 0x53 && head[3] === 0x46;
export const isE57 = (head: Uint8Array): boolean => head.length >= 8 && String.fromCharCode(...head.subarray(0, 8)) === 'ASTM-E57';
/** PTS: numbers only on the first line (a count, or the first point). */
export const looksLikePts = (head: Uint8Array): boolean => {
    if (head.length === 0 || !isTextDigit(head[0])) return false;
    const end = head.indexOf(10);
    const line = new TextDecoder('latin1').decode(head.subarray(0, end < 0 ? Math.min(head.length, 200) : end));
    return /^\s*[-+.\d][-+.\deE\s]*$/.test(line) && !head.subarray(0, 512).includes(0);
};
/** PTX: a column count and a row count on the first two lines, then three floats for the scanner position. */
export const looksLikePtx = (head: Uint8Array): boolean => {
    if (head.length < 8 || !isTextDigit(head[0])) return false;
    const lines = new TextDecoder('latin1').decode(head.subarray(0, 600)).split(/\r?\n/);
    return /^\s*\d+\s*$/.test(lines[0] ?? '') && /^\s*\d+\s*$/.test(lines[1] ?? '') && /^\s*[-+.\d][-+.\deE\s]+$/.test(lines[2] ?? '') && (lines[2] ?? '').trim().split(/\s+/).length === 3;
};

interface Builder {
    pos: number[];
    col: number[];
    inten: number[];
    cls: number[];
    hasColor: boolean;
    hasIntensity: boolean;
    hasClass: boolean;
}
const newBuilder = (): Builder => ({ pos: [], col: [], inten: [], cls: [], hasColor: false, hasIntensity: false, hasClass: false });

function finish(b: Builder, total: number): PointCloud {
    const n = b.pos.length / 3;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = b.pos[i * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    const centre = [0, 1, 2].map(k => (n ? (min[k] + max[k]) / 2 : 0));
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = b.pos[i * 3 + k] - centre[k];
    let colors: Float32Array | null = null;
    if (b.hasColor) {
        let top = 0;
        for (const v of b.col) if (v > top) top = v;
        const div = top > 255 ? 65535 : top > 1 ? 255 : 1;
        colors = new Float32Array(b.col.length);
        for (let i = 0; i < colors.length; i++) colors[i] = Math.min(1, b.col[i] / div);
    }
    let intensity: Float32Array | null = null;
    if (b.hasIntensity) {
        let top = 0;
        for (const v of b.inten) if (v > top) top = v;
        intensity = new Float32Array(b.inten.length);
        for (let i = 0; i < intensity.length; i++) intensity[i] = top > 0 ? b.inten[i] / top : 0;
    }
    return { count: n, total, positions, colors, intensity, classes: b.hasClass ? Uint8Array.from(b.cls) : null, extent: { min, max } };
}

const extentFacts = (doc: EarthDoc, c: PointCloud) => {
    doc.facts.push({ label: 'points', value: `${c.total.toLocaleString()}${c.count < c.total ? ` (${c.count.toLocaleString()} shown)` : ''}` });
    doc.facts.push({ label: 'extentX', value: `${fmtNum(c.extent.min[0])} - ${fmtNum(c.extent.max[0])}` });
    doc.facts.push({ label: 'extentY', value: `${fmtNum(c.extent.min[1])} - ${fmtNum(c.extent.max[1])}` });
    doc.facts.push({ label: 'extentZ', value: `${fmtNum(c.extent.min[2])} - ${fmtNum(c.extent.max[2])}` });
};

const CLASS_NAMES = ['never classified', 'unassigned', 'ground', 'low vegetation', 'medium vegetation', 'high vegetation', 'building', 'low point (noise)', 'model key', 'water', 'rail', 'road surface', 'overlap', 'wire guard', 'wire conductor', 'transmission tower', 'wire connector', 'bridge deck', 'high noise'];

// ---------------------------------------------------------------- LAS

const LAS_RGB: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };

export function readLas(bytes: Uint8Array): EarthDoc {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 227) throw new Error('LAS header too short');
    const minor = bytes[25];
    const major = bytes[24];
    const headerSize = dv.getUint16(94, true);
    const dataStart = dv.getUint32(96, true);
    const fmtByte = bytes[104];
    const format = fmtByte & 0x3f;
    const compressed = (fmtByte & 0x80) !== 0;
    const recLen = dv.getUint16(105, true);
    let count = dv.getUint32(107, true);
    if (minor >= 4 && headerSize >= 375) count = Number(dv.getBigUint64(247, true));
    const sx = dv.getFloat64(131, true); const sy = dv.getFloat64(139, true); const sz = dv.getFloat64(147, true);
    const ox = dv.getFloat64(155, true); const oy = dv.getFloat64(163, true); const oz = dv.getFloat64(171, true);
    const doc = emptyDoc(`LAS ${major}.${minor}`);
    const name = new TextDecoder('latin1').decode(bytes.subarray(26, 58)).replace(/\0.*$/, '').trim();
    const software = new TextDecoder('latin1').decode(bytes.subarray(58, 90)).replace(/\0.*$/, '').trim();
    doc.facts.push({ label: 'version', value: `${major}.${minor}` });
    doc.facts.push({ label: 'pointFormat', value: `${format} (${recLen} bytes)` });
    if (name) doc.facts.push({ label: 'systemId', value: name });
    if (software) doc.facts.push({ label: 'software', value: software });
    doc.facts.push({ label: 'created', value: `${dv.getUint16(90, true)} day ${dv.getUint16(92, true)} (year ${dv.getUint16(90, true) > 0 ? dv.getUint16(92, true) : ''})`.replace(/ \(year.*$/, '') });
    doc.facts.push({ label: 'declaredBounds', value: `X ${fmtNum(dv.getFloat64(187, true))} .. ${fmtNum(dv.getFloat64(179, true))}, Y ${fmtNum(dv.getFloat64(203, true))} .. ${fmtNum(dv.getFloat64(195, true))}, Z ${fmtNum(dv.getFloat64(219, true))} .. ${fmtNum(dv.getFloat64(211, true))}` });
    if (compressed) { doc.notes.push('lazNotRead'); doc.raw = doc.facts.map(f => `${f.label}: ${f.value}`).join('\n'); doc.facts.push({ label: 'points', value: count.toLocaleString() }); return doc; }
    if (format > 10 || recLen < 20) throw new Error('LAS point format');
    const available = Math.max(0, Math.floor((bytes.length - dataStart) / recLen));
    const total = Math.min(count || available, available);
    if (total < count) doc.notes.push('partial');
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));
    const b = newBuilder();
    const wide = format >= 6;
    const rgb = LAS_RGB[format];
    const clsOff = wide ? 16 : 15;
    b.hasIntensity = true; b.hasClass = true; b.hasColor = rgb !== undefined && recLen >= rgb + 6;
    const histogram = new Map<number, number>();
    for (let i = 0; i < total; i += step) {
        const o = dataStart + i * recLen;
        b.pos.push(dv.getInt32(o, true) * sx + ox, dv.getInt32(o + 4, true) * sy + oy, dv.getInt32(o + 8, true) * sz + oz);
        b.inten.push(dv.getUint16(o + 12, true));
        const cl = wide ? bytes[o + clsOff] : bytes[o + clsOff] & 31;
        b.cls.push(cl);
        histogram.set(cl, (histogram.get(cl) ?? 0) + 1);
        if (b.hasColor) b.col.push(dv.getUint16(o + rgb, true), dv.getUint16(o + rgb + 2, true), dv.getUint16(o + rgb + 4, true));
    }
    const cloud = finish(b, total);
    if (cloud.intensity && !cloud.intensity.some(v => v > 0)) cloud.intensity = null;
    doc.cloud = cloud;
    extentFacts(doc, cloud);
    const sortedClasses = [...histogram.entries()].sort((a, c) => a[0] - c[0]);
    if (sortedClasses.length) {
        doc.tables.push({ title: 'classes', headers: ['class', 'name', 'count'], rows: sortedClasses.map(([k, v]) => [String(k), CLASS_NAMES[k] ?? 'reserved', String(v * step)]), total: sortedClasses.length });
    }
    doc.raw = doc.facts.map(f => `${f.label}: ${f.value}`).join('\n');
    return doc;
}

// ---------------------------------------------------------------- E57

interface E57Field { name: string; kind: 'float' | 'int'; bits: number; wide: boolean; min: number; scale: number; offset: number }

/** The payloads of the pages (1020 of every 1024 bytes) as one stream; a physical offset maps to a stream offset with `physToLogical`. */
function e57Stream(bytes: Uint8Array): Uint8Array {
    const pages = Math.floor(bytes.length / 1024);
    const out = new Uint8Array(pages * 1020);
    for (let i = 0; i < pages; i++) out.set(bytes.subarray(i * 1024, i * 1024 + 1020), i * 1020);
    return out;
}
const physToLogical = (phys: number) => Math.floor(phys / 1024) * 1020 + (phys % 1024);

const num = (el: Element | null | undefined, attr: string, fallback: number): number => {
    const v = el?.getAttribute(attr);
    const n = v === null || v === undefined ? NaN : Number(v);
    return Number.isFinite(n) ? n : fallback;
};
const child = (el: Element, name: string): Element | null => Array.from(el.children).find(c => c.localName === name) ?? null;
const childNum = (el: Element | null, name: string): number => Number(el && child(el, name)?.textContent?.trim()) || 0;

function bitsFor(min: number, max: number): number {
    const range = max - min;
    if (range <= 0) return 0;
    return Math.ceil(Math.log2(range + 1));
}

function readBitsLE(buf: Uint8Array, bit: number, n: number): number {
    let v = 0;
    let got = 0;
    let p = bit;
    while (got < n) {
        const byte = buf[p >> 3] ?? 0;
        const shift = p & 7;
        const take = Math.min(8 - shift, n - got);
        v += ((byte >> shift) & ((1 << take) - 1)) * 2 ** got;
        got += take;
        p += take;
    }
    return v;
}

export function readE57(bytes: Uint8Array): EarthDoc {
    if (bytes.length < 48) throw new Error('E57 header too short');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const major = dv.getUint32(8, true); const minor = dv.getUint32(12, true);
    const xmlOffset = Number(dv.getBigUint64(24, true));
    const xmlLength = Number(dv.getBigUint64(32, true));
    if (xmlLength <= 0 || xmlLength > 64 * 1024 * 1024 || xmlOffset + xmlLength > bytes.length) throw new Error('E57 XML section is not in the part of the file that was read');
    const stream = e57Stream(bytes);
    const xmlAt = physToLogical(xmlOffset);
    if (xmlAt + xmlLength > stream.length) throw new Error('E57 XML section is not in the part of the file that was read');
    const xml = new TextDecoder('utf-8').decode(stream.subarray(xmlAt, xmlAt + xmlLength));
    const dom = new DOMParser().parseFromString(xml, 'application/xml');
    if (dom.getElementsByTagName('parsererror').length) throw new Error('E57 XML');
    const root = dom.documentElement;
    const doc = emptyDoc(`E57 ${major}.${minor}`);
    const text = (name: string) => child(root, name)?.textContent?.trim() ?? '';
    for (const [label, key] of [['guid', 'guid'], ['formatName', 'formatName'], ['coordinateMetadata', 'coordinateMetadata']] as const) {
        const v = text(key);
        if (v) doc.facts.push({ label, value: v.slice(0, 300) });
    }
    const scansEl = child(root, 'data3D');
    const scans = scansEl ? Array.from(scansEl.children) : [];
    if (scans.length === 0) throw new Error('E57 has no 3D scans');
    interface ScanInfo { name: string; count: number; fields: E57Field[]; offset: number; rot: [number, number, number, number]; trans: [number, number, number]; pointsEl: Element }
    const infos: ScanInfo[] = [];
    for (const s of scans) {
        const points = child(s, 'points');
        const proto = points && child(points, 'prototype');
        if (!points || !proto) continue;
        const fields: E57Field[] = [];
        for (const f of Array.from(proto.children)) {
            const type = f.getAttribute('type');
            if (type === 'Float') fields.push({ name: f.localName, kind: 'float', bits: f.getAttribute('precision') === 'single' ? 32 : 64, wide: f.getAttribute('precision') !== 'single', min: 0, scale: 1, offset: 0 });
            else if (type === 'Integer') { const mn = num(f, 'minimum', 0); fields.push({ name: f.localName, kind: 'int', bits: bitsFor(mn, num(f, 'maximum', 0)), wide: false, min: mn, scale: 1, offset: 0 }); }
            else if (type === 'ScaledInteger') { const mn = num(f, 'minimum', 0); fields.push({ name: f.localName, kind: 'int', bits: bitsFor(mn, num(f, 'maximum', 0)), wide: false, min: mn, scale: num(f, 'scale', 1), offset: num(f, 'offset', 0) }); }
            else throw new Error(`E57 field type ${type}`);
        }
        const pose = child(s, 'pose');
        const rot = pose && child(pose, 'rotation');
        const tr = pose && child(pose, 'translation');
        infos.push({
            name: child(s, 'name')?.textContent?.trim() ?? `scan ${infos.length + 1}`,
            count: num(points, 'recordCount', 0), fields, offset: num(points, 'fileOffset', 0),
            rot: rot ? [childNum(rot, 'w'), childNum(rot, 'x'), childNum(rot, 'y'), childNum(rot, 'z')] : [1, 0, 0, 0],
            trans: tr ? [childNum(tr, 'x'), childNum(tr, 'y'), childNum(tr, 'z')] : [0, 0, 0],
            pointsEl: points,
        });
    }
    if (infos.length === 0) throw new Error('E57 has no point records');
    const total = infos.reduce((n, i) => n + i.count, 0);
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));
    const b = newBuilder();
    const rows: string[][] = [];
    for (const info of infos) {
        const names = info.fields.map(f => f.name);
        const has = (n: string) => names.includes(n);
        const cart = has('cartesianX') && has('cartesianY') && has('cartesianZ');
        const sph = has('sphericalRange') && has('sphericalAzimuth') && has('sphericalElevation');
        rows.push([info.name, String(info.count), names.join(', ')]);
        if (!cart && !sph) continue;
        // the section header: id, reserved, length, data offset, index offset
        const hdrAt = physToLogical(info.offset);
        if (stream[hdrAt] !== 1) throw new Error('E57 compressed vector header');
        const sdv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
        let at = physToLogical(Number(sdv.getBigUint64(hdrAt + 16, true)));
        const sectionEnd = Math.min(stream.length, hdrAt + Number(sdv.getBigUint64(hdrAt + 8, true)));
        const chunks: Uint8Array[][] = info.fields.map(() => []);
        while (at + 4 <= sectionEnd) {
            const type = stream[at];
            const plen = sdv.getUint16(at + 2, true) + 1;
            if (type === 1) {
                const nStreams = sdv.getUint16(at + 4, true);
                if (nStreams === info.fields.length) {
                    let o = at + 6 + nStreams * 2;
                    for (let k = 0; k < nStreams; k++) {
                        const len = sdv.getUint16(at + 6 + k * 2, true);
                        chunks[k].push(stream.subarray(o, o + len));
                        o += len;
                    }
                }
            }
            at += plen;
        }
        const joined = chunks.map(list => {
            const n = list.reduce((s, c) => s + c.length, 0);
            const out = new Uint8Array(n);
            let o = 0;
            for (const c of list) { out.set(c, o); o += c.length; }
            return out;
        });
        const value = (fi: number, rec: number): number => {
            const f = info.fields[fi];
            const buf = joined[fi];
            if (f.kind === 'float') {
                const o = rec * (f.bits >> 3);
                if (o + (f.bits >> 3) > buf.length) return NaN;
                const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
                return f.wide ? d.getFloat64(o, true) : d.getFloat32(o, true);
            }
            const raw = f.bits === 0 ? 0 : readBitsLE(buf, rec * f.bits, f.bits);
            return (raw + f.min) * f.scale + f.offset;
        };
        const idx = (n: string) => names.indexOf(n);
        const cx = idx('cartesianX'); const cy = idx('cartesianY'); const cz = idx('cartesianZ');
        const ri = idx('sphericalRange'); const ai = idx('sphericalAzimuth'); const ei = idx('sphericalElevation');
        const ir = idx('colorRed'); const ig = idx('colorGreen'); const ib = idx('colorBlue'); const ii = idx('intensity');
        const [qw, qx, qy, qz] = info.rot;
        const rotate = (x: number, y: number, z: number): [number, number, number] => {
            const tx = 2 * (qy * z - qz * y); const ty = 2 * (qz * x - qx * z); const tz = 2 * (qx * y - qy * x);
            return [x + qw * tx + (qy * tz - qz * ty) + info.trans[0], y + qw * ty + (qz * tx - qx * tz) + info.trans[1], z + qw * tz + (qx * ty - qy * tx) + info.trans[2]];
        };
        if (ir >= 0 && ig >= 0 && ib >= 0) b.hasColor = true;
        if (ii >= 0) b.hasIntensity = true;
        for (let rec = 0; rec < info.count; rec += step) {
            let x: number; let y: number; let z: number;
            if (cart) { x = value(cx, rec); y = value(cy, rec); z = value(cz, rec); }
            else {
                const r = value(ri, rec); const az = value(ai, rec); const el = value(ei, rec);
                x = r * Math.cos(el) * Math.cos(az); y = r * Math.cos(el) * Math.sin(az); z = r * Math.sin(el);
            }
            if (!Number.isFinite(x + y + z)) continue;
            const [px, py, pz] = rotate(x, y, z);
            b.pos.push(px, py, pz);
            if (b.hasColor) b.col.push(ir >= 0 ? value(ir, rec) : 0, ig >= 0 ? value(ig, rec) : 0, ib >= 0 ? value(ib, rec) : 0);
            if (b.hasIntensity) b.inten.push(ii >= 0 ? value(ii, rec) : 0);
        }
    }
    // colours and intensities exist for every kept point or for none
    if (b.hasColor && b.col.length !== b.pos.length) b.hasColor = false;
    if (b.hasIntensity && b.inten.length * 3 !== b.pos.length) b.hasIntensity = false;
    doc.tables.push({ title: 'scans', headers: ['name', 'points', 'fields'], rows: rows.slice(0, 200), total: rows.length });
    const cloud = finish(b, total);
    if (cloud.count === 0) throw new Error('E57: no readable points (fields or codecs not supported)');
    doc.cloud = cloud;
    extentFacts(doc, cloud);
    doc.raw = xml.slice(0, 200000);
    return doc;
}

// ---------------------------------------------------------------- PTS / PTX

function* lineRanges(bytes: Uint8Array): Generator<[number, number]> {
    let s = 0;
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 10) { yield [s, i]; s = i + 1; }
    }
    if (s < bytes.length) yield [s, bytes.length];
}
const dec = new TextDecoder('latin1');
const lineNums = (bytes: Uint8Array, s: number, e: number): number[] => dec.decode(bytes.subarray(s, e)).trim().split(/\s+/).map(Number);

export function readPts(bytes: Uint8Array): EarthDoc {
    const doc = emptyDoc('PTS');
    const ranges = Array.from(lineRanges(bytes));
    let first = 0;
    let declared = 0;
    if (ranges.length > 0) {
        const t = lineNums(bytes, ranges[0][0], ranges[0][1]);
        if (t.length === 1) { declared = t[0]; first = 1; }
    }
    const total = ranges.length - first;
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));
    const b = newBuilder();
    let columns = 0;
    for (let i = first; i < ranges.length; i += step) {
        const v = lineNums(bytes, ranges[i][0], ranges[i][1]);
        if (v.length < 3 || !Number.isFinite(v[0] + v[1] + v[2])) continue;
        if (columns === 0) {
            columns = v.length;
            b.hasIntensity = columns === 4 || columns >= 7;
            b.hasColor = columns >= 6;
        }
        b.pos.push(v[0], v[1], v[2]);
        if (columns === 4 || columns >= 7) b.inten.push(v[3]);
        else if (b.hasIntensity) b.inten.push(0);
        if (columns >= 7) b.col.push(v[4], v[5], v[6]);
        else if (columns === 6) b.col.push(v[3], v[4], v[5]);
    }
    const cloud = finish(b, total);
    if (cloud.count === 0) throw new Error('PTS: no points');
    doc.cloud = cloud;
    if (declared) doc.facts.push({ label: 'declaredPoints', value: declared.toLocaleString() });
    doc.facts.push({ label: 'columns', value: String(columns) });
    extentFacts(doc, cloud);
    doc.raw = dec.decode(bytes.subarray(0, Math.min(bytes.length, 20000)));
    return doc;
}

export function readPtx(bytes: Uint8Array): EarthDoc {
    const doc = emptyDoc('PTX');
    const ranges = Array.from(lineRanges(bytes));
    const b = newBuilder();
    let total = 0;
    const scans: { cols: number; rows: number; at: number; m: number[][] }[] = [];
    let at = 0;
    while (at + 10 <= ranges.length && scans.length < 1000) {
        const cols = lineNums(bytes, ranges[at][0], ranges[at][1])[0];
        const rows = lineNums(bytes, ranges[at + 1][0], ranges[at + 1][1])[0];
        if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) break;
        const m = [6, 7, 8, 9].map(k => lineNums(bytes, ranges[at + k][0], ranges[at + k][1]));
        scans.push({ cols, rows, at: at + 10, m });
        total += cols * rows;
        at += 10 + cols * rows;
    }
    if (scans.length === 0) throw new Error('PTX: no scan header');
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));
    let columns = 0;
    for (const sc of scans) {
        const n = sc.cols * sc.rows;
        for (let i = 0; i < n; i += step) {
            const r = ranges[sc.at + i];
            if (!r) break;
            const v = lineNums(bytes, r[0], r[1]);
            if (v.length < 4 || (v[0] === 0 && v[1] === 0 && v[2] === 0)) continue;
            if (columns === 0) { columns = v.length; b.hasIntensity = true; b.hasColor = columns >= 7; }
            const [x, y, z] = v;
            const m = sc.m;
            b.pos.push(
                x * m[0][0] + y * m[1][0] + z * m[2][0] + m[3][0],
                x * m[0][1] + y * m[1][1] + z * m[2][1] + m[3][1],
                x * m[0][2] + y * m[1][2] + z * m[2][2] + m[3][2],
            );
            b.inten.push(v[3]);
            if (columns >= 7) b.col.push(v[4], v[5], v[6]);
        }
    }
    const cloud = finish(b, total);
    if (cloud.count === 0) throw new Error('PTX: no points');
    doc.cloud = cloud;
    doc.facts.push({ label: 'scansCount', value: String(scans.length) });
    doc.tables.push({ title: 'scans', headers: ['no', 'columns', 'rows'], rows: scans.slice(0, 200).map((s, i) => [String(i + 1), String(s.cols), String(s.rows)]), total: scans.length });
    extentFacts(doc, cloud);
    doc.raw = dec.decode(bytes.subarray(0, Math.min(bytes.length, 20000)));
    return doc;
}
