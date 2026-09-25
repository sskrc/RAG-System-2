// Application-layer hints on TCP / UDP payloads: DNS (+ mDNS / LLMNR),
// HTTP/1.x start lines, TLS records (ClientHello SNI), DHCP, NTP and QUIC
// long headers. These are recognisers, not full parsers: they label what a
// segment is and pull out the few fields a person looks for. There is no
// stream reassembly, so a request split across segments is only recognised
// by its first one.

import { ascii, firstLine, hex, ipv4, ipv6, mac, text, u16, u32, u8 } from './bytes';
import { markProto, pushField, type Ctx, type Field } from './model';

// ───────────────────────── dispatch ─────────────────────────

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH', 'CONNECT', 'TRACE', 'PROPFIND', 'PROPPATCH', 'MKCOL', 'COPY', 'MOVE', 'LOCK', 'UNLOCK', 'REPORT'];

const startsWith = (d: Uint8Array, o: number, end: number, s: string): boolean => {
    if (end - o < s.length) return false;
    for (let i = 0; i < s.length; i++) if (d[o + i] !== s.charCodeAt(i)) return false;
    return true;
};

const isHttpStart = (d: Uint8Array, o: number, end: number): boolean =>
    startsWith(d, o, end, 'HTTP/1.') || HTTP_METHODS.some(m => startsWith(d, o, end, m + ' '));

export function dissectTcpPayload(c: Ctx, sp: number, dp: number, o: number, end: number) {
    const { d } = c;
    if (isHttpStart(d, o, end)) { http(c, o, end); return; }
    if (isTlsRecord(d, o, end)) { tls(c, o, end); return; }
    if ((sp === 53 || dp === 53) && end - o >= 14) {
        // DNS over TCP: a two-byte length prefix before each message.
        const l = u16(d, o);
        if (l >= 12) {
            c.tree?.add(`DNS length: ${l}`, o, 2);
            dns(c, o + 2, Math.min(end, o + 2 + l), 'dns', 'DNS');
            return;
        }
    }
    if ((sp === 5060 || dp === 5060) && isSipStart(d, o, end)) { sip(c, o, end); return; }
    if (sp === 22 || dp === 22) {
        markProto(c, 'ssh', 'SSH');
        c.s.info = startsWith(d, o, end, 'SSH-') ? `Protocol (${firstLine(d, o, end, 120)})` : `Encrypted packet (len=${end - o})`;
    }
}

export function dissectUdpPayload(c: Ctx, sp: number, dp: number, o: number, end: number) {
    const has = (p: number) => sp === p || dp === p;
    if (has(53)) { dns(c, o, end, 'dns', 'DNS'); return; }
    if (has(5353)) { dns(c, o, end, 'mdns', 'MDNS'); return; }
    if (has(5355)) { dns(c, o, end, 'llmnr', 'LLMNR'); return; }
    if ((has(67) || has(68)) && end - o >= 240) { dhcp(c, o, end); return; }
    if (has(123) && end - o >= 48) { ntp(c, o, end); return; }
    if (has(443) || has(4433) || has(8443)) { quic(c, o, end); return; }
    if ((has(5060) || has(5061)) && isSipStart(c.d, o, end)) { sip(c, o, end); return; }
    if (has(1900) && (isHttpStart(c.d, o, end) || startsWith(c.d, o, end, 'M-SEARCH ') || startsWith(c.d, o, end, 'NOTIFY '))) {
        markProto(c, 'ssdp', 'SSDP');
        c.s.info = firstLine(c.d, o, end);
    }
}

// ───────────────────────── SIP ─────────────────────────

const SIP_METHODS = ['INVITE', 'ACK', 'BYE', 'CANCEL', 'REGISTER', 'OPTIONS', 'PRACK', 'SUBSCRIBE', 'NOTIFY', 'PUBLISH', 'INFO', 'REFER', 'MESSAGE', 'UPDATE'];
const isSipStart = (d: Uint8Array, o: number, end: number): boolean =>
    startsWith(d, o, end, 'SIP/2.0 ') || SIP_METHODS.some(m => startsWith(d, o, end, m + ' '));

