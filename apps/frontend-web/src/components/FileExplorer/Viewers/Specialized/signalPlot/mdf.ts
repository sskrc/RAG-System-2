// ASAM MDF measurement files (.mf4, and .mdf / .dat of both versions). MDF4 is a graph of
// blocks joined by absolute file offsets (HD -> DG -> CG -> CN, conversions CC, names TX,
// data DT / zipped DZ / list DL); MDF3 is the older 16-bit-sized form of the same idea.
// Every numeric channel of every channel group becomes one series against its group's
// master channel (time), through the channel's linear / rational / table conversion.

import { unzlibSync } from 'fflate';
import { boundedCount } from '../../Common/parseLimits';
import { SignalError, latin1, type InfoRow, type Series, type SeriesDoc } from './types';

/** `MDF     ` at the start, the identification block of every version (`UnFinMF ` for a logger's file it never finalised). */
export function looksLikeMdf(head: Uint8Array): boolean {
    if (head.length < 64) return false;
    const id = latin1(head, 0, 8);
    return id === 'MDF     ' || id === 'UnFinMF ';
}

const MAX_CHANNELS = 300;
const MAX_POINTS = 30000;
const MAX_DATA = 192 * 1024 * 1024;
const MAX_BLOCKS = 200000;

type Conv = (x: number) => number;

interface Chan {
    name: string;
    unit: string;
    master: boolean;
    dataType: number;
    byteOffset: number;
    bitOffset: number;
    bitCount: number;
    conv: Conv | null;
    convNote: string;
}

interface Group {
    name: string;
    cycles: number;
    recordId: number;
    recordBytes: number;
    vlsd: boolean;
    channels: Chan[];
    /** Raw data of the group once split off the data block. */
    rows: Uint8Array[];
}

class Reader {
    readonly dv: DataView;
    constructor(readonly b: Uint8Array) {
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }

    u16(o: number) { return o + 2 <= this.b.length ? this.dv.getUint16(o, true) : 0; }
    u32(o: number) { return o + 4 <= this.b.length ? this.dv.getUint32(o, true) : 0; }
    u64(o: number) { return o + 8 <= this.b.length ? this.dv.getUint32(o, true) + this.dv.getUint32(o + 4, true) * 4294967296 : 0; }
    f64(o: number) { return o + 8 <= this.b.length ? this.dv.getFloat64(o, true) : NaN; }
}

// ───────────────────────── value extraction ─────────────────────────

/** One sample of a channel from a record. */
function sampleOf(dv: DataView, base: number, c: Chan): number {
    const bo = base + c.byteOffset;
    const t = c.dataType;
    const be = t === 1 || t === 3 || t === 5;
    if (t === 4 || t === 5) {
        if (c.bitCount === 32) return dv.getFloat32(bo, !be);
        if (c.bitCount === 64) return dv.getFloat64(bo, !be);
        return NaN;
    }
    if (t > 3) return NaN;
    const signed = t === 2 || t === 3;
    if (c.bitOffset === 0) {
        if (c.bitCount === 8) return signed ? dv.getInt8(bo) : dv.getUint8(bo);
        if (c.bitCount === 16) return signed ? dv.getInt16(bo, !be) : dv.getUint16(bo, !be);
        if (c.bitCount === 32) return signed ? dv.getInt32(bo, !be) : dv.getUint32(bo, !be);
        if (c.bitCount === 64) {
            const lo = dv.getUint32(bo + (be ? 4 : 0), !be);
            const hi = signed ? dv.getInt32(bo + (be ? 0 : 4), !be) : dv.getUint32(bo + (be ? 0 : 4), !be);
            return hi * 4294967296 + lo;
        }
    }
    // Any other width: gather the bytes the bits sit in, then cut the bits out.
    const nBytes = (c.bitOffset + c.bitCount + 7) >> 3;
    if (nBytes > 7 || c.bitCount > 48) return NaN;
    let v = 0;
    for (let i = 0; i < nBytes; i++) {
        const byte = dv.getUint8(bo + (be ? nBytes - 1 - i : i));
        v += byte * 2 ** (8 * i);
    }
    v = Math.floor(v / 2 ** c.bitOffset) % 2 ** c.bitCount;
    if (signed && v >= 2 ** (c.bitCount - 1)) v -= 2 ** c.bitCount;
    return v;
}

// ───────────────────────── MDF4 ─────────────────────────

interface Blk {
    id: string;
    len: number;
    links: number[];
    data: number;
}

