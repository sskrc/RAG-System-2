import { cap, decodeText, DocFormatError, fieldText, sizeLabel, u16, u32, type DocInfo, type Section } from './model';
import { sjisRuns } from './strings';

// Windows Help (.hlp, WinHelp 3.x/4.x). The file is a small file system: a
// B+ tree directory of internal files (`|SYSTEM`, `|TOPIC`, `|FONT`...). The
// title and copyright come from `|SYSTEM`. The topic text sits in `|TOPIC`
// in LZ77 blocks; it is decompressed and its readable runs shown (the
// topic records' own layout, with their fonts and links, is not decoded).

const MAX_TOPIC = 32 * 1024 * 1024;

interface Internal {
    name: string;
    offset: number;
}

/** The directory's internal files. */
function readDirectory(b: Uint8Array): Internal[] {
    const dir = u32(b, 4);
    if (dir + 9 + 38 > b.length) throw new DocFormatError('Directory outside the file');
    const tree = dir + 9;
    const pageSize = u16(b, tree + 4);
    const root = u16(b, tree + 26);
    const levels = u16(b, tree + 32);
    const first = tree + 38;
    const out: Internal[] = [];
    const seen = new Set<number>();
    const page = (n: number, level: number) => {
        if (seen.has(n) || out.length > 4000 || level > 8) return;
        seen.add(n);
        const at = first + n * pageSize;
        if (pageSize < 16 || at + pageSize > b.length) return;
        const count = u16(b, at + 2);
        let p = at + (level > 1 ? 6 : 8);
        if (level > 1) page(u16(b, at + 4), level - 1);
        for (let i = 0; i < count && p < at + pageSize; i++) {
            let name = '';
            while (p < at + pageSize && b[p] !== 0) name += String.fromCharCode(b[p++]);
            p++;
            if (level > 1) {
                page(u16(b, p), level - 1);
                p += 2;
            } else {
                out.push({ name, offset: u32(b, p) });
                p += 4;
            }
        }
    };
    page(root, levels);
    return out;
}

const body = (b: Uint8Array, f: Internal): Uint8Array => {
    const used = u32(b, f.offset + 4);
    return b.subarray(f.offset + 9, Math.min(b.length, f.offset + 9 + used));
};

/** WinHelp's LZ77: a flag byte, a 0 bit is a literal, a 1 bit a 16 bit back reference. */
function lz77(src: Uint8Array, limit: number): Uint8Array {
    const out = new Uint8Array(limit);
    let o = 0;
    let i = 0;
    while (i < src.length && o < limit) {
        const flags = src[i++];
        for (let bit = 0; bit < 8 && i < src.length && o < limit; bit++) {
            if (flags & (1 << bit)) {
                if (i + 1 >= src.length) return out.subarray(0, o);
                const w = src[i] | (src[i + 1] << 8);
                i += 2;
                const dist = (w & 0x0fff) + 1;
                const len = (w >> 12) + 3;
                for (let k = 0; k < len && o < limit; k++, o++) out[o] = o - dist >= 0 ? out[o - dist] : 0;
            } else out[o++] = src[i++];
        }
    }
    return out.subarray(0, o);
}

export function openWinHelp(bytes: Uint8Array): DocInfo {
    if (bytes.length < 16 || u32(bytes, 0) !== 0x00035f3f) throw new DocFormatError('Not a WinHelp file');
    const files = readDirectory(bytes);
    const sections: Section[] = [];
    const notes: string[] = ['n.hlpTopicText'];
    const info: [string, string][] = [['k.size', sizeLabel(bytes.length)]];
    const system = files.find((f) => f.name === '|SYSTEM');
    let minor = 0;
    let flags = 0;
    if (system) {
        const s = body(bytes, system);
        if (s.length > 12 && u16(s, 0) === 0x036c) {
            minor = u16(s, 2);
            flags = u16(s, 10);
            info.push(['k.version', `3.${minor}`]);
            if (minor > 16) {
                // Records of the form: type u16, size u16, data.
                let p = 12;
                while (p + 4 <= s.length) {
                    const type = u16(s, p);
                    const size = u16(s, p + 2);
                    const data = s.subarray(p + 4, p + 4 + size);
                    p += 4 + size;
                    if (type === 1) info.push(['k.title', fieldText(data, 0, data.length, 'windows-1252')]);
                    else if (type === 2) info.push(['k.copyright', fieldText(data, 0, data.length, 'windows-1252')]);
                }
            } else info.push(['k.title', fieldText(s, 12, s.length - 12, 'windows-1252')]);
        }
    }
    sections.push({ kind: 'kv', title: 's.document', rows: info.filter((r) => r[1] !== '') });
    const topic = files.find((f) => f.name === '|TOPIC');
    if (topic) {
        const raw = body(bytes, topic);
        const blockSize = minor > 16 ? 4096 : 2048;
        const parts: Uint8Array[] = [];
        let total = 0;
        for (let p = 0; p + 12 < raw.length && total < MAX_TOPIC; p += blockSize) {
            const block = raw.subarray(p + 12, Math.min(raw.length, p + blockSize));
            const data = flags & 4 || flags & 8 || minor > 16 ? lz77(block, 16384) : block;
            parts.push(data);
            total += data.length;
        }
        const all = new Uint8Array(total);
        let o = 0;
        for (const part of parts) {
            all.set(part, o);
            o += part.length;
        }
        // Japanese help files keep their text in Shift_JIS.
        const runs = sjisRuns(all, 6);
        const text = runs.length ? runs.join('\n') : decodeText(all, 'windows-1252').replace(/[^\x20-\x7e\n]+/g, ' ');
        if (text.trim()) sections.push({ kind: 'text', title: 's.text', text });
        else notes.push('n.noText');
    }
    sections.push({
        kind: 'table',
        title: 's.files',
        columns: ['c.name', 'c.size'],
        rows: cap(files.map((f) => [f.name, String(u32(bytes, f.offset + 4))])),
    });
    return { format: 'Windows Help (WinHelp)', sections, notes };
}
