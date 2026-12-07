// Save files and memory cards: PlayStation cards (raw `.mcr`, `.mcd`, `.mc`, and the PS3/Vita
// `.vmp`) with each save's icon and title, GameCube cards and single saves (`.mcr`, `.raw`, `.gci`)
// with the banner and comment, PlayStation 2 cards (`.ps2`) with the titles in their icon.sys, and
// raw battery saves (`.srm` `.sram` `.sav`), which have no structure to read and are shown as bytes.

import { cstr, fail, hex, sizeText, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GamePicture, GameReport, GameSection, Pixels } from './types';

const blank = (w: number, h: number): Pixels => ({ width: w, height: h, rgba: new Uint8ClampedArray(w * h * 4) });
const put = (px: Pixels, x: number, y: number, r: number, g: number, b: number, a = 255): void => {
    const o = (y * px.width + x) * 4;
    px.rgba[o] = r; px.rgba[o + 1] = g; px.rgba[o + 2] = b; px.rgba[o + 3] = a;
};
const sjis = (b: Uint8Array): string => {
    const end = b.indexOf(0);
    try { return new TextDecoder('shift_jis').decode(end < 0 ? b : b.subarray(0, end)).normalize('NFKC').trim(); } catch { return cstr(b); }
};

const shifted = (io: Io, start: number): Io => ({ size: io.size - start, read: (a, b) => io.read(a + start, b + start) });

// ---- PlayStation -----------------------------------------------------------

const PS_REGION: Record<string, string> = { I: 'Japan', A: 'Americas', E: 'Europe' };

function psIcon(frame: Uint8Array, palette: Uint8Array): Pixels {
    const px = blank(16, 16);
    const pd = view(palette);
    for (let i = 0; i < 256; i++) {
        const byte = frame[i >> 1];
        const idx = i & 1 ? byte >> 4 : byte & 15;
        const v = pd.getUint16(idx * 2, true);
        if (v === 0) continue;
        put(px, i & 15, i >> 4, ((v & 31) << 3) | ((v & 31) >> 2), (((v >> 5) & 31) << 3) | (((v >> 5) & 31) >> 2), (((v >> 10) & 31) << 3) | (((v >> 10) & 31) >> 2));
    }
    return px;
}

export async function describePsCard(io: Io, vmp = false): Promise<GameReport> {
    const card = vmp ? shifted(io, 0x80) : io;
    if (card.size < 0x20000) fail('a PlayStation card is 128 KiB');
    const head = await card.read(0, 0x2000);
    if (head[0] !== 0x4d || head[1] !== 0x43) fail('not a PlayStation memory card');
    const rows: string[][] = [];
    const pictures: GamePicture[] = [];
    for (let slot = 1; slot < 16; slot++) {
        const e = head.subarray(slot * 0x80, slot * 0x80 + 0x80);
        if (e[0] !== 0x51) continue;
        const size = view(e).getUint32(4, true);
        const name = cstr(e, 0x0a, 20);
        const block = await card.read(slot * 0x2000, slot * 0x2000 + 0x200);
        const title = block[0] === 0x53 && block[1] === 0x43 ? sjis(block.subarray(4, 68)) : '';
        const frames = block[2] >= 0x11 && block[2] <= 0x13 ? block[2] - 0x10 : 0;
        for (let f = 0; f < frames; f++) pictures.push({ caption: `${title || name}${frames > 1 ? ` (${f + 1}/${frames})` : ''}`, pixels: psIcon(block.subarray(0x80 + f * 0x80, 0x100 + f * 0x80), block.subarray(0x60, 0x80)) });
        rows.push([String(slot), title, name.slice(2), PS_REGION[name[1]] ?? '', sizeText(size)]);
    }
    const sections: GameSection[] = [kv(undefined, [['format', vmp ? 'PS3 / Vita virtual memory card (VMP)' : 'PlayStation memory card, 15 blocks'], ['saves', rows.length], ['file size', sizeText(io.size)]])];
    if (pictures.length) sections.push({ kind: 'pictures', title: 'icons', pictures });
    sections.push(table('saves', ['block', 'title', 'product code', 'region', 'size'], rows));
    return { summary: `${rows.length} saves`, sections };
}

