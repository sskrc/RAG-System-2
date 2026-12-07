// The zip files that hold a LEGO model: LDD's .lxf (IMAGE100.LXFML and IMAGE100.PNG) and
// BrickLink Studio's .io (model.ldr, a thumbnail). Studio protects its files with a password
// (zip encryption); those are not opened.

import { strFromU8, unzipSync } from 'fflate';
import type { LegoModel } from './model';
import { parseLdraw } from './ldraw';
import { parseLxfml } from './lxf';

export class LegoArchiveError extends Error {
    constructor(public code: 'NOT_ZIP' | 'ENCRYPTED' | 'NO_MODEL') {
        super(code);
    }
}

interface ZipEntry {
    name: string;
    encrypted: boolean;
}

/** The central directory: names and whether the entry is encrypted (flag bit 0, or AES method 99). */
function listEntries(bytes: Uint8Array): ZipEntry[] {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
        if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new LegoArchiveError('NOT_ZIP');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const out: ZipEntry[] = [];
    for (let i = 0; i < count && p + 46 <= bytes.length && v.getUint32(p, true) === 0x02014b50; i++) {
        const flags = v.getUint16(p + 8, true);
        const method = v.getUint16(p + 10, true);
        const nameLength = v.getUint16(p + 28, true);
        const extraLength = v.getUint16(p + 30, true);
        const commentLength = v.getUint16(p + 32, true);
        out.push({ name: strFromU8(bytes.subarray(p + 46, p + 46 + nameLength)), encrypted: (flags & 1) !== 0 || method === 99 });
        p += 46 + nameLength + extraLength + commentLength;
    }
    return out;
}

const MAX_ENTRY_BYTES = 128 * 1024 * 1024;

function extract(bytes: Uint8Array, wanted: ReadonlySet<string>): Map<string, Uint8Array> {
    const files = unzipSync(bytes, { filter: (f) => wanted.has(f.name) && f.originalSize <= MAX_ENTRY_BYTES });
    return new Map(Object.entries(files));
}

const topLevel = (name: string) => !name.includes('/');

/** LDD's .lxf. */
export function openLxf(bytes: Uint8Array, fileName: string): LegoModel {
    const entries = listEntries(bytes);
    const model = entries.find((e) => /\.lxfml$/i.test(e.name) && topLevel(e.name));
    if (!model) throw new LegoArchiveError('NO_MODEL');
    if (model.encrypted) throw new LegoArchiveError('ENCRYPTED');
    const png = entries.find((e) => /^image100\.png$/i.test(e.name)) ?? entries.find((e) => /\.png$/i.test(e.name) && topLevel(e.name));
    const files = extract(bytes, new Set([model.name, ...(png && !png.encrypted ? [png.name] : [])]));
    const xml = files.get(model.name);
    if (!xml) throw new LegoArchiveError('NO_MODEL');
    return parseLxfml(strFromU8(xml), png ? files.get(png.name) ?? null : null, fileName);
}

/** Studio's .io. */
export function openStudio(bytes: Uint8Array, fileName: string): LegoModel {
    const entries = listEntries(bytes);
    const ldr = (re: RegExp) => entries.find((e) => re.test(e.name));
    const model = ldr(/^modelv2\.ldr$/i) ?? ldr(/^model\.ldr$/i) ?? ldr(/\.(ldr|mpd)$/i);
    if (!model) throw new LegoArchiveError(entries.some((e) => e.encrypted) ? 'ENCRYPTED' : 'NO_MODEL');
    if (model.encrypted) throw new LegoArchiveError('ENCRYPTED');
    const png = entries.find((e) => /thumbnail.*\.png$/i.test(e.name) && !e.encrypted);
    const files = extract(bytes, new Set([model.name, ...(png ? [png.name] : [])]));
    const text = files.get(model.name);
    if (!text) throw new LegoArchiveError('NO_MODEL');
    const parsed = parseLdraw(strFromU8(text), fileName.replace(/\.io$/i, '.ldr'));
    return { ...parsed, picture: png ? files.get(png.name) ?? null : null };
}
