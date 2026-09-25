// A small Wireshark-flavoured display filter.
//
//   tcp                      protocol present
//   ip.addr == 10.0.0.1      any value of the field equals
//   ip.addr == 10.0.0.0/8    CIDR match (IPv4)
//   tcp.port == 443          also: != < <= > >= and `contains`
//   port 443 / host 1.2.3.4  capture-filter style shorthands
//   dns.qry.name contains "example"
//   !arp && (udp || icmp)    also: and / or / not, eq / ne
//
// `a != b` is true when NO value of `a` equals `b` (so `ip.addr != x` hides
// every packet that touches x, which is what people mean by it). A field on
// its own tests for presence.
//
// Errors are thrown as FilterError with a machine code and the offending
// token, so the UI can translate the message.

import type { FieldValue, Summary } from './model';
import { ipv4ToInt, isIPv4Text, normalizeIPv6 } from './bytes';

export type FilterErrorCode = 'UNEXPECTED' | 'UNKNOWN_FIELD' | 'MISSING_VALUE' | 'UNCLOSED' | 'BAD_VALUE';

export class FilterError extends Error {
    constructor(public code: FilterErrorCode, public token: string, public pos: number) {
        super(`${code}: ${token}`);
    }
}

export type Op = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'contains';

export type FilterNode =
    | { kind: 'and' | 'or'; a: FilterNode; b: FilterNode }
    | { kind: 'not'; a: FilterNode }
    | { kind: 'has'; field: string }
    | { kind: 'cmp'; field: string; op: Op; value: string }
    | { kind: 'port'; value: number }
    | { kind: 'host'; value: string };

/** Protocol names a bare word may test for. */
export const PROTOCOLS = [
    'frame', 'eth', 'vlan', 'llc', 'stp', 'sll', 'null', 'arp', 'ip', 'ipv6', 'icmp', 'icmpv6', 'igmp', 'tcp', 'udp',
    'dns', 'mdns', 'llmnr', 'http', 'tls', 'sip', 'dhcp', 'ntp', 'quic', 'ssh', 'ssdp', 'lldp', 'eapol', 'gre', 'esp', 'ospf', 'sctp', 'vrrp',
];

/** Field names the dissectors fill (see dissect.ts / appProto.ts). */
export const FIELDS = [
    'frame.len', 'frame.cap_len', 'eth.addr', 'eth.src', 'eth.dst', 'eth.type', 'vlan.id', 'vlan.priority',
    'arp.opcode', 'arp.src.proto_ipv4', 'arp.dst.proto_ipv4', 'arp.src.hw_mac', 'arp.dst.hw_mac',
    'ip.addr', 'ip.src', 'ip.dst', 'ip.proto', 'ip.ttl', 'ip.id', 'ip.len', 'ip.flags.df', 'ip.flags.mf', 'ip.frag_offset', 'ip.dsfield.dscp',
    'ipv6.addr', 'ipv6.src', 'ipv6.dst', 'ipv6.hlim', 'ipv6.flow', 'ipv6.nxt', 'ipv6.fragment',
    'icmp.type', 'icmp.code', 'icmp.ident', 'icmp.seq', 'icmpv6.type', 'icmpv6.code', 'icmpv6.nd.target',
    'tcp.port', 'tcp.srcport', 'tcp.dstport', 'tcp.seq', 'tcp.ack', 'tcp.window_size_value', 'tcp.len', 'tcp.flags',
    'tcp.flags.ns', 'tcp.flags.cwr', 'tcp.flags.ece', 'tcp.flags.urg', 'tcp.flags.ack', 'tcp.flags.psh', 'tcp.flags.rst', 'tcp.flags.syn', 'tcp.flags.fin',
    'udp.port', 'udp.srcport', 'udp.dstport', 'udp.length',
    'dns.id', 'dns.flags.response', 'dns.flags.rcode', 'dns.qry.name', 'dns.qry.type', 'dns.resp.name', 'dns.a', 'dns.aaaa', 'dns.cname',
    'http.request', 'http.response', 'http.request.method', 'http.request.uri', 'http.response.code', 'http.host', 'http.user_agent', 'http.content_type',
    'tls.record.content_type', 'tls.handshake.type', 'tls.handshake.extensions_server_name', 'tls.handshake.extensions_alpn_str', 'tls.handshake.ciphersuite',
    'dhcp.id', 'dhcp.hw.mac_addr', 'dhcp.option.dhcp', 'dhcp.option.hostname', 'ntp.mode', 'ntp.stratum', 'quic.version',
];

/** Filter-only aliases: a union of two fields. */
const ALIASES: Record<string, string[]> = {
    'ip.host': ['ip.addr'],
    'eth.src_resolved': ['eth.src'],
    'tls.sni': ['tls.handshake.extensions_server_name'],
    'dns.qry': ['dns.qry.name'],
    'ipv6.host': ['ipv6.addr'],
    'ssl': ['tls'],
    'bootp': ['dhcp'],
};

