// ROM and disc headers of the systems the in-browser emulator has no core for (the ones it has go
// to the emulator): Nintendo DS, 3DS (cartridge dump and CIA), Switch (NSP and XCI), GameCube and
// Wii (GCM, WBFS, RVZ), and the Virtual Boy. A header says the title, the ID, the region, the sizes;
// the DS and 3DS also carry their icon.

import { cstr, fail, hex, sizeText, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GamePicture, GameReport, GameSection, Pixels } from './types';

const sjis = (b: Uint8Array): string => {
    const end = b.indexOf(0);
    try { return new TextDecoder('shift_jis').decode(end < 0 ? b : b.subarray(0, end)).trim(); } catch { return cstr(b); }
};
const utf16 = (b: Uint8Array): string => new TextDecoder('utf-16le').decode(b).replace(/\0.*$/s, '').trim();

const REGIONS: Record<string, string> = { J: 'Japan', E: 'USA', P: 'Europe', X: 'Europe', Y: 'Europe', D: 'Germany', F: 'France', I: 'Italy', S: 'Spain', U: 'Australia', K: 'Korea', W: 'Taiwan', C: 'China', H: 'Netherlands', R: 'Russia', O: 'International' };
const region = (id: string): string => REGIONS[id[3] ?? ''] ?? '';

const rgb555 = (v: number): [number, number, number] => [((v & 31) << 3) | ((v & 31) >> 2), (((v >> 5) & 31) << 3) | (((v >> 5) & 31) >> 2), (((v >> 10) & 31) << 3) | (((v >> 10) & 31) >> 2)];
const rgb565 = (v: number): [number, number, number] => [((v >> 11) << 3) | (v >> 13), (((v >> 5) & 63) << 2) | (((v >> 5) & 63) >> 4), ((v & 31) << 3) | ((v & 31) >> 2)];

const blank = (w: number, h: number): Pixels => ({ width: w, height: h, rgba: new Uint8ClampedArray(w * h * 4) });
const put = (px: Pixels, x: number, y: number, c: [number, number, number], alpha = 255): void => {
    const o = (y * px.width + x) * 4;
    px.rgba[o] = c[0]; px.rgba[o + 1] = c[1]; px.rgba[o + 2] = c[2]; px.rgba[o + 3] = alpha;
};

// ---- Nintendo DS -----------------------------------------------------------

const DS_LANGUAGES = ['Japanese', 'English', 'French', 'German', 'Italian', 'Spanish'];

export async function describeNds(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x200);
    if (h.length < 0x200) fail('header cut short');
    const d = view(h);
    const title = cstr(h, 0, 12), code = cstr(h, 0x0c, 4), maker = cstr(h, 0x10, 2);
    if (d.getUint16(0x15c, true) !== 0xcf56 && !/^[A-Z0-9]{4}$/.test(code)) fail('not a Nintendo DS ROM');
    const unit = h[0x12];
    const info: [string, string | number][] = [
        ['title', title], ['game code', code], ['maker code', maker], ['region', region(code)], ['system', unit === 0 ? 'Nintendo DS' : unit === 2 ? 'Nintendo DS and DSi' : unit === 3 ? 'Nintendo DSi' : `unit code ${unit}`],
        ['version', h[0x1e]], ['ROM size', sizeText(d.getUint32(0x80, true))], ['file size', sizeText(io.size)], ['capacity', sizeText(131072 << h[0x14])],
        ['logo checksum', d.getUint16(0x15c, true) === 0xcf56 ? 'valid' : 'does not match'],
    ];
    const sections: GameSection[] = [kv(undefined, info)];
    const pictures: GamePicture[] = [];
    const bannerAt = d.getUint32(0x68, true);
    if (bannerAt > 0 && bannerAt + 0xa00 <= io.size) {
        const b = await io.read(bannerAt, bannerAt + 0xa00);
        const bd = view(b);
        const px = blank(32, 32);
        for (let i = 0; i < 1024; i++) {
            const tile = i >> 6, within = i & 63;
            const x = (tile & 3) * 8 + (within & 7), y = (tile >> 2) * 8 + (within >> 3);
            const byte = b[0x20 + (i >> 1)];
            const idx = i & 1 ? byte >> 4 : byte & 15;
            if (idx) put(px, x, y, rgb555(bd.getUint16(0x220 + idx * 2, true)));
        }
        pictures.push({ caption: 'icon', pixels: px });
        const titles: string[][] = [];
        for (let l = 0; l < 6; l++) { const t = utf16(b.subarray(0x240 + l * 0x100, 0x340 + l * 0x100)); if (t) titles.push([DS_LANGUAGES[l], t.replace(/\n/g, ' / ')]); }
        sections.unshift({ kind: 'pictures', pictures });
        if (titles.length) sections.push(table('banner titles', ['language', 'title'], titles));
    }
    return { summary: `${title} · ${code}`, sections };
}

