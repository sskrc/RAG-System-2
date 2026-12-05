import { table, utf8, type Doc, type Val, FormatError } from './doc';

// DNS zone files (.zone, RFC 1035 master-file format): the records in a table
// with the owner name carried down from the line above, as the file means it.

const CLASSES = new Set(['IN', 'CH', 'HS', 'CS']);

const tokenize = (text: string): string[][] => {
    const lines: string[][] = [];
    let depth = 0;
    let current: string[] = [];
    let startsBlank = false;
    for (const raw of text.split(/\r?\n/)) {
        let line = '';
        let inQuote = false;
        for (const ch of raw) {
            if (ch === '"') inQuote = !inQuote;
            if (ch === ';' && !inQuote) break;
            line += ch;
        }
        if (depth === 0) startsBlank = /^\s/.test(line);
        const tokens = line.match(/"(?:[^"\\]|\\.)*"|[^\s()]+|[()]/g) ?? [];
        for (const t of tokens) {
            if (t === '(') depth++;
            else if (t === ')') depth = Math.max(0, depth - 1);
            else current.push(t);
        }
        if (depth === 0 && current.length) {
            // A blank-led line repeats the owner: marked with an empty first cell.
            lines.push(startsBlank ? ['', ...current] : current);
            current = [];
        }
    }
    if (current.length) lines.push(current);
    return lines;
};

export const parseZone = (bytes: Uint8Array): Doc => {
    const lines = tokenize(utf8(bytes.subarray(0, Math.min(bytes.length, 16_000_000))));
    let origin = '';
    let defaultTtl = '';
    let owner = '';
    let lastTtl = '';
    const rows: string[][] = [];
    const counts = new Map<string, number>();
    const soa: [string, Val][] = [];
    for (const toks of lines) {
        if (toks[0]?.startsWith('$')) {
            if (toks[0].toUpperCase() === '$ORIGIN') origin = toks[1] ?? '';
            else if (toks[0].toUpperCase() === '$TTL') { defaultTtl = toks[1] ?? ''; lastTtl = defaultTtl; }
            continue;
        }
        if (toks[0] !== '') owner = toks[0];
        let i = 1;
        let ttl = defaultTtl || lastTtl;
        let cls = 'IN';
        while (i < toks.length) {
            const t = toks[i];
            if (/^\d+[smhdwSMHDW]?$/.test(t) && !CLASSES.has(t.toUpperCase())) { ttl = t; i++; }
            else if (CLASSES.has(t.toUpperCase())) { cls = t.toUpperCase(); i++; }
            else break;
        }
        const type = toks[i];
        if (!type || !owner) continue;
        lastTtl = ttl;
        const data = toks.slice(i + 1).join(' ');
        rows.push([owner, ttl, cls, type.toUpperCase(), data]);
        counts.set(type.toUpperCase(), (counts.get(type.toUpperCase()) ?? 0) + 1);
        if (type.toUpperCase() === 'SOA') {
            const f = toks.slice(i + 1);
            soa.push(['soaPrimary', f[0] ?? ''], ['soaAdmin', f[1] ?? ''], ['soaSerial', f[2] ?? ''], ['soaRefresh', f[3] ?? ''], ['soaRetry', f[4] ?? ''], ['soaExpire', f[5] ?? ''], ['soaMinimum', f[6] ?? '']);
        }
    }
    if (rows.length === 0) throw new FormatError('zone');
    const kv: [string, Val][] = [];
    if (origin) kv.push(['origin', origin]);
    if (defaultTtl) kv.push(['ttl', defaultTtl]);
    kv.push(['records', String(rows.length)], ['types', [...counts].map(([k, n]) => `${k} ${n}`).join(', ')]);
    return {
        title: 'DNS zone',
        notes: [],
        sections: [
            { heading: 'overview', kv },
            ...(soa.length ? [{ heading: 'SOA', kv: soa }] : []),
            { heading: 'records', table: table(['name', 'ttl', 'class', 'type', 'data'], rows) },
        ],
    };
};
