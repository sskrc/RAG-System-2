// Frame dissector: link layer → network → transport, handing the payload to
// the application hints in `appProto.ts`.
//
// Two outputs from one walk. The SUMMARY (source, destination, protocol,
// "Info" text, protocol stack, filter fields) is what the list, the display
// filter and the statistics need, and it is produced for every packet. The
// TREE (layers → fields, each with its byte range) is only built for the
// packet the user opened: every tree call goes through `ctx.tree?.…`, and
// optional chaining skips evaluating the label arguments when there is no
// tree, so the summary-only walk pays for no string formatting it discards.
//
// Every read is bounds-checked (bytes.ts returns 0 past the end) and every
// layer clamps its end to what was captured, so a snaplen-truncated or
// garbage frame yields a shorter tree, never an exception.

import { hex, ipv4, ipv6, mac, u16, u32, u8, u32le } from './bytes';
import { dissectTcpPayload, dissectUdpPayload } from './appProto';
import { emptySummary, markProto as proto, pushField, TreeBuilder, type Ctx, type Field, type Layer, type Summary } from './model';

export type { Conversation, Ctx, Field, FieldValue, Layer, Summary } from './model';

// ───────────────────────── names ─────────────────────────

export const ETHERTYPES: Record<number, string> = {
    0x0800: 'IPv4', 0x0806: 'ARP', 0x86dd: 'IPv6', 0x8100: '802.1Q', 0x88a8: '802.1ad', 0x88cc: 'LLDP',
    0x888e: 'EAPOL', 0x8847: 'MPLS', 0x8863: 'PPPoE Discovery', 0x8864: 'PPPoE Session', 0x0842: 'Wake-on-LAN',
    0x88e5: 'MACsec', 0x8035: 'RARP', 0x9000: 'Loopback',
};

export const IP_PROTOCOLS: Record<number, string> = {
    0: 'HOPOPT', 1: 'ICMP', 2: 'IGMP', 4: 'IPIP', 6: 'TCP', 17: 'UDP', 41: 'IPv6', 43: 'IPv6-Route', 44: 'IPv6-Frag',
    47: 'GRE', 50: 'ESP', 51: 'AH', 58: 'ICMPv6', 59: 'IPv6-NoNxt', 60: 'IPv6-Opts', 89: 'OSPF', 103: 'PIM',
    112: 'VRRP', 132: 'SCTP',
};

const ICMP_TYPES: Record<number, string> = {
    0: 'Echo (ping) reply', 3: 'Destination unreachable', 4: 'Source quench', 5: 'Redirect', 8: 'Echo (ping) request',
    9: 'Router advertisement', 10: 'Router solicitation', 11: 'Time-to-live exceeded', 12: 'Parameter problem',
    13: 'Timestamp request', 14: 'Timestamp reply',
};
const ICMP_UNREACH: Record<number, string> = {
    0: 'Network unreachable', 1: 'Host unreachable', 2: 'Protocol unreachable', 3: 'Port unreachable',
    4: 'Fragmentation needed', 5: 'Source route failed', 9: 'Network administratively prohibited',
    10: 'Host administratively prohibited', 13: 'Communication administratively filtered',
};
const ICMP6_TYPES: Record<number, string> = {
    1: 'Destination Unreachable', 2: 'Packet Too Big', 3: 'Time Exceeded', 4: 'Parameter Problem',
    128: 'Echo (ping) request', 129: 'Echo (ping) reply', 130: 'Multicast Listener Query', 131: 'Multicast Listener Report',
    132: 'Multicast Listener Done', 133: 'Router Solicitation', 134: 'Router Advertisement', 135: 'Neighbor Solicitation',
    136: 'Neighbor Advertisement', 137: 'Redirect', 143: 'Multicast Listener Report Message v2',
};

const TCP_FLAG_NAMES: [number, string][] = [
    [0x100, 'NS'], [0x80, 'CWR'], [0x40, 'ECE'], [0x20, 'URG'], [0x10, 'ACK'], [0x08, 'PSH'], [0x04, 'RST'], [0x02, 'SYN'], [0x01, 'FIN'],
];
export const TCP_SYN = 0x02, TCP_FIN = 0x01, TCP_RST = 0x04, TCP_ACK = 0x10;

const bits = (v: number, mask: number, width: number): string => {
    // "..1. ...." style bit picture, like Wireshark's flag rows.
    let s = '';
    for (let b = width - 1; b >= 0; b--) {
        const m = 1 << b;
        s += mask & m ? (v & m ? '1' : '0') : '.';
        if (b % 4 === 0 && b) s += ' ';
    }
    return s;
};

// ───────────────────────── entry ─────────────────────────

/**
 * Dissect one captured frame.
 * @param d        captured bytes of the frame
 * @param linktype pcap LINKTYPE_* of the interface
 * @param withTree also build the protocol tree (the packet being inspected)
 * @param origLen  original wire length, for the frame layer
 */
