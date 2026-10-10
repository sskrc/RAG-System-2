import { describe, expect, it } from 'vitest';
import { MAX_IP_TUNNELS, dissect, summarize, type Field, type Layer } from '../dissect';
import { readName } from '../appProto';
import { colorRule } from '../palette';
import {
    ascii, be16, be32, cat, dnsFrame, dnsQuery, dnsResponse, eth, ip4, ip6, ipv4, ipv6, le32, tcp, tcpFrame, tlsClientHello, udp,
} from './build';

const flat = (layers: Layer[]): Field[] => {
    const out: Field[] = [];
    const walk = (fs: Field[]) => { for (const f of fs) { out.push(f); if (f.children) walk(f.children); } };
    for (const l of layers) walk(l.fields);
    return out;
};

/** Every field and layer range stays inside the frame. */
const expectInBounds = (frame: Uint8Array, layers: Layer[]) => {
    for (const l of layers) {
        expect(l.off).toBeGreaterThanOrEqual(0);
        expect(l.off + l.len).toBeLessThanOrEqual(frame.length);
    }
    for (const f of flat(layers)) {
        expect(f.off, f.label).toBeGreaterThanOrEqual(0);
        expect(f.off + f.len, f.label).toBeLessThanOrEqual(frame.length);
    }
};

describe('Ethernet / IPv4 / UDP / DNS', () => {
    it('summarises a DNS query', () => {
        const f = dnsFrame(0x1a2b, 'example.com');
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.stack).toEqual(['frame', 'eth', 'ip', 'udp', 'dns']);
        expect(s.src).toBe('10.0.0.2');
        expect(s.dst).toBe('10.0.0.1');
        expect(s.proto).toBe('DNS');
        expect(s.info).toBe('Standard query 0x1a2b A example.com');
        expect(s.fields['dns.qry.name']).toEqual(['example.com']);
        expect(s.fields['udp.port']).toEqual([53000, 53]);
        expect(layers.map(l => l.key)).toEqual(['frame', 'eth', 'ip', 'udp', 'dns']);
        expectInBounds(f, layers);
        // The IPv4 source field points at the address bytes.
        const src = flat(layers).find(x => x.label.startsWith('Source Address'))!;
        expect(src.off).toBe(14 + 12);
        expect(Array.from(f.subarray(src.off, src.off + src.len))).toEqual(ip4('10.0.0.2'));
    });

    it('follows DNS name compression in a response', () => {
        const resp = dnsResponse(0x77, 'www.example.com', 'cdn.example.com', '93.184.216.34');
        const f = eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(53, 53000, resp) }));
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.info).toBe('Standard query response 0x0077 A www.example.com CNAME cdn.example.com A 93.184.216.34');
        expect(s.fields['dns.a']).toEqual(['93.184.216.34']);
        expect(s.fields['dns.cname']).toEqual(['cdn.example.com']);
        expect(s.fields['dns.resp.name']).toEqual(['www.example.com', 'cdn.example.com']);
        expectInBounds(f, layers);
    });

    it('survives a compression loop', () => {
        const msg = cat(be16(1), be16(0x0100), be16(1), be16(0), be16(0), be16(0), [0xc0, 12], be16(1), be16(1));
        expect(readName(msg, 0, 12, msg.length).name).toContain('<loop>');
        const f = eth(0x0800, ipv4({ src: '1.1.1.1', dst: '2.2.2.2', proto: 17, payload: udp(1000, 53, msg) }));
        expect(() => summarize(f, 1)).not.toThrow();
    });

    it('labels mDNS', () => {
        const f = eth(0x0800, ipv4({ src: '10.0.0.5', dst: '224.0.0.251', proto: 17, payload: udp(5353, 5353, dnsQuery(0, 'printer.local', 12)) }));
        const s = summarize(f, 1);
        expect(s.proto).toBe('MDNS');
        expect(s.info).toContain('PTR printer.local');
        expect(s.fields.dns).toBeDefined();
    });
});

describe('VLAN', () => {
    it('reads an 802.1Q tag and carries on', () => {
        const inner = ipv4({ src: '10.1.0.1', dst: '10.1.0.2', proto: 17, payload: udp(5000, 5001, ascii('hi')) });
        const f = eth(0x0800, inner, { vlan: [(3 << 13) | 42] });
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.stack).toEqual(['frame', 'eth', 'vlan', 'ip', 'udp']);
        expect(s.fields['vlan.id']).toEqual([42]);
        expect(s.fields['vlan.priority']).toEqual([3]);
        expect(layers.find(l => l.key === 'vlan')!.title).toContain('ID: 42');
        expect(s.info).toBe('5000 → 5001 Len=2');
        expectInBounds(f, layers);
    });
    it('reads stacked tags (QinQ)', () => {
        const inner = ipv4({ src: '10.1.0.1', dst: '10.1.0.2', proto: 17, payload: udp(1, 2, new Uint8Array()) });
        const s = summarize(eth(0x0800, inner, { vlan: [100, 200] }), 1);
        expect(s.fields['vlan.id']).toEqual([100, 200]);
    });
});

