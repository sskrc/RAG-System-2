import { decodeText, decodeWith, decoderLabel, splitLines } from './text';

// Old calendar / note files (vCalendar 1.0 .vcs, vNote .vnt) and LDIF
// directory dumps. CalendarContactPreview reads iCalendar through ical.js and
// has no way to take a 1.0 file's quoted-printable lines, so this is a small
// reader of its own.

export interface LegacyItem {
    kind: 'event' | 'todo' | 'note';
    summary: string;
    start: string;
    end: string;
    location: string;
    description: string;
    extra: Array<[string, string]>;
}

interface Prop {
    name: string;
    params: Record<string, string>;
    value: string;
}

/** Quoted-printable bytes, decoded in the property's own charset. */
function decodeQp(value: string, charset: string): string {
    const bytes: number[] = [];
    const joined = value.replace(/=\r?\n/g, '');
    for (let i = 0; i < joined.length; i++) {
        const c = joined[i];
        if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
            bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            for (const b of new TextEncoder().encode(c)) bytes.push(b);
        }
    }
    return decodeWith(new Uint8Array(bytes), decoderLabel(charset) ?? 'utf-8');
}

function parseProp(line: string): Prop | null {
    const colon = line.indexOf(':');
    if (colon < 0) return null;
    const head = line.slice(0, colon).split(';');
    const params: Record<string, string> = {};
    for (const p of head.slice(1)) {
        const eq = p.indexOf('=');
        if (eq < 0) {
            if (p.toUpperCase() === 'QUOTED-PRINTABLE') params.ENCODING = 'QUOTED-PRINTABLE';
        } else params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
    }
    let value = line.slice(colon + 1);
    if ((params.ENCODING ?? '').toUpperCase() === 'QUOTED-PRINTABLE') value = decodeQp(value, params.CHARSET ?? 'utf-8');
    else value = value.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
    return { name: head[0].toUpperCase(), params, value };
}

/** `20240102T090000Z` or `2024-01-02` as readable text. */
function legacyDate(v: string): string {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2})(?::?(\d{2}))?(Z?))?/.exec(v.trim());
    if (!m) return v.trim();
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    return m[4] ? `${date} ${m[4]}:${m[5]}${m[7] ? ' UTC' : ''}` : date;
}

export function parseVcalendar(bytes: Uint8Array): LegacyItem[] {
    const text = decodeText(bytes, 'shift_jis');
    // Unfold: a line that begins with a space or tab continues the previous one,
    // and a quoted-printable line ending in `=` continues on the next.
    const lines: string[] = [];
    for (const raw of splitLines(text)) {
        const prev = lines[lines.length - 1];
        if (prev !== undefined && (/^[ \t]/.test(raw) || (/;ENCODING=QUOTED-PRINTABLE|;QUOTED-PRINTABLE/i.test(prev) && prev.endsWith('=')))) {
            lines[lines.length - 1] = (prev.endsWith('=') ? prev.slice(0, -1) : prev) + raw.replace(/^[ \t]/, '');
        } else {
            lines.push(raw);
        }
    }
    const items: LegacyItem[] = [];
    let cur: { kind: LegacyItem['kind']; props: Prop[] } | null = null;
    for (const line of lines) {
        const begin = /^BEGIN:(VEVENT|VTODO|VNOTE)$/i.exec(line.trim());
        if (begin) {
            const k = begin[1].toUpperCase();
            cur = { kind: k === 'VEVENT' ? 'event' : k === 'VTODO' ? 'todo' : 'note', props: [] };
            continue;
        }
        if (/^END:(VEVENT|VTODO|VNOTE)$/i.test(line.trim())) {
            if (cur) {
                const get = (...names: string[]) => cur?.props.find(p => names.includes(p.name))?.value ?? '';
                const body = get('DESCRIPTION', 'BODY');
                items.push({
                    kind: cur.kind,
                    summary: get('SUMMARY') || body.split('\n')[0],
                    start: legacyDate(get('DTSTART')) || legacyDate(get('DCREATED')),
                    end: legacyDate(get('DTEND', 'DUE')),
                    location: get('LOCATION'),
                    description: get('SUMMARY') ? body : body.split('\n').slice(1).join('\n'),
                    extra: cur.props
                        .filter(p => ['CATEGORIES', 'STATUS', 'RRULE', 'PRIORITY', 'AALARM', 'DALARM', 'LAST-MODIFIED'].includes(p.name) && p.value)
                        .map((p): [string, string] => [p.name, p.value]),
                });
            }
            cur = null;
            continue;
        }
        if (cur) {
            const p = parseProp(line);
            if (p) cur.props.push(p);
        }
    }
    if (items.length === 0) throw new Error('empty');
    return items;
}