export function dissect(d: Uint8Array, linktype: number, withTree: boolean, origLen = d.length): { summary: Summary; layers: Layer[] } {
    const tree = withTree ? new TreeBuilder(d.length) : null;
    const c: Ctx = { d, tree, s: emptySummary() };
    c.s.stack.push('frame');
    c.s.fields.frame = [];
    pushField(c.s, 'frame.len', origLen);
    pushField(c.s, 'frame.cap_len', d.length);
    tree?.layer('frame', `Frame: ${origLen} bytes on wire, ${d.length} bytes captured`, 0, d.length);
    try {
        switch (linktype) {
            case 1: ethernet(c, 0); break;
            case 0: case 108: loopback(c, linktype); break;
            case 113: sll(c); break;
            case 276: sll2(c); break;
            case 12: case 14: case 101: rawIp(c, 0, d.length); break;
            case 228: ipv4Layer(c, 0, d.length); break;
            case 229: ipv6Layer(c, 0, d.length); break;
            default:
                c.s.proto = `LINKTYPE ${linktype}`;
                c.s.info = `${d.length} bytes (link type ${linktype} is not dissected)`;
        }
    } catch {
        // Defensive: a dissector bug must never take the viewer down.
        c.s.malformed = true;
        c.s.info = (c.s.info ? c.s.info + ' ' : '') + '[Malformed Packet]';
    }
    if (!c.s.proto) c.s.proto = 'Frame';
    return { summary: c.s, layers: tree ? tree.layers : [] };
}

/** Summary-only convenience wrapper for the list / filter / stats passes. */
export const summarize = (d: Uint8Array, linktype: number, origLen?: number): Summary =>
    dissect(d, linktype, false, origLen).summary;

// ───────────────────────── link layers ─────────────────────────

function ethernet(c: Ctx, off: number) {
    const { d } = c;
    if (d.length < off + 14) { c.s.malformed = true; c.s.proto = 'Ethernet'; c.s.info = 'Truncated Ethernet header'; return; }
    const dst = mac(d, off), src = mac(d, off + 6);
    proto(c, 'eth', 'Ethernet');
    pushField(c.s, 'eth.addr', src); pushField(c.s, 'eth.addr', dst);
    pushField(c.s, 'eth.src', src); pushField(c.s, 'eth.dst', dst);
    c.s.src = src; c.s.dst = dst === 'ff:ff:ff:ff:ff:ff' ? 'Broadcast' : dst;
    c.tree?.layer('eth', `Ethernet II, Src: ${src}, Dst: ${dst}`, off, 14);
    c.tree?.add(`Destination: ${dst}`, off, 6);
    c.tree?.add(`Source: ${src}`, off + 6, 6);
    let type = u16(d, off + 12);
    let p = off + 14;
    if (type <= 1500) {
        c.tree?.add(`Length: ${type}`, off + 12, 2);
        llc(c, p, Math.min(d.length, p + type));
        return;
    }
    c.tree?.add(`Type: ${ETHERTYPES[type] ?? 'Unknown'} (${hex(type, 4)})`, off + 12, 2);
    let depth = 0;
    while ((type === 0x8100 || type === 0x88a8 || type === 0x9100) && depth++ < 4) {
        const tci = u16(d, p);
        const vid = tci & 0xfff, pcp = tci >> 13, dei = (tci >> 12) & 1;
        const next = u16(d, p + 2);
        proto(c, 'vlan', '802.1Q');
        pushField(c.s, 'vlan.id', vid);
        pushField(c.s, 'vlan.priority', pcp);
        c.tree?.layer('vlan', `802.1Q Virtual LAN, PRI: ${pcp}, DEI: ${dei}, ID: ${vid}`, p, 4);
        c.tree?.add(`Priority: ${pcp}`, p, 2);
        c.tree?.add(`DEI: ${dei}`, p, 2);
        c.tree?.add(`ID: ${vid}`, p, 2);
        c.tree?.add(`Type: ${ETHERTYPES[next] ?? 'Unknown'} (${hex(next, 4)})`, p + 2, 2);
        type = next;
        p += 4;
    }
    ethertype(c, type, p, d.length);
}

function llc(c: Ctx, p: number, end: number) {
    const { d } = c;
    const dsap = u8(d, p), ssap = u8(d, p + 1), ctl = u8(d, p + 2);
    proto(c, 'llc', 'LLC');
    c.tree?.layer('llc', `Logical-Link Control, DSAP ${hex(dsap, 2)}, SSAP ${hex(ssap, 2)}`, p, Math.min(3, end - p));
    c.tree?.add(`DSAP: ${hex(dsap, 2)}`, p, 1);
    c.tree?.add(`SSAP: ${hex(ssap, 2)}`, p + 1, 1);
    c.tree?.add(`Control: ${hex(ctl, 2)}`, p + 2, 1);
    if (dsap === 0x42 && ssap === 0x42) { proto(c, 'stp', 'STP'); c.s.info = 'Spanning Tree Protocol BPDU'; return; }
    if (dsap === 0xaa && ssap === 0xaa && end - p >= 8) {
        const type = u16(d, p + 6);
        c.tree?.add(`SNAP type: ${hex(type, 4)}`, p + 6, 2);
        ethertype(c, type, p + 8, end);
        return;
    }
    c.s.info = `DSAP ${hex(dsap, 2)} SSAP ${hex(ssap, 2)}`;
}

function ethertype(c: Ctx, type: number, p: number, end: number) {
    pushField(c.s, 'eth.type', type);
    switch (type) {
        case 0x0800: ipv4Layer(c, p, end); return;
        case 0x86dd: ipv6Layer(c, p, end); return;
        case 0x0806: case 0x8035: arp(c, p, end); return;
        case 0x88cc: proto(c, 'lldp', 'LLDP'); c.s.info = 'Link Layer Discovery Protocol'; return;
        case 0x888e: proto(c, 'eapol', 'EAPOL'); c.s.info = 'EAP over LAN'; return;
        default:
            c.s.proto = ETHERTYPES[type] ?? `0x${type.toString(16).padStart(4, '0')}`;
            c.s.info = `Ethernet type ${hex(type, 4)}`;
    }
}

