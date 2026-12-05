// A zip's central directory (the list of entries) and single entries read
// out of it: Quake 3 / id Tech .pk3 and BizHawk .bk2 are zips.

import { fail, inflateCapped, view, type Io } from './binary';

export interface ZipEntry { name: string; size: number; packed: number; method: number; crc: number; localOffset: number }

const MAX_ENTRIES = 200_000;

/** Entries of the zip `io`, read from the end of the file (the central directory). */
export async function listZip(io: Io): Promise<ZipEntry[]> {
    const tailStart = Math.max(0, io.size - (22 + 65535));
    const tail = await io.read(tailStart, io.size);
    const tv = view(tail);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (tv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    }
    if (e < 0) fail('not a zip (no end-of-central-directory record)');
    let count = tv.getUint16(e + 10, true);
    let cdSize = tv.getUint32(e + 12, true);
    let cdAt = tv.getUint32(e + 16, true);
    if (cdAt === 0xffffffff || count === 0xffff) {
        // zip64: the locator sits just before the end record.
        const loc = e - 20;
        if (loc >= 0 && tv.getUint32(loc, true) === 0x07064b50) {
            const rec = Number(tv.getBigUint64(loc + 8, true));
            const z = await io.read(rec, rec + 56);
            const zv = view(z);
            if (zv.getUint32(0, true) === 0x06064b50) {
                count = Number(zv.getBigUint64(32, true));
                cdSize = Number(zv.getBigUint64(40, true));
                cdAt = Number(zv.getBigUint64(48, true));
            }
        }
    }
    if (cdSize > 256 * 1024 * 1024 || cdAt + cdSize > io.size) fail('the central directory lies beyond the file');
    const cd = await io.read(cdAt, cdAt + cdSize);
    const v = view(cd);
    const out: ZipEntry[] = [];
    let p = 0;
    const dec = new TextDecoder('utf-8');
    while (p + 46 <= cd.length && out.length < Math.min(count || MAX_ENTRIES, MAX_ENTRIES) && v.getUint32(p, true) === 0x02014b50) {
        const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
        out.push({
            name: dec.decode(cd.subarray(p + 46, p + 46 + nameLen)),
            method: v.getUint16(p + 10, true),
            crc: v.getUint32(p + 16, true),
            packed: v.getUint32(p + 20, true),
            size: v.getUint32(p + 24, true),
            localOffset: v.getUint32(p + 42, true),
        });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

/** One entry's bytes (stored or deflated), refused past `limit`. */
export async function readZipEntry(io: Io, entry: ZipEntry, limit: number): Promise<Uint8Array> {
    if (entry.size > limit) fail(`${entry.name} is larger than ${limit} bytes`);
    const lh = await io.read(entry.localOffset, entry.localOffset + 30);
    const lv = view(lh);
    if (lv.getUint32(0, true) !== 0x04034b50) fail('bad local header');
    const start = entry.localOffset + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    const data = await io.read(start, start + entry.packed);
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflateCapped(data, 'deflate', limit);
    return fail(`unsupported zip method ${entry.method}`);
}