describe('IPv4 details', () => {
    it('lists options and trims Ethernet padding', () => {
        const pkt = ipv4({ src: '1.2.3.4', dst: '5.6.7.8', proto: 17, payload: udp(1, 2, ascii('x')), options: [148, 4, 0, 0] });
        const f = cat(eth(0x0800, pkt), new Uint8Array(20)); // padding
        const { summary: s, layers } = dissect(f, 1, true);
        const opts = flat(layers).find(x => x.label.startsWith('Options:'))!;
        expect(opts.children![0].label).toContain('Router Alert');
        expect(s.fields['udp.length']).toEqual([9]);
        expect(layers.find(l => l.key === 'udp')!.off + 8 + 1).toBe(14 + 24 + 9);
    });
    it('does not dissect a non-first fragment', () => {
        const f = eth(0x0800, ipv4({ src: '1.2.3.4', dst: '5.6.7.8', proto: 17, payload: new Uint8Array(40), fragOff: 1480, id: 0xbeef }));
        const s = summarize(f, 1);
        expect(s.stack).toEqual(['frame', 'eth', 'ip']);
        expect(s.info).toBe('Fragmented IP protocol (proto=UDP 17, off=1480, ID=beef)');
    });
    it('marks a first fragment', () => {
        const f = eth(0x0800, ipv4({ src: '1.2.3.4', dst: '5.6.7.8', proto: 17, payload: udp(9, 10, new Uint8Array(8)), flags: 1, id: 7 }));
        expect(summarize(f, 1).info).toContain('[IP fragment, ID=0007]');
    });
});

describe('IPv6 and ICMPv6', () => {
    it('skips a hop-by-hop header and names a neighbour solicitation', () => {
        const target = 'fe80::1';
        const ns = cat([135, 0], be16(0), be32(0), ip6(target), [1, 1, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55]);
        const hbh = cat([58, 0], [5, 2, 0, 0, 1, 0]); // next = ICMPv6, 8 bytes
        const pkt = ipv6({ src: 'fe80::2', dst: 'ff02::1:ff00:1', nh: 0, payload: cat(hbh, ns), hop: 255 });
        const f = eth(0x86dd, pkt);
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.stack).toEqual(['frame', 'eth', 'ipv6', 'icmpv6']);
        expect(s.src).toBe('fe80::2');
        expect(s.dst).toBe('ff02::1:ff00:1');
        expect(s.info).toBe('Neighbor Solicitation for fe80::1');
        expect(s.fields['icmpv6.type']).toEqual([135]);
        expect(flat(layers).some(x => x.label.includes('Source link-layer address: 00:11:22:33:44:55'))).toBe(true);
        expectInBounds(f, layers);
    });
    it('echo request over raw IPv6 (linktype 229)', () => {
        const echo = cat([128, 0], be16(0), be16(0x42), be16(7), ascii('abcd'));
        const f = ipv6({ src: '2001:db8::1', dst: '2001:db8::2', nh: 58, payload: echo });
        const s = summarize(f, 229);
        expect(s.info).toBe('Echo (ping) request id=0x0042, seq=7');
        expect(summarize(f, 101).info).toBe(s.info);
    });
});

describe('ICMP and ARP', () => {
    it('names an ICMP echo', () => {
        const icmp = cat([8, 0], be16(0), be16(1), be16(2), new Uint8Array(8));
        const s = summarize(eth(0x0800, ipv4({ src: '10.0.0.1', dst: '8.8.8.8', proto: 1, payload: icmp, ttl: 63 })), 1);
        expect(s.info).toBe('Echo (ping) request  id=0x0001, seq=2, ttl=63');
        expect(colorRule(s)).toBe('icmp');
    });
    it('names a port unreachable', () => {
        const icmp = cat([3, 3], be16(0), be32(0), new Uint8Array(28));
        const s = summarize(eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 1, payload: icmp })), 1);
        expect(s.info).toBe('Destination unreachable (Port unreachable)');
    });
    it('reads an ARP request and reply', () => {
        const arp = (op: number, spa: string, tpa: string) => cat(be16(1), be16(0x0800), [6, 4], be16(op),
            [0, 0x11, 0x22, 0x33, 0x44, 0x55], ip4(spa), new Uint8Array(6), ip4(tpa));
        const req = summarize(eth(0x0806, arp(1, '10.0.0.2', '10.0.0.1'), { dst: 'ff:ff:ff:ff:ff:ff' }), 1);
        expect(req.info).toBe('Who has 10.0.0.1? Tell 10.0.0.2');
        expect(req.dst).toBe('Broadcast');
        expect(colorRule(req)).toBe('arp');
        const rep = summarize(eth(0x0806, arp(2, '10.0.0.1', '10.0.0.2')), 1);
        expect(rep.info).toBe('10.0.0.1 is at 00:11:22:33:44:55');
    });
});