// ---- GameCube --------------------------------------------------------------

const rgb5a3 = (v: number): [number, number, number, number] => v & 0x8000
    ? [((v >> 10) & 31) << 3, ((v >> 5) & 31) << 3, (v & 31) << 3, 255]
    : [((v >> 8) & 15) << 4, ((v >> 4) & 15) << 4, (v & 15) << 4, ((v >> 12) & 7) << 5];

function gcBanner(data: Uint8Array, flags: number, at: number): Pixels | null {
    const fmt = flags & 3;
    if (!fmt || at + 3072 > data.length) return null;
    const d = view(data);
    const px = blank(96, 32);
    if (fmt === 2) {
        if (at + 6144 > data.length) return null;
        let p = at;
        for (let ty = 0; ty < 8; ty++) for (let tx = 0; tx < 24; tx++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++, p += 2) put(px, tx * 4 + x, ty * 4 + y, ...rgb5a3(d.getUint16(p)));
    } else {
        const pal = at + 3072;
        if (pal + 512 > data.length) return null;
        let p = at;
        for (let ty = 0; ty < 8; ty++) for (let tx = 0; tx < 12; tx++) for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++, p++) put(px, tx * 8 + x, ty * 4 + y, ...rgb5a3(d.getUint16(pal + data[p] * 2)));
    }
    return px;
}

interface GcEntry { code: string; maker: string; name: string; modified: number; image: number; first: number; blocks: number; comment: number; banner: number }

function gcEntry(d: DataView, b: Uint8Array, o: number): GcEntry {
    return {
        code: cstr(b, o, 4), maker: cstr(b, o + 4, 2), banner: b[o + 7], name: cstr(b, o + 8, 32), modified: d.getUint32(o + 0x28), image: d.getUint32(o + 0x2c),
        first: d.getUint16(o + 0x36), blocks: d.getUint16(o + 0x38), comment: d.getUint32(o + 0x3c),
    };
}

const gcDate = (secs: number): string => new Date((946684800 + secs) * 1000).toISOString().slice(0, 16).replace('T', ' ');

/** The two comment lines and the banner of one save, from its data (the bytes after the 0x40-byte entry). */
function gcDetails(e: GcEntry, data: Uint8Array): { lines: string; banner: Pixels | null } {
    const line = (at: number): string => (at + 32 <= data.length ? sjis(data.subarray(at, at + 32)) : '');
    return { lines: [line(e.comment), line(e.comment + 32)].filter(Boolean).join(' / '), banner: gcBanner(data, e.banner, e.image) };
}

export async function describeGcGci(io: Io): Promise<GameReport> {
    const b = await io.read(0, Math.min(io.size, 0x40 + 0x2000 * 2));
    if (b.length < 0x40 + 3072) fail('too short for a GameCube save');
    const e = gcEntry(view(b), b, 0);
    if (!/^[\x20-\x7e]{4}$/.test(e.code)) fail('not a GameCube save');
    const { lines, banner } = gcDetails(e, b.subarray(0x40));
    const sections: GameSection[] = [kv(undefined, [['format', 'GameCube save (GCI)'], ['file name', e.name], ['game code', e.code], ['maker code', e.maker], ['title', lines], ['modified', gcDate(e.modified)], ['blocks', e.blocks], ['file size', sizeText(io.size)]])];
    if (banner) sections.unshift({ kind: 'pictures', pictures: [{ caption: 'banner', pixels: banner }] });
    return { summary: `${e.code} · ${e.name}`, sections };
}