function loopback(c: Ctx, linktype: number) {
    const { d } = c;
    // DLT_NULL stores the family in the capturing host's byte order; DLT_LOOP
    // (108) always big-endian. Families are small, so the order that yields a
    // small number is the right one.
    const be = u32(d, 0), le = u32le(d, 0);
    const fam = linktype === 108 ? be : (be > 0xffff ? le : be);
    proto(c, 'null', 'Loopback');
    c.tree?.layer('null', `Null/Loopback, Family: ${fam}`, 0, 4);
    c.tree?.add(`Family: ${fam === 2 ? 'IP' : fam === 24 || fam === 28 || fam === 30 ? 'IPv6' : 'Unknown'} (${fam})`, 0, 4);
    if (fam === 2) ipv4Layer(c, 4, d.length);
    else if (fam === 24 || fam === 28 || fam === 30 || fam === 10) ipv6Layer(c, 4, d.length);
    else c.s.info = `Loopback family ${fam}`;
}

const SLL_PKTTYPE = ['Unicast to us', 'Broadcast', 'Multicast', 'Unicast to another host', 'Sent by us'];

function sll(c: Ctx) {
    const { d } = c;
    const pkttype = u16(d, 0), hatype = u16(d, 2), alen = u16(d, 4), type = u16(d, 14);
    const addr = mac(d, 6, Math.min(alen, 8));
    proto(c, 'sll', 'SLL');
    c.s.src = addr;
    c.tree?.layer('sll', `Linux cooked capture v1`, 0, 16);
    c.tree?.add(`Packet type: ${SLL_PKTTYPE[pkttype] ?? pkttype} (${pkttype})`, 0, 2);
    c.tree?.add(`Link-layer address type: ${hatype}`, 2, 2);
    c.tree?.add(`Link-layer address length: ${alen}`, 4, 2);
    c.tree?.add(`Source: ${addr}`, 6, 8);
    c.tree?.add(`Protocol: ${ETHERTYPES[type] ?? 'Unknown'} (${hex(type, 4)})`, 14, 2);
    ethertype(c, type, 16, d.length);
}

function sll2(c: Ctx) {
    const { d } = c;
    const type = u16(d, 0), ifindex = u32(d, 4), hatype = u16(d, 8), pkttype = u8(d, 10), alen = u8(d, 11);
    const addr = mac(d, 12, Math.min(alen, 8));
    proto(c, 'sll', 'SLL2');
    c.s.src = addr;
    c.tree?.layer('sll', `Linux cooked capture v2`, 0, 20);
    c.tree?.add(`Protocol: ${ETHERTYPES[type] ?? 'Unknown'} (${hex(type, 4)})`, 0, 2);
    c.tree?.add(`Interface index: ${ifindex}`, 4, 4);
    c.tree?.add(`Link-layer address type: ${hatype}`, 8, 2);
    c.tree?.add(`Packet type: ${SLL_PKTTYPE[pkttype] ?? pkttype} (${pkttype})`, 10, 1);
    c.tree?.add(`Link-layer address length: ${alen}`, 11, 1);
    c.tree?.add(`Source: ${addr}`, 12, 8);
    ethertype(c, type, 20, d.length);
}

function rawIp(c: Ctx, p: number, end: number) {
    const v = u8(c.d, p) >> 4;
    if (v === 4) ipv4Layer(c, p, end);
    else if (v === 6) ipv6Layer(c, p, end);
    else { c.s.proto = 'Raw'; c.s.info = `Unknown IP version ${v}`; c.s.malformed = true; }
}

// ───────────────────────── ARP ─────────────────────────

function arp(c: Ctx, p: number, end: number) {
    const { d } = c;
    const htype = u16(d, p), ptype = u16(d, p + 2), hlen = u8(d, p + 4), plen = u8(d, p + 5), op = u16(d, p + 6);
    proto(c, 'arp', 'ARP');
    const sha = p + 8, spa = sha + hlen, tha = spa + plen, tpa = tha + hlen;
    const len = 8 + 2 * (hlen + plen);
    if (end - p < len) { c.s.malformed = true; c.s.info = 'Truncated ARP'; return; }
    const ipOk = ptype === 0x0800 && plen === 4;
    const sM = mac(d, sha, hlen), tM = mac(d, tha, hlen);
    const sI = ipOk ? ipv4(d, spa) : '?', tI = ipOk ? ipv4(d, tpa) : '?';
    pushField(c.s, 'arp.opcode', op);
    pushField(c.s, 'arp.src.proto_ipv4', sI); pushField(c.s, 'arp.dst.proto_ipv4', tI);
    pushField(c.s, 'arp.src.hw_mac', sM); pushField(c.s, 'arp.dst.hw_mac', tM);
    const opName = op === 1 ? 'request' : op === 2 ? 'reply' : op === 3 ? 'RARP request' : op === 4 ? 'RARP reply' : `opcode ${op}`;
    if (op === 1) c.s.info = sI === tI ? `ARP Announcement for ${tI}` : `Who has ${tI}? Tell ${sI}`;
    else if (op === 2) c.s.info = `${sI} is at ${sM}`;
    else c.s.info = `ARP ${opName}`;
    c.tree?.layer('arp', `Address Resolution Protocol (${opName})`, p, len);
    c.tree?.add(`Hardware type: ${htype === 1 ? 'Ethernet' : htype} (${htype})`, p, 2);
    c.tree?.add(`Protocol type: ${ETHERTYPES[ptype] ?? hex(ptype, 4)} (${hex(ptype, 4)})`, p + 2, 2);
    c.tree?.add(`Hardware size: ${hlen}`, p + 4, 1);
    c.tree?.add(`Protocol size: ${plen}`, p + 5, 1);
    c.tree?.add(`Opcode: ${opName} (${op})`, p + 6, 2);
    c.tree?.add(`Sender MAC address: ${sM}`, sha, hlen);
    c.tree?.add(`Sender IP address: ${sI}`, spa, plen);
    c.tree?.add(`Target MAC address: ${tM}`, tha, hlen);
    c.tree?.add(`Target IP address: ${tI}`, tpa, plen);
}