function sip(c: Ctx, o: number, end: number) {
    markProto(c, 'sip', 'SIP');
    const line = firstLine(c.d, o, end, 300);
    c.s.info = line.startsWith('SIP/2.0 ') ? `Status: ${line.slice(8)}` : `Request: ${line}`;
    c.tree?.layer('sip', 'Session Initiation Protocol', o, end - o);
    let p = o;
    for (let guard = 0; p < end && guard < 60; guard++) {
        let e = p;
        while (e < end && c.d[e] !== 0x0a) e++;
        const ln = firstLine(c.d, p, e + 1, 2000);
        if (ln === '') { p = e + 1; break; }
        c.tree?.add(ln, p, Math.min(e + 1, end) - p);
        p = e + 1;
    }
    if (p < end) c.tree?.add(`Message Body (${end - p} bytes)`, p, end - p);
}

// ───────────────────────── DNS ─────────────────────────

export const DNS_TYPES: Record<number, string> = {
    1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 13: 'HINFO', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV',
    35: 'NAPTR', 39: 'DNAME', 41: 'OPT', 43: 'DS', 46: 'RRSIG', 47: 'NSEC', 48: 'DNSKEY', 50: 'NSEC3', 52: 'TLSA',
    64: 'SVCB', 65: 'HTTPS', 99: 'SPF', 255: 'ANY', 257: 'CAA', 252: 'AXFR',
};
const RCODES: Record<number, string> = {
    0: 'No error', 1: 'Format error', 2: 'Server failure', 3: 'No such name', 4: 'Not implemented', 5: 'Refused',
};
const OPCODES: Record<number, string> = { 0: 'Standard query', 1: 'Inverse query', 2: 'Server status request', 4: 'Notify', 5: 'Dynamic update' };

/**
 * Reads a (possibly compressed) domain name. Returns the text and the offset
 * just past the name at its original position. Loops and out-of-range
 * pointers stop the walk instead of hanging it.
 */
export function readName(d: Uint8Array, base: number, o: number, end: number): { name: string; next: number } {
    const labels: string[] = [];
    let next = -1;
    let jumps = 0;
    let total = 0;
    while (o < end) {
        const l = d[o];
        if (l === 0) { o++; break; }
        if ((l & 0xc0) === 0xc0) {
            if (o + 1 >= end) { o = end; break; }
            const ptr = base + (((l & 0x3f) << 8) | d[o + 1]);
            if (next < 0) next = o + 2;
            if (++jumps > 32 || ptr >= end || ptr < base) { labels.push('<loop>'); break; }
            o = ptr;
            continue;
        }
        if ((l & 0xc0) !== 0) { labels.push('<bad label>'); o = end; break; }
        if (o + 1 + l > end) { labels.push(ascii(d, o + 1, end)); o = end; break; }
        labels.push(ascii(d, o + 1, o + 1 + l));
        total += l + 1;
        if (total > 255) break;
        o += 1 + l;
    }
    return { name: labels.length ? labels.join('.') : '<Root>', next: next >= 0 ? next : o };
}

function rdataText(d: Uint8Array, base: number, type: number, o: number, len: number, end: number): string {
    const re = Math.min(o + len, end);
    switch (type) {
        case 1: return len === 4 ? ipv4(d, o) : '?';
        case 28: return len === 16 ? ipv6(d, o) : '?';
        case 2: case 5: case 12: case 39: return readName(d, base, o, end).name;
        case 15: return `${u16(d, o)} ${readName(d, base, o + 2, end).name}`;
        case 33: return `${u16(d, o)} ${u16(d, o + 2)} ${u16(d, o + 4)} ${readName(d, base, o + 6, end).name}`;
        case 16: {
            const parts: string[] = [];
            for (let p = o; p < re;) { const l = d[p]; parts.push(text(d, p + 1, l)); p += 1 + l; }
            return parts.map(p => `"${p}"`).join(' ');
        }
        case 6: {
            const m = readName(d, base, o, end), r = readName(d, base, m.next, end);
            return `${m.name} ${r.name} ${u32(d, r.next)}`;
        }
        default: return `${len} bytes`;
    }
}

