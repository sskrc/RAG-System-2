// A reader for OLE / Compound File Binary containers ([MS-CFB]): the directory
// tree and the streams in it, from the bytes of the whole file. Shared by the
// viewers whose format lives inside one (Olympus .oib today; the
// Office-era thumbnails, AAF and JTD readers use the same one).
//
// Only reads. Every count and every sector number in the file is bounded by
// the file's own length, and a chain that loops is cut, so a damaged or
// hostile container ends in a CfbError instead of a hang.

export class CfbError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CfbError';
    }
}

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const MAX_REGULAR = 0xfffffffa;
const NO_STREAM = 0xffffffff;

/** The 8 byte mark every compound file starts with. */
export function isCfb(head: Uint8Array): boolean {
    if (head.length < 8) return false;
    for (let i = 0; i < 8; i++) if (head[i] !== SIGNATURE[i]) return false;
    return true;
}

export type CfbEntryKind = 'root' | 'storage' | 'stream';

export interface CfbEntry {
    /** The name as stored (UTF-16 in the file). */
    name: string;
    /** Names from the root's children down, joined with `/` (the root itself is ''). */
    path: string;
    kind: CfbEntryKind;
    /** Bytes in a stream. */
    size: number;
    /** The 16 bytes of the entry's class id, as 32 hex digits ('' when all zero). */
    clsid: string;
    /** Where the stream starts (a sector, or a mini sector for a small stream). */
    start: number;
}