function blk(r: Reader, off: number): Blk | null {
    if (!off || off + 24 > r.b.length) return null;
    const id = latin1(r.b, off, off + 4);
    if (!id.startsWith('##')) return null;
    const len = r.u64(off + 8);
    const n = boundedCount(r.u64(off + 16), (r.b.length - off - 24) / 8, 4096);
    const links: number[] = [];
    for (let i = 0; i < n; i++) links.push(r.u64(off + 24 + i * 8));
    return { id, len, links, data: off + 24 + n * 8 };
}

function text4(r: Reader, off: number): string {
    const b = blk(r, off);
    if (!b || (b.id !== '##TX' && b.id !== '##MD')) return '';
    const end = Math.min(off + b.len, r.b.length);
    let s = latin1(r.b, b.data, end);
    const z = s.indexOf('\0');
    if (z >= 0) s = s.slice(0, z);
    if (b.id === '##MD') s = s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    // The text is UTF-8; latin1 above only bounded it.
    try {
        return new TextDecoder().decode(r.b.subarray(b.data, b.data + s.length)).trim();
    } catch {
        return s.trim();
    }
}

function conversion4(r: Reader, off: number): { conv: Conv | null; note: string; unit: string } {
    const cc = blk(r, off);
    if (!cc || cc.id !== '##CC') return { conv: null, note: '', unit: '' };
    const unit = text4(r, cc.links[1] ?? 0);
    const type = r.b[cc.data];
    const valCount = r.u16(cc.data + 6);
    const vals: number[] = [];
    for (let i = 0; i < Math.min(valCount, 4096); i++) vals.push(r.f64(cc.data + 24 + i * 8));
    switch (type) {
        case 0: return { conv: null, note: '', unit };
        case 1: return { conv: x => vals[0] + vals[1] * x, note: '', unit };
        case 2: return { conv: x => (vals[0] * x * x + vals[1] * x + vals[2]) / (vals[3] * x * x + vals[4] * x + vals[5]), note: '', unit };
        case 4: return {
            conv: x => {
                // Pairs (raw, physical) as a piecewise linear table.
                const n = vals.length >> 1;
                if (n === 0) return x;
                if (x <= vals[0]) return vals[1];
                for (let i = 1; i < n; i++) {
                    if (x <= vals[2 * i]) {
                        const x0 = vals[2 * i - 2], x1 = vals[2 * i];
                        return x1 === x0 ? vals[2 * i + 1] : vals[2 * i - 1] + ((vals[2 * i + 1] - vals[2 * i - 1]) * (x - x0)) / (x1 - x0);
                    }
                }
                return vals[2 * n - 1];
            },
            note: '', unit,
        };
        case 5: return {
            conv: x => {
                const n = vals.length >> 1;
                let best = 0;
                for (let i = 1; i < n; i++) if (Math.abs(vals[2 * i] - x) < Math.abs(vals[2 * best] - x)) best = i;
                return n ? vals[2 * best + 1] : x;
            },
            note: '', unit,
        };
        default: return { conv: null, note: `cc${type}`, unit };
    }
}

/** The data of a DG as one buffer: DT blocks, zipped DZ blocks, and DL / HL lists of them. */
function dataBytes4(r: Reader, first: number, budget: { left: number; cut: boolean }, unfinal: boolean): Uint8Array[] {
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    const take = (off: number) => {
        if (!off || seen.has(off) || seen.size > MAX_BLOCKS) return;
        seen.add(off);
        const b = blk(r, off);
        if (!b) return;
        if (b.id === '##DT' || b.id === '##RD') {
            let n = Math.min(b.len - 24 - b.links.length * 8, r.b.length - b.data);
            // A file the logger never closed leaves the last data block's length unwritten: it runs to the end of the file.
            if (unfinal && n <= 0) n = r.b.length - b.data;
            if (n > budget.left) { budget.cut = true; return; }
            budget.left -= n;
            parts.push(r.b.subarray(b.data, b.data + n));
        } else if (b.id === '##DZ') {
            const type = r.b[b.data + 2];
            const param = r.u32(b.data + 4);
            const origLen = r.u64(b.data + 8);
            const zLen = r.u64(b.data + 16);
            if (origLen > budget.left) { budget.cut = true; return; }
            try {
                let raw = unzlibSync(r.b.subarray(b.data + 24, b.data + 24 + zLen));
                if (type === 1 && param > 0) {
                    const rows = Math.floor(raw.length / param);
                    const out = new Uint8Array(raw.length);
                    for (let i = 0; i < rows; i++) for (let j = 0; j < param; j++) out[i * param + j] = raw[j * rows + i];
                    out.set(raw.subarray(rows * param), rows * param);
                    raw = out;
                }
                budget.left -= raw.length;
                parts.push(raw);
            } catch {
                budget.cut = true;
            }
        } else if (b.id === '##DL') {
            for (const l of b.links.slice(1)) take(l);
            take(b.links[0]);
        } else if (b.id === '##HL') {
            take(b.links[0]);
        }
    };
    take(first);
    return parts;
}