export async function describeGcCard(io: Io): Promise<GameReport> {
    const head = await io.read(0, 0x6000);
    const hd = view(head);
    if (hd.getUint16(0x22) * 0x20000 !== io.size) fail('not a GameCube memory card');
    const dir = view(head);
    const entries: GcEntry[] = [];
    for (let i = 0; i < 127; i++) { const o = 0x2000 + i * 0x40; if (dir.getUint32(o) !== 0xffffffff) entries.push(gcEntry(dir, head, o)); }
    const rows: string[][] = [];
    const pictures: GamePicture[] = [];
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        let lines = '';
        if (i < 40 && e.first * 0x2000 + 0x2000 <= io.size) {
            const d = await io.read(e.first * 0x2000, e.first * 0x2000 + Math.min(0x2000, e.blocks * 0x2000));
            const det = gcDetails(e, d);
            lines = det.lines;
            if (det.banner && pictures.length < 24) pictures.push({ caption: e.name, pixels: det.banner });
        }
        rows.push([e.name, lines, e.code, e.maker, String(e.blocks), gcDate(e.modified)]);
    }
    const sections: GameSection[] = [kv(undefined, [['format', 'GameCube memory card'], ['capacity', sizeText(io.size)], ['saves', entries.length]])];
    if (pictures.length) sections.push({ kind: 'pictures', title: 'banners', pictures });
    sections.push(table('saves', ['file name', 'title', 'game code', 'maker', 'blocks', 'modified'], rows));
    return { summary: `${entries.length} saves`, sections };
}

// ---- PlayStation 2 ---------------------------------------------------------

const PS2_PLAIN = 8 * 1024 * 1024;
const PS2_ECC = 16384 * 528;

/** An 8 MiB card image from the 528-byte-page dump (512 data bytes and 16 ECC bytes a page). */
const withoutEcc = (io: Io): Io => ({
    size: PS2_PLAIN,
    read: async (a, b) => {
        const first = Math.floor(a / 512), last = Math.ceil(b / 512);
        const raw = await io.read(first * 528, last * 528);
        const out = new Uint8Array((last - first) * 512);
        for (let p = 0; p < last - first; p++) out.set(raw.subarray(p * 528, p * 528 + 512), p * 512);
        return out.subarray(a - first * 512, b - first * 512);
    },
});

