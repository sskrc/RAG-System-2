// Frame and capture-file builders for the tests. Everything is assembled
// byte by byte so each test states exactly what is on the wire.

export const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => {
    const arrs = parts.map(p => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let o = 0;
    for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
};
export const be16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
export const be32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
export const le16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
export const le32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
export const ascii = (s: string) => Uint8Array.from([...s].map(c => c.charCodeAt(0)));
export const macB = (s: string) => s.split(':').map(x => parseInt(x, 16));
export const ip4 = (s: string) => s.split('.').map(Number);
export const ip6 = (s: string) => {
    const [h, t = ''] = s.split('::');
    const hs = h ? h.split(':') : [], ts = t ? t.split(':') : [];
    const groups = s.includes('::') ? [...hs, ...new Array(8 - hs.length - ts.length).fill('0'), ...ts] : hs;
    return groups.flatMap(g => be16(parseInt(g, 16)));
};

export const ETH_A = '00:11:22:33:44:55';
export const ETH_B = '66:77:88:99:aa:bb';

export const eth = (type: number, payload: Uint8Array, opts: { dst?: string; src?: string; vlan?: number[] } = {}) =>
    cat(macB(opts.dst ?? ETH_B), macB(opts.src ?? ETH_A),
        ...(opts.vlan ?? []).flatMap(tci => [be16(0x8100), be16(tci)]), be16(type), payload);

export const ipv4 = (o: { src: string; dst: string; proto: number; payload: Uint8Array; id?: number; ttl?: number; flags?: number; fragOff?: number; options?: number[] }) => {
    const opts = o.options ?? [];
    const ihl = 20 + opts.length;
    const total = ihl + o.payload.length;
    const ff = ((o.flags ?? 0) << 13) | ((o.fragOff ?? 0) / 8);
    return cat([0x40 | (ihl / 4), 0], be16(total), be16(o.id ?? 0x1234), be16(ff), [o.ttl ?? 64, o.proto], be16(0), ip4(o.src), ip4(o.dst), opts, o.payload);
};

export const ipv6 = (o: { src: string; dst: string; nh: number; payload: Uint8Array; hop?: number }) =>
    cat([0x60, 0, 0, 0], be16(o.payload.length), [o.nh, o.hop ?? 64], ip6(o.src), ip6(o.dst), o.payload);

export const tcp = (o: { sp: number; dp: number; seq?: number; ack?: number; flags: number; win?: number; opts?: number[]; payload?: Uint8Array }) => {
    const opts = o.opts ?? [];
    const hl = 20 + opts.length;
    return cat(be16(o.sp), be16(o.dp), be32(o.seq ?? 1000), be32(o.ack ?? 0), [(hl / 4) << 4, o.flags], be16(o.win ?? 65535), be16(0), be16(0), opts, o.payload ?? new Uint8Array());
};

export const udp = (sp: number, dp: number, payload: Uint8Array) => cat(be16(sp), be16(dp), be16(8 + payload.length), be16(0), payload);

export const dnsName = (name: string) => cat(...name.split('.').map(l => cat([l.length], ascii(l))), [0]);

export const dnsQuery = (id: number, name: string, type = 1) =>
    cat(be16(id), be16(0x0100), be16(1), be16(0), be16(0), be16(0), dnsName(name), be16(type), be16(1));

/** Response for `name` with one CNAME and one A, both names compressed. */
export const dnsResponse = (id: number, name: string, cname: string, addr: string) => {
    const header = cat(be16(id), be16(0x8180), be16(1), be16(2), be16(0), be16(0));
    const q = cat(dnsName(name), be16(1), be16(1));
    // CNAME record: owner = pointer to the question name (offset 12).
    const cnameLabel = cname.split('.')[0];
    const rest = cname.slice(cnameLabel.length + 1);
    // cname's tail is assumed to equal the question's tail after its first label.
    const tailOff = 12 + 1 + name.split('.')[0].length;
    if (name.slice(name.indexOf('.') + 1) !== rest) throw new Error('fixture assumes a shared suffix');
    const cnameRdata = cat([cnameLabel.length], ascii(cnameLabel), [0xc0, tailOff]);
    const rr1 = cat([0xc0, 12], be16(5), be16(1), be32(300), be16(cnameRdata.length), cnameRdata);
    const cnameOff = header.length + q.length + 12; // start of rr1's rdata
    const rr2 = cat([0xc0, cnameOff], be16(1), be16(1), be32(60), be16(4), ip4(addr));
    return cat(header, q, rr1, rr2);
};

export const tlsClientHello = (sni: string) => {
    const name = ascii(sni);
    const sniExt = cat(be16(0), be16(name.length + 5), be16(name.length + 3), [0], be16(name.length), name);
    const alpnList = cat([2], ascii('h2'), [8], ascii('http/1.1'));
    const alpnExt = cat(be16(16), be16(alpnList.length + 2), be16(alpnList.length), alpnList);
    const exts = cat(sniExt, alpnExt);
    const body = cat(be16(0x0303), new Uint8Array(32), [0], be16(2), be16(0x1301), [1, 0], be16(exts.length), exts);
    const hs = cat([1], [(body.length >> 16) & 0xff], be16(body.length & 0xffff), body);
    return cat([22], be16(0x0301), be16(hs.length), hs);
};

export interface Pkt { data: Uint8Array; sec?: number; frac?: number; orig?: number }

export const pcapFile = (pkts: Pkt[], o: { big?: boolean; ns?: boolean; linktype?: number; snaplen?: number } = {}) => {
    const w16 = o.big ? be16 : le16, w32 = o.big ? be32 : le32;
    const magic = o.ns ? 0xa1b23c4d : 0xa1b2c3d4;
    const hdr = cat(w32(magic), w16(2), w16(4), w32(0), w32(0), w32(o.snaplen ?? 65535), w32(o.linktype ?? 1));
    return cat(hdr, ...pkts.map((p, i) => cat(w32(p.sec ?? 1700000000 + i), w32(p.frac ?? 0), w32(p.data.length), w32(p.orig ?? p.data.length), p.data)));
};

// ───────── pcapng ─────────

type W = { w16: (v: number) => number[]; w32: (v: number) => number[] };
const writers = (big: boolean): W => ({ w16: big ? be16 : le16, w32: big ? be32 : le32 });
const pad4 = (a: Uint8Array) => cat(a, new Array((4 - (a.length % 4)) % 4).fill(0));

export const ngOption = (w: W, code: number, value: Uint8Array) => cat(w.w16(code), w.w16(value.length), pad4(value));
export const ngOptions = (w: W, opts: [number, Uint8Array][]) => opts.length ? cat(...opts.map(([c, v]) => ngOption(w, c, v)), w.w16(0), w.w16(0)) : new Uint8Array();

const block = (w: W, type: number, body: Uint8Array) => {
    const len = 12 + body.length;
    return cat(w.w32(type), w.w32(len), body, w.w32(len));
};

export const shb = (big: boolean, opts: [number, Uint8Array][] = []) => {
    const w = writers(big);
    return block(w, 0x0a0d0d0a, cat(w.w32(0x1a2b3c4d), w.w16(1), w.w16(0), [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], ngOptions(w, opts)));
};
export const idb = (big: boolean, linktype: number, opts: [number, Uint8Array][] = [], snaplen = 0) => {
    const w = writers(big);
    return block(w, 1, cat(w.w16(linktype), w.w16(0), w.w32(snaplen), ngOptions(w, opts)));
};
export const epb = (big: boolean, iface: number, tsHi: number, tsLo: number, data: Uint8Array, opts: [number, Uint8Array][] = [], orig?: number) => {
    const w = writers(big);
    return block(w, 6, cat(w.w32(iface), w.w32(tsHi), w.w32(tsLo), w.w32(data.length), w.w32(orig ?? data.length), pad4(data), ngOptions(w, opts)));
};
export const spb = (big: boolean, data: Uint8Array) => {
    const w = writers(big);
    return block(w, 3, cat(w.w32(data.length), pad4(data)));
};
export const obsoletePb = (big: boolean, iface: number, tsHi: number, tsLo: number, data: Uint8Array) => {
    const w = writers(big);
    return block(w, 2, cat(w.w16(iface), w.w16(0), w.w32(tsHi), w.w32(tsLo), w.w32(data.length), w.w32(data.length), pad4(data)));
};
export const unknownBlock = (big: boolean) => block(writers(big), 0x0bad, new Uint8Array([1, 2, 3, 4]));
export const ngWriters = writers;

/** A plain Ethernet/IPv4/UDP/DNS query frame. */
export const dnsFrame = (id = 0x1a2b, name = 'example.com') =>
    eth(0x0800, ipv4({ src: '10.0.0.2', dst: '10.0.0.1', proto: 17, payload: udp(53000, 53, dnsQuery(id, name)) }));

export const tcpFrame = (flags: number, payload?: Uint8Array, sp = 51000, dp = 80) =>
    eth(0x0800, ipv4({ src: '192.168.1.10', dst: '93.184.216.34', proto: 6, payload: tcp({ sp, dp, flags, payload }) }));