// ───────────────────────── IPv4 ─────────────────────────

const IPV4_OPTS: Record<number, string> = {
    0: 'End of Options List', 1: 'No-Operation', 7: 'Record Route', 68: 'Time Stamp', 130: 'Security',
    131: 'Loose Source Route', 137: 'Strict Source Route', 136: 'Stream ID', 148: 'Router Alert',
};

function ipv4Layer(c: Ctx, p: number, end: number) {
    const { d } = c;
    const vihl = u8(d, p);
    const ihl = (vihl & 0x0f) * 4;
    proto(c, 'ip', 'IPv4');
    if (end - p < 20 || ihl < 20) {
        c.s.malformed = true; c.s.info = 'Truncated or bogus IPv4 header';
        c.tree?.layer('ip', 'Internet Protocol Version 4 [truncated]', p, Math.max(0, end - p));
        return;
    }
    const tos = u8(d, p + 1), total = u16(d, p + 2), id = u16(d, p + 4), ff = u16(d, p + 6);
    const ttl = u8(d, p + 8), pr = u8(d, p + 9), sum = u16(d, p + 10);
    const src = ipv4(d, p + 12), dst = ipv4(d, p + 16);
    const df = (ff >> 14) & 1, mf = (ff >> 13) & 1, fragOff = (ff & 0x1fff) * 8;
    // Trim Ethernet padding: the IP total length is the payload's real end.
    const ipEnd = total >= ihl ? Math.min(end, p + total) : end;
    c.s.src = src; c.s.dst = dst;
    pushField(c.s, 'ip.addr', src); pushField(c.s, 'ip.addr', dst);
    pushField(c.s, 'ip.src', src); pushField(c.s, 'ip.dst', dst);
    pushField(c.s, 'ip.proto', pr); pushField(c.s, 'ip.ttl', ttl); pushField(c.s, 'ip.id', id);
    pushField(c.s, 'ip.len', total); pushField(c.s, 'ip.flags.df', df); pushField(c.s, 'ip.flags.mf', mf);
    pushField(c.s, 'ip.frag_offset', fragOff);
    pushField(c.s, 'ip.dsfield.dscp', tos >> 2);
    c.s.conv = { a: src, b: dst };
    if (c.tree) {
        c.tree.layer('ip', `Internet Protocol Version 4, Src: ${src}, Dst: ${dst}`, p, Math.min(ihl, end - p));
        c.tree.add(`${bits(vihl, 0xf0, 8)} = Version: ${vihl >> 4}`, p, 1);
        c.tree.add(`${bits(vihl, 0x0f, 8)} = Header Length: ${ihl} bytes (${ihl / 4})`, p, 1);
        c.tree.add(`Differentiated Services Field: ${hex(tos, 2)} (DSCP: ${tos >> 2}, ECN: ${tos & 3})`, p + 1, 1);
        c.tree.add(`Total Length: ${total}`, p + 2, 2);
        c.tree.add(`Identification: ${hex(id, 4)} (${id})`, p + 4, 2);
        c.tree.add(`Flags: ${hex(ff >> 13, 1)}${df ? ', Don\'t fragment' : ''}${mf ? ', More fragments' : ''}`, p + 6, 2, [
            { label: `${bits(ff >> 8, 0x80, 8)} = Reserved bit: ${(ff >> 15) & 1 ? 'Set' : 'Not set'}`, off: p + 6, len: 1 },
            { label: `${bits(ff >> 8, 0x40, 8)} = Don't fragment: ${df ? 'Set' : 'Not set'}`, off: p + 6, len: 1 },
            { label: `${bits(ff >> 8, 0x20, 8)} = More fragments: ${mf ? 'Set' : 'Not set'}`, off: p + 6, len: 1 },
        ]);
        c.tree.add(`Fragment Offset: ${fragOff}`, p + 6, 2);
        c.tree.add(`Time to Live: ${ttl}`, p + 8, 1);
        c.tree.add(`Protocol: ${IP_PROTOCOLS[pr] ?? 'Unknown'} (${pr})`, p + 9, 1);
        c.tree.add(`Header Checksum: ${hex(sum, 4)}`, p + 10, 2);
        c.tree.add(`Source Address: ${src}`, p + 12, 4);
        c.tree.add(`Destination Address: ${dst}`, p + 16, 4);
        if (ihl > 20) {
            const opts: Field[] = [];
            let o = p + 20;
            const oe = Math.min(p + ihl, end);
            while (o < oe) {
                const t = u8(d, o);
                if (t === 0 || t === 1) { opts.push({ label: IPV4_OPTS[t], off: o, len: 1 }); o++; if (t === 0) break; continue; }
                const l = u8(d, o + 1);
                if (l < 2 || o + l > oe) { opts.push({ label: `Option ${t} [bad length ${l}]`, off: o, len: oe - o }); break; }
                opts.push({ label: `${IPV4_OPTS[t & 0x7f] ?? IPV4_OPTS[t] ?? `Option ${t}`} (${t}), length ${l}`, off: o, len: l });
                o += l;
            }
            c.tree.add(`Options: (${ihl - 20} bytes)`, p + 20, ihl - 20, opts);
        }
    }
    if (fragOff > 0) {
        c.s.proto = 'IPv4';
        c.s.info = `Fragmented IP protocol (proto=${IP_PROTOCOLS[pr] ?? pr} ${pr}, off=${fragOff}, ID=${id.toString(16).padStart(4, '0')})`;
        c.tree?.layer('data', `Data (${ipEnd - p - ihl} bytes, fragment)`, p + ihl, Math.max(0, ipEnd - p - ihl));
        return;
    }
    const before = c.s.stack.length;
    ipPayload(c, pr, p + ihl, ipEnd);
    if (mf && c.s.stack.length > before) c.s.info += ` [IP fragment, ID=${id.toString(16).padStart(4, '0')}]`;
}

