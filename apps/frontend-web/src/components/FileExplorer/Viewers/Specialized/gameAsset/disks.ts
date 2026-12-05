// Retro disk and tape images: the directory listing of each.
//   .d64 / .t64     Commodore 64 disk and tape (names in PETSCII)
//   .adf            Amiga OFS / FFS
//   .st .msa        Atari ST (MSA is run-length packed); FAT12
//   .d88 .fdi .hdm .dim .xdf   PC-88 / PC-98 / X68000; FAT12 or Human68k
//   .atr            Atari 8-bit (Atari DOS 2 directory)

import { cstr, fail, hasMagic, hex, view } from './binary';
import { looksLikeAtr, readBpb, type Bpb } from './sniff';

export interface DiskEntry { name: string; size?: number; kind: string }
export interface DiskListing {
    info: [string, string][];
    entries: DiskEntry[];
    /** A table beside the files (the tracks of a D88). */
    table?: { head: string[]; rows: string[][] };
    /** Rows that explain what is not listed (an unknown file system, a copy-protected disk). */
    note?: string;
}

const MAX_ENTRIES = 5000;

// ───────────────────────── Commodore 64 ─────────────────────────

/** PETSCII to text: letters, digits and punctuation as they are; graphics as a block. */
function petscii(b: Uint8Array, start: number, len: number): string {
    let s = '';
    for (let i = start; i < start + len && i < b.length; i++) {
        const c = b[i];
        if (c === 0xa0 || c === 0) break;
        if (c >= 0x41 && c <= 0x5a) s += String.fromCharCode(c);
        else if (c >= 0xc1 && c <= 0xda) s += String.fromCharCode(c - 0x80);
        else if (c >= 0x20 && c <= 0x5f) s += String.fromCharCode(c);
        else s += '▒';
    }
    return s;
}

const D64_TYPES = ['DEL', 'SEQ', 'PRG', 'USR', 'REL', 'CBM'];

export function parseD64(b: Uint8Array): DiskListing {
    const tracks = b.length >= 196608 ? 40 : 35;
    if (![174848, 175531, 196608, 197376].includes(b.length)) fail(`unusual D64 size (${b.length} bytes)`);
    const spt = (t: number) => (t <= 17 ? 21 : t <= 24 ? 19 : t <= 30 ? 18 : 17);
    const sector = (t: number, s: number): number => {
        let o = 0;
        for (let i = 1; i < t; i++) o += spt(i);
        return (o + s) * 256;
    };
    const bam = sector(18, 0);
    let free = 0;
    for (let t = 1; t <= 35; t++) if (t !== 18) free += b[bam + 4 * t];
    const entries: DiskEntry[] = [];
    let t = b[bam], s = b[bam + 1];
    const seen = new Set<number>();
    while (t >= 1 && t <= tracks && !seen.has(t * 64 + s) && entries.length < MAX_ENTRIES) {
        seen.add(t * 64 + s);
        const o = sector(t, s);
        if (o + 256 > b.length) break;
        for (let i = 0; i < 8; i++) {
            const e = o + i * 32;
            const type = b[e + 2];
            if (type === 0) continue;
            const blocks = b[e + 30] | (b[e + 31] << 8);
            entries.push({
                name: petscii(b, e + 5, 16),
                size: blocks * 254,
                kind: `${D64_TYPES[type & 7] ?? '?'}${type & 0x80 ? '' : '*'}${type & 0x40 ? '<' : ''}`,
            });
        }
        t = b[o]; s = b[o + 1];
    }
    return {
        info: [
            ['disk name', petscii(b, bam + 0x90, 16)], ['disk id', petscii(b, bam + 0xa2, 2)], ['DOS type', petscii(b, bam + 0xa5, 2)],
            ['tracks', String(tracks)], ['free blocks', String(free)],
        ],
        entries,
    };
}

export function parseT64(b: Uint8Array): DiskListing {
    if (!hasMagic(b, 'C64')) fail('not a T64 tape image');
    const v = view(b);
    const used = v.getUint16(36, true);
    const entries: DiskEntry[] = [];
    for (let i = 0; i < Math.min(used, v.getUint16(34, true), MAX_ENTRIES); i++) {
        const e = 64 + i * 32;
        if (e + 32 > b.length) break;
        if (b[e] === 0) continue;
        const start = v.getUint16(e + 2, true), end = v.getUint16(e + 4, true);
        entries.push({ name: petscii(b, e + 16, 16), size: Math.max(0, end - start), kind: `${D64_TYPES[b[e + 1] & 7] ?? 'PRG'} $${hex(start, 4)}` });
    }
    return { info: [['tape name', petscii(b, 40, 24).trimEnd()], ['signature', cstr(b, 0, 32)], ['entries', `${used}`]], entries };
}