const KNOWN = new Set([...PROTOCOLS, ...FIELDS, ...Object.keys(ALIASES)]);

// ───────────────────────── lexer ─────────────────────────

type Tok = { t: 'op' | 'word' | 'str' | 'lp' | 'rp' | 'and' | 'or' | 'not'; v: string; pos: number };

function lex(src: string): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        if (/\s/.test(ch)) { i++; continue; }
        const two = src.slice(i, i + 2);
        if (two === '&&') { out.push({ t: 'and', v: two, pos: i }); i += 2; continue; }
        if (two === '||') { out.push({ t: 'or', v: two, pos: i }); i += 2; continue; }
        if (two === '==' || two === '!=' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two, pos: i }); i += 2; continue; }
        if (ch === '!') { out.push({ t: 'not', v: ch, pos: i }); i++; continue; }
        if (ch === '<' || ch === '>') { out.push({ t: 'op', v: ch, pos: i }); i++; continue; }
        if (ch === '=') { out.push({ t: 'op', v: '==', pos: i }); i++; continue; }
        if (ch === '(') { out.push({ t: 'lp', v: ch, pos: i }); i++; continue; }
        if (ch === ')') { out.push({ t: 'rp', v: ch, pos: i }); i++; continue; }
        if (ch === '"' || ch === '\'') {
            let j = i + 1, s = '';
            while (j < src.length && src[j] !== ch) {
                if (src[j] === '\\' && j + 1 < src.length) { s += src[j + 1]; j += 2; continue; }
                s += src[j++];
            }
            if (j >= src.length) throw new FilterError('UNCLOSED', src.slice(i), i);
            out.push({ t: 'str', v: s, pos: i });
            i = j + 1;
            continue;
        }
        let j = i;
        while (j < src.length && !/[\s()!=<>&|"']/.test(src[j])) j++;
        if (j === i) throw new FilterError('UNEXPECTED', ch, i);
        const w = src.slice(i, j);
        const lw = w.toLowerCase();
        if (lw === 'and') out.push({ t: 'and', v: w, pos: i });
        else if (lw === 'or') out.push({ t: 'or', v: w, pos: i });
        else if (lw === 'not') out.push({ t: 'not', v: w, pos: i });
        else if (lw === 'eq') out.push({ t: 'op', v: '==', pos: i });
        else if (lw === 'ne') out.push({ t: 'op', v: '!=', pos: i });
        else if (lw === 'gt') out.push({ t: 'op', v: '>', pos: i });
        else if (lw === 'lt') out.push({ t: 'op', v: '<', pos: i });
        else if (lw === 'ge') out.push({ t: 'op', v: '>=', pos: i });
        else if (lw === 'le') out.push({ t: 'op', v: '<=', pos: i });
        else if (lw === 'contains') out.push({ t: 'op', v: 'contains', pos: i });
        else out.push({ t: 'word', v: w, pos: i });
        i = j;
    }
    return out;
}

// ───────────────────────── parser ─────────────────────────

/** Parses a filter; an empty / blank string yields `null` (show everything). */
export function parseFilter(src: string): FilterNode | null {
    const toks = lex(src);
    if (toks.length === 0) return null;
    let k = 0;
    const peek = () => toks[k];
    const fail = (code: FilterErrorCode, tok?: Tok): never => {
        const at = tok ?? toks[toks.length - 1];
        throw new FilterError(code, tok ? tok.v : '', tok ? tok.pos : at.pos + at.v.length);
    };

    const or = (): FilterNode => {
        let a = and();
        while (peek()?.t === 'or') { k++; a = { kind: 'or', a, b: and() }; }
        return a;
    };
    const and = (): FilterNode => {
        let a = not();
        while (peek()?.t === 'and') { k++; a = { kind: 'and', a, b: not() }; }
        return a;
    };
    const not = (): FilterNode => {
        if (peek()?.t === 'not') { k++; return { kind: 'not', a: not() }; }
        return primary();
    };
    const value = (): string => {
        const v = peek();
        if (!v) return fail('MISSING_VALUE');
        if (v.t !== 'word' && v.t !== 'str') return fail('MISSING_VALUE', v);
        k++;
        return v.v;
    };
    const primary = (): FilterNode => {
        const tok = peek();
        if (!tok) return fail('MISSING_VALUE');
        if (tok.t === 'lp') {
            k++;
            const e = or();
            if (peek()?.t !== 'rp') return fail('UNCLOSED', tok);
            k++;
            return e;
        }
        if (tok.t !== 'word') return fail('UNEXPECTED', tok);
        k++;
        const lw = tok.v.toLowerCase();
        if (lw === 'port') {
            const v = value();
            const n = Number(v);
            if (!Number.isInteger(n) || n < 0 || n > 65535) throw new FilterError('BAD_VALUE', v, tok.pos);
            return { kind: 'port', value: n };
        }
        if (lw === 'host') return { kind: 'host', value: value() };
        if (!KNOWN.has(lw)) throw new FilterError('UNKNOWN_FIELD', tok.v, tok.pos);
        const op = peek();
        if (op?.t === 'op') {
            k++;
            return { kind: 'cmp', field: lw, op: op.v as Op, value: value() };
        }
        return { kind: 'has', field: lw };
    };

    const tree = or();
    if (k < toks.length) fail('UNEXPECTED', toks[k]);
    return tree;
}