function parseMdf4(b: Uint8Array): SeriesDoc {
    const r = new Reader(b);
    const hd = blk(r, 64);
    if (!hd || hd.id !== '##HD') throw new SignalError('FORMAT', 'no HD block');
    const version = latin1(b, 8, 16).trim();
    const program = latin1(b, 16, 24).replace(/\0/g, '').trim();
    const startNs = r.u64(hd.data);
    const unfinal = latin1(b, 0, 8) === 'UnFinMF ';
    const groups: Group[] = [];
    const notes: string[] = [];
    const budget = { left: MAX_DATA, cut: false };
    let dgOff = hd.links[0];
    let blocks = 0;
    let channelsTotal = 0;
    const dgSeen = new Set<number>();
    while (dgOff && blocks++ < MAX_BLOCKS && !dgSeen.has(dgOff)) {
        dgSeen.add(dgOff);
        const dg = blk(r, dgOff);
        if (!dg || dg.id !== '##DG') break;
        const recIdSize = b[dg.data];
        const dgGroups: Group[] = [];
        let cgOff = dg.links[1];
        const cgSeen = new Set<number>();
        while (cgOff && blocks++ < MAX_BLOCKS && !cgSeen.has(cgOff)) {
            cgSeen.add(cgOff);
            const cg = blk(r, cgOff);
            if (!cg || cg.id !== '##CG') break;
            const g: Group = {
                name: text4(r, cg.links[2]) || `group ${groups.length + dgGroups.length}`,
                recordId: r.u64(cg.data), cycles: r.u64(cg.data + 8), vlsd: (r.u16(cg.data + 16) & 1) !== 0,
                recordBytes: r.u32(cg.data + 24) + r.u32(cg.data + 28), channels: [], rows: [],
            };
            const cnSeen = new Set<number>();
            // Channels of a group are a chain; a structure channel (a CAN frame) lists its members as a second chain.
            const addChannels = (first: number) => {
                let cnOff = first;
                while (cnOff && blocks++ < MAX_BLOCKS && !cnSeen.has(cnOff)) {
                    cnSeen.add(cnOff);
                    const cn = blk(r, cnOff);
                    if (!cn || cn.id !== '##CN') break;
                    const cnType = b[cn.data];
                    const syncType = b[cn.data + 1];
                    const cc = conversion4(r, cn.links[4]);
                    const unit = text4(r, cn.links[6]) || cc.unit;
                    if (cc.note) notes.push(`${cc.note}`);
                    g.channels.push({
                        name: text4(r, cn.links[2]) || `ch${g.channels.length}`, unit, master: cnType === 2 && syncType === 1,
                        dataType: cnType === 0 || cnType === 2 ? b[cn.data + 2] : 99, bitOffset: b[cn.data + 3], byteOffset: r.u32(cn.data + 4), bitCount: r.u32(cn.data + 8),
                        conv: cc.conv, convNote: cc.note,
                    });
                    if (cn.links[1]) addChannels(cn.links[1]);
                    cnOff = cn.links[0];
                }
            };
            addChannels(cg.links[1]);
            channelsTotal += g.channels.length;
            dgGroups.push(g);
            cgOff = cg.links[0];
        }
        // Split the data of the DG into its groups' records.
        const parts = dataBytes4(r, dg.links[2], budget, unfinal);
        if (parts.length && dgGroups.length) {
            const whole = parts.length === 1 ? parts[0] : (() => {
                const total = parts.reduce((n, p) => n + p.length, 0);
                const out = new Uint8Array(total);
                let o = 0;
                for (const p of parts) { out.set(p, o); o += p.length; }
                return out;
            })();
            const dv = new DataView(whole.buffer, whole.byteOffset, whole.byteLength);
            if (recIdSize === 0 && dgGroups.length === 1) {
                const g = dgGroups[0];
                const fits = g.recordBytes > 0 ? Math.floor(whole.length / g.recordBytes) : 0;
                const n = unfinal && g.cycles === 0 ? fits : Math.min(g.cycles, fits);
                g.rows = [whole.subarray(0, n * g.recordBytes)];
                g.cycles = n;
            } else {
                const byId = new Map(dgGroups.map(g => [g.recordId, g]));
                const bufs = new Map<Group, number[]>();
                let o = 0;
                let guard = 0;
                while (o + recIdSize <= whole.length && guard++ < 50_000_000) {
                    const id = recIdSize === 1 ? dv.getUint8(o) : recIdSize === 2 ? dv.getUint16(o, true) : recIdSize === 4 ? dv.getUint32(o, true) : 0;
                    const g = byId.get(id);
                    if (!g) break;
                    o += recIdSize;
                    let len = g.recordBytes;
                    if (g.vlsd) {
                        len = dv.getUint32(o, true);
                        o += 4;
                    }
                    if (o + len > whole.length) break;
                    if (!g.vlsd) {
                        const list = bufs.get(g) ?? [];
                        list.push(o);
                        bufs.set(g, list);
                    }
                    o += len;
                }
                for (const [g, offsets] of bufs) {
                    const out = new Uint8Array(offsets.length * g.recordBytes);
                    offsets.forEach((p, i) => out.set(whole.subarray(p, p + g.recordBytes), i * g.recordBytes));
                    g.rows = [out];
                    g.cycles = offsets.length;
                }
            }
        }
        groups.push(...dgGroups);
        dgOff = dg.links[0];
    }
    if (budget.cut) notes.push('mdfDataCut');
    return buildDoc('MDF 4', version, program, startNs, groups, channelsTotal, notes);
}