function dns(c: Ctx, o: number, end: number, key: string, label: string) {
    const { d } = c;
    if (end - o < 12) return;
    const id = u16(d, o), flags = u16(d, o + 2);
    const qd = u16(d, o + 4), an = u16(d, o + 6), ns = u16(d, o + 8), ar = u16(d, o + 10);
    const qr = flags >> 15, opcode = (flags >> 11) & 0xf, rcode = flags & 0xf;
    // A random UDP datagram on port 53 is rare, but 5353 carries plenty of
    // noise; refuse headers whose counts cannot fit in what was captured.
    if (qd + an + ns + ar > (end - o) / 5 + 1 || opcode > 6) return;
    markProto(c, key, label);
    c.s.fields.dns ??= []; // `dns` also matches mDNS / LLMNR, as in Wireshark
    pushField(c.s, 'dns.id', id);
    pushField(c.s, 'dns.flags.response', qr);
    pushField(c.s, 'dns.flags.rcode', rcode);
    c.tree?.layer(key, `Domain Name System (${qr ? 'response' : 'query'})`, o, end - o);
    c.tree?.add(`Transaction ID: ${hex(id, 4)}`, o, 2);
    c.tree?.add(`Flags: ${hex(flags, 4)} ${OPCODES[opcode] ?? 'Opcode ' + opcode}${qr ? ' response, ' + (RCODES[rcode] ?? 'rcode ' + rcode) : ''}`, o + 2, 2, [
        { label: `Response: ${qr ? 'Message is a response' : 'Message is a query'}`, off: o + 2, len: 2 },
        { label: `Opcode: ${OPCODES[opcode] ?? opcode} (${opcode})`, off: o + 2, len: 2 },
        { label: `Authoritative: ${(flags >> 10) & 1}`, off: o + 2, len: 2 },
        { label: `Truncated: ${(flags >> 9) & 1}`, off: o + 2, len: 2 },
        { label: `Recursion desired: ${(flags >> 8) & 1}`, off: o + 2, len: 2 },
        { label: `Recursion available: ${(flags >> 7) & 1}`, off: o + 2, len: 2 },
        { label: `Reply code: ${RCODES[rcode] ?? rcode} (${rcode})`, off: o + 2, len: 2 },
    ]);
    c.tree?.add(`Questions: ${qd}`, o + 4, 2);
    c.tree?.add(`Answer RRs: ${an}`, o + 6, 2);
    c.tree?.add(`Authority RRs: ${ns}`, o + 8, 2);
    c.tree?.add(`Additional RRs: ${ar}`, o + 10, 2);

    let p = o + 12;
    const qs: string[] = [];
    const qFields: Field[] = [];
    for (let i = 0; i < qd && i < 64 && p < end; i++) {
        const start = p;
        const n = readName(d, o, p, end);
        const t = u16(d, n.next), cl = u16(d, n.next + 2);
        p = n.next + 4;
        const tn = DNS_TYPES[t] ?? `TYPE${t}`;
        qs.push(`${tn} ${n.name}`);
        pushField(c.s, 'dns.qry.name', n.name);
        pushField(c.s, 'dns.qry.type', t);
        qFields.push({ label: `${n.name}: type ${tn}, class ${(cl & 0x7fff) === 1 ? 'IN' : cl}`, off: start, len: p - start });
    }
    if (qFields.length) c.tree?.add('Queries', qFields[0].off, p - qFields[0].off, qFields);

    const answers: string[] = [];
    const sections: [string, number][] = [['Answers', an], ['Authoritative nameservers', ns], ['Additional records', ar]];
    for (const [title, count] of sections) {
        const rr: Field[] = [];
        const secStart = p;
        for (let i = 0; i < count && i < 256 && p < end; i++) {
            const start = p;
            const n = readName(d, o, p, end);
            const t = u16(d, n.next), cl = u16(d, n.next + 2), ttl = u32(d, n.next + 4), rl = u16(d, n.next + 8);
            const ro = n.next + 10;
            p = ro + rl;
            if (p > end) p = end;
            const tn = DNS_TYPES[t] ?? `TYPE${t}`;
            if (t === 41) { rr.push({ label: `<Root>: type OPT, UDP payload size ${cl}`, off: start, len: p - start }); continue; }
            const rd = rdataText(d, o, t, ro, rl, end);
            if (title === 'Answers') {
                answers.push(`${tn} ${rd}`);
                if (t === 1) pushField(c.s, 'dns.a', rd);
                if (t === 28) pushField(c.s, 'dns.aaaa', rd);
                if (t === 5) pushField(c.s, 'dns.cname', rd);
                pushField(c.s, 'dns.resp.name', n.name);
            }
            rr.push({ label: `${n.name}: type ${tn}, class ${(cl & 0x7fff) === 1 ? 'IN' : cl}, ttl ${ttl}, ${rd}`, off: start, len: p - start });
        }
        if (rr.length) c.tree?.add(title, secStart, p - secStart, rr);
    }

    const kind = OPCODES[opcode] ?? `Opcode ${opcode}`;
    let info = `${kind}${qr ? ' response' : ''} ${hex(id, 4)}`;
    if (qr && rcode) info += ` ${RCODES[rcode] ?? 'rcode ' + rcode}`;
    if (qs.length) info += ' ' + qs.join(' ');
    if (answers.length) info += ' ' + answers.slice(0, 8).join(' ') + (answers.length > 8 ? ' …' : '');
    c.s.info = info;
}

