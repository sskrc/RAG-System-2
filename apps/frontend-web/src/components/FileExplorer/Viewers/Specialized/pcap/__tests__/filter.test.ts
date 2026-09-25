import { describe, expect, it } from 'vitest';
import { evalFilter, FilterError, parseFilter } from '../filter';
import { summarize } from '../dissect';
import { addPacket, flattenHierarchy, newStats, topConversations } from '../stats';
import { ascii, dnsFrame, eth, ipv6, tcpFrame, tlsClientHello, udp, dnsQuery } from './build';

const dns = summarize(dnsFrame(1, 'example.com'), 1);
const syn = summarize(tcpFrame(0x02, undefined, 51000, 443), 1);
const http = summarize(tcpFrame(0x18, ascii('GET / HTTP/1.1\r\nHost: a.test\r\n\r\n')), 1);
const tls = summarize(tcpFrame(0x18, tlsClientHello('sni.example'), 51001, 443), 1);
const v6 = summarize(eth(0x86dd, ipv6({ src: '2001:db8::1', dst: '2001:db8::2', nh: 17, payload: udp(1, 53, dnsQuery(9, 'six.test')) })), 1);

const run = (f: string, s = dns) => evalFilter(parseFilter(f), s);

describe('parseFilter', () => {
    it('treats blank as no filter', () => {
        expect(parseFilter('   ')).toBeNull();
        expect(evalFilter(null, dns)).toBe(true);
    });
    it('parses precedence: ! binds tighter than &&, && tighter than ||', () => {
        expect(parseFilter('a1 || b && !c'.replace(/a1|b|c/g, m => ({ a1: 'tcp', b: 'udp', c: 'dns' })[m]!))).toEqual({
            kind: 'or', a: { kind: 'has', field: 'tcp' },
            b: { kind: 'and', a: { kind: 'has', field: 'udp' }, b: { kind: 'not', a: { kind: 'has', field: 'dns' } } },
        });
    });
    it('reports unknown fields with position', () => {
        try { parseFilter('tcp && foo.bar == 1'); throw new Error('no throw'); } catch (e) {
            expect(e).toBeInstanceOf(FilterError);
            expect((e as FilterError).code).toBe('UNKNOWN_FIELD');
            expect((e as FilterError).token).toBe('foo.bar');
            expect((e as FilterError).pos).toBe(7);
        }
    });
    it('reports a missing value, a stray token and an unclosed paren', () => {
        const code = (f: string) => { try { parseFilter(f); return 'ok'; } catch (e) { return (e as FilterError).code; } };
        expect(code('ip.addr ==')).toBe('MISSING_VALUE');
        expect(code('tcp udp')).toBe('UNEXPECTED');
        expect(code('(tcp || udp')).toBe('UNCLOSED');
        expect(code('dns.qry.name == "abc')).toBe('UNCLOSED');
        expect(code('port 99999')).toBe('BAD_VALUE');
    });
});

describe('evalFilter', () => {
    it('matches protocol names', () => {
        expect(run('dns')).toBe(true);
        expect(run('udp')).toBe(true);
        expect(run('tcp')).toBe(false);
        expect(run('!tcp')).toBe(true);
        expect(run('not tcp and udp')).toBe(true);
        expect(run('http', http)).toBe(true);
        expect(run('ssl', tls)).toBe(true);
    });
    it('compares addresses', () => {
        expect(run('ip.addr==10.0.0.1')).toBe(true);
        expect(run('ip.src == 10.0.0.1')).toBe(false);
        expect(run('ip.dst eq 10.0.0.1')).toBe(true);
        expect(run('ip.addr != 10.0.0.1')).toBe(false);
        expect(run('ip.addr != 10.9.9.9')).toBe(true);
        expect(run('ip.addr == 10.0.0.0/8')).toBe(true);
        expect(run('ip.addr == 192.168.0.0/16')).toBe(false);
        expect(run('ipv6.addr == 2001:DB8:0:0::2', v6)).toBe(true);
        expect(run('host 2001:db8::1', v6)).toBe(true);
        expect(run('host 10.0.0.2')).toBe(true);
        expect(run('eth.addr == 00:11:22:33:44:55')).toBe(true);
    });
    it('compares ports and numbers', () => {
        expect(run('port 443', syn)).toBe(true);
        expect(run('tcp.port==443', syn)).toBe(true);
        expect(run('udp.port==443', syn)).toBe(false);
        expect(run('port 53')).toBe(true);
        expect(run('tcp.dstport >= 400 && tcp.dstport < 500', syn)).toBe(true);
        expect(run('frame.len > 1000')).toBe(false);
        expect(run('tcp.flags.syn == 1 && tcp.flags.ack == 0', syn)).toBe(true);
        expect(run('tcp.flags == 0x02', syn)).toBe(true);
    });
    it('handles strings and contains', () => {
        expect(run('dns.qry.name == "example.com"')).toBe(true);
        expect(run('dns.qry.name contains EXAMPLE')).toBe(true);
        expect(run('tls.handshake.extensions_server_name == sni.example', tls)).toBe(true);
        expect(run('tls.sni contains sni', tls)).toBe(true);
        expect(run('http.host == a.test', http)).toBe(true);
        expect(run('http.request.method == "POST"', http)).toBe(false);
    });
    it('combines with parentheses', () => {
        expect(run('(tcp || udp) && !(dns && ip.src == 10.0.0.1)')).toBe(true);
        expect(run('(tcp || udp) && !(dns && ip.src == 10.0.0.2)')).toBe(false);
        expect(run('tcp or dns')).toBe(true);
    });
});

describe('stats', () => {
    it('accumulates hierarchy and conversations', () => {
        const st = newStats();
        const pkts = [dns, dns, syn, http, tls, v6];
        pkts.forEach((s, i) => addPacket(st, s, (s.fields['frame.len'][0] as number), i));
        expect(st.packets).toBe(6);
        const rows = flattenHierarchy(st.hierarchy);
        expect(rows[0].node.packets).toBe(6);
        const eth = st.hierarchy.children.get('eth')!;
        expect(eth.children.get('ip')!.packets).toBe(5);
        expect(eth.children.get('ip')!.children.get('tcp')!.children.get('tls')!.packets).toBe(1);
        const ip = topConversations(st.ipConvs);
        expect(ip.find(r => r.a === '10.0.0.1' && r.b === '10.0.0.2')!.packets).toBe(2);
        const tcpRows = topConversations(st.tcpConvs);
        expect(tcpRows.length).toBe(3);
        expect(topConversations(st.udpConvs).some(r => r.a === '[2001:db8::1]:1')).toBe(true);
    });
});