// ───────────────────────── MDF3 ─────────────────────────

function cstr3(b: Uint8Array, o: number, n: number): string {
    const s = latin1(b, o, o + n);
    const z = s.indexOf('\0');
    return (z >= 0 ? s.slice(0, z) : s).trim();
}

/** The text of a TX block (`TX`, size, text). */
function tx3(r: Reader, off: number): string {
    if (!off || latin1(r.b, off, off + 2) !== 'TX') return '';
    return cstr3(r.b, off + 4, Math.max(0, r.u16(off + 2) - 4));
}

// MDF 3 channel data types -> the numeric kinds `sampleOf` reads (0 uint, 2 int, 4 float; 1, 3, 5 big endian).
const TYPE3: Record<number, number> = { 0: 0, 1: 2, 2: 4, 3: 4, 9: 1, 10: 3, 11: 5, 12: 5 };

function parseMdf3(b: Uint8Array): SeriesDoc {
    const r = new Reader(b);
    const version = latin1(b, 8, 16).trim();
    const program = latin1(b, 16, 24).replace(/\0/g, '').trim();
    if (r.u16(24) !== 0) throw new SignalError('UNSUPPORTED', 'big-endian MDF 3');
    const hd = 64;
    if (latin1(b, hd, hd + 2) !== 'HD') throw new SignalError('FORMAT', 'no HD block');
    const groups: Group[] = [];
    const notes: string[] = [];
    let channelsTotal = 0;
    let dgOff = r.u32(hd + 4);
    let blocks = 0;
    const seen = new Set<number>();
    while (dgOff && blocks++ < MAX_BLOCKS && !seen.has(dgOff)) {
        seen.add(dgOff);
        if (latin1(b, dgOff, dgOff + 2) !== 'DG') break;
        const dataOff = r.u32(dgOff + 16);
        const nRecId = r.u16(dgOff + 22);
        const dgGroups: Group[] = [];
        let cgOff = r.u32(dgOff + 8);
        while (cgOff && blocks++ < MAX_BLOCKS && latin1(b, cgOff, cgOff + 2) === 'CG') {
            const g: Group = {
                name: tx3(r, r.u32(cgOff + 12)) || `group ${groups.length + dgGroups.length}`,
                recordId: r.u16(cgOff + 16), cycles: r.u32(cgOff + 22), vlsd: false, recordBytes: r.u16(cgOff + 20), channels: [], rows: [],
            };
            let cnOff = r.u32(cgOff + 8);
            while (cnOff && blocks++ < MAX_BLOCKS && latin1(b, cnOff, cnOff + 2) === 'CN') {
                const ccOff = r.u32(cnOff + 8);
                let conv: Conv | null = null;
                let unit = '';
                if (ccOff && latin1(b, ccOff, ccOff + 2) === 'CC') {
                    unit = cstr3(b, ccOff + 22, 20);
                    const type = r.u16(ccOff + 42);
                    if (type === 0) {
                        const p1 = r.f64(ccOff + 46), p2 = r.f64(ccOff + 54);
                        conv = x => p1 + p2 * x;
                    } else if (type !== 65535) notes.push(`cc${type}`);
                }
                const start = r.u16(cnOff + 186);
                g.channels.push({
                    name: tx3(r, r.u32(cnOff + 218)) || cstr3(b, cnOff + 26, 32) || `ch${g.channels.length}`, unit, master: r.u16(cnOff + 24) === 1,
                    dataType: TYPE3[r.u16(cnOff + 190)] ?? 99, bitOffset: start % 8, byteOffset: (start >> 3) + r.u16(cnOff + 226), bitCount: r.u16(cnOff + 188),
                    conv, convNote: '',
                });
                cnOff = r.u32(cnOff + 4);
            }
            channelsTotal += g.channels.length;
            dgGroups.push(g);
            cgOff = r.u32(cgOff + 4);
        }
        if (dgGroups.length === 1 && dataOff && nRecId <= 1) {
            const g = dgGroups[0];
            const stride = g.recordBytes + nRecId;
            const n = stride > 0 ? Math.min(g.cycles, Math.floor((b.length - dataOff) / stride)) : 0;
            const out = new Uint8Array(n * g.recordBytes);
            for (let i = 0; i < n; i++) out.set(b.subarray(dataOff + i * stride + nRecId, dataOff + i * stride + nRecId + g.recordBytes), i * g.recordBytes);
            g.rows = [out];
            g.cycles = n;
        } else if (dgGroups.length > 1) {
            notes.push('mdfUnsorted');
        }
        groups.push(...dgGroups);
        dgOff = r.u32(dgOff + 4);
    }
    return buildDoc('MDF 3', version, program, 0, groups, channelsTotal, notes);
}