// ───────────────────────── HTTP ─────────────────────────

function http(c: Ctx, o: number, end: number) {
    const { d } = c;
    markProto(c, 'http', 'HTTP');
    const line = firstLine(d, o, end, 400);
    c.s.info = line;
    // Header block: up to the blank line, within the segment.
    const hdrs: Field[] = [];
    let p = o;
    let guard = 0;
    while (p < end && guard++ < 100) {
        let e = p;
        while (e < end && d[e] !== 0x0a) e++;
        const ln = firstLine(d, p, e + 1, 2000);
        if (ln === '' || (e === p + 1 && d[p] === 0x0d)) { p = e + 1; break; }
        hdrs.push({ label: ln, off: p, len: Math.min(e + 1, end) - p });
        if (guard > 1) {
            const colon = ln.indexOf(':');
            if (colon > 0) {
                const k = ln.slice(0, colon).trim().toLowerCase(), v = ln.slice(colon + 1).trim();
                if (k === 'host') pushField(c.s, 'http.host', v);
                else if (k === 'user-agent') pushField(c.s, 'http.user_agent', v);
                else if (k === 'content-type') pushField(c.s, 'http.content_type', v);
            }
        }
        p = e + 1;
    }
    if (line.startsWith('HTTP/')) {
        const m = /^HTTP\/\S+\s+(\d{3})/.exec(line);
        pushField(c.s, 'http.response', 1);
        if (m) pushField(c.s, 'http.response.code', +m[1]);
    } else {
        const sp1 = line.indexOf(' ');
        const sp2 = line.indexOf(' ', sp1 + 1);
        pushField(c.s, 'http.request', 1);
        pushField(c.s, 'http.request.method', line.slice(0, sp1));
        pushField(c.s, 'http.request.uri', line.slice(sp1 + 1, sp2 > 0 ? sp2 : undefined));
    }
    c.tree?.layer('http', 'Hypertext Transfer Protocol', o, end - o);
    for (const h of hdrs) c.tree?.add(h.label, h.off, h.len);
    if (p < end) c.tree?.add(`Body (${end - p} bytes in this segment)`, p, end - p);
}

