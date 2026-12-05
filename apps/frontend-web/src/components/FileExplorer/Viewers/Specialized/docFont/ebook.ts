import { unzlibSync } from 'fflate';
import { asciiAt, be16, be32, decodeText, DocFormatError, fieldText, sizeLabel, u16, u32, type DocInfo, type PictureItem, type Section } from './model';

// Small e-book formats: PalmDoc and eReader `.pdb`/`.prc`, PML source, Sony
// LRF (its metadata and cover) and the header of Microsoft Reader `.lit`.

const MAX_TEXT = 8 * 1024 * 1024;

/** PalmDoc's LZ77. */
function palmDecompress(src: Uint8Array, out: Uint8Array, at: number): number {
    let o = at;
    let i = 0;
    while (i < src.length && o < out.length) {
        const c = src[i++];
        if (c >= 1 && c <= 8) {
            for (let k = 0; k < c && i < src.length && o < out.length; k++) out[o++] = src[i++];
        } else if (c < 0x80) out[o++] = c;
        else if (c >= 0xc0) {
            out[o++] = 0x20;
            if (o < out.length) out[o++] = c ^ 0x80;
        } else {
            if (i >= src.length) break;
            const m = ((c << 8) | src[i++]) & 0x3fff;
            const dist = m >> 3;
            const len = (m & 7) + 3;
            for (let k = 0; k < len && o < out.length; k++, o++) out[o] = o - dist >= at ? out[o - dist] : 0;
        }
    }
    return o;
}

const MAC_EPOCH = Date.UTC(1904, 0, 1);

function palmDate(secs: number): string {
    if (!secs) return '';
    // Palm databases count from 1904, but many tools write the Unix epoch.
    const t = secs > 2082844800 ? (secs - 2082844800) * 1000 : secs * 1000 + MAC_EPOCH;
    const d = new Date(t);
    return Number.isNaN(d.getTime()) || d.getFullYear() > 2100 ? '' : d.toISOString().slice(0, 10);
}

/** PalmDoc (`TEXtREAd`) and eReader (`PNRdPPrs`, `PNPdPPrs`) databases. */
export function palmKind(head: Uint8Array): 'palmdoc' | 'ereader' | null {
    if (head.length < 78) return null;
    const type = asciiAt(head, 60, 8);
    if (type === 'TEXtREAd') return 'palmdoc';
    if (type === 'PNRdPPrs' || type === 'PNPdPPrs') return 'ereader';
    return null;
}