// ───────────────────────── common ─────────────────────────

function buildDoc(format: string, version: string, program: string, startNs: number, groups: Group[], channelsTotal: number, notes: string[]): SeriesDoc {
    const series: Series[] = [];
    const info: InfoRow[] = [['Format', `${format} (${version})`]];
    if (program) info.push(['Program', program]);
    if (startNs > 0) info.push(['Start', new Date(startNs / 1e6).toISOString()]);
    info.push(['Channel groups', String(groups.length)], ['Channels', String(channelsTotal)]);
    let decimated = false;
    for (const g of groups) {
        if (g.channels.length === 0) continue;
        info.push([`Group: ${g.name}`, `${g.cycles} samples, ${g.channels.length} channels`]);
        const raw = g.rows[0];
        if (!raw || g.cycles === 0 || g.recordBytes === 0) continue;
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const stride = Math.max(1, Math.ceil(g.cycles / MAX_POINTS));
        if (stride > 1) decimated = true;
        const n = Math.ceil(g.cycles / stride);
        const master = g.channels.find(c => c.master);
        let x: Float64Array | null = null;
        if (master) {
            x = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const v = sampleOf(dv, i * stride * g.recordBytes, master);
                x[i] = master.conv ? master.conv(v) : v;
            }
        }
        const index = x ?? Float64Array.from({ length: n }, (_, i) => i * stride);
        for (const c of g.channels) {
            if (c.master || c.dataType > 5 || c.bitCount === 0 || series.length >= MAX_CHANNELS) continue;
            const y = new Float64Array(n);
            let finite = 0;
            for (let i = 0; i < n; i++) {
                const v = sampleOf(dv, i * stride * g.recordBytes, c);
                y[i] = c.conv ? c.conv(v) : v;
                if (Number.isFinite(y[i])) finite++;
            }
            if (finite === 0) continue;
            series.push({ name: `${g.name} / ${c.name}${c.unit ? ` [${c.unit}]` : ''}`, x: index, y });
        }
    }
    if (decimated) notes.push(`every ${MAX_POINTS} points at most per channel (decimated)`);
    if (series.length >= MAX_CHANNELS) notes.push(`first ${MAX_CHANNELS} channels`);
    if (!series.length) throw new SignalError('EMPTY', 'no numeric channels with samples');
    return { kind: 'series', format, title: `${format} measurement`, series, select: 'single', xLabel: 'time (s)', yLabel: '', info, notes: [...new Set(notes)] };
}

export function parseMdf(b: Uint8Array): SeriesDoc {
    if (!looksLikeMdf(b)) throw new SignalError('FORMAT', 'not MDF');
    const major = Number(latin1(b, 8, 9));
    if (major >= 4) return parseMdf4(b);
    return parseMdf3(b);
}