export async function describePs2Card(io: Io): Promise<GameReport> {
    const card = io.size === PS2_ECC ? withoutEcc(io) : io;
    const sb = await card.read(0, 512);
    if (cstr(sb, 0, 28) !== 'Sony PS2 Memory Card Format ') fail('not a PlayStation 2 memory card');
    const d = view(sb);
    const clusterSize = d.getUint16(0x28, true) * d.getUint16(0x2a, true), clusters = d.getUint32(0x30, true), alloc = d.getUint32(0x34, true), root = d.getUint32(0x3c, true);
    if (clusterSize !== 1024) fail('unsupported cluster size');
    const ifc: number[] = [];
    for (let i = 0; i < 32; i++) { const v = d.getUint32(0x50 + i * 4, true); if (v) ifc.push(v); }
    const epc = clusterSize / 4;
    const readCluster = (n: number): Promise<Uint8Array> => card.read(n * clusterSize, (n + 1) * clusterSize);
    const fatCache = new Map<number, DataView>();
    const cluster = async (n: number): Promise<DataView> => {
        let v = fatCache.get(n);
        if (!v) { v = view(await readCluster(n)); fatCache.set(n, v); }
        return v;
    };
    const next = async (n: number): Promise<number> => {
        const ifcCluster = ifc[Math.floor(n / (epc * epc))];
        if (ifcCluster === undefined) return -1;
        const fat = (await cluster(ifcCluster)).getUint32((Math.floor(n / epc) % epc) * 4, true);
        const value = (await cluster(fat)).getUint32((n % epc) * 4, true);
        return value & 0x80000000 ? (value & 0x7fffffff) === 0x7fffffff ? -1 : value & 0x7fffffff : -1;
    };
    /** Entries (512 bytes each) of the directory whose first cluster is `start`. */
    const entries = async (start: number, limit: number): Promise<{ mode: number; length: number; cluster: number; name: string }[]> => {
        const out: { mode: number; length: number; cluster: number; name: string }[] = [];
        let n = start;
        for (let guard = 0; n >= 0 && guard < 64 && out.length < limit; guard++) {
            const raw = await readCluster(alloc + n);
            const rd = view(raw);
            for (let o = 0; o + 512 <= raw.length; o += 512) out.push({ mode: rd.getUint16(o, true), length: rd.getUint32(o + 4, true), cluster: rd.getUint32(o + 0x10, true), name: cstr(raw, o + 0x40, 32) });
            n = await next(n);
        }
        return out.slice(0, limit);
    };
    const rootEntries = await entries(root, 400);
    const rows: string[][] = [];
    for (const e of rootEntries) {
        if (!(e.mode & 0x8000) || !(e.mode & 0x20) || e.name === '.' || e.name === '..') continue;
        let title = '', size = '';
        if (rows.length < 100) {
            try {
                const inner = await entries(e.cluster, 60);
                const icon = inner.find((x) => x.name === 'icon.sys' && x.mode & 0x10);
                const files = inner.filter((x) => x.mode & 0x10);
                size = sizeText(files.reduce((s, f) => s + f.length, 0));
                if (icon) {
                    const sys = await readCluster(alloc + icon.cluster);
                    if (cstr(sys, 0, 4) === 'PS2D') {
                        const raw = sys.subarray(0xc0, 0xc0 + 68);
                        const brk = view(sys).getUint16(6, true) & ~1;
                        title = sjis(brk > 0 && brk < 68 ? new Uint8Array([...raw.subarray(0, brk), 0x20, ...raw.subarray(brk)]) : raw);
                    }
                }
            } catch { /* a directory that cannot be followed is listed by its name */ }
        }
        rows.push([e.name, title, size]);
    }
    return {
        summary: `${rows.length} saves`,
        sections: [kv(undefined, [['format', 'PlayStation 2 memory card'], ['capacity', sizeText(clusters * clusterSize)], ['saves', rows.length], ['file size', sizeText(io.size)], ['ECC data', io.size === PS2_ECC ? 'in the dump' : 'none']]), table('saves', ['directory', 'title', 'size'], rows)],
        note: 'ps2NoIcon',
    };
}

// ---- Raw battery saves -----------------------------------------------------

const HEX_BYTES = 4096;

export async function describeRawSave(io: Io): Promise<GameReport> {
    const sampleSize = Math.min(io.size, 1024 * 1024);
    const b = await io.read(0, sampleSize);
    let zero = 0, ones = 0;
    const seen = new Set<number>();
    for (const v of b) { if (v === 0) zero++; else if (v === 0xff) ones++; seen.add(v); }
    const pct = (n: number): string => `${((n / Math.max(1, b.length)) * 100).toFixed(1)}%`;
    const lines: string[] = [];
    for (let o = 0; o < Math.min(b.length, HEX_BYTES); o += 16) {
        const row = b.subarray(o, o + 16);
        lines.push(`${hex(o, 6)}  ${Array.from(row, (v) => v.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${Array.from(row, (v) => (v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : '.')).join('')}`);
    }
    return {
        summary: sizeText(io.size),
        sections: [
            kv(undefined, [['size', `${sizeText(io.size)} (${io.size} bytes)`], ['zero bytes', pct(zero)], ['0xFF bytes', pct(ones)], ['distinct values', seen.size], ['power of two size', (io.size & (io.size - 1)) === 0 ? 'yes' : 'no']]),
            { kind: 'text', title: 'hex dump', text: lines.join('\n') },
        ],
        note: 'rawSave',
    };
}
