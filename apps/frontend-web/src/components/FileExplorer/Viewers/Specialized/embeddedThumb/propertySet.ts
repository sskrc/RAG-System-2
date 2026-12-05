// The "\u0005SummaryInformation" stream of an OLE file: a property set
// ([MS-OLEPS]) with the title, the author, the dates and, for Inventor, 3ds
// Max, ArcGIS and Publisher, a thumbnail (PID 17) stored as clipboard data.

import { anyImage, wmfBitmap, type FoundImage } from './images';

interface SummaryInfo {
    title?: string;
    subject?: string;
    author?: string;
    keywords?: string;
    comments?: string;
    lastAuthor?: string;
    created?: Date;
    saved?: Date;
    application?: string;
    thumbnail: FoundImage | null;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const decoderFor = (codepage: number): TextDecoder => {
    const label = codepage === 932 ? 'shift_jis' : codepage === 65001 ? 'utf-8' : `windows-${codepage}`;
    try {
        return new TextDecoder(label);
    } catch {
        return new TextDecoder('windows-1252');
    }
};

const FILETIME_EPOCH_MS = Date.UTC(1601, 0, 1);

const NAMES: Record<number, 'title' | 'subject' | 'author' | 'keywords' | 'comments' | 'lastAuthor' | 'application'> = {
    2: 'title', 3: 'subject', 4: 'author', 5: 'keywords', 6: 'comments', 8: 'lastAuthor', 18: 'application',
};

/** The thumbnail from a VT_CF value at `o` (size, format, data). */
function clipboardImage(b: Uint8Array, o: number, end: number): FoundImage | null {
    const size = u32(b, o);
    if (size < 4 || o + 4 + size > end) return null;
    const format = u32(b, o + 4);
    let data = b.subarray(o + 8, o + 4 + size);
    if (format === 0xffffffff && data.length > 4) data = data.subarray(4);
    else if (format === 0xfffffffd && data.length > 16) data = data.subarray(16);
    // The clipboard format says what the data is, but the data says it better.
    return anyImage(data, [0]) ?? wmfBitmap(data);
}

/** Reads the first property set of the stream. Anything out of bounds ends the read. */
export function readSummaryInfo(b: Uint8Array): SummaryInfo {
    const info: SummaryInfo = { thumbnail: null };
    if (b.length < 48 || u16(b, 0) !== 0xfffe) return info;
    const sectionAt = u32(b, 44);
    if (sectionAt + 8 > b.length) return info;
    const sectionSize = u32(b, sectionAt);
    const sectionEnd = Math.min(b.length, sectionAt + (sectionSize > 0 ? sectionSize : b.length));
    const count = Math.min(u32(b, sectionAt + 4), 64);
    let codepage = 1252;
    const props: Array<{ id: number; at: number }> = [];
    for (let i = 0; i < count; i++) {
        const p = sectionAt + 8 + i * 8;
        if (p + 8 > b.length) break;
        const id = u32(b, p);
        const at = sectionAt + u32(b, p + 4);
        if (at + 4 > sectionEnd) continue;
        props.push({ id, at });
        if (id === 1 && u16(b, at) === 2) codepage = u16(b, at + 4);
    }
    for (const { id, at } of props) {
        const type = u16(b, at);
        const name = NAMES[id];
        if (name && (type === 0x1e || type === 0x1f)) {
            const len = u32(b, at + 4);
            if (len > 65536) continue;
            const bytes = type === 0x1e ? b.subarray(at + 8, at + 8 + len) : b.subarray(at + 8, at + 8 + len * 2);
            const text = (type === 0x1e ? decoderFor(codepage) : new TextDecoder('utf-16le')).decode(bytes).replace(/\0+$/g, '').trim();
            if (text) info[name] = text;
        } else if ((id === 12 || id === 13) && type === 0x40 && at + 12 <= b.length) {
            const ticks = u32(b, at + 4) + u32(b, at + 8) * 4294967296;
            const date = new Date(FILETIME_EPOCH_MS + ticks / 10000);
            if (ticks > 0 && date.getUTCFullYear() < 3000) info[id === 12 ? 'created' : 'saved'] = date;
        } else if (id === 17 && type === 0x47) {
            info.thumbnail = clipboardImage(b, at + 4, sectionEnd);
        }
    }
    return info;
}