// ───────────────────────── Amiga ─────────────────────────

export function parseAdf(b: Uint8Array): DiskListing {
    if (b.length !== 901120 && b.length !== 1802240) fail(`unusual ADF size (${b.length} bytes)`);
    const v = view(b);
    const dos = hasMagic(b, 'DOS');
    const flags = dos ? b[3] : 0;
    const info: [string, string][] = [
        ['size', `${b.length / 1024} KiB`], ['boot block', dos ? `DOS${flags}` : cstr(b, 0, 4) || 'none'],
        ['file system', dos ? `${flags & 1 ? 'FFS' : 'OFS'}${flags & 2 ? ' international' : ''}${flags & 4 ? ' dir-cache' : ''}` : 'not an AmigaDOS disk'],
    ];
    if (!dos) return { info, entries: [], note: 'notDos' };
    const rootBlock = b.length / 512 / 2;
    const rootAt = rootBlock * 512;
    const bstr = (o: number) => cstr(b, o + 1, Math.min(b[o], 30));
    info.push(['volume', bstr(rootAt + 432)]);
    const entries: DiskEntry[] = [];
    const visit = (block: number, prefix: string, depth: number) => {
        const o = block * 512;
        if (o + 512 > b.length || depth > 8) return;
        for (let i = 0; i < 72; i++) {
            let next = v.getUint32(o + 24 + i * 4, false);
            for (let guard = 0; next && guard < 2000 && entries.length < MAX_ENTRIES; guard++) {
                const eo = next * 512;
                if (next >= b.length / 512 || v.getUint32(eo, false) !== 2) break;
                const sec = v.getInt32(eo + 508, false);
                const name = prefix + bstr(eo + 432);
                if (sec === -3) entries.push({ name, size: v.getUint32(eo + 324, false), kind: 'file' });
                else if (sec === 2) { entries.push({ name: name + '/', kind: 'dir' }); visit(next, name + '/', depth + 1); }
                next = v.getUint32(eo + 496, false);
            }
        }
    };
    visit(rootBlock, '', 0);
    return { info, entries };
}

// ───────────────────────── FAT12 (PC / Atari ST / PC-98 / X68000) ─────────────────────────

const sjis = new TextDecoder('shift_jis');

/** Root directory and sub-directories of a FAT12 image. */
function fatListing(b: Uint8Array, p: Bpb): DiskEntry[] {
    const bs = p.bytesPerSector;
    const fatAt = p.reserved * bs;
    const rootAt = (p.reserved + p.fats * p.sectorsPerFat) * bs;
    const rootBytes = p.rootEntries * 32;
    const dataAt = rootAt + Math.ceil(rootBytes / bs) * bs;
    const clusterBytes = p.perCluster * bs;
    const fat = (c: number): number => {
        const o = fatAt + Math.floor(c * 1.5);
        if (o + 1 >= b.length) return 0xfff;
        const w = b[o] | (b[o + 1] << 8);
        return c & 1 ? w >> 4 : w & 0xfff;
    };
    const entries: DiskEntry[] = [];
    const readDir = (bytes: Uint8Array, prefix: string, depth: number) => {
        const v = view(bytes);
        for (let o = 0; o + 32 <= bytes.length && entries.length < MAX_ENTRIES; o += 32) {
            if (bytes[o] === 0) break;
            if (bytes[o] === 0xe5) continue;
            const attr = bytes[o + 11];
            if (attr === 0x0f || attr & 0x08) continue;
            let name = sjis.decode(bytes.subarray(o, o + 8)).trimEnd();
            if (p.human68k) name += sjis.decode(bytes.subarray(o + 12, o + 22).filter((c) => c !== 0)).trimEnd();
            const ext = sjis.decode(bytes.subarray(o + 8, o + 11)).trimEnd();
            if (name === '.' || name === '..') continue;
            const full = prefix + name + (ext ? '.' + ext : '');
            const cluster = v.getUint16(o + 26, true);
            if (attr & 0x10) {
                entries.push({ name: full + '/', kind: 'dir' });
                if (depth < 4 && cluster >= 2) {
                    const chunks: Uint8Array[] = [];
                    let c = cluster;
                    for (let g = 0; g < 64 && c >= 2 && c < 0xff0; g++) {
                        const at = dataAt + (c - 2) * clusterBytes;
                        if (at + clusterBytes > b.length) break;
                        chunks.push(b.subarray(at, at + clusterBytes));
                        c = fat(c);
                    }
                    const joined = new Uint8Array(chunks.reduce((n, x) => n + x.length, 0));
                    let at = 0;
                    for (const x of chunks) { joined.set(x, at); at += x.length; }
                    readDir(joined, full + '/', depth + 1);
                }
            } else {
                entries.push({ name: full, size: v.getUint32(o + 28, true), kind: attr & 1 ? 'read-only' : 'file' });
            }
        }
    };
    readDir(b.subarray(rootAt, Math.min(b.length, rootAt + rootBytes)), '', 0);
    return entries;
}