// ---- LDIF -------------------------------------------------------------------------

export interface LdifEntry {
    dn: string;
    changetype: string;
    attrs: Array<[string, string]>;
}

export interface LdifNode {
    /** Its relative name, the first component of the DN. */
    rdn: string;
    dn: string;
    entry: LdifEntry | null;
    children: LdifNode[];
}

const MAX_ENTRIES = 50_000;

export function parseLdif(bytes: Uint8Array): LdifEntry[] {
    const text = decodeText(bytes, 'windows-1252');
    const lines: string[] = [];
    for (const raw of splitLines(text)) {
        if (raw.startsWith(' ') && lines.length) lines[lines.length - 1] += raw.slice(1);
        else lines.push(raw);
    }
    const entries: LdifEntry[] = [];
    let cur: LdifEntry | null = null;
    const end = () => { if (cur && cur.dn) entries.push(cur); cur = null; };
    for (const line of lines) {
        if (line.startsWith('#')) continue;
        if (line.trim() === '') { end(); continue; }
        const m = /^([^:]+?)(::|:<|:)\s?(.*)$/.exec(line);
        if (!m) continue;
        const name = m[1];
        let value = m[3];
        // `attr:: base64` is decoded as UTF-8; `attr:< url` is only named.
        if (m[2] === '::') {
            try {
                const bin = atob(value.replace(/\s/g, ''));
                value = new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
            } catch { value = `(base64) ${value}`; }
        }
        const lower = name.toLowerCase();
        if (lower === 'version') continue;
        if (lower === 'dn') {
            end();
            cur = { dn: value, changetype: '', attrs: [] };
            if (entries.length >= MAX_ENTRIES) break;
        } else if (cur) {
            if (lower === 'changetype') cur.changetype = value;
            else cur.attrs.push([name, value]);
        }
    }
    end();
    if (entries.length === 0) throw new Error('empty');
    return entries;
}

/** Split a DN on commas that are not escaped with a backslash. */
function splitDn(dn: string): string[] {
    const parts: string[] = [];
    let cur = '';
    for (let i = 0; i < dn.length; i++) {
        const c = dn[i];
        if (c === '\\' && i + 1 < dn.length) { cur += c + dn[i + 1]; i++; }
        else if (c === ',') { parts.push(cur.trim()); cur = ''; }
        else cur += c;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
}

/** The entries as a tree by DN suffix; a missing parent becomes an empty placeholder node. */
export function buildLdifTree(entries: LdifEntry[]): LdifNode[] {
    const nodes = new Map<string, LdifNode>();
    const roots: LdifNode[] = [];
    const ensure = (parts: string[]): LdifNode => {
        const key = parts.join(',').toLowerCase();
        let node = nodes.get(key);
        if (node) return node;
        node = { rdn: parts[0] ?? '', dn: parts.join(','), entry: null, children: [] };
        nodes.set(key, node);
        if (parts.length > 1) ensure(parts.slice(1)).children.push(node);
        else roots.push(node);
        return node;
    };
    for (const e of entries) {
        const parts = splitDn(e.dn);
        if (parts.length === 0) continue;
        ensure(parts).entry = e;
    }
    return roots;
}
