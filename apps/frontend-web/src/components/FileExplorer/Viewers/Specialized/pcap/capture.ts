// Capture-file reader: classic libpcap (both byte orders, µs / ns, the
// Kuznetzov "modified" variant) and pcapng (SHB / IDB / EPB / SPB / obsolete
// PB, several sections and interfaces, comments).
//
// One pass that only INDEXES the file: for each packet it records where the
// captured bytes sit, their lengths, the interface and the timestamp, in
// typed arrays. Nothing is dissected here — the viewer dissects the rows it
// shows, so a 500k-packet file costs one header walk up front.

export type CaptureFormat = 'pcap' | 'pcapng';

export interface CaptureInterface {
    linktype: number;
    snaplen: number;
    name?: string;
    description?: string;
    /** Timestamp resolution as written: 10^-n (`dec`) or 2^-n (`bin`). */
    tsresol: { base: 10 | 2; exp: number };
    tsoffset: number;
    os?: string;
    filter?: string;
    section: number;
}

export interface CaptureSection {
    bigEndian: boolean;
    version: string;
    hardware?: string;
    os?: string;
    application?: string;
    comments: string[];
}

export interface Capture {
    format: CaptureFormat;
    bigEndian: boolean;
    version: string;
    /** Classic pcap only: nanosecond magic (a1b23c4d). */
    nanosecond: boolean;
    interfaces: CaptureInterface[];
    sections: CaptureSection[];
    count: number;
    /** Byte offset of each packet's captured data inside the file. */
    offset: Float64Array;
    caplen: Uint32Array;
    origlen: Uint32Array;
    iface: Uint32Array;
    /** Whole seconds since the epoch (NaN for a pcapng SPB, which has no time). */
    tsSec: Float64Array;
    /** Nanoseconds inside the second. */
    tsNs: Uint32Array;
    /** Per-packet comments (pcapng opt_comment), keyed by packet index. */
    comments: Map<number, string[]>;
    /** Why the index stopped early, if it did. */
    truncated: 'limit' | 'cut' | null;
    /** Blocks the reader does not know and skipped, by type. */
    skippedBlocks: number;
    totalBytes: number;
}

export class CaptureError extends Error {
    constructor(public code: 'NOT_CAPTURE' | 'EMPTY' | 'BAD_HEADER') {
        super(code);
    }
}

export const MAX_PACKETS = 500_000;

class Index {
    n = 0;
    cap = 1024;
    offset = new Float64Array(this.cap);
    caplen = new Uint32Array(this.cap);
    origlen = new Uint32Array(this.cap);
    iface = new Uint32Array(this.cap);
    tsSec = new Float64Array(this.cap);
    tsNs = new Uint32Array(this.cap);

    push(off: number, caplen: number, origlen: number, iface: number, sec: number, ns: number) {
        if (this.n === this.cap) this.grow();
        const i = this.n++;
        this.offset[i] = off; this.caplen[i] = caplen; this.origlen[i] = origlen;
        this.iface[i] = iface; this.tsSec[i] = sec; this.tsNs[i] = ns;
    }

    private grow() {
        this.cap *= 2;
        const g = <T extends Float64Array | Uint32Array>(a: T, C: new (n: number) => T): T => { const b = new C(this.cap); b.set(a); return b; };
        this.offset = g(this.offset, Float64Array); this.tsSec = g(this.tsSec, Float64Array);
        this.caplen = g(this.caplen, Uint32Array); this.origlen = g(this.origlen, Uint32Array);
        this.iface = g(this.iface, Uint32Array); this.tsNs = g(this.tsNs, Uint32Array);
    }
}

const PCAP_US = 0xa1b2c3d4;
const PCAP_NS = 0xa1b23c4d;
const PCAP_KUZ = 0xa1b2cd34;
const NG_SHB = 0x0a0d0d0a;
const NG_BOM = 0x1a2b3c4d;
/** Smallest total length (header + fixed body + trailing length) of the
 *  blocks whose fixed fields are read. A shorter one is damaged: reading its
 *  fields would run into the next block, or past the end of the file (PA-264). */
const NG_MIN_LEN: Record<number, number> = { [NG_SHB]: 28, 1: 20, 2: 32, 3: 16, 6: 32 };