function fatDisk(b: Uint8Array, extra: [string, string][]): DiskListing {
    const p = readBpb(b);
    const info: [string, string][] = [...extra, ['size', `${b.length} bytes`]];
    if (!p) return { info, entries: [], note: 'noFat' };
    info.push(
        ['file system', p.human68k ? 'Human68k (FAT12)' : 'FAT12'], ['sector', `${p.bytesPerSector} bytes`], ['cluster', `${p.perCluster} sectors`],
        ['FAT copies', String(p.fats)], ['root entries', String(p.rootEntries)], ['media', `0x${hex(p.media, 2)}`],
    );
    return { info, entries: fatListing(b, p) };
}

export function parseAtariSt(b: Uint8Array): DiskListing {
    return fatDisk(b, [['boot sector', b[0] === 0x60 ? 'BRA.S (bootable code)' : `0x${hex(b[0], 2)}`]]);
}

/** MSA: a header, then each track as a length and either raw bytes or RLE (0xE5 byte count16). */
export function parseMsa(b: Uint8Array): DiskListing {
    if (b.length < 10 || b[0] !== 0x0e || b[1] !== 0x0f) fail('not an MSA image');
    const v = view(b);
    const spt = v.getUint16(2, false), sides = v.getUint16(4, false) + 1, first = v.getUint16(6, false), last = v.getUint16(8, false);
    if (spt < 1 || spt > 40 || last < first || last > 90 || sides > 2) fail('bad MSA header');
    const trackBytes = spt * 512;
    const img = new Uint8Array((last + 1) * sides * trackBytes);
    let p = 10;
    let at = first * sides * trackBytes;
    for (let t = first; t <= last; t++) {
        for (let side = 0; side < sides; side++) {
            if (p + 2 > b.length) fail('truncated MSA');
            const len = v.getUint16(p, false);
            p += 2;
            const end = Math.min(b.length, p + len);
            if (len === trackBytes) { img.set(b.subarray(p, end), at); }
            else {
                let o = at;
                for (let i = p; i < end && o < at + trackBytes;) {
                    if (b[i] === 0xe5 && i + 3 < end + 1) {
                        const cnt = (b[i + 2] << 8) | b[i + 3];
                        for (let k = 0; k < cnt && o < at + trackBytes; k++) img[o++] = b[i + 1];
                        i += 4;
                    } else img[o++] = b[i++];
                }
            }
            p = end;
            at += trackBytes;
        }
    }
    return fatDisk(img, [['tracks', `${first}-${last}`], ['sides', String(sides)], ['sectors per track', String(spt)]]);
}

/** PC-98 Anex86 FDI: a 4096-byte header (geometry) before the sector data. */
export function parseFdi(b: Uint8Array): DiskListing {
    if (hasMagic(b, 'FDI')) fail('ZX Spectrum FDI image (not a PC-98 disk)');
    if (b.length < 4096) fail('not a PC-98 FDI image');
    const v = view(b);
    const headerSize = v.getUint32(8, true), dataSize = v.getUint32(12, true);
    const sector = v.getUint32(16, true), sectors = v.getUint32(20, true), surfaces = v.getUint32(24, true), cylinders = v.getUint32(28, true);
    if (headerSize < 32 || headerSize > b.length) fail('bad FDI header');
    return fatDisk(b.subarray(headerSize, Math.min(b.length, headerSize + dataSize || b.length)), [
        ['geometry', `${cylinders} cyl x ${surfaces} heads x ${sectors} sectors x ${sector} bytes`],
    ]);
}

/** HDM: a bare PC-98 / X68000 2HD image (1,261,568 bytes). */
export function parseHdm(b: Uint8Array): DiskListing {
    return fatDisk(b, [['format', b.length === 1261568 ? '2HD 77 x 2 x 8 x 1024' : 'raw image']]);
}

/** X68000 XDF: a bare 2HD image; the boot sector says X68IPL for a Human68k disk. */
export function parseXdf(b: Uint8Array): DiskListing {
    return fatDisk(b, [['format', b.length === 1261568 ? '2HD 77 x 2 x 8 x 1024' : 'raw image'], ['boot sector', cstr(b, 2, 8) || `0x${hex(b[0], 2)}`]]);
}

