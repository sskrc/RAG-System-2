import { fmtDate, utf8, type Doc, type Section, type Val, FormatError } from './doc';

// Shortcuts: Windows Shell Link (.lnk), freedesktop `.desktop` entries and the
// URL of a macOS `.webloc`. A link is only read, never followed.

const FILETIME_EPOCH_MS = 11644473600000;
const SHOW: Record<number, string> = { 1: 'normal', 3: 'maximized', 7: 'minimized' };

const filetime = (v: DataView, o: number): string => {
    const ft = v.getUint32(o + 4, true) * 4294967296 + v.getUint32(o, true);
    return ft === 0 ? '-' : fmtDate(ft / 10000 - FILETIME_EPOCH_MS);
};

const cstr = (b: Uint8Array, start: number, unicode: boolean): string => {
    if (start <= 0 || start >= b.length) return '';
    let end = start;
    if (unicode) {
        while (end + 1 < b.length && (b[end] !== 0 || b[end + 1] !== 0)) end += 2;
        return new TextDecoder('utf-16le').decode(b.subarray(start, end));
    }
    while (end < b.length && b[end] !== 0) end++;
    return utf8(b.subarray(start, end));
};

/** Names out of the shell item list, for links that have no LinkInfo path. */
const idListPath = (b: Uint8Array, start: number, end: number): string => {
    const names: string[] = [];
    let p = start;
    while (p + 2 <= end) {
        const size = b[p] | (b[p + 1] << 8);
        if (size < 3 || p + size > end) break;
        const type = b[p + 2];
        if ((type & 0x70) === 0x20 && size > 4) names.push(cstr(b.subarray(p, p + size), 3, false));
        else if ((type & 0x70) === 0x30 && size > 14) names.push(cstr(b.subarray(p, p + size), 14, false));
        p += size;
    }
    return names.filter(Boolean).join('\\').replace(/\\\\/g, '\\');
};

const parseLnk = (b: Uint8Array): Doc => {
    if (b.length < 76) throw new FormatError('lnk');
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (v.getUint32(0, true) !== 0x4c) throw new FormatError('lnk');
    const flags = v.getUint32(20, true);
    const unicode = (flags & 0x80) !== 0;
    const kv: [string, Val][] = [];
    let p = 76;
    let target = '';
    let idList = '';
    if (flags & 1) {
        const size = v.getUint16(p, true);
        idList = idListPath(b, p + 2, p + 2 + size);
        p += 2 + size;
    }
    if (flags & 2 && p + 28 <= b.length) {
        const info = b.subarray(p, p + v.getUint32(p, true));
        const iv = new DataView(info.buffer, info.byteOffset, info.byteLength);
        const hdr = iv.getUint32(4, true);
        const lflags = iv.getUint32(8, true);
        const wide = hdr >= 0x24;
        if (lflags & 1) {
            const base = wide && iv.getUint32(28, true) ? cstr(info, iv.getUint32(28, true), true) : cstr(info, iv.getUint32(16, true), false);
            const suffix = wide && iv.getUint32(32, true) ? cstr(info, iv.getUint32(32, true), true) : cstr(info, iv.getUint32(24, true), false);
            target = base + suffix;
        } else if (lflags & 2) {
            const netOff = iv.getUint32(20, true);
            const net = cstr(info, netOff + iv.getUint32(netOff + 8, true), false);
            target = net + cstr(info, iv.getUint32(24, true), false);
        }
        p += info.length;
    }
    const strings: Record<string, string> = {};
    const order: [number, string][] = [[4, 'description'], [8, 'relativePath'], [0x10, 'workingDir'], [0x20, 'arguments'], [0x40, 'icon']];
    for (const [bit, name] of order) {
        if (!(flags & bit) || p + 2 > b.length) continue;
        const n = v.getUint16(p, true);
        p += 2;
        const bytes = unicode ? n * 2 : n;
        strings[name] = unicode ? new TextDecoder('utf-16le').decode(b.subarray(p, p + bytes)) : utf8(b.subarray(p, p + bytes));
        p += bytes;
    }
    // Extra data: the tracker block names the machine the link was made on.
    let machine = '';
    while (p + 8 <= b.length) {
        const size = v.getUint32(p, true);
        if (size < 4 || p + size > b.length) break;
        if (v.getUint32(p + 4, true) === 0xa0000003 && size >= 0x58) machine = cstr(b.subarray(p, p + size), 16, false).slice(0, 16);
        p += size;
    }
    kv.push(
        ['target', target || idList || '-'],
        ['arguments', strings.arguments ?? ''],
        ['workingDir', strings.workingDir ?? ''],
        ['icon', strings.icon ? `${strings.icon}${v.getInt32(56, true) ? ` #${v.getInt32(56, true)}` : ''}` : ''],
        ['description', strings.description ?? ''],
        ['relativePath', strings.relativePath ?? ''],
        ['created', filetime(v, 28)],
        ['modified', filetime(v, 44)],
        ['accessed', filetime(v, 36)],
        ['targetSize', `${v.getUint32(52, true)} B`],
        ['showCommand', SHOW[v.getUint32(60, true)] ?? String(v.getUint32(60, true))],
    );
    if (machine) kv.push(['machine', machine]);
    return { title: 'Windows shortcut', notes: [], sections: [{ heading: 'overview', kv: kv.filter(([, x]) => x !== '') }] };
};

const parseDesktop = (text: string): Doc => {
    const sections: Section[] = [];
    let current: Section | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const head = /^\[(.+)\]$/.exec(line);
        if (head) { current = { heading: head[1], kv: [] }; sections.push(current); continue; }
        const eq = line.indexOf('=');
        if (eq > 0 && current) current.kv!.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]);
    }
    if (sections.length === 0) throw new FormatError('desktop');
    return { title: '.desktop', notes: [], sections, raw: text };
};

const parseWebloc = (b: Uint8Array): Doc => {
    const text = new TextDecoder('latin1').decode(b.subarray(0, Math.min(b.length, 200000)));
    const xml = /<key>URL<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
    const url = xml ? xml[1].trim() : /[a-z][a-z0-9+.-]*:\/\/[\x21-\x7e]+/i.exec(text)?.[0];
    if (!url) throw new FormatError('webloc');
    return { title: '.webloc', notes: [], sections: [{ heading: 'overview', kv: [['url', url]] }] };
};

export const parseShortcut = (bytes: Uint8Array, filename: string): Doc => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.lnk')) return parseLnk(bytes);
    if (lower.endsWith('.webloc')) return parseWebloc(bytes);
    return parseDesktop(utf8(bytes.subarray(0, Math.min(bytes.length, 1_000_000))));
};