/** PML markup read as plain text: codes are dropped, `\aNNN` and `\UXXXX` become characters. */
function pmlToText(src: string): string {
    return src
        .replace(/\\v[\s\S]*?\\v/g, '')
        .replace(/\\a(\d{3})/g, (_, n: string) => String.fromCharCode(Number(n)))
        .replace(/\\U([0-9a-fA-F]{4})/g, (_, n: string) => String.fromCharCode(parseInt(n, 16)))
        .replace(/\\[CXxwqmn]\d?(="[^"]*")?/g, '')
        .replace(/\\p/g, '\n\n')
        .replace(/\\[a-zA-Z]/g, '')
        .replace(/\\-/g, '')
        .replace(/\\\\/g, '\\');
}

export function openPalmDatabase(bytes: Uint8Array): DocInfo {
    const kind = palmKind(bytes);
    if (!kind) throw new DocFormatError('Not a PalmDoc or eReader database');
    const count = be16(bytes, 76);
    const offsets: number[] = [];
    for (let i = 0; i < count && 78 + i * 8 + 4 <= bytes.length; i++) offsets.push(be32(bytes, 78 + i * 8));
    const record = (n: number): Uint8Array => {
        const from = offsets[n];
        const to = n + 1 < offsets.length ? offsets[n + 1] : bytes.length;
        if (from === undefined || from > bytes.length || to < from) return new Uint8Array(0);
        return bytes.subarray(from, Math.min(to, bytes.length));
    };
    const head = record(0);
    const rows: [string, string][] = [
        ['k.name', fieldText(bytes, 0, 32)],
        ['k.type', `${asciiAt(bytes, 60, 4)} / ${asciiAt(bytes, 64, 4)}`],
        ['k.records', String(count)],
        ['k.created', palmDate(be32(bytes, 36))],
        ['k.modified', palmDate(be32(bytes, 40))],
        ['k.size', sizeLabel(bytes.length)],
    ];
    const notes: string[] = [];
    let compression = 0;
    let textRecords = 0;
    const first = 1;
    if (kind === 'palmdoc') {
        compression = be16(head, 0);
        textRecords = be16(head, 8);
        rows.push(['k.textLength', String(be32(head, 4))], ['k.compression', compression === 1 ? 'none' : compression === 2 ? 'PalmDoc' : compression === 17480 ? 'HUFF/CDIC' : String(compression)]);
    } else {
        compression = be16(head, 0);
        textRecords = Math.max(0, be16(head, 12) - 1);
        rows.push(['k.compression', compression === 2 ? 'PalmDoc' : compression === 10 ? 'zlib' : String(compression)]);
    }
    const sections: Section[] = [{ kind: 'kv', title: 's.document', rows: rows.filter((r) => r[1].trim() !== '' && r[1] !== '/') }];
    const total = kind === 'palmdoc' ? Math.min(be32(head, 4) || MAX_TEXT, MAX_TEXT) : MAX_TEXT;
    const out = new Uint8Array(total);
    let used = 0;
    const palmOk = compression === 1 || compression === 2;
    if (kind === 'palmdoc' && !palmOk) notes.push('n.palmUnsupported');
    else if (kind === 'ereader' && compression !== 2 && compression !== 10) notes.push('n.palmUnsupported');
    else {
        for (let n = first; n < first + textRecords && used < total; n++) {
            const rec = record(n);
            if (compression === 1) {
                const take = Math.min(rec.length, total - used);
                out.set(rec.subarray(0, take), used);
                used += take;
            } else if (compression === 10) {
                try {
                    const data = unzlibSync(rec);
                    const take = Math.min(data.length, total - used);
                    out.set(data.subarray(0, take), used);
                    used += take;
                } catch {
                    notes.push('n.palmUnsupported');
                    break;
                }
            } else used = palmDecompress(rec, out, used);
        }
    }
    if (used > 0) {
        const text = decodeText(out.subarray(0, used), 'windows-1252');
        if (kind === 'ereader') return { format: 'eReader (PML)', sections: [...sections, { kind: 'text', title: 's.text', text: pmlToText(text) }], notes, raw: text };
        sections.push({ kind: 'text', title: 's.text', text });
    }
    return { format: kind === 'palmdoc' ? 'PalmDoc' : 'eReader', sections, notes };
}

export function openPml(bytes: Uint8Array): DocInfo {
    const raw = decodeText(bytes.subarray(0, MAX_TEXT), 'windows-1252');
    return { format: 'PML (Palm Markup Language)', sections: [{ kind: 'text', title: 's.text', text: pmlToText(raw) }], notes: [], raw };
}

const THUMB_MIME: Record<number, string> = { 0x11: 'image/jpeg', 0x12: 'image/png', 0x13: 'image/bmp', 0x14: 'image/gif' };

/** Sony LRF: the header, the compressed BookInfo XML and the thumbnail. */
export function openLrf(bytes: Uint8Array): DocInfo {
    if (bytes.length < 0x58 || asciiAt(bytes, 0, 1) !== 'L' || bytes[1] !== 0 || asciiAt(bytes, 2, 1) !== 'R') throw new DocFormatError('Not an LRF file');
    const rows: [string, string][] = [
        ['k.version', String(u16(bytes, 8))],
        ['k.objects', String(u32(bytes, 0x10))],
        ['k.pageSize', `${u16(bytes, 0x2a)} x ${u16(bytes, 0x2c)}`],
        ['k.size', sizeLabel(bytes.length)],
    ];
    const sections: Section[] = [];
    const notes: string[] = ['n.lrfBody'];
    const infoSize = u16(bytes, 0x4c);
    const thumbType = u16(bytes, 0x4e);
    const thumbSize = u32(bytes, 0x50);
    let infoText = '';
    if (infoSize > 4 && 0x54 + infoSize <= bytes.length) {
        try {
            infoText = decodeText(unzlibSync(bytes.subarray(0x58, 0x54 + infoSize)), 'utf-8');
        } catch {
            notes.push('n.lrfInfoUnreadable');
        }
    }
    const tag = (name: string) => new RegExp(`<${name}[^>]*>([^<]*)</${name}>`).exec(infoText)?.[1]?.trim() ?? '';
    for (const [key, name] of [['k.title', 'Title'], ['k.author', 'Author'], ['k.publisher', 'Publisher'], ['k.language', 'Language'], ['k.category', 'Category']] as const) {
        const v = tag(name);
        if (v) rows.push([key, v]);
    }
    sections.push({ kind: 'kv', title: 's.document', rows });
    const mime = THUMB_MIME[thumbType];
    const thumbAt = 0x54 + infoSize;
    if (mime && thumbSize > 0 && thumbAt + thumbSize <= bytes.length) {
        const items: PictureItem[] = [{ mime, bytes: bytes.slice(thumbAt, thumbAt + thumbSize), label: sizeLabel(thumbSize) }];
        sections.push({ kind: 'pictures', title: 's.cover', items });
    }
    if (infoText) sections.push({ kind: 'text', title: 's.bookInfo', text: infoText });
    return { format: 'Sony LRF', sections, notes };
}

/** Microsoft Reader `.lit`: the header only; the content is LZX-compressed (and often protected). */
export function openLit(bytes: Uint8Array): DocInfo {
    if (bytes.length < 40 || asciiAt(bytes, 0, 8) !== 'ITOLITLS') throw new DocFormatError('Not a LIT file');
    const rows: [string, string][] = [
        ['k.version', String(u32(bytes, 8))],
        ['k.headerSize', String(u32(bytes, 12))],
        ['k.pieces', String(u32(bytes, 16))],
        ['k.size', sizeLabel(bytes.length)],
    ];
    return { format: 'Microsoft Reader (LIT)', sections: [{ kind: 'kv', title: 's.document', rows }], notes: ['n.litContent'] };
}