/** DIM (Dim for X68000): a 256-byte header, then the tracks the header marks. Only the 2HD type is expanded. */
export function parseDim(b: Uint8Array): DiskListing {
    if (b.length < 256) fail('not a DIM image');
    const types = ['2HD', '2HS', '2HC', '2HDE', '', '', '', '', '', '2HQ'];
    const type = b[0];
    const info: [string, string][] = [['type', types[type] || `0x${hex(type, 2)}`]];
    if (type !== 0) return { info, entries: [], note: 'dimType' };
    const trackSize = 8 * 1024;
    const img = new Uint8Array(77 * 2 * trackSize);
    let p = 256;
    for (let t = 0; t < 154; t++) {
        if (b[1 + t] === 0) continue;
        img.set(b.subarray(p, Math.min(b.length, p + trackSize)), t * trackSize);
        p += trackSize;
    }
    return fatDisk(img, [['type', '2HD']]);
}

/** D88: the track table and sector headers; sectors are laid out in track order to find a FAT file system. */
export function parseD88(b: Uint8Array): DiskListing {
    if (b.length < 0x2b0) fail('not a D88 image');
    const v = view(b);
    const media = b[0x1b];
    const diskSize = v.getUint32(0x1c, true);
    const info: [string, string][] = [
        ['disk name', cstr(b, 0, 17)], ['media', ({ 0x00: '2D', 0x10: '2DD', 0x20: '2HD', 0x30: '1D', 0x40: '1DD' } as Record<number, string>)[media] ?? `0x${hex(media, 2)}`],
        ['write protect', b[0x1a] ? 'yes' : 'no'], ['image size', `${diskSize} bytes`],
    ];
    const sectors: { c: number; h: number; r: number; data: Uint8Array }[] = [];
    const trackRows: string[][] = [];
    let trackCount = 0;
    const sectorsPerTrack = new Set<number>();
    for (let t = 0; t < 164; t++) {
        let o = v.getUint32(0x20 + t * 4, true);
        if (!o || o >= b.length) continue;
        trackCount++;
        const n = o + 16 <= b.length ? v.getUint16(o + 4, true) : 0;
        sectorsPerTrack.add(n);
        if (trackRows.length < 400 && o + 16 <= b.length) trackRows.push([String(t), `${b[o]}/${b[o + 1]}`, String(n), String(128 << Math.min(b[o + 3], 6)), `R${b[o + 2]}`]);
        for (let i = 0; i < n && o + 16 <= b.length && sectors.length < 20000; i++) {
            const size = v.getUint16(o + 14, true);
            sectors.push({ c: b[o], h: b[o + 1], r: b[o + 2], data: b.subarray(o + 16, o + 16 + size) });
            o += 16 + size;
        }
    }
    info.push(['tracks', String(trackCount)], ['sectors', String(sectors.length)], ['sectors per track', [...sectorsPerTrack].join(', ')]);
    const total = sectors.reduce((n, s) => n + s.data.length, 0);
    const table = { head: ['track', 'C/H', 'sectors', 'sector size', 'first'], rows: trackRows };
    if (total === 0 || total > 4 * 1024 * 1024) return { info, entries: [], note: 'noFat', table };
    const ordered = [...sectors].sort((a, c) => (a.c - c.c) || (a.h - c.h) || (a.r - c.r));
    const img = new Uint8Array(total);
    let at = 0;
    for (const s of ordered) { img.set(s.data, at); at += s.data.length; }
    const listing = fatDisk(img, []);
    return { info: [...info, ...listing.info.filter(([k]) => k !== 'size')], entries: listing.entries, note: listing.note, table };
}

// ───────────────────────── Atari 8-bit ─────────────────────────

export function parseAtr(b: Uint8Array): DiskListing {
    if (!looksLikeAtr(b)) fail('not an ATR image');
    const v = view(b);
    const secSize = v.getUint16(4, true);
    const paragraphs = v.getUint16(2, true) | (b[6] << 16);
    const info: [string, string][] = [['sector size', `${secSize} bytes`], ['image size', `${paragraphs * 16} bytes`]];
    if (secSize !== 128 && secSize !== 256) fail(`unusual sector size ${secSize}`);
    const sectorAt = (n: number) => 16 + (n <= 3 ? (n - 1) * 128 : 3 * 128 + (n - 4) * secSize);
    const entries: DiskEntry[] = [];
    for (let s = 361; s <= 368; s++) {
        const o = sectorAt(s);
        if (o + 128 > b.length) break;
        for (let i = 0; i < 8; i++) {
            const e = o + i * 16;
            const flag = b[e];
            if (flag === 0) break;
            if (flag & 0x80 || !(flag & 0x40)) continue;
            const count = b[e + 1] | (b[e + 2] << 8);
            const name = cstr(b, e + 5, 8).trimEnd(), ext = cstr(b, e + 13, 3).trimEnd();
            entries.push({ name: name + (ext ? '.' + ext : ''), size: count * (secSize === 128 ? 125 : 253), kind: `${count} sectors${flag & 0x20 ? ', locked' : ''}` });
        }
    }
    return { info, entries, note: entries.length ? undefined : 'noDos2' };
}