// ---- Nintendo 3DS ----------------------------------------------------------

const N3DS_LANGUAGES = ['Japanese', 'English', 'French', 'German', 'Italian', 'Spanish', 'Simplified Chinese', 'Korean', 'Dutch', 'Portuguese', 'Russian', 'Traditional Chinese'];

/** The 48 x 48 icon and the titles of an SMDH. */
function readSmdh(b: Uint8Array): { pictures: GamePicture[]; titles: string[][] } | null {
    if (b.length < 0x36c0 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'SMDH') return null;
    const d = view(b);
    const px = blank(48, 48);
    for (let t = 0; t < 36; t++) {
        for (let m = 0; m < 64; m++) {
            const x = (m & 1) | ((m >> 1) & 2) | ((m >> 2) & 4), y = ((m >> 1) & 1) | ((m >> 2) & 2) | ((m >> 3) & 4);
            put(px, (t % 6) * 8 + x, Math.floor(t / 6) * 8 + y, rgb565(d.getUint16(0x24c0 + (t * 64 + m) * 2, true)));
        }
    }
    const titles: string[][] = [];
    for (let l = 0; l < 12; l++) {
        const o = 8 + l * 0x200;
        const short = utf16(b.subarray(o, o + 0x80)), long = utf16(b.subarray(o + 0x80, o + 0x180)), pub = utf16(b.subarray(o + 0x180, o + 0x200));
        if (short || long) titles.push([N3DS_LANGUAGES[l], (long || short).replace(/\n/g, ' / '), pub]);
    }
    return { pictures: [{ caption: 'icon', pixels: px }], titles };
}

const smdhSections = (s: ReturnType<typeof readSmdh>): GameSection[] => (s ? [{ kind: 'pictures', pictures: s.pictures } as GameSection, table('titles', ['language', 'title', 'publisher'], s.titles)] : []);