describe('TCP', () => {
    it('summarises flags and options', () => {
        const opts = [2, 4, ...be16(1460), 1, 3, 3, 8, 4, 2, 1, 1];
        const f = eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 6, payload: tcp({ sp: 443, dp: 51234, flags: 0x12, seq: 0, ack: 1, win: 65535, opts }) }));
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.info).toBe('443 → 51234 [SYN, ACK] Seq=0 Ack=1 Win=65535 Len=0 MSS=1460 WS=256 SACK_PERM');
        expect(s.fields['tcp.flags.syn']).toEqual([1]);
        expect(s.fields['tcp.flags.fin']).toEqual([0]);
        expect(colorRule(s)).toBe('tcpSynFin');
        const opt = flat(layers).find(x => x.label.startsWith('Maximum segment size'))!;
        expect(opt.off).toBe(14 + 20 + 20);
        expectInBounds(f, layers);
    });
    it('colours a reset', () => {
        expect(colorRule(summarize(tcpFrame(0x14), 1))).toBe('tcpRst');
    });
    it('recognises an HTTP request and response', () => {
        const req = summarize(tcpFrame(0x18, ascii('GET /index.html HTTP/1.1\r\nHost: example.com\r\nUser-Agent: t\r\n\r\n')), 1);
        expect(req.proto).toBe('HTTP');
        expect(req.info).toBe('GET /index.html HTTP/1.1');
        expect(req.fields['http.host']).toEqual(['example.com']);
        expect(req.fields['http.request.method']).toEqual(['GET']);
        expect(colorRule(req)).toBe('http');
        const res = summarize(tcpFrame(0x18, ascii('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'), 80, 51000), 1);
        expect(res.info).toBe('HTTP/1.1 404 Not Found');
        expect(res.fields['http.response.code']).toEqual([404]);
    });
    it('pulls the SNI out of a TLS ClientHello', () => {
        const f = tcpFrame(0x18, tlsClientHello('secure.example.org'), 51000, 443);
        const { summary: s, layers } = dissect(f, 1, true);
        expect(s.proto).toBe('TLS');
        expect(s.info).toBe('Client Hello (SNI=secure.example.org)');
        expect(s.fields['tls.handshake.extensions_server_name']).toEqual(['secure.example.org']);
        expect(s.fields['tls.handshake.extensions_alpn_str']).toEqual(['h2', 'http/1.1']);
        const sni = flat(layers).find(x => x.label.includes('server_name'))!;
        expect(sni).toBeDefined();
        expectInBounds(f, layers);
    });
    it('treats a truncated segment gently', () => {
        const full = tcpFrame(0x18, tlsClientHello('cut.example'), 51000, 443);
        for (let n = 0; n < full.length; n += 7) {
            const part = full.subarray(0, n);
            const { layers } = dissect(part, 1, true);
            expectInBounds(part, layers);
        }
    });
});

describe('UDP applications', () => {
    it('reads a DHCP discover', () => {
        const bootp = new Uint8Array(240);
        bootp.set([1, 1, 6, 0], 0);
        bootp.set(be32(0xdeadbeef), 4);
        bootp.set([0, 0x11, 0x22, 0x33, 0x44, 0x55], 28);
        bootp.set(be32(0x63825363), 236);
        const opts = [53, 1, 1, 12, 4, ...ascii('host'), 255];
        const f = eth(0x0800, ipv4({ src: '0.0.0.0', dst: '255.255.255.255', proto: 17, payload: udp(68, 67, cat(bootp, opts)) }));
        const s = summarize(f, 1);
        expect(s.proto).toBe('DHCP');
        expect(s.info).toBe('DHCP Discover - Transaction ID 0xdeadbeef');
        expect(s.fields['dhcp.option.hostname']).toEqual(['host']);
    });
    it('reads NTP', () => {
        const ntp = new Uint8Array(48);
        ntp[0] = (4 << 3) | 3;
        const s = summarize(eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(50000, 123, ntp) })), 1);
        expect(s.info).toBe('NTP Version 4, client');
    });
    it('reads a SIP request line', () => {
        const sip = ascii('INVITE sip:bob@example.com SIP/2.0\r\nVia: SIP/2.0/UDP pc33\r\n\r\n');
        const s = summarize(eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(5060, 5060, sip) })), 1);
        expect(s.proto).toBe('SIP');
        expect(s.info).toBe('Request: INVITE sip:bob@example.com SIP/2.0');
    });
    it('labels a QUIC Initial', () => {
        const q = cat([0xc0 | 0x03], be32(1), [4, 1, 2, 3, 4], [0], new Uint8Array(30));
        const s = summarize(eth(0x0800, ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(50000, 443, q) })), 1);
        expect(s.proto).toBe('QUIC');
        expect(s.info).toBe('Initial, QUICv1, DCID=01020304');
    });
});