// ───────────────────────── evaluation ─────────────────────────

const valuesOf = (s: Summary, field: string): FieldValue[] | undefined => {
    const alias = ALIASES[field];
    if (alias) {
        const out: FieldValue[] = [];
        let any = false;
        for (const f of alias) { const v = s.fields[f]; if (v) { any = true; out.push(...v); } }
        return any ? out : undefined;
    }
    return s.fields[field];
};

const parseNumber = (v: string): number | null => {
    if (/^0x[0-9a-f]+$/i.test(v)) return parseInt(v, 16);
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    if (v === 'true') return 1;
    if (v === 'false') return 0;
    return null;
};

/** A comparable form of a literal, prepared once per filter node. */
interface Literal { num: number | null; str: string; cidr?: [number, number] }

const literalCache = new WeakMap<object, Literal>();
const literalOf = (node: { value: string }): Literal => {
    let lit = literalCache.get(node);
    if (lit) return lit;
    const v = node.value;
    const slash = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(v);
    if (slash && isIPv4Text(slash[1]) && +slash[2] <= 32) {
        const bitsN = +slash[2];
        const mask = bitsN === 0 ? 0 : (~0 << (32 - bitsN)) >>> 0;
        lit = { num: null, str: v, cidr: [(ipv4ToInt(slash[1]) & mask) >>> 0, mask] };
    } else {
        lit = { num: parseNumber(v), str: normalizeIPv6(v) ?? v.toLowerCase() };
    }
    literalCache.set(node, lit);
    return lit;
};

const matchOne = (x: FieldValue, op: Op, lit: Literal): boolean => {
    if (lit.cidr) {
        if (typeof x !== 'string' || !isIPv4Text(x)) return false;
        const inNet = ((ipv4ToInt(x) & lit.cidr[1]) >>> 0) === lit.cidr[0];
        return op === '==' ? inNet : op === '!=' ? !inNet : false;
    }
    if (op === 'contains') return String(x).toLowerCase().includes(lit.str);
    if (typeof x === 'number' && lit.num !== null) {
        switch (op) {
            case '==': return x === lit.num;
            case '!=': return x !== lit.num;
            case '<': return x < lit.num;
            case '<=': return x <= lit.num;
            case '>': return x > lit.num;
            case '>=': return x >= lit.num;
        }
    }
    const xs = String(x).toLowerCase();
    switch (op) {
        case '==': return xs === lit.str;
        case '!=': return xs !== lit.str;
        case '<': return xs < lit.str;
        case '<=': return xs <= lit.str;
        case '>': return xs > lit.str;
        case '>=': return xs >= lit.str;
    }
    return false;
};

export function evalFilter(node: FilterNode | null, s: Summary): boolean {
    if (!node) return true;
    switch (node.kind) {
        case 'and': return evalFilter(node.a, s) && evalFilter(node.b, s);
        case 'or': return evalFilter(node.a, s) || evalFilter(node.b, s);
        case 'not': return !evalFilter(node.a, s);
        case 'has': return valuesOf(s, node.field) !== undefined;
        case 'port': {
            const p = node.value;
            return (s.fields['tcp.port']?.includes(p) ?? false) || (s.fields['udp.port']?.includes(p) ?? false);
        }
        case 'host': {
            const lit = literalOf(node);
            const all = [...(s.fields['ip.addr'] ?? []), ...(s.fields['ipv6.addr'] ?? []), ...(s.fields['arp.src.proto_ipv4'] ?? []), ...(s.fields['arp.dst.proto_ipv4'] ?? [])];
            return all.some(x => matchOne(x, '==', lit));
        }
        case 'cmp': {
            const vals = valuesOf(s, node.field);
            if (!vals) return false;
            const lit = literalOf(node);
            if (node.op === '!=') return !vals.some(x => matchOne(x, '==', lit));
            return vals.some(x => matchOne(x, node.op, lit));
        }
    }
}

/** Every name the filter accepts, for the input's suggestions. */
export const FILTER_NAMES: readonly string[] = [...PROTOCOLS, ...FIELDS].sort();
