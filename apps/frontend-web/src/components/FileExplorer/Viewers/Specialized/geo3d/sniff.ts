// The looks the registry takes before a file goes to the map: kept apart from
// the readers so the first page load does not carry their libraries.

const SQLITE_MAGIC = 'SQLite format 3\0';
const GPKG_APP_IDS = new Set([0x47504b47, 0x47503130, 0x47503131]);
const TIFF_GEOTAGS = [33550, 33922, 34264, 34735];

/** SQLite whose application_id says GeoPackage ("GPKG", "GP10", "GP11"). */
export function looksLikeGpkg(head: Uint8Array): boolean {
    if (head.length < 72) return false;
    for (let i = 0; i < SQLITE_MAGIC.length; i++) if (head[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
    return GPKG_APP_IDS.has(new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(68, false));
}

/** `PMTiles` and the spec version 3. */
export const looksLikePmtiles = (head: Uint8Array): boolean =>
    head.length >= 8 && String.fromCharCode(...head.subarray(0, 7)) === 'PMTiles' && head[7] === 3;

/** `0x1a`, a length, then the first layer's name field (`0x0a`, length, ASCII name). */
export function looksLikeMvt(head: Uint8Array): boolean {
    if (head.length < 8 || head[0] !== 0x1a) return false;
    let p = 1;
    let len = 0;
    for (let shift = 0; p < head.length && shift < 35; shift += 7) {
        const b = head[p++];
        len |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
    }
    if (len < 4 || head[p] !== 0x0a) return false;
    const nameLen = head[p + 1];
    if (nameLen === 0 || nameLen > 100 || nameLen + 2 > len) return false;
    for (let i = 0; i < nameLen; i++) {
        const c = head[p + 2 + i];
        if (c === undefined || c < 0x20 || c > 0x7e) return false;
    }
    return true;
}

/**
 * A classic TIFF or BigTIFF whose first directory has GeoTIFF tags. Only a
 * directory inside the head is seen: one after the pixel data (a file not
 * written for streaming) opens as an ordinary image.
 */
export function looksLikeGeoTiff(head: Uint8Array): boolean {
    if (head.length < 16) return false;
    const le = head[0] === 0x49 && head[1] === 0x49;
    if (!le && !(head[0] === 0x4d && head[1] === 0x4d)) return false;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const magic = dv.getUint16(2, le);
    let count: number; let entry: number; let at: number;
    if (magic === 42) {
        const ifd = dv.getUint32(4, le);
        if (ifd + 2 > head.length) return false;
        count = dv.getUint16(ifd, le); entry = 12; at = ifd + 2;
    } else if (magic === 43) {
        const ifd = Number(dv.getBigUint64(8, le));
        if (ifd + 8 > head.length) return false;
        count = Number(dv.getBigUint64(ifd, le)); entry = 20; at = ifd + 8;
    } else return false;
    for (let i = 0; i < count && at + entry * (i + 1) <= head.length; i++) {
        if (TIFF_GEOTAGS.includes(dv.getUint16(at + entry * i, le))) return true;
    }
    return false;
}
