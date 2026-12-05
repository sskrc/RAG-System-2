import { FormatError, utf8 } from '../secureData/doc';

// TNEF (winmail.dat, .tnef): the Outlook "rich text" envelope that mail
// clients unpack to get the real attachments. The attachment list, the
// subject and the body are read; an attachment's bytes are kept so the view
// can offer them as a download. Nothing is opened or run.

export interface TnefAttachment {
    name: string;
    mime: string;
    data: Uint8Array;
}

export interface TnefFile {
    subject: string;
    body: { text: string; format: 'text' | 'html' | 'rtf' } | null;
    attachments: TnefAttachment[];
}

interface Prop { id: number; type: number; value: Uint8Array }

const MAX_ATTACHMENTS = 5000;

const align4 = (n: number): number => (n + 3) & ~3;

/** The MAPI properties of an attribute; stops quietly at the first shape it does not know. */
const readProps = (b: Uint8Array): Prop[] => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out: Prop[] = [];
    if (b.length < 4) return out;
    const count = Math.min(v.getUint32(0, true), 5000);
    let p = 4;
    for (let i = 0; i < count && p + 4 <= b.length; i++) {
        const tag = v.getUint32(p, true);
        p += 4;
        const type = tag & 0xffff;
        const id = tag >>> 16;
        if (id >= 0x8000) {
            if (p + 20 > b.length) break;
            const kind = v.getUint32(p + 16, true);
            p += 20;
            if (kind === 0) p += 4;
            else { const len = v.getUint32(p, true); p += 4 + align4(len); }
        }
        if (type & 0x1000) break;
        let size: number;
        let prefix = 0;
        if (type === 0x1e || type === 0x1f || type === 0x102 || type === 0x0d) {
            if (p + 8 > b.length) break;
            size = v.getUint32(p + 4, true);
            prefix = 8;
        } else if (type === 5 || type === 6 || type === 7 || type === 0x14 || type === 0x40) size = 8;
        else size = 4;
        const start = p + prefix;
        if (start + size > b.length) break;
        out.push({ id, type, value: b.subarray(start, start + size) });
        p = start + (prefix ? align4(size) : size);
    }
    return out;
};

const propText = (p: Prop): string => {
    if (p.type === 0x1f) return new TextDecoder('utf-16le').decode(p.value).replace(/\0+$/, '');
    return utf8(p.value).replace(/\0+$/, '');
};

const RTF_INIT = '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArial'
    + 'Times New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';

/** Compressed RTF (LZFu) to the RTF text. */
const lzfu = (b: Uint8Array): string | null => {
    if (b.length < 16) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const raw = v.getUint32(4, true);
    const magic = v.getUint32(8, true);
    if (raw > 64 * 1024 * 1024) return null;
    if (magic === 0x414c454d) return utf8(b.subarray(16, 16 + raw));
    if (magic !== 0x75465a4c) return null;
    const dict = new Uint8Array(4096);
    for (let i = 0; i < RTF_INIT.length; i++) dict[i] = RTF_INIT.charCodeAt(i);
    let w = RTF_INIT.length;
    const out = new Uint8Array(raw + 4096);
    let o = 0;
    let p = 16;
    while (p < b.length && o < out.length) {
        const control = b[p++];
        for (let bit = 0; bit < 8 && p < b.length; bit++) {
            if (control & (1 << bit)) {
                if (p + 1 >= b.length) return utf8(out.subarray(0, o));
                const hi = b[p++];
                const lo = b[p++];
                const offset = (hi << 4) | (lo >> 4);
                const length = (lo & 0xf) + 2;
                if (offset === w) return utf8(out.subarray(0, Math.min(o, raw)));
                let r = offset;
                for (let k = 0; k < length && o < out.length; k++) {
                    const c = dict[r];
                    out[o++] = c;
                    dict[w] = c;
                    w = (w + 1) & 4095;
                    r = (r + 1) & 4095;
                }
            } else {
                const c = b[p++];
                out[o++] = c;
                dict[w] = c;
                w = (w + 1) & 4095;
            }
        }
    }
    return utf8(out.subarray(0, Math.min(o, raw)));
};

const SKIPPED_GROUPS = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer']);