/** IP-in-IP headers dissected in one frame; real tunnels are one or two deep. */
export const MAX_IP_TUNNELS = 8;

function ipPayload(c: Ctx, pr: number, p: number, end: number) {
    switch (pr) {
        case 6: tcp(c, p, end); return;
        case 17: udp(c, p, end); return;
        case 1: icmp(c, p, end); return;
        case 58: icmp6(c, p, end); return;
        case 4: case 41:
            // An IP header inside an IP header. A header whose total length is
            // 0 ends where the outer one does, so a packet of zero-length
            // headers nests once per 20 bytes it holds, and the frame can be
            // a megabyte (SD-88).
            if ((c.tunnels ?? 0) >= MAX_IP_TUNNELS) {
                c.s.malformed = true; c.s.info = 'IP tunnel nested too deeply';
                return;
            }
            c.tunnels = (c.tunnels ?? 0) + 1;
            if (pr === 4) ipv4Layer(c, p, end); else ipv6Layer(c, p, end);
            return;
        case 2: proto(c, 'igmp', 'IGMP'); igmpInfo(c, p); return;
        case 47: proto(c, 'gre', 'GRE'); c.s.info = 'Generic Routing Encapsulation'; return;
        case 50: proto(c, 'esp', 'ESP'); c.s.info = `ESP (SPI=${hex(u32(c.d, p), 8)})`; return;
        case 89: proto(c, 'ospf', 'OSPF'); c.s.info = 'OSPF'; return;
        case 132: proto(c, 'sctp', 'SCTP'); c.s.info = `${u16(c.d, p)} → ${u16(c.d, p + 2)}`; return;
        case 112: proto(c, 'vrrp', 'VRRP'); c.s.info = 'Virtual Router Redundancy Protocol'; return;
        default:
            c.s.info = `IP protocol ${IP_PROTOCOLS[pr] ?? pr} (${pr}), ${Math.max(0, end - p)} bytes`;
    }
}

function igmpInfo(c: Ctx, p: number) {
    const t = u8(c.d, p);
    const names: Record<number, string> = { 0x11: 'Membership Query', 0x12: 'Membership Report v1', 0x16: 'Membership Report v2', 0x17: 'Leave Group', 0x22: 'Membership Report v3' };
    c.s.info = `${names[t] ?? `Type ${hex(t, 2)}`}${t !== 0x22 ? ' ' + ipv4(c.d, p + 4) : ''}`;
    c.tree?.layer('igmp', 'Internet Group Management Protocol', p, 8);
    c.tree?.add(`Type: ${names[t] ?? 'Unknown'} (${hex(t, 2)})`, p, 1);
}

// ───────────────────────── IPv6 ─────────────────────────

