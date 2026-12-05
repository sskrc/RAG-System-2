import { cap, DocFormatError, sizeLabel, u16, u32, type DocInfo, type PictureItem, type Section } from './model';
import { utf16Runs } from './strings';

// OneNote. A `.one` section (MS-ONESTORE) is a revision store of property
// sets; the page text sits in it as UTF-16 strings and the pictures as whole
// PNG / JPEG files. Both are found by their own marks rather than by walking
// the object graph, so the text comes in file order with the page and section
// names mixed in. A `.onepkg` is a Cabinet (MS-CAB): its file list is read.

const MAX_PICTURES = 24;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const matchAt = (b: Uint8Array, at: number, sig: number[]): boolean => {
    for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
    return true;
};

function findPictures(b: Uint8Array): PictureItem[] {
    const items: PictureItem[] = [];
    for (let i = 0; i + 8 < b.length && items.length < MAX_PICTURES; i++) {
        if (b[i] === 0x89 && matchAt(b, i, PNG)) {
            let p = i + 8;
            let ok = false;
            while (p + 12 <= b.length && p - i < MAX_PICTURE_BYTES) {
                const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
                const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
                p += 12 + len;
                if (type === 'IEND') {
                    ok = true;
                    break;
                }
                if (!/^[A-Za-z]{4}$/.test(type)) break;
            }
            if (ok && p <= b.length) {
                items.push({ mime: 'image/png', bytes: b.slice(i, p), label: `PNG ${sizeLabel(p - i)}` });
                i = p - 1;
            }
        } else if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff && b[i + 3] >= 0xe0) {
            let end = -1;
            for (let p = i + 4; p + 1 < b.length && p - i < MAX_PICTURE_BYTES; p++) {
                if (b[p] === 0xff && b[p + 1] === 0xd9) {
                    end = p + 2;
                    break;
                }
            }
            if (end > 0 && end - i > 2048) {
                items.push({ mime: 'image/jpeg', bytes: b.slice(i, end), label: `JPEG ${sizeLabel(end - i)}` });
                i = end - 1;
            }
        }
    }
    return items;
}

const GUIDS: [number[], string][] = [
    [[0xe4, 0x52, 0x5c, 0x7b, 0x8c, 0xd8, 0xa7, 0x4d, 0xae, 0xb1, 0x53, 0x78, 0xd0, 0x29, 0x96, 0xd3], 'OneNote section (.one)'],
    [[0xa1, 0x2f, 0xff, 0x43, 0xd9, 0xef, 0x76, 0x4c, 0x9e, 0xe2, 0x10, 0xea, 0x57, 0x22, 0x76, 0x5f], 'OneNote table of contents (.onetoc2)'],
];

/** The marks a OneNote file starts with (a section or a notebook's table of contents). */
export const isOneNote = (head: Uint8Array): boolean => GUIDS.some(([g]) => matchAt(head, 0, g.slice(0, 8)));

export function openOneNote(bytes: Uint8Array): DocInfo {
    const kind = GUIDS.find(([g]) => matchAt(bytes, 0, g.slice(0, 8)));
    if (!kind) throw new DocFormatError('Not a OneNote file');
    const sections: Section[] = [{ kind: 'kv', title: 's.document', rows: [['k.size', sizeLabel(bytes.length)]] }];
    const runs = utf16Runs(bytes, 4).filter((r) => r.length < 4000 && !/^[0-9A-Fa-f{}-]{30,}$/.test(r));
    if (runs.length) sections.push({ kind: 'text', title: 's.text', text: runs.slice(0, 3000).join('\n') });
    const pictures = findPictures(bytes);
    if (pictures.length) sections.push({ kind: 'pictures', title: 's.pictures', items: pictures });
    return { format: kind[1], sections, notes: ['n.oneStrings'] };
}

const COMPRESSION = ['none', 'MSZIP', 'Quantum', 'LZX'];

export function openCab(bytes: Uint8Array): DocInfo {
    if (bytes.length < 36 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'MSCF') throw new DocFormatError('Not a Cabinet file');
    const filesAt = u32(bytes, 16);
    const folderCount = u16(bytes, 26);
    const fileCount = u16(bytes, 28);
    const flags = u16(bytes, 30);
    let p = 36;
    let folderReserve = 0;
    if (flags & 4) {
        folderReserve = bytes[p + 2];
        p += 4 + u16(bytes, p);
    }
    const skipZ = () => {
        while (p < bytes.length && bytes[p] !== 0) p++;
        p++;
    };
    if (flags & 1) {
        skipZ();
        skipZ();
    }
    if (flags & 2) {
        skipZ();
        skipZ();
    }
    const folders: string[] = [];
    for (let i = 0; i < Math.min(folderCount, 4096); i++) {
        folders.push(COMPRESSION[u16(bytes, p + 6) & 0xf] ?? '?');
        p += 8 + folderReserve;
    }
    const rows: string[][] = [];
    p = filesAt;
    for (let i = 0; i < fileCount && p + 16 < bytes.length && rows.length < 5000; i++) {
        const size = u32(bytes, p);
        const date = u16(bytes, p + 10);
        const time = u16(bytes, p + 12);
        let q = p + 16;
        let name = '';
        while (q < bytes.length && bytes[q] !== 0) name += String.fromCharCode(bytes[q++]);
        // Names are CP437/UTF-8; the OneNote package's are ASCII.
        const when = `${1980 + (date >> 9)}-${String((date >> 5) & 15).padStart(2, '0')}-${String(date & 31).padStart(2, '0')} ${String(time >> 11).padStart(2, '0')}:${String((time >> 5) & 63).padStart(2, '0')}`;
        rows.push([name, String(size), when, folders[u16(bytes, p + 8)] ?? '?']);
        p = q + 1;
    }
    return {
        format: 'OneNote package (Cabinet)',
        sections: [
            { kind: 'kv', title: 's.document', rows: [['k.size', sizeLabel(bytes.length)], ['k.files', String(fileCount)], ['k.folders', String(folderCount)]] },
            { kind: 'table', title: 's.files', columns: ['c.name', 'c.size', 'c.date', 'c.compression'], rows: cap(rows) },
        ],
        notes: ['n.cabListOnly'],
    };
}