export function detectCapture(bytes: Uint8Array): CaptureFormat | null {
    if (bytes.length < 4) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = dv.getUint32(0, true), be = dv.getUint32(0, false);
    if ([PCAP_US, PCAP_NS, PCAP_KUZ].some(m => m === le || m === be)) return 'pcap';
    if (be === NG_SHB) return 'pcapng';
    return null;
}

export function parseCapture(input: ArrayBuffer | Uint8Array, maxPackets = MAX_PACKETS): Capture {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const fmt = detectCapture(bytes);
    if (!fmt) throw new CaptureError(bytes.length === 0 ? 'EMPTY' : 'NOT_CAPTURE');
    return fmt === 'pcap' ? parsePcap(bytes, maxPackets) : parsePcapng(bytes, maxPackets);
}

function finish(base: Omit<Capture, 'count' | 'offset' | 'caplen' | 'origlen' | 'iface' | 'tsSec' | 'tsNs'>, ix: Index): Capture {
    return {
        ...base,
        count: ix.n,
        offset: ix.offset.subarray(0, ix.n), caplen: ix.caplen.subarray(0, ix.n), origlen: ix.origlen.subarray(0, ix.n),
        iface: ix.iface.subarray(0, ix.n), tsSec: ix.tsSec.subarray(0, ix.n), tsNs: ix.tsNs.subarray(0, ix.n),
    };
}

function parsePcap(bytes: Uint8Array, max: number): Capture {
    if (bytes.length < 24) throw new CaptureError('BAD_HEADER');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = dv.getUint32(0, true);
    const little = le === PCAP_US || le === PCAP_NS || le === PCAP_KUZ;
    const magic = dv.getUint32(0, little);
    const ns = magic === PCAP_NS;
    const recHdr = magic === PCAP_KUZ ? 24 : 16;
    const major = dv.getUint16(4, little), minor = dv.getUint16(6, little);
    const snaplen = dv.getUint32(16, little);
    const network = dv.getUint32(20, little);
    const iface: CaptureInterface = {
        linktype: network & 0xffff, snaplen, tsresol: { base: 10, exp: ns ? 9 : 6 }, tsoffset: 0, section: 0,
    };
    const ix = new Index();
    let off = 24;
    let truncated: Capture['truncated'] = null;
    const n = bytes.length;
    while (off + recHdr <= n) {
        if (ix.n >= max) { truncated = 'limit'; break; }
        const sec = dv.getUint32(off, little);
        const frac = dv.getUint32(off + 4, little);
        const incl = dv.getUint32(off + 8, little);
        const orig = dv.getUint32(off + 12, little);
        // A record longer than 256 KiB past snaplen is garbage, not a jumbo frame.
        if (incl > Math.max(snaplen, 262144) + 65536) { truncated = 'cut'; break; }
        const data = off + recHdr;
        if (data + incl > n) {
            truncated = 'cut';
            if (data < n) ix.push(data, n - data, orig, 0, sec, ns ? frac : frac * 1000);
            break;
        }
        ix.push(data, incl, orig, 0, sec, ns ? Math.min(frac, 999_999_999) : Math.min(frac, 999_999) * 1000);
        off = data + incl;
    }
    if (!truncated && off < n) truncated = 'cut';
    return finish({
        format: 'pcap', bigEndian: !little, version: `${major}.${minor}`, nanosecond: ns,
        interfaces: [iface], sections: [{ bigEndian: !little, version: `${major}.${minor}`, comments: [] }],
        comments: new Map(), truncated, skippedBlocks: 0, totalBytes: n,
    }, ix);
}

interface Opt { code: number; off: number; len: number }

function readOptions(dv: DataView, little: boolean, off: number, end: number): Opt[] {
    const out: Opt[] = [];
    while (off + 4 <= end) {
        const code = dv.getUint16(off, little), len = dv.getUint16(off + 2, little);
        if (code === 0) break;
        if (off + 4 + len > end) break;
        out.push({ code, off: off + 4, len });
        off += 4 + ((len + 3) & ~3);
    }
    return out;
}

const utf8 = new TextDecoder('utf-8', { fatal: false });
const optText = (bytes: Uint8Array, o: Opt) => utf8.decode(bytes.subarray(o.off, o.off + o.len)).replace(/\0+$/, '');