// ───────────────────────── TLS ─────────────────────────

const TLS_CT: Record<number, string> = { 20: 'Change Cipher Spec', 21: 'Alert', 22: 'Handshake', 23: 'Application Data', 24: 'Heartbeat' };
const TLS_HS: Record<number, string> = {
    0: 'Hello Request', 1: 'Client Hello', 2: 'Server Hello', 4: 'New Session Ticket', 8: 'Encrypted Extensions',
    11: 'Certificate', 12: 'Server Key Exchange', 13: 'Certificate Request', 14: 'Server Hello Done', 15: 'Certificate Verify',
    16: 'Client Key Exchange', 20: 'Finished',
};
const tlsVersion = (v: number): string =>
    v === 0x0304 ? 'TLS 1.3' : v === 0x0303 ? 'TLS 1.2' : v === 0x0302 ? 'TLS 1.1' : v === 0x0301 ? 'TLS 1.0' : v === 0x0300 ? 'SSL 3.0' : hex(v, 4);

const isTlsRecord = (d: Uint8Array, o: number, end: number): boolean => {
    if (end - o < 5) return false;
    const ct = d[o], maj = d[o + 1], min = d[o + 2];
    const len = u16(d, o + 3);
    return ct >= 20 && ct <= 24 && maj === 3 && min <= 4 && len > 0 && len <= 18432;
};

function tls(c: Ctx, o: number, end: number) {
    const { d } = c;
    markProto(c, 'tls', 'TLS');
    c.tree?.layer('tls', 'Transport Layer Security', o, end - o);
    const infos: string[] = [];
    let p = o;
    let guard = 0;
    while (p + 5 <= end && guard++ < 32 && isTlsRecord(d, p, end)) {
        const ct = d[p], ver = u16(d, p + 1), len = u16(d, p + 3);
        const body = p + 5, rEnd = Math.min(end, body + len);
        const recFields: Field[] = [
            { label: `Content Type: ${TLS_CT[ct] ?? ct} (${ct})`, off: p, len: 1 },
            { label: `Version: ${tlsVersion(ver)} (${hex(ver, 4)})`, off: p + 1, len: 2 },
            { label: `Length: ${len}`, off: p + 3, len: 2 },
        ];
        pushField(c.s, 'tls.record.content_type', ct);
        if (ct === 22 && rEnd - body >= 4) {
            const ht = d[body];
            const hl = (d[body + 1] << 16) | (d[body + 2] << 8) | d[body + 3];
            pushField(c.s, 'tls.handshake.type', ht);
            const name = TLS_HS[ht];
            // An encrypted TLS 1.3 handshake record carries no readable type.
            if (!name || hl > 1 << 20) {
                infos.push('Encrypted Handshake Message');
                recFields.push({ label: 'Encrypted Handshake Message', off: body, len: rEnd - body });
            } else {
                const hs: Field[] = [
                    { label: `Handshake Type: ${name} (${ht})`, off: body, len: 1 },
                    { label: `Length: ${hl}`, off: body + 1, len: 3 },
                ];
                let info = name;
                if (ht === 1 || ht === 2) {
                    const hello = helloDetails(c, body + 4, Math.min(rEnd, body + 4 + hl), ht === 1, hs);
                    if (hello) info += hello;
                }
                infos.push(info);
                recFields.push({ label: `Handshake Protocol: ${name}`, off: body, len: rEnd - body, children: hs });
            }
        } else {
            infos.push(TLS_CT[ct] ?? `Content type ${ct}`);
            if (ct === 21 && rEnd - body >= 2) recFields.push({ label: `Alert: level ${d[body]}, description ${d[body + 1]}`, off: body, len: 2 });
            else if (rEnd > body) recFields.push({ label: `${ct === 23 ? 'Encrypted Application Data' : 'Data'}: ${rEnd - body} bytes`, off: body, len: rEnd - body });
        }
        c.tree?.add(`${tlsVersion(ver)} Record Layer: ${TLS_CT[ct] ?? ct}`, p, rEnd - p, recFields);
        p = body + len;
    }
    if (p < end && guard > 0 && p > o) c.tree?.add(`Continuation data (${end - p} bytes)`, p, end - p);
    const uniq = infos.filter((x, i) => infos.indexOf(x) === i);
    c.s.info = uniq.join(', ');
}

