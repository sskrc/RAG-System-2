// Capture statistics, accumulated one packet summary at a time so the
// viewer can feed it from a chunked background pass.

import type { Summary } from './model';

export interface HierNode {
    key: string;
    packets: number;
    bytes: number;
    children: Map<string, HierNode>;
}

export interface ConvRow {
    /** Display endpoints, ordered so A→B and B→A land on one row. */
    a: string;
    b: string;
    packets: number;
    bytes: number;
    /** Packets / bytes sent from `a` to `b`. */
    packetsAB: number;
    bytesAB: number;
    first: number;
    last: number;
}

export interface Stats {
    packets: number;
    bytes: number;
    hierarchy: HierNode;
    ipConvs: Map<string, ConvRow>;
    tcpConvs: Map<string, ConvRow>;
    udpConvs: Map<string, ConvRow>;
    malformed: number;
}

/** Conversation tables stop growing past this many distinct rows. */
export const MAX_CONVERSATIONS = 20_000;

export function newStats(): Stats {
    return {
        packets: 0, bytes: 0, malformed: 0,
        hierarchy: { key: 'frame', packets: 0, bytes: 0, children: new Map() },
        ipConvs: new Map(), tcpConvs: new Map(), udpConvs: new Map(),
    };
}

const bump = (map: Map<string, ConvRow>, a: string, b: string, len: number, t: number) => {
    const fwd = a <= b;
    const key = fwd ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    let row = map.get(key);
    if (!row) {
        if (map.size >= MAX_CONVERSATIONS) return;
        row = { a: fwd ? a : b, b: fwd ? b : a, packets: 0, bytes: 0, packetsAB: 0, bytesAB: 0, first: t, last: t };
        map.set(key, row);
    }
    row.packets++;
    row.bytes += len;
    if (fwd) { row.packetsAB++; row.bytesAB += len; }
    if (t < row.first) row.first = t;
    if (t > row.last) row.last = t;
};

const endpoint = (addr: string, port: number) => (addr.includes(':') ? `[${addr}]:${port}` : `${addr}:${port}`);

/** Add one packet. `len` is the wire length, `t` its relative time. */
export function addPacket(st: Stats, s: Summary, len: number, t: number) {
    st.packets++;
    st.bytes += len;
    if (s.malformed) st.malformed++;
    let node = st.hierarchy;
    node.packets++;
    node.bytes += len;
    for (let i = 1; i < s.stack.length; i++) {
        const k = s.stack[i];
        let next = node.children.get(k);
        if (!next) { next = { key: k, packets: 0, bytes: 0, children: new Map() }; node.children.set(k, next); }
        next.packets++;
        next.bytes += len;
        node = next;
    }
    const c = s.conv;
    if (!c) return;
    bump(st.ipConvs, c.a, c.b, len, t);
    if (c.l4 && c.pa !== undefined && c.pb !== undefined) {
        bump(c.l4 === 'tcp' ? st.tcpConvs : st.udpConvs, endpoint(c.a, c.pa), endpoint(c.b, c.pb), len, t);
    }
}

/** Top rows by bytes. */
export const topConversations = (map: Map<string, ConvRow>, n = 50): ConvRow[] =>
    [...map.values()].sort((x, y) => y.bytes - x.bytes || y.packets - x.packets).slice(0, n);

/** Flattened hierarchy for rendering: depth-first, children by packets. */
export function flattenHierarchy(root: HierNode): { node: HierNode; depth: number }[] {
    const out: { node: HierNode; depth: number }[] = [];
    const walk = (n: HierNode, depth: number) => {
        out.push({ node: n, depth });
        for (const ch of [...n.children.values()].sort((a, b) => b.packets - a.packets)) walk(ch, depth + 1);
    };
    walk(root, 0);
    return out;
}

const LABELS: Record<string, string> = {
    frame: 'Frame', eth: 'Ethernet', vlan: '802.1Q VLAN', llc: 'LLC', stp: 'STP', sll: 'Linux cooked capture', null: 'Loopback',
    arp: 'ARP', ip: 'IPv4', ipv6: 'IPv6', icmp: 'ICMP', icmpv6: 'ICMPv6', igmp: 'IGMP', tcp: 'TCP', udp: 'UDP',
    dns: 'DNS', mdns: 'mDNS', llmnr: 'LLMNR', http: 'HTTP', tls: 'TLS', sip: 'SIP', dhcp: 'DHCP', ntp: 'NTP', quic: 'QUIC',
    ssh: 'SSH', ssdp: 'SSDP', lldp: 'LLDP', eapol: 'EAPOL', gre: 'GRE', esp: 'ESP', ospf: 'OSPF', sctp: 'SCTP', vrrp: 'VRRP',
};

/** Display name of a protocol key, for the hierarchy table. */
export const protocolLabel = (key: string): string => LABELS[key] ?? key.toUpperCase();
