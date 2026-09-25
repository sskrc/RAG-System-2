// Packet colouring rules — the one place this viewer names colours.
//
// These are DATA colours in the sense viewerColors.test.ts means: the hue
// says "this row is ARP / DNS / a TCP reset" and must be the same hue in
// either theme, like Wireshark's default colouring rules. They are the
// saturated relatives of Wireshark's light row fills, because the viewer
// never paints them as a row's ground (a pastel fill is unreadable under the
// dark theme's light ink): the list shows them as a 4px stripe at the row's
// start plus a faint tint mixed into whatever the theme's row ground is.

import { TCP_FIN, TCP_RST, TCP_SYN } from './dissect';
import type { Summary } from './model';

export type ColorRule = 'bad' | 'tcpRst' | 'tcpSynFin' | 'http' | 'tls' | 'dns' | 'dhcp' | 'tcp' | 'udp' | 'icmp' | 'arp' | 'ipv6' | 'routing' | 'other';

export const RULE_COLORS: Record<ColorRule, string> = {
    bad: '#d0342c',       // malformed / truncated
    tcpRst: '#b8322a',    // Wireshark "TCP RST" (dark red)
    tcpSynFin: '#8c8c8c', // Wireshark "TCP SYN/FIN" (grey)
    http: '#5aa832',      // Wireshark "HTTP" (light green)
    tls: '#7a6fe0',       // TCP lavender, a step deeper for TLS
    dns: '#2f9fd8',       // UDP blue family
    dhcp: '#3aa6a0',
    tcp: '#9a93f0',       // Wireshark "TCP" (lavender)
    udp: '#5fb2f0',       // Wireshark "UDP" (light blue)
    icmp: '#d46ad8',      // Wireshark "ICMP" (pink)
    arp: '#d6a73c',       // Wireshark "ARP" (tan)
    ipv6: '#9aa8b8',
    routing: '#c9b23a',   // Wireshark "Routing" (yellow): OSPF, VRRP, STP, IGMP...
    other: '#9aa0a6',
};

const ROUTING = new Set(['ospf', 'vrrp', 'stp', 'igmp', 'lldp', 'gre']);

export function colorRule(s: Summary): ColorRule {
    if (s.malformed) return 'bad';
    const st = s.stack;
    const top = st[st.length - 1];
    if (s.tcpFlags !== undefined) {
        if (s.tcpFlags & TCP_RST) return 'tcpRst';
        if (s.tcpFlags & (TCP_SYN | TCP_FIN)) return 'tcpSynFin';
    }
    if (top === 'http' || top === 'ssdp' || top === 'sip') return 'http';
    if (top === 'tls' || top === 'ssh' || top === 'quic') return 'tls';
    if (top === 'dns' || top === 'mdns' || top === 'llmnr') return 'dns';
    if (top === 'dhcp' || top === 'ntp') return 'dhcp';
    if (st.includes('icmp') || st.includes('icmpv6')) return 'icmp';
    if (st.includes('arp')) return 'arp';
    if (st.some(p => ROUTING.has(p))) return 'routing';
    if (st.includes('tcp')) return 'tcp';
    if (st.includes('udp')) return 'udp';
    if (st.includes('ipv6')) return 'ipv6';
    return 'other';
}

/** A faint wash of the rule colour over the row's own (theme) ground. */
export const rowTint = (color: string, percent = 13): string => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