function helloDetails(c: Ctx, o: number, end: number, client: boolean, out: Field[]): string {
    const { d } = c;
    let extra = '';
    const ver = u16(d, o);
    out.push({ label: `Version: ${tlsVersion(ver)} (${hex(ver, 4)})`, off: o, len: 2 });
    out.push({ label: 'Random', off: o + 2, len: 32 });
    let p = o + 34;
    const sidLen = u8(d, p);
    out.push({ label: `Session ID Length: ${sidLen}`, off: p, len: 1 });
    p += 1 + sidLen;
    if (client) {
        const csLen = u16(d, p);
        out.push({ label: `Cipher Suites (${csLen / 2 | 0} suites)`, off: p, len: 2 + csLen });
        p += 2 + csLen;
        const cmLen = u8(d, p);
        p += 1 + cmLen;
    } else {
        const cs = u16(d, p);
        out.push({ label: `Cipher Suite: ${hex(cs, 4)}`, off: p, len: 2 });
        pushField(c.s, 'tls.handshake.ciphersuite', cs);
        p += 3;
    }
    if (p + 2 > end) return extra;
    const extLen = u16(d, p);
    const extEnd = Math.min(end, p + 2 + extLen);
    const exts: Field[] = [];
    let q = p + 2;
    let guard = 0;
    while (q + 4 <= extEnd && guard++ < 64) {
        const t = u16(d, q), l = u16(d, q + 2);
        const v = q + 4;
        let label = `Extension: type ${t}, length ${l}`;
        if (t === 0 && client) {
            // server_name list: len(2) type(1) name_len(2) name
            const nl = u16(d, v + 3);
            const name = text(d, v + 5, nl);
            pushField(c.s, 'tls.handshake.extensions_server_name', name);
            label = `Extension: server_name (SNI=${name})`;
            extra = ` (SNI=${name})`;
        } else if (t === 16) {
            const protos: string[] = [];
            for (let a = v + 2; a < v + l;) { const al = d[a]; protos.push(text(d, a + 1, al)); a += 1 + al; }
            label = `Extension: ALPN (${protos.join(', ')})`;
            for (const pr of protos) pushField(c.s, 'tls.handshake.extensions_alpn_str', pr);
        } else if (t === 43) {
            const vers: string[] = [];
            if (client) for (let a = v + 1; a + 2 <= v + l; a += 2) vers.push(tlsVersion(u16(d, a)));
            else vers.push(tlsVersion(u16(d, v)));
            label = `Extension: supported_versions (${vers.join(', ')})`;
        } else if (t === 10) label = 'Extension: supported_groups';
        else if (t === 13) label = 'Extension: signature_algorithms';
        else if (t === 51) label = 'Extension: key_share';
        else if (t === 45) label = 'Extension: psk_key_exchange_modes';
        else if (t === 41) label = 'Extension: pre_shared_key';
        exts.push({ label, off: q, len: Math.min(4 + l, extEnd - q) });
        q = v + l;
    }
    out.push({ label: `Extensions Length: ${extLen}`, off: p, len: 2 });
    if (exts.length) out.push({ label: `Extensions (${exts.length})`, off: p + 2, len: extEnd - p - 2, children: exts });
    return extra;
}

// ───────────────────────── DHCP ─────────────────────────

const DHCP_TYPES: Record<number, string> = {
    1: 'Discover', 2: 'Offer', 3: 'Request', 4: 'Decline', 5: 'ACK', 6: 'NAK', 7: 'Release', 8: 'Inform',
};