export interface CfbFile {
    entries: CfbEntry[];
    /** The bytes of a stream. A stream larger than `maxBytes` is refused. */
    read(entry: CfbEntry, maxBytes?: number): Uint8Array;
    /** The stream at `path` (case-insensitive, `/` separated), or null. */
    find(path: string): CfbEntry | null;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const hexOf = (b: Uint8Array, o: number, n: number) => {
    let s = '';
    let any = false;
    for (let i = 0; i < n; i++) {
        any = any || b[o + i] !== 0;
        s += b[o + i].toString(16).padStart(2, '0');
    }
    return any ? s : '';
};

export function parseCfb(bytes: Uint8Array): CfbFile {
    if (!isCfb(bytes) || bytes.length < 512) throw new CfbError('Not a compound file');
    const major = u16(bytes, 26);
    const shift = u16(bytes, 30);
    const miniShift = u16(bytes, 32);
    if ((major !== 3 && major !== 4) || (shift !== 9 && shift !== 12) || miniShift !== 6) throw new CfbError('Unsupported compound file version');
    const sectorSize = 1 << shift;
    const miniSize = 1 << miniShift;
    const sectorCount = Math.max(0, Math.floor((bytes.length - sectorSize) / sectorSize) + 1);
    const sectorAt = (id: number): Uint8Array => {
        const start = (id + 1) * sectorSize;
        if (id >= sectorCount || start >= bytes.length) throw new CfbError('Sector outside the file');
        return bytes.subarray(start, Math.min(bytes.length, start + sectorSize));
    };

    // FAT: the sectors named by the header's DIFAT, then by the DIFAT chain.
    const fatSectors: number[] = [];
    const numFat = u32(bytes, 44);
    for (let i = 0; i < 109 && fatSectors.length < numFat; i++) {
        const id = u32(bytes, 76 + i * 4);
        if (id <= MAX_REGULAR) fatSectors.push(id);
    }
    let difat = u32(bytes, 68);
    for (let guard = 0; difat <= MAX_REGULAR && fatSectors.length < numFat && guard < sectorCount; guard++) {
        const s = sectorAt(difat);
        const per = sectorSize / 4 - 1;
        for (let i = 0; i < per && fatSectors.length < numFat; i++) {
            const id = u32(s, i * 4);
            if (id <= MAX_REGULAR) fatSectors.push(id);
        }
        difat = u32(s, per * 4);
    }
    const perSector = sectorSize / 4;
    const fat = new Uint32Array(fatSectors.length * perSector);
    fatSectors.forEach((id, n) => {
        const s = sectorAt(id);
        for (let i = 0; i < perSector; i++) fat[n * perSector + i] = u32(s, i * 4);
    });

    const chain = (first: number, table: Uint32Array): number[] => {
        const out: number[] = [];
        let id = first;
        while (id <= MAX_REGULAR) {
            if (id >= table.length || out.length > sectorCount) throw new CfbError('Broken sector chain');
            out.push(id);
            id = table[id];
        }
        return out;
    };
    const readChain = (first: number, size: number, maxBytes: number): Uint8Array => {
        if (size > maxBytes) throw new CfbError('Stream too large');
        const ids = chain(first, fat);
        const out = new Uint8Array(size);
        let at = 0;
        for (const id of ids) {
            if (at >= size) break;
            const s = sectorAt(id);
            const n = Math.min(s.length, size - at);
            out.set(s.subarray(0, n), at);
            at += n;
        }
        if (at < size) throw new CfbError('Stream shorter than its size');
        return out;
    };

    // Directory.
    const dirIds = chain(u32(bytes, 48), fat);
    const dir = new Uint8Array(dirIds.length * sectorSize);
    dirIds.forEach((id, n) => dir.set(sectorAt(id), n * sectorSize));
    const count = Math.floor(dir.length / 128);
    interface Raw { name: string; kind: number; left: number; right: number; child: number; size: number; start: number; clsid: string }
    const raws: Raw[] = [];
    for (let i = 0; i < count; i++) {
        const o = i * 128;
        const nameLen = Math.min(64, Math.max(0, u16(dir, o + 64) - 2));
        let name = '';
        for (let k = 0; k + 1 < nameLen; k += 2) name += String.fromCharCode(u16(dir, o + k));
        const lo = u32(dir, o + 120);
        raws.push({
            name, kind: dir[o + 66], left: u32(dir, o + 68), right: u32(dir, o + 72), child: u32(dir, o + 76),
            size: major === 4 ? lo + u32(dir, o + 124) * 4294967296 : lo, start: u32(dir, o + 116), clsid: hexOf(dir, o + 80, 16),
        });
    }
    if (raws.length === 0 || raws[0].kind !== 5) throw new CfbError('No root entry');

    const entries: CfbEntry[] = [];
    const seen = new Set<number>();
    const walk = (index: number, parentPath: string, stack: number[]) => {
        // An in-order walk of the sibling tree without recursion on `left`/`right` depth beyond the entry count.
        const todo: number[] = [index];
        const sibs: number[] = [];
        while (todo.length) {
            const i = todo.pop()!;
            if (i === NO_STREAM || i >= raws.length || seen.has(i)) continue;
            seen.add(i);
            sibs.push(i);
            todo.push(raws[i].left, raws[i].right);
        }
        for (const i of sibs) {
            const r = raws[i];
            if (r.kind !== 1 && r.kind !== 2) continue;
            const path = parentPath ? `${parentPath}/${r.name}` : r.name;
            entries.push({ name: r.name, path, kind: r.kind === 1 ? 'storage' : 'stream', size: r.size, clsid: r.clsid, start: r.start });
            if (r.kind === 1 && stack.length < 64) walk(r.child, path, [...stack, i]);
        }
    };
    seen.add(0);
    walk(raws[0].child, '', [0]);
    const root = raws[0];
    entries.unshift({ name: root.name, path: '', kind: 'root', size: root.size, clsid: root.clsid, start: root.start });

    // Mini stream (small streams) is a stream of the root, cut in 64 byte pieces.
    const cutoff = u32(bytes, 56) || 4096;
    let miniFat: Uint32Array | null = null;
    let miniStream: Uint8Array | null = null;
    const loadMini = () => {
        if (miniFat && miniStream) return;
        const ids = chain(u32(bytes, 60), fat);
        const table = new Uint32Array(ids.length * perSector);
        ids.forEach((id, n) => {
            const s = sectorAt(id);
            for (let i = 0; i < perSector; i++) table[n * perSector + i] = u32(s, i * 4);
        });
        miniFat = table;
        miniStream = readChain(root.start, root.size, bytes.length);
    };

    const read = (entry: CfbEntry, maxBytes = 1024 * 1024 * 1024): Uint8Array => {
        if (entry.kind === 'storage') throw new CfbError('Not a stream');
        if (entry.size === 0) return new Uint8Array(0);
        if (entry.kind === 'root' || entry.size >= cutoff) return readChain(entry.start, entry.size, maxBytes);
        if (entry.size > maxBytes) throw new CfbError('Stream too large');
        loadMini();
        const ids = chain(entry.start, miniFat!);
        const out = new Uint8Array(entry.size);
        let at = 0;
        for (const id of ids) {
            if (at >= entry.size) break;
            const start = id * miniSize;
            if (start >= miniStream!.length) throw new CfbError('Mini sector outside the mini stream');
            const part = miniStream!.subarray(start, Math.min(miniStream!.length, start + miniSize));
            const n = Math.min(part.length, entry.size - at);
            out.set(part.subarray(0, n), at);
            at += n;
        }
        if (at < entry.size) throw new CfbError('Stream shorter than its size');
        return out;
    };

    const byPath = new Map(entries.map((e) => [e.path.toLowerCase(), e]));
    return {
        entries,
        read,
        find: (path) => byPath.get(path.replace(/^\/+/, '').toLowerCase()) ?? null,
    };
}