function ipv6Layer(c: Ctx, p: number, end: number) {
    const { d } = c;
    proto(c, 'ipv6', 'IPv6');
    if (end - p < 40) {
        c.s.malformed = true; c.s.info = 'Truncated IPv6 header';
        c.tree?.layer('ipv6', 'Internet Protocol Version 6 [truncated]', p, Math.max(0, end - p));
        return;
    }
    const w = u32(d, p);
    const tc = (w >>> 20) & 0xff, flow = w & 0xfffff;
    const plen = u16(d, p + 4), nh0 = u8(d, p + 6), hop = u8(d, p + 7);
    const src = ipv6(d, p + 8), dst = ipv6(d, p + 24);
    const ipEnd = plen > 0 ? Math.min(end, p + 40 + plen) : end; // 0 = jumbogram
    c.s.src = src; c.s.dst = dst;
    pushField(c.s, 'ipv6.addr', src); pushField(c.s, 'ipv6.addr', dst);
    pushField(c.s, 'ipv6.src', src); pushField(c.s, 'ipv6.dst', dst);
    pushField(c.s, 'ipv6.hlim', hop); pushField(c.s, 'ipv6.flow', flow);
    c.s.conv = { a: src, b: dst };
    c.tree?.layer('ipv6', `Internet Protocol Version 6, Src: ${src}, Dst: ${dst}`, p, 40);
    c.tree?.add(`Version: ${w >>> 28}`, p, 1);
    c.tree?.add(`Traffic Class: ${hex(tc, 2)} (DSCP: ${tc >> 2}, ECN: ${tc & 3})`, p, 2);
    c.tree?.add(`Flow Label: ${hex(flow, 5)}`, p + 1, 3);
    c.tree?.add(`Payload Length: ${plen}`, p + 4, 2);
    c.tree?.add(`Next Header: ${IP_PROTOCOLS[nh0] ?? 'Unknown'} (${nh0})`, p + 6, 1);
    c.tree?.add(`Hop Limit: ${hop}`, p + 7, 1);
    c.tree?.add(`Source Address: ${src}`, p + 8, 16);
    c.tree?.add(`Destination Address: ${dst}`, p + 24, 16);

    let nh = nh0, o = p + 40, guard = 0;
    while (guard++ < 8 && o < ipEnd) {
        if (nh === 0 || nh === 43 || nh === 60 || nh === 135) {
            const next = u8(d, o), len = (u8(d, o + 1) + 1) * 8;
            const name = nh === 0 ? 'Hop-by-Hop Options' : nh === 43 ? 'Routing Header' : nh === 60 ? 'Destination Options' : 'Mobility Header';
            c.tree?.add(`IPv6 ${name}, Next Header: ${IP_PROTOCOLS[next] ?? next} (${next}), Length: ${len}`, o, Math.min(len, ipEnd - o));
            pushField(c.s, 'ipv6.nxt', nh);
            nh = next; o += len;
        } else if (nh === 44) {
            const next = u8(d, o), fo = u16(d, o + 2), id = u32(d, o + 4);
            const off = fo & 0xfff8, more = fo & 1;
            c.tree?.add(`IPv6 Fragment Header, Offset: ${off}, More: ${more ? 'Yes' : 'No'}, ID: ${hex(id, 8)}`, o, 8);
            pushField(c.s, 'ipv6.fragment', 1);
            o += 8;
            if (off > 0) {
                c.s.info = `IPv6 fragment (off=${off}, nh=${IP_PROTOCOLS[next] ?? next}, ID=${hex(id, 8)})`;
                return;
            }
            nh = next;
        } else if (nh === 51) {
            const next = u8(d, o), len = (u8(d, o + 1) + 2) * 4;
            c.tree?.add(`Authentication Header, Length: ${len}`, o, Math.min(len, ipEnd - o));
            nh = next; o += len;
        } else break;
    }
    if (nh === 59) { c.s.info = 'IPv6 no next header'; return; }
    ipPayload(c, nh, o, ipEnd);
}

// ───────────────────────── ICMP ─────────────────────────

function icmp(c: Ctx, p: number, end: number) {
    const { d } = c;
    const type = u8(d, p), code = u8(d, p + 1), sum = u16(d, p + 2);
    proto(c, 'icmp', 'ICMP');
    pushField(c.s, 'icmp.type', type); pushField(c.s, 'icmp.code', code);
    let name = ICMP_TYPES[type] ?? `Type ${type}`;
    if (type === 3) name += ` (${ICMP_UNREACH[code] ?? `code ${code}`})`;
    let info = name;
    c.tree?.layer('icmp', 'Internet Control Message Protocol', p, Math.max(0, end - p));
    c.tree?.add(`Type: ${type} (${ICMP_TYPES[type] ?? 'Unknown'})`, p, 1);
    c.tree?.add(`Code: ${code}${type === 3 && ICMP_UNREACH[code] ? ` (${ICMP_UNREACH[code]})` : ''}`, p + 1, 1);
    c.tree?.add(`Checksum: ${hex(sum, 4)}`, p + 2, 2);
    if (type === 0 || type === 8 || type === 13 || type === 14) {
        const id = u16(d, p + 4), seq = u16(d, p + 6);
        info += `  id=${hex(id, 4)}, seq=${seq}, ttl=${c.s.fields['ip.ttl']?.[0] ?? '?'}`;
        pushField(c.s, 'icmp.ident', id); pushField(c.s, 'icmp.seq', seq);
        c.tree?.add(`Identifier: ${id} (${hex(id, 4)})`, p + 4, 2);
        c.tree?.add(`Sequence Number: ${seq}`, p + 6, 2);
        if (end - p > 8) c.tree?.add(`Data (${end - p - 8} bytes)`, p + 8, end - p - 8);
    } else if ((type === 3 || type === 11 || type === 12 || type === 5) && end - p > 8) {
        c.tree?.add(`Original datagram (${end - p - 8} bytes)`, p + 8, end - p - 8);
    }
    c.s.info = info;
}