export async function describe3dsCart(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x200);
    if (String.fromCharCode(h[0x100], h[0x101], h[0x102], h[0x103]) !== 'NCSD') fail('not a 3DS cartridge image');
    const d = view(h);
    const units = d.getUint32(0x104, true);
    const media = d.getBigUint64(0x108, true);
    const parts: string[][] = [];
    const names = ['executable content', 'e-manual', 'download play', '', '', '', 'new 3DS update', 'update'];
    for (let i = 0; i < 8; i++) { const off = d.getUint32(0x120 + i * 8, true), len = d.getUint32(0x124 + i * 8, true); if (len) parts.push([String(i), names[i] || '', `0x${hex(off * 0x200)}`, sizeText(len * 0x200)]); }
    const info: [string, string | number][] = [['format', 'Nintendo 3DS cartridge (NCSD)'], ['image size', sizeText(units * 0x200)], ['media id', `0x${media.toString(16).padStart(16, '0')}`], ['file size', sizeText(io.size)]];
    const sections: GameSection[] = [];
    let note: string | undefined;
    let product = '';
    const base = d.getUint32(0x120, true) * 0x200;
    if (base > 0 && base + 0x200 <= io.size) {
        const n = await io.read(base, base + 0x200);
        const nd = view(n);
        if (String.fromCharCode(n[0x100], n[0x101], n[0x102], n[0x103]) === 'NCCH') {
            product = cstr(n, 0x150, 16);
            info.push(['program id', `0x${nd.getBigUint64(0x118, true).toString(16).padStart(16, '0')}`], ['product code', product], ['maker code', cstr(n, 0x110, 2)]);
            const noCrypto = (n[0x18f] & 4) !== 0;
            info.push(['content encryption', noCrypto ? 'none' : 'encrypted']);
            const exefs = nd.getUint32(0x1a0, true) * 0x200;
            if (noCrypto && exefs > 0 && base + exefs + 0x200 <= io.size) {
                const e = await io.read(base + exefs, base + exefs + 0x200);
                const ed = view(e);
                for (let i = 0; i < 10; i++) {
                    if (cstr(e, i * 16, 8) !== 'icon') continue;
                    const off = ed.getUint32(i * 16 + 8, true), size = ed.getUint32(i * 16 + 12, true);
                    const smdh = readSmdh(await io.read(base + exefs + 0x200 + off, base + exefs + 0x200 + off + Math.min(size, 0x3800)));
                    sections.push(...smdhSections(smdh));
                }
            } else if (!noCrypto) note = 'n3dsEncrypted';
        }
    }
    sections.unshift(kv(undefined, info));
    sections.push(table('partitions', ['#', 'kind', 'offset', 'size'], parts));
    return { summary: product ? `3DS · ${product}` : '3DS', sections, note };
}

const align64 = (n: number): number => Math.ceil(n / 64) * 64;
const CIA_CATEGORY: Record<number, string> = { 0x0000: 'application', 0x0001: 'system', 0x0002: 'demo', 0x000e: 'patch', 0x0010: 'system application', 0x008c: 'DLC' };

export async function describeCia(io: Io): Promise<GameReport> {
    const h = view(await io.read(0, 0x20));
    const headerSize = h.getUint32(0, true);
    if (headerSize !== 0x2020) fail('not a CIA file');
    const cert = h.getUint32(8, true), ticket = h.getUint32(12, true), tmd = h.getUint32(16, true), meta = h.getUint32(20, true), content = Number(h.getBigUint64(0x18, true));
    const certAt = align64(headerSize), ticketAt = certAt + align64(cert), tmdAt = ticketAt + align64(ticket), contentAt = tmdAt + align64(tmd), metaAt = contentAt + align64(content);
    const info: [string, string | number][] = [['format', 'CIA (CTR importable archive)'], ['type', h.getUint16(4, true)], ['version', h.getUint16(6, true)], ['certificate chain', sizeText(cert)], ['ticket', sizeText(ticket)], ['title metadata', sizeText(tmd)], ['content', sizeText(content)], ['meta', sizeText(meta)], ['file size', sizeText(io.size)]];
    if (tmd >= 0xa4 && tmdAt + tmd <= io.size) {
        const t = await io.read(tmdAt, tmdAt + Math.min(tmd, 0x400));
        const td = view(t);
        const sig = td.getUint32(0);
        const sigSize = sig === 0x010000 || sig === 0x010003 ? 0x200 + 0x3c : sig === 0x010001 || sig === 0x010004 ? 0x100 + 0x3c : 0x3c + 0x40;
        const o = 4 + sigSize;
        if (o + 0xa0 <= t.length) {
            const id = td.getBigUint64(o + 0x4c);
            info.push(['title id', `0x${id.toString(16).padStart(16, '0')}`], ['title version', td.getUint16(o + 0x9c)], ['category', CIA_CATEGORY[Number(id >> 32n) & 0xffff] ?? '']);
        }
    }
    const sections: GameSection[] = [];
    if (meta === 0x3ac0 && metaAt + meta <= io.size) sections.push(...smdhSections(readSmdh(await io.read(metaAt + 0x400, metaAt + meta))));
    sections.unshift(kv(undefined, info));
    return { summary: 'CIA', sections };
}