/** 64-bit tick count → (seconds, nanoseconds) for an interface's resolution. */
export function ticksToTime(hi: number, lo: number, base: 10 | 2, exp: number): [number, number] {
    const units = hi * 4294967296 + lo;
    if (units <= Number.MAX_SAFE_INTEGER) {
        if (base === 10) {
            if (exp === 0) return [units, 0];
            const div = 10 ** exp;
            const sec = Math.floor(units / div);
            const rem = units - sec * div;
            const ns = exp <= 9 ? rem * 10 ** (9 - exp) : Math.floor(rem / 10 ** (exp - 9));
            return [sec, Math.round(ns)];
        }
        const div = 2 ** exp;
        const sec = Math.floor(units / div);
        return [sec, Math.floor(((units - sec * div) * 1e9) / div)];
    }
    const u = (BigInt(hi) << 32n) | BigInt(lo);
    if (base === 10) {
        const div = 10n ** BigInt(exp);
        const rem = u % div;
        const ns = exp <= 9 ? rem * 10n ** BigInt(9 - exp) : rem / 10n ** BigInt(exp - 9);
        return [Number(u / div), Number(ns)];
    }
    const e = BigInt(exp);
    const rem = u & ((1n << e) - 1n);
    return [Number(u >> e), Number((rem * 1_000_000_000n) >> e)];
}

function parsePcapng(bytes: Uint8Array, max: number): Capture {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = bytes.length;
    const ix = new Index();
    const interfaces: CaptureInterface[] = [];
    const sections: CaptureSection[] = [];
    const comments = new Map<number, string[]>();
    let local: number[] = []; // section-local interface id → global index
    let little = true;
    let truncated: Capture['truncated'] = null;
    let skipped = 0;
    let off = 0;

    const addComments = (opts: Opt[], pkt: number) => {
        for (const o of opts) if (o.code === 1) {
            const list = comments.get(pkt) ?? [];
            list.push(optText(bytes, o));
            comments.set(pkt, list);
        }
    };

    while (off + 12 <= n) {
        let type = dv.getUint32(off, little);
        if (dv.getUint32(off, false) === NG_SHB) {
            if (off + 12 > n) { truncated = 'cut'; break; }
            const bom = dv.getUint32(off + 8, true);
            if (bom === NG_BOM) little = true;
            else if (dv.getUint32(off + 8, false) === NG_BOM) little = false;
            else throw new CaptureError('BAD_HEADER');
            type = NG_SHB;
        }
        const len = dv.getUint32(off + 4, little);
        if (len < (NG_MIN_LEN[type] ?? 12) || len % 4 !== 0 || off + len > n) { truncated = 'cut'; break; }
        const body = off + 8, end = off + len - 4;

        if (type === NG_SHB) {
            const major = dv.getUint16(body + 4, little), minor = dv.getUint16(body + 6, little);
            const opts = readOptions(dv, little, body + 16, end);
            const sec: CaptureSection = { bigEndian: !little, version: `${major}.${minor}`, comments: [] };
            for (const o of opts) {
                if (o.code === 1) sec.comments.push(optText(bytes, o));
                else if (o.code === 2) sec.hardware = optText(bytes, o);
                else if (o.code === 3) sec.os = optText(bytes, o);
                else if (o.code === 4) sec.application = optText(bytes, o);
            }
            sections.push(sec);
            local = [];
        } else if (type === 1) { // IDB
            const itf: CaptureInterface = {
                linktype: dv.getUint16(body, little), snaplen: dv.getUint32(body + 4, little),
                tsresol: { base: 10, exp: 6 }, tsoffset: 0, section: Math.max(0, sections.length - 1),
            };
            for (const o of readOptions(dv, little, body + 8, end)) {
                if (o.code === 2) itf.name = optText(bytes, o);
                else if (o.code === 3) itf.description = optText(bytes, o);
                else if (o.code === 9 && o.len >= 1) {
                    const r = bytes[o.off];
                    itf.tsresol = r & 0x80 ? { base: 2, exp: r & 0x7f } : { base: 10, exp: r };
                } else if (o.code === 14 && o.len >= 8) {
                    const hi = dv.getInt32(o.off + (little ? 4 : 0), little), lo = dv.getUint32(o.off + (little ? 0 : 4), little);
                    itf.tsoffset = hi * 4294967296 + lo;
                } else if (o.code === 11 && o.len > 1) itf.filter = optText(bytes, { ...o, off: o.off + 1, len: o.len - 1 });
                else if (o.code === 12) itf.os = optText(bytes, o);
            }
            local.push(interfaces.length);
            interfaces.push(itf);
        } else if (type === 6 || type === 2 || type === 3) {
            if (ix.n >= max) { truncated = 'limit'; break; }
            let ifLocal: number, caplen: number, orig: number, data: number, sec = NaN, ns = 0, optStart: number;
            if (type === 3) { // SPB: no interface id, no time
                ifLocal = 0;
                orig = dv.getUint32(body, little);
                data = body + 4;
                const itf = interfaces[local[0]];
                caplen = Math.min(orig, end - data, itf && itf.snaplen > 0 ? itf.snaplen : Infinity);
                optStart = end;
            } else {
                const epb = type === 6;
                ifLocal = epb ? dv.getUint32(body, little) : dv.getUint16(body, little);
                const hi = dv.getUint32(body + 4, little), lo = dv.getUint32(body + 8, little);
                caplen = dv.getUint32(body + 12, little);
                orig = dv.getUint32(body + 16, little);
                data = body + 20;
                if (data + caplen > end) caplen = Math.max(0, end - data);
                const itf = interfaces[local[ifLocal]];
                const res = itf?.tsresol ?? { base: 10 as const, exp: 6 };
                [sec, ns] = ticksToTime(hi, lo, res.base, res.exp);
                if (itf?.tsoffset) sec += itf.tsoffset;
                optStart = data + ((caplen + 3) & ~3);
            }
            const g = local[ifLocal] ?? 0;
            const pkt = ix.n;
            ix.push(data, Math.max(0, caplen), orig, g, sec, ns);
            if (optStart < end) addComments(readOptions(dv, little, optStart, end), pkt);
        } else {
            skipped++;
        }
        off += len;
    }
    if (!truncated && off < n && n - off >= 4) truncated = 'cut';
    if (sections.length === 0) throw new CaptureError('BAD_HEADER');
    const first = sections[0];
    return finish({
        format: 'pcapng', bigEndian: first.bigEndian, version: first.version, nanosecond: false,
        interfaces, sections, comments, truncated, skippedBlocks: skipped, totalBytes: n,
    }, ix);
}