function icmp6(c: Ctx, p: number, end: number) {
    const { d } = c;
    const type = u8(d, p), code = u8(d, p + 1), sum = u16(d, p + 2);
    proto(c, 'icmpv6', 'ICMPv6');
    pushField(c.s, 'icmpv6.type', type); pushField(c.s, 'icmpv6.code', code);
    let info = ICMP6_TYPES[type] ?? `Type ${type}`;
    c.tree?.layer('icmpv6', 'Internet Control Message Protocol v6', p, Math.max(0, end - p));
    c.tree?.add(`Type: ${ICMP6_TYPES[type] ?? 'Unknown'} (${type})`, p, 1);
    c.tree?.add(`Code: ${code}`, p + 1, 1);
    c.tree?.add(`Checksum: ${hex(sum, 4)}`, p + 2, 2);
    if (type === 128 || type === 129) {
        const id = u16(d, p + 4), seq = u16(d, p + 6);
        info += ` id=${hex(id, 4)}, seq=${seq}`;
        c.tree?.add(`Identifier: ${hex(id, 4)}`, p + 4, 2);
        c.tree?.add(`Sequence: ${seq}`, p + 6, 2);
    } else if (type === 135 || type === 136 || type === 137) {
        const target = ipv6(d, p + 8);
        pushField(c.s, 'icmpv6.nd.target', target);
        if (type === 135) info += ` for ${target}`;
        else if (type === 136) info += ` ${target}`;
        c.tree?.add(`Target Address: ${target}`, p + 8, 16);
        ndOptions(c, p + (type === 137 ? 40 : 24), end);
        if (type === 136) {
            const fl = u8(d, p + 4);
            c.tree?.add(`Flags: ${hex(fl, 2)} (${fl & 0x80 ? 'rtr, ' : ''}${fl & 0x40 ? 'sol, ' : ''}${fl & 0x20 ? 'ovr' : ''})`, p + 4, 4);
        }
    } else if (type === 134) {
        c.tree?.add(`Cur hop limit: ${u8(d, p + 4)}`, p + 4, 1);
        c.tree?.add(`Router lifetime (s): ${u16(d, p + 6)}`, p + 6, 2);
        ndOptions(c, p + 16, end);
    } else if (type === 133) {
        ndOptions(c, p + 8, end);
    } else if (type === 2) {
        c.tree?.add(`MTU: ${u32(d, p + 4)}`, p + 4, 4);
    }
    c.s.info = info;
}

function ndOptions(c: Ctx, o: number, end: number) {
    const { d } = c;
    let guard = 0;
    while (o + 2 <= end && guard++ < 32) {
        const t = u8(d, o), l = u8(d, o + 1) * 8;
        if (l === 0) break;
        const name = t === 1 ? `Source link-layer address: ${mac(d, o + 2)}`
            : t === 2 ? `Target link-layer address: ${mac(d, o + 2)}`
                : t === 3 ? `Prefix information: ${ipv6(d, o + 16)}/${u8(d, o + 2)}`
                    : t === 5 ? `MTU: ${u32(d, o + 4)}` : `Option type ${t}`;
        c.tree?.add(`ICMPv6 Option (${name})`, o, Math.min(l, end - o));
        o += l;
    }
}

// ───────────────────────── TCP / UDP ─────────────────────────

/** Flag names lowest bit first, the order Wireshark prints them ("SYN, ACK"). */
const TCP_FLAGS_ASC = [...TCP_FLAG_NAMES].reverse();
export const tcpFlagText = (f: number): string =>
    TCP_FLAGS_ASC.filter(([m]) => f & m).map(([, n]) => n).join(', ');