// ---- Nintendo Switch -------------------------------------------------------

interface Pfs { files: { name: string; offset: number; size: number }[]; dataAt: number }

/** PFS0 (`.nsp`) and HFS0 (an `.xci` partition): a file count, a string table and the entries. */
async function readPartition(io: Io, at: number, magic: 'PFS0' | 'HFS0'): Promise<Pfs> {
    const h = await io.read(at, at + 16);
    if (String.fromCharCode(h[0], h[1], h[2], h[3]) !== magic) fail(`not a ${magic} header`);
    const d = view(h);
    const count = d.getUint32(4, true), strSize = d.getUint32(8, true);
    const entry = magic === 'PFS0' ? 24 : 64;
    if (count > 100000 || strSize > 16 * 1024 * 1024) fail('corrupt partition header');
    const body = await io.read(at + 16, at + 16 + count * entry + strSize);
    const bd = view(body);
    const files: Pfs['files'] = [];
    for (let i = 0; i < count; i++) {
        const o = i * entry;
        const nameAt = bd.getUint32(o + 16, true);
        files.push({ offset: Number(bd.getBigUint64(o, true)), size: Number(bd.getBigUint64(o + 8, true)), name: cstr(body, count * entry + nameAt, 256) });
    }
    return { files, dataAt: at + 16 + count * entry + strSize };
}

export async function describeNsp(io: Io): Promise<GameReport> {
    const pfs = await readPartition(io, 0, 'PFS0');
    const ticket = pfs.files.find((f) => f.name.endsWith('.tik'));
    const info: [string, string | number][] = [['format', 'Nintendo Switch package (PFS0)'], ['files', pfs.files.length], ['file size', sizeText(io.size)], ['title id (from the ticket name)', ticket && /^[0-9a-f]{16}/i.test(ticket.name) ? ticket.name.slice(0, 16) : '']];
    return { summary: `NSP · ${pfs.files.length} files`, sections: [kv(undefined, info), table('files', ['name', 'size'], pfs.files.map((f) => [f.name, sizeText(f.size)]))] };
}

const XCI_SIZES: Record<number, string> = { 0xfa: '1 GB', 0xf8: '2 GB', 0xf0: '4 GB', 0xe0: '8 GB', 0xe1: '16 GB', 0xe2: '32 GB' };

export async function describeXci(io: Io): Promise<GameReport> {
    const h = await io.read(0x100, 0x200);
    if (String.fromCharCode(h[0], h[1], h[2], h[3]) !== 'HEAD') fail('not an XCI image');
    const d = view(h);
    const hfs = Number(d.getBigUint64(0x38, true));
    const sections: GameSection[] = [kv(undefined, [['format', 'Nintendo Switch game card image (XCI)'], ['cartridge size', XCI_SIZES[h[0x0d]] ?? `0x${hex(h[0x0d], 2)}`], ['package id', `0x${d.getBigUint64(0x10, true).toString(16)}`], ['valid data ends at', sizeText(d.getUint32(0x18, true) * 0x200)], ['file size', sizeText(io.size)]])];
    if (hfs > 0 && hfs < io.size) {
        const root = await readPartition(io, hfs, 'HFS0');
        const rows: string[][] = [];
        for (const part of root.files) {
            try {
                const sub = await readPartition(io, root.dataAt + part.offset, 'HFS0');
                for (const f of sub.files) rows.push([part.name, f.name, sizeText(f.size)]);
            } catch { rows.push([part.name, '', sizeText(part.size)]); }
        }
        sections.push(table('partitions', ['partition', 'file', 'size'], rows));
    }
    return { summary: 'XCI', sections };
}

