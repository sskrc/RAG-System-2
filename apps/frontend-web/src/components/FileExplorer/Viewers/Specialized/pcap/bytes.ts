// Bounds-checked byte readers and address formatting shared by the capture
// reader and the dissectors. Every reader returns 0 past the end instead of
// throwing: a truncated frame (snaplen) is normal, not an error.

export const u8 = (d: Uint8Array, o: number): number => (o < d.length && o >= 0 ? d[o] : 0);
export const u16 = (d: Uint8Array, o: number): number => (o + 2 <= d.length && o >= 0 ? (d[o] << 8) | d[o + 1] : 0);
export const u32 = (d: Uint8Array, o: number): number =>
    o + 4 <= d.length && o >= 0 ? ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0 : 0;
export const u16le = (d: Uint8Array, o: number): number => (o + 2 <= d.length && o >= 0 ? d[o] | (d[o + 1] << 8) : 0);
export const u32le = (d: Uint8Array, o: number): number =>
    o + 4 <= d.length && o >= 0 ? (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0 : 0;

export const hex = (n: number, width = 0): string => '0x' + n.toString(16).padStart(width, '0');

export const mac = (d: Uint8Array, o: number, len = 6): string => {
    const parts: string[] = [];
    for (let i = 0; i < len; i++) parts.push(u8(d, o + i).toString(16).padStart(2, '0'));
    return parts.join(':');
};

export const ipv4 = (d: Uint8Array, o: number): string =>
    `${u8(d, o)}.${u8(d, o + 1)}.${u8(d, o + 2)}.${u8(d, o + 3)}`;

/** RFC 5952 text form: lower case, longest zero run (≥ 2 groups) compressed. */
export const formatIPv6Groups = (g: number[]): string => {
    let bestAt = -1, bestLen = 0;
    for (let i = 0; i < 8;) {
        if (g[i] !== 0) { i++; continue; }
        let j = i;
        while (j < 8 && g[j] === 0) j++;
        if (j - i > bestLen) { bestAt = i; bestLen = j - i; }
        i = j;
    }
    const h = g.map(x => x.toString(16));
    if (bestLen < 2) return h.join(':');
    return h.slice(0, bestAt).join(':') + '::' + h.slice(bestAt + bestLen).join(':');
};

export const ipv6 = (d: Uint8Array, o: number): string => {
    const g: number[] = [];
    for (let i = 0; i < 8; i++) g.push(u16(d, o + i * 2));
    return formatIPv6Groups(g);
};

/** Parses an IPv6 literal into the canonical form `ipv6()` prints, or null. */
export const normalizeIPv6 = (text: string): string | null => {
    let s = text.trim().toLowerCase();
    if (!s.includes(':')) return null;
    const pct = s.indexOf('%');
    if (pct >= 0) s = s.slice(0, pct);
    // Embedded IPv4 in the last 32 bits (::ffff:1.2.3.4) becomes two groups.
    const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
    if (v4) {
        const b = v4.slice(1).map(Number);
        if (b.some(x => x > 255)) return null;
        s = s.slice(0, v4.index) + ((b[0] << 8) | b[1]).toString(16) + ':' + ((b[2] << 8) | b[3]).toString(16);
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const parse = (part: string): number[] | null => {
        if (part === '') return [];
        const out: number[] = [];
        for (const p of part.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
            out.push(parseInt(p, 16));
        }
        return out;
    };
    const head = parse(halves[0]);
    const rest = halves.length === 2 ? parse(halves[1]) : [];
    if (!head || !rest) return null;
    const known = head.length + rest.length;
    let groups: number[];
    if (halves.length === 2) {
        if (known > 7) return null;
        groups = [...head, ...new Array(8 - known).fill(0), ...rest];
    } else {
        groups = head;
    }
    if (groups.length !== 8) return null;
    return formatIPv6Groups(groups);
};

export const isIPv4Text = (s: string): boolean =>
    /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) && s.split('.').every(p => +p <= 255);

export const ipv4ToInt = (s: string): number => s.split('.').reduce((a, p) => ((a << 8) | +p) >>> 0, 0);

/** Printable ASCII of a byte range, for "Info" snippets. */
export const ascii = (d: Uint8Array, o: number, end: number): string => {
    let s = '';
    const stop = Math.min(end, d.length);
    for (let i = o; i < stop; i++) {
        const c = d[i];
        s += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
    }
    return s;
};

/** Text up to (not including) the first CR/LF, capped. */
export const firstLine = (d: Uint8Array, o: number, end: number, cap = 200): string => {
    let s = '';
    const stop = Math.min(end, d.length, o + cap);
    for (let i = o; i < stop; i++) {
        const c = d[i];
        if (c === 0x0d || c === 0x0a) break;
        s += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
    }
    return s;
};

const utf8 = new TextDecoder('utf-8', { fatal: false });
export const text = (d: Uint8Array, o: number, len: number): string =>
    utf8.decode(d.subarray(Math.max(0, o), Math.min(d.length, o + len)));