/** The captured bytes of packet `i` (a view, no copy). */
export const packetData = (cap: Capture, bytes: Uint8Array, i: number): Uint8Array =>
    bytes.subarray(cap.offset[i], cap.offset[i] + cap.caplen[i]);

export const packetLinktype = (cap: Capture, i: number): number => cap.interfaces[cap.iface[i]]?.linktype ?? 1;

/** Seconds from packet `from` to packet `i` (NaN when either has no time). */
export const relTime = (cap: Capture, i: number, from = 0): number =>
    (cap.tsSec[i] - cap.tsSec[from]) + (cap.tsNs[i] - cap.tsNs[from]) / 1e9;

/** Index of the first packet with a timestamp, the zero of the time column. */
export const firstTimed = (cap: Capture): number => {
    for (let i = 0; i < cap.count; i++) if (!Number.isNaN(cap.tsSec[i])) return i;
    return 0;
};

export const LINKTYPE_NAMES: Record<number, string> = {
    0: 'BSD loopback (NULL)', 1: 'Ethernet', 12: 'Raw IP', 14: 'Raw IP', 101: 'Raw IP', 105: 'IEEE 802.11',
    108: 'OpenBSD loopback', 113: 'Linux cooked (SLL)', 127: '802.11 + radiotap', 228: 'Raw IPv4', 229: 'Raw IPv6',
    276: 'Linux cooked v2 (SLL2)', 239: 'Netlink', 249: 'USB (Linux)', 187: 'Bluetooth HCI H4',
};
export const linktypeName = (lt: number): string => LINKTYPE_NAMES[lt] ?? `LINKTYPE ${lt}`;