function tcp(c: Ctx, p: number, end: number) {
    const { d } = c;
    proto(c, 'tcp', 'TCP');
    if (end - p < 20) { c.s.malformed = true; c.s.info = 'Truncated TCP header'; c.tree?.layer('tcp', 'Transmission Control Protocol [truncated]', p, Math.max(0, end - p)); return; }
    const sp = u16(d, p), dp = u16(d, p + 2), seq = u32(d, p + 4), ack = u32(d, p + 8);
    const hl = (u8(d, p + 12) >> 4) * 4;
    const flags = u16(d, p + 12) & 0x1ff;
    const win = u16(d, p + 14), sum = u16(d, p + 16), urg = u16(d, p + 18);
    const hdrEnd = Math.min(p + Math.max(hl, 20), end);
    const payload = Math.max(0, end - hdrEnd);
    c.s.tcpFlags = flags;
    if (c.s.conv) { c.s.conv.l4 = 'tcp'; c.s.conv.pa = sp; c.s.conv.pb = dp; }
    pushField(c.s, 'tcp.port', sp); pushField(c.s, 'tcp.port', dp);
    pushField(c.s, 'tcp.srcport', sp); pushField(c.s, 'tcp.dstport', dp);
    pushField(c.s, 'tcp.seq', seq); pushField(c.s, 'tcp.ack', ack);
    pushField(c.s, 'tcp.window_size_value', win); pushField(c.s, 'tcp.len', payload);
    pushField(c.s, 'tcp.flags', flags);
    for (const [m, n] of TCP_FLAG_NAMES) pushField(c.s, `tcp.flags.${n.toLowerCase()}`, flags & m ? 1 : 0);

    const optSummary: string[] = [];
    const optFields: Field[] = [];
    let o = p + 20;
    let guard = 0;
    while (o < hdrEnd && guard++ < 40) {
        const k = u8(d, o);
        if (k === 0) { optFields.push({ label: 'End of Option List (EOL)', off: o, len: 1 }); break; }
        if (k === 1) { optFields.push({ label: 'No-Operation (NOP)', off: o, len: 1 }); o++; continue; }
        const l = u8(d, o + 1);
        if (l < 2 || o + l > hdrEnd) { optFields.push({ label: `Option ${k} [bad length]`, off: o, len: hdrEnd - o }); break; }
        let label: string;
        switch (k) {
            case 2: label = `Maximum segment size: ${u16(d, o + 2)} bytes`; optSummary.push(`MSS=${u16(d, o + 2)}`); break;
            case 3: label = `Window scale: ${u8(d, o + 2)} (multiply by ${2 ** u8(d, o + 2)})`; optSummary.push(`WS=${2 ** u8(d, o + 2)}`); break;
            case 4: label = 'SACK permitted'; optSummary.push('SACK_PERM'); break;
            case 5: {
                const blocks: string[] = [];
                for (let b = o + 2; b + 8 <= o + l; b += 8) blocks.push(`${u32(d, b)}-${u32(d, b + 4)}`);
                label = `SACK: ${blocks.join(' ')}`;
                if (blocks.length) optSummary.push(`SLE=${blocks[0].split('-')[0]} SRE=${blocks[0].split('-')[1]}`);
                break;
            }
            case 8: label = `Timestamps: TSval ${u32(d, o + 2)}, TSecr ${u32(d, o + 6)}`; optSummary.push(`TSval=${u32(d, o + 2)} TSecr=${u32(d, o + 6)}`); break;
            case 30: label = 'Multipath TCP'; break;
            case 34: label = 'TCP Fast Open cookie'; break;
            default: label = `Option kind ${k}, length ${l}`;
        }
        optFields.push({ label, off: o, len: l });
        o += l;
    }

    const flagText = tcpFlagText(flags);
    c.s.info = `${sp} → ${dp} [${flagText}] Seq=${seq}${flags & TCP_ACK ? ` Ack=${ack}` : ''} Win=${win} Len=${payload}${optSummary.length ? ' ' + optSummary.join(' ') : ''}`;
    if (c.tree) {
        c.tree.layer('tcp', `Transmission Control Protocol, Src Port: ${sp}, Dst Port: ${dp}, Seq: ${seq}${flags & TCP_ACK ? `, Ack: ${ack}` : ''}, Len: ${payload}`, p, hdrEnd - p);
        c.tree.add(`Source Port: ${sp}`, p, 2);
        c.tree.add(`Destination Port: ${dp}`, p + 2, 2);
        c.tree.add(`Sequence Number (raw): ${seq}`, p + 4, 4);
        c.tree.add(`Acknowledgment Number (raw): ${ack}`, p + 8, 4);
        c.tree.add(`${bits(u8(d, p + 12), 0xf0, 8)} = Header Length: ${hl} bytes (${hl / 4})`, p + 12, 1);
        c.tree.add(`Flags: ${hex(flags, 3)} (${flagText || 'none'})`, p + 12, 2,
            TCP_FLAG_NAMES.map(([m, n]) => ({ label: `${bits(flags, m, 12)} = ${n}: ${flags & m ? 'Set' : 'Not set'}`, off: p + 12, len: 2 })));
        c.tree.add(`Window: ${win}`, p + 14, 2);
        c.tree.add(`Checksum: ${hex(sum, 4)}`, p + 16, 2);
        c.tree.add(`Urgent Pointer: ${urg}`, p + 18, 2);
        if (optFields.length) c.tree.add(`Options: (${hdrEnd - p - 20} bytes)${optSummary.length ? ', ' + optSummary.join(', ') : ''}`, p + 20, hdrEnd - p - 20, optFields);
        if (payload > 0) c.tree.add(`TCP payload (${payload} bytes)`, hdrEnd, payload);
    }
    if (payload > 0) dissectTcpPayload(c, sp, dp, hdrEnd, end);
}

function udp(c: Ctx, p: number, end: number) {
    const { d } = c;
    proto(c, 'udp', 'UDP');
    if (end - p < 8) { c.s.malformed = true; c.s.info = 'Truncated UDP header'; c.tree?.layer('udp', 'User Datagram Protocol [truncated]', p, Math.max(0, end - p)); return; }
    const sp = u16(d, p), dp = u16(d, p + 2), len = u16(d, p + 4), sum = u16(d, p + 6);
    const udpEnd = len >= 8 ? Math.min(end, p + len) : end;
    if (c.s.conv) { c.s.conv.l4 = 'udp'; c.s.conv.pa = sp; c.s.conv.pb = dp; }
    pushField(c.s, 'udp.port', sp); pushField(c.s, 'udp.port', dp);
    pushField(c.s, 'udp.srcport', sp); pushField(c.s, 'udp.dstport', dp);
    pushField(c.s, 'udp.length', len);
    c.s.info = `${sp} → ${dp} Len=${Math.max(0, len - 8)}`;
    c.tree?.layer('udp', `User Datagram Protocol, Src Port: ${sp}, Dst Port: ${dp}`, p, 8);
    c.tree?.add(`Source Port: ${sp}`, p, 2);
    c.tree?.add(`Destination Port: ${dp}`, p + 2, 2);
    c.tree?.add(`Length: ${len}`, p + 4, 2);
    c.tree?.add(`Checksum: ${hex(sum, 4)}`, p + 6, 2);
    if (udpEnd > p + 8) {
        c.tree?.add(`UDP payload (${udpEnd - p - 8} bytes)`, p + 8, udpEnd - p - 8);
        dissectUdpPayload(c, sp, dp, p + 8, udpEnd);
    }
}