// ---- GameCube and Wii discs ------------------------------------------------

const discInfo = (h: Uint8Array): [string, string | number][] => {
    const id = cstr(h, 0, 6);
    const d = view(h);
    const wii = d.getUint32(0x18) === 0x5d1c9ea3, gc = d.getUint32(0x1c) === 0xc2339f3d;
    return [['game id', id], ['title', sjis(h.subarray(0x20, 0x60))], ['system', wii ? 'Wii' : gc ? 'GameCube' : 'unknown'], ['region', region(id)], ['maker code', id.slice(4, 6)], ['disc number', h[6] + 1], ['version', h[7]]];
};

export async function describeGcm(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x440);
    const d = view(h);
    if (d.getUint32(0x1c) !== 0xc2339f3d && d.getUint32(0x18) !== 0x5d1c9ea3) fail('no GameCube or Wii disc header');
    const info = discInfo(h);
    return { summary: `${info[1][1]} · ${info[0][1]}`, sections: [kv(undefined, [...info, ['file size', sizeText(io.size)]])] };
}

export async function describeWbfs(io: Io): Promise<GameReport> {
    const h = await io.read(0, 16);
    if (String.fromCharCode(h[0], h[1], h[2], h[3]) !== 'WBFS') fail('not a WBFS image');
    const d = view(h);
    const sector = 1 << h[8], total = d.getUint32(4) * sector;
    const disc = await io.read(sector, sector + 0x100);
    const info = discInfo(disc);
    return { summary: `${info[1][1]} · ${info[0][1]}`, sections: [kv(undefined, [['format', 'WBFS'], ...info, ['image size', sizeText(total)], ['sector size', sizeText(sector)], ['file size', sizeText(io.size)]])] };
}

const RVZ_COMPRESSION = ['none', 'purge', 'bzip2', 'LZMA', 'LZMA2', 'Zstandard'];

export async function describeRvz(io: Io): Promise<GameReport> {
    const h = await io.read(0, 0x58 + 0x80);
    const magic = String.fromCharCode(h[0], h[1], h[2]);
    if ((magic !== 'RVZ' && magic !== 'WIA') || h[3] !== 1) fail('not an RVZ or WIA image');
    const d = view(h);
    const info = discInfo(h.subarray(0x58, 0x58 + 0x80));
    const type = d.getUint32(0x48);
    return {
        summary: `${info[1][1]} · ${info[0][1]}`,
        sections: [kv(undefined, [['format', magic === 'RVZ' ? 'RVZ (Dolphin)' : 'WIA (Wii ISO Archive)'], ...info, ['disc type', type === 1 ? 'GameCube' : type === 2 ? 'Wii' : type],
            ['compression', RVZ_COMPRESSION[d.getUint32(0x4c)] ?? d.getUint32(0x4c)], ['chunk size', sizeText(d.getUint32(0x54))], ['original size', sizeText(Number(d.getBigUint64(0x24)))], ['file size', sizeText(io.size)]])],
    };
}

// ---- Virtual Boy -----------------------------------------------------------

export async function describeVirtualBoy(io: Io): Promise<GameReport> {
    if (io.size < 0x10000 || (io.size & (io.size - 1)) !== 0 || io.size > 0x1000000) fail('not a Virtual Boy ROM (size)');
    const h = await io.read(io.size - 0x220, io.size - 0x220 + 0x20);
    const maker = cstr(h, 0x19, 2), code = cstr(h, 0x1b, 4);
    if (!/^[0-9A-Z]{2}$/.test(maker) || !/^[0-9A-Z]{4}$/.test(code)) fail('no Virtual Boy header at the end of the file');
    return { summary: `${sjis(h.subarray(0, 20))} · ${code}`, sections: [kv(undefined, [['title', sjis(h.subarray(0, 20))], ['maker code', maker], ['game code', code], ['version', h[0x1f]], ['ROM size', sizeText(io.size)]])] };
}