/** Plain text out of RTF: control words dropped, paragraphs kept as line breaks. */
const rtfToText = (rtf: string): string => {
    let out = '';
    let depth = 0;
    let skipDepth = -1;
    for (let i = 0; i < rtf.length; i++) {
        const c = rtf[i];
        if (c === '{') {
            depth++;
            if (rtf[i + 1] === '\\' && rtf[i + 2] === '*' && skipDepth < 0) skipDepth = depth;
        } else if (c === '}') {
            if (depth === skipDepth) skipDepth = -1;
            depth--;
        } else if (c === '\\') {
            const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 32));
            if (m) {
                i += m[0].length - 1;
                if (skipDepth < 0 && SKIPPED_GROUPS.has(m[1])) skipDepth = depth;
                if (skipDepth >= 0) continue;
                if (m[1] === 'par' || m[1] === 'line') out += '\n';
                else if (m[1] === 'tab') out += '\t';
                else if (m[1] === 'u' && m[2]) out += String.fromCharCode(Number(m[2]) < 0 ? Number(m[2]) + 65536 : Number(m[2]));
            } else if (rtf[i + 1] === "'") {
                if (skipDepth < 0) out += String.fromCharCode(parseInt(rtf.slice(i + 2, i + 4), 16) || 63);
                i += 3;
            } else i++;
        } else if (skipDepth < 0 && c !== '\r' && c !== '\n') out += c;
    }
    return out.trim();
};

export const parseTnef = (b: Uint8Array): TnefFile => {
    if (b.length < 6) throw new FormatError('tnef');
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (v.getUint32(0, true) !== 0x223e9f78) throw new FormatError('tnef');
    const file: TnefFile = { subject: '', body: null, attachments: [] };
    let current: { name: string; mime: string; data: Uint8Array | null } | null = null;
    const attachments: { name: string; mime: string; data: Uint8Array | null }[] = [];
    let p = 6;
    let plain = '';
    let html = '';
    let rtf = '';
    while (p + 9 <= b.length) {
        const level = b[p];
        const id = v.getUint16(p + 1, true);
        const len = v.getUint32(p + 5, true);
        const start = p + 9;
        if (start + len > b.length) break;
        const data = b.subarray(start, start + len);
        p = start + len + 2;
        if (level === 1) {
            if (id === 0x8004) file.subject = utf8(data).replace(/\0+$/, '');
            else if (id === 0x800c) plain = utf8(data).replace(/\0+$/, '');
            else if (id === 0x9003) {
                for (const prop of readProps(data)) {
                    if (prop.id === 0x0037 && !file.subject) file.subject = propText(prop);
                    else if (prop.id === 0x1000) plain = plain || propText(prop);
                    else if (prop.id === 0x1013) html = propText(prop);
                    else if (prop.id === 0x1009) rtf = lzfu(prop.value) ?? '';
                }
            }
        } else if (level === 2) {
            if (id === 0x9002) {
                if (attachments.length >= MAX_ATTACHMENTS) break;
                current = { name: '', mime: '', data: null };
                attachments.push(current);
            } else if (!current) continue;
            else if (id === 0x8010) current.name = current.name || utf8(data).replace(/\0+$/, '');
            else if (id === 0x800f) current.data = data;
            else if (id === 0x9005) {
                for (const prop of readProps(data)) {
                    if (prop.id === 0x3707) current.name = propText(prop);
                    else if (prop.id === 0x370e) current.mime = propText(prop);
                    else if (prop.id === 0x3701 && !current.data) current.data = prop.value;
                }
            }
        }
    }
    if (plain.trim()) file.body = { text: plain, format: 'text' };
    else if (html.trim()) file.body = { text: html, format: 'html' };
    else if (rtf) file.body = { text: rtfToText(rtf), format: 'rtf' };
    file.attachments = attachments
        .filter((a): a is { name: string; mime: string; data: Uint8Array } => a.data !== null)
        .map((a, i) => ({ name: a.name || `attachment-${i + 1}`, mime: a.mime, data: a.data }));
    if (file.attachments.length === 0 && !file.body && !file.subject) throw new FormatError('tnef');
    return file;
};