function dhcp(c: Ctx, o: number, end: number) {
    const { d } = c;
    if (u32(d, o + 236) !== 0x63825363) return;
    markProto(c, 'dhcp', 'DHCP');
    const op = d[o], xid = u32(d, o + 4);
    const ci = ipv4(d, o + 12), yi = ipv4(d, o + 16), si = ipv4(d, o + 20), gi = ipv4(d, o + 24);
    const ch = mac(d, o + 28);
    pushField(c.s, 'dhcp.id', xid);
    pushField(c.s, 'dhcp.hw.mac_addr', ch);
    c.tree?.layer('dhcp', 'Dynamic Host Configuration Protocol', o, end - o);
    c.tree?.add(`Message type: ${op === 1 ? 'Boot Request' : 'Boot Reply'} (${op})`, o, 1);
    c.tree?.add(`Transaction ID: ${hex(xid, 8)}`, o + 4, 4);
    c.tree?.add(`Client IP address: ${ci}`, o + 12, 4);
    c.tree?.add(`Your (client) IP address: ${yi}`, o + 16, 4);
    c.tree?.add(`Next server IP address: ${si}`, o + 20, 4);
    c.tree?.add(`Relay agent IP address: ${gi}`, o + 24, 4);
    c.tree?.add(`Client MAC address: ${ch}`, o + 28, 6);
    c.tree?.add('Magic cookie: DHCP', o + 236, 4);
    let p = o + 240;
    let type = 0;
    const opts: Field[] = [];
    let guard = 0;
    while (p < end && guard++ < 128) {
        const t = d[p];
        if (t === 255) { opts.push({ label: 'Option: (255) End', off: p, len: 1 }); break; }
        if (t === 0) { p++; continue; }
        const l = u8(d, p + 1), v = p + 2;
        let label = `Option: (${t}) length ${l}`;
        if (t === 53) { type = d[v]; label = `Option: (53) DHCP Message Type (${DHCP_TYPES[type] ?? type})`; }
        else if (t === 50) label = `Option: (50) Requested IP Address (${ipv4(d, v)})`;
        else if (t === 54) label = `Option: (54) DHCP Server Identifier (${ipv4(d, v)})`;
        else if (t === 51) label = `Option: (51) IP Address Lease Time (${u32(d, v)} s)`;
        else if (t === 1) label = `Option: (1) Subnet Mask (${ipv4(d, v)})`;
        else if (t === 3) label = `Option: (3) Router (${ipv4(d, v)})`;
        else if (t === 6) label = `Option: (6) Domain Name Server`;
        else if (t === 12) { const h = text(d, v, l); label = `Option: (12) Host Name (${h})`; pushField(c.s, 'dhcp.option.hostname', h); }
        else if (t === 61) label = 'Option: (61) Client identifier';
        else if (t === 55) label = 'Option: (55) Parameter Request List';
        opts.push({ label, off: p, len: Math.min(2 + l, end - p) });
        p = v + l;
    }
    if (opts.length) c.tree?.add('Options', o + 240, p - o - 240, opts);
    pushField(c.s, 'dhcp.option.dhcp', type);
    c.s.info = `DHCP ${DHCP_TYPES[type] ?? (op === 1 ? 'Request' : 'Reply')} - Transaction ID ${hex(xid, 8)}`;
}

// ───────────────────────── NTP ─────────────────────────

const NTP_MODES = ['reserved', 'symmetric active', 'symmetric passive', 'client', 'server', 'broadcast', 'control', 'private'];