describe('other link types', () => {
    const ip = ipv4({ src: '127.0.0.1', dst: '127.0.0.1', proto: 17, payload: udp(1, 53, dnsQuery(5, 'a.b')) });
    it('BSD loopback in either byte order', () => {
        expect(summarize(cat(le32(2), ip), 0).proto).toBe('DNS');
        expect(summarize(cat(be32(2), ip), 0).proto).toBe('DNS');
        expect(summarize(cat(be32(2), ip), 108).proto).toBe('DNS');
    });
    it('Linux cooked v1 and v2', () => {
        const sll = cat(be16(0), be16(1), be16(6), [0, 1, 2, 3, 4, 5, 0, 0], be16(0x0800), ip);
        expect(summarize(sll, 113).stack).toEqual(['frame', 'sll', 'ip', 'udp', 'dns']);
        const sll2 = cat(be16(0x0800), be16(0), be32(2), be16(1), [4, 6], [0, 1, 2, 3, 4, 5, 0, 0], ip);
        const s2 = dissect(sll2, 276, true);
        expect(s2.summary.stack).toEqual(['frame', 'sll', 'ip', 'udp', 'dns']);
        expectInBounds(sll2, s2.layers);
    });
    it('raw IPv4 (228)', () => {
        expect(summarize(ip, 228).proto).toBe('DNS');
    });
    it('unknown link type does not throw', () => {
        expect(summarize(new Uint8Array(10), 9999).proto).toBe('LINKTYPE 9999');
    });
});

describe('robustness', () => {
    it('never throws on random bytes', () => {
        let seed = 12345;
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
        for (let i = 0; i < 400; i++) {
            const len = rnd() % 200;
            const b = new Uint8Array(len);
            for (let j = 0; j < len; j++) b[j] = rnd() & 0xff;
            // steer some into IPv4 / IPv6 to go deeper
            if (len > 14 && i % 2) { b[12] = 0x08; b[13] = 0x00; b[14] = 0x45; }
            for (const lt of [1, 0, 101, 113, 276]) {
                const { layers } = dissect(b, lt, true);
                expectInBounds(b, layers);
            }
        }
    });
});

describe('IP-in-IP nesting (SD-88)', () => {
    // Version 4, ihl 5, total length 0 (so the payload runs to the end of the
    // outer packet), protocol 4: one more header of the same kind inside.
    const hdr4 = [0x45, 0, 0, 0, 0, 0, 0, 0, 64, 4, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2];
    const chain = (n: number) => {
        const out = new Uint8Array(n * 20 + 8);
        for (let i = 0; i < n; i++) out.set(hdr4, i * 20);
        return out;
    };

    it('stops a megabyte of nested headers at the tunnel limit, without recursing that deep', () => {
        const frame = chain(50_000);
        const t0 = performance.now();
        const { summary: s } = dissect(frame, 228, true);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(s.malformed).toBe(true);
        expect(s.info).toBe('IP tunnel nested too deeply');
        // frame + one ip per level that was entered
        expect(s.stack.filter(k => k === 'ip').length).toBeLessThanOrEqual(MAX_IP_TUNNELS + 1);
    });

    it('still reads a real tunnel two deep', () => {
        const inner = ipv4({ src: '10.0.0.1', dst: '10.0.0.2', proto: 17, payload: udp(9, 10, new Uint8Array(8)) });
        const outer = ipv4({ src: '1.1.1.1', dst: '2.2.2.2', proto: 4, payload: inner });
        const s = summarize(eth(0x0800, outer), 1);
        expect(s.stack).toEqual(['frame', 'eth', 'ip', 'ip', 'udp']);
        expect(s.malformed).toBeFalsy();
    });
});