function ntp(c: Ctx, o: number, end: number) {
    const { d } = c;
    const b = d[o];
    const li = b >> 6, vn = (b >> 3) & 7, mode = b & 7;
    if (vn < 1 || vn > 4) return;
    markProto(c, 'ntp', 'NTP');
    const stratum = d[o + 1];
    pushField(c.s, 'ntp.mode', mode);
    pushField(c.s, 'ntp.stratum', stratum);
    c.s.info = `NTP Version ${vn}, ${NTP_MODES[mode]}`;
    c.tree?.layer('ntp', 'Network Time Protocol', o, end - o);
    c.tree?.add(`Flags: Leap ${li}, Version ${vn}, Mode ${NTP_MODES[mode]} (${mode})`, o, 1);
    c.tree?.add(`Peer Clock Stratum: ${stratum}`, o + 1, 1);
    c.tree?.add(`Peer Polling Interval: ${d[o + 2]}`, o + 2, 1);
    c.tree?.add(`Reference ID: ${stratum <= 1 ? ascii(d, o + 12, o + 16) : ipv4(d, o + 12)}`, o + 12, 4);
    const ts = (at: number) => {
        const sec = u32(d, at);
        if (sec === 0) return '(not set)';
        return new Date((sec - 2208988800) * 1000).toISOString();
    };
    c.tree?.add(`Reference Timestamp: ${ts(o + 16)}`, o + 16, 8);
    c.tree?.add(`Origin Timestamp: ${ts(o + 24)}`, o + 24, 8);
    c.tree?.add(`Receive Timestamp: ${ts(o + 32)}`, o + 32, 8);
    c.tree?.add(`Transmit Timestamp: ${ts(o + 40)}`, o + 40, 8);
}

// ───────────────────────── QUIC ─────────────────────────

const QUIC_LONG = ['Initial', '0-RTT', 'Handshake', 'Retry'];

function quic(c: Ctx, o: number, end: number) {
    const { d } = c;
    if (end - o < 7) return;
    const b = d[o];
    if (!(b & 0x40) && b & 0x80) return; // fixed bit clear: not QUIC v1/v2
    markProto(c, 'quic', 'QUIC');
    if (b & 0x80) {
        const ver = u32(d, o + 1);
        const dcil = u8(d, o + 5);
        const scilAt = o + 6 + dcil;
        const scil = u8(d, scilAt);
        // QUIC v2 (0x6b3343cf) permutes the long packet types.
        const t = (b >> 4) & 3;
        const tName = ver === 0x6b3343cf ? QUIC_LONG[(t + 3) & 3] : QUIC_LONG[t];
        const vName = ver === 0 ? 'Version Negotiation' : ver === 1 ? 'QUICv1' : ver === 0x6b3343cf ? 'QUICv2' : hex(ver, 8);
        pushField(c.s, 'quic.version', ver);
        c.s.info = ver === 0 ? 'Version Negotiation' : `${tName}, ${vName}, DCID=${hexBytes(d, o + 6, dcil)}`;
        c.tree?.layer('quic', `QUIC IETF (long header, ${ver === 0 ? 'Version Negotiation' : tName})`, o, end - o);
        c.tree?.add(`Header Form: Long Header, Packet Type: ${tName}`, o, 1);
        c.tree?.add(`Version: ${vName} (${hex(ver, 8)})`, o + 1, 4);
        c.tree?.add(`Destination Connection ID Length: ${dcil}`, o + 5, 1);
        c.tree?.add(`Destination Connection ID: ${hexBytes(d, o + 6, dcil)}`, o + 6, dcil);
        c.tree?.add(`Source Connection ID Length: ${scil}`, scilAt, 1);
        c.tree?.add(`Source Connection ID: ${hexBytes(d, scilAt + 1, scil)}`, scilAt + 1, scil);
        c.tree?.add(`Protected payload (${Math.max(0, end - scilAt - 1 - scil)} bytes)`, scilAt + 1 + scil, Math.max(0, end - scilAt - 1 - scil));
    } else {
        c.s.info = 'Protected Payload (short header)';
        c.tree?.layer('quic', 'QUIC IETF (short header)', o, end - o);
        c.tree?.add('Header Form: Short Header', o, 1);
        c.tree?.add(`Protected payload (${end - o - 1} bytes)`, o + 1, end - o - 1);
    }
}

const hexBytes = (d: Uint8Array, o: number, n: number): string => {
    let s = '';
    for (let i = 0; i < n && o + i < d.length; i++) s += d[o + i].toString(16).padStart(2, '0');
    return s || '(empty)';
};
