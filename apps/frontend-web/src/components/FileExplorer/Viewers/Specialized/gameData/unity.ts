// Unity: `.unitypackage` (a gzip'd tar of guid folders, read as a stream without keeping the assets),
// a UnityFS bundle's directory, and a serialized file's header.

import { Gunzip } from 'fflate';
import { cstr, fail, hasMagic, hex, sizeText, utf8, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import { lz4Block, lzmaRaw } from './codec';
import type { GamePicture, GameReport, GameSection } from './types';

/** How much compressed input of a package is read, and the most preview pictures kept. */
const PACKAGE_INPUT_LIMIT = 192 * 1024 * 1024;
const PACKAGE_PREVIEWS = 40;
const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const PIECE = 1024 * 1024;

interface PackageEntry { path?: string; size?: number; preview?: Uint8Array }

/** Pulls `<guid>/pathname`, `<guid>/preview.png` and the size of `<guid>/asset` out of a tar as it streams by. */
class TarScan {
    entries = new Map<string, PackageEntry>();
    done = false;
    private header = new Uint8Array(512);
    private filled = 0;
    private remaining = 0;
    private pad = 0;
    private cur: { guid: string; kind: 'pathname' | 'preview' | 'asset' | 'other'; size: number; chunks: Uint8Array[] } | null = null;

    push(chunk: Uint8Array): void {
        let p = 0;
        while (p < chunk.length) {
            if (this.remaining > 0) {
                const n = Math.min(this.remaining, chunk.length - p);
                if (this.cur && this.cur.kind !== 'asset' && this.cur.kind !== 'other') this.cur.chunks.push(chunk.slice(p, p + n));
                this.remaining -= n; p += n;
                if (this.remaining === 0) this.finish();
            } else if (this.pad > 0) {
                const n = Math.min(this.pad, chunk.length - p);
                this.pad -= n; p += n;
            } else {
                const n = Math.min(512 - this.filled, chunk.length - p);
                this.header.set(chunk.subarray(p, p + n), this.filled);
                this.filled += n; p += n;
                if (this.filled === 512) { this.filled = 0; this.begin(); }
            }
        }
    }

    private begin(): void {
        const h = this.header;
        if (h[0] === 0) { this.cur = null; return; }
        let name = cstr(h, 0, 100);
        if (hasMagic(h, 'ustar', 257)) { const prefix = cstr(h, 345, 155); if (prefix) name = `${prefix}/${name}`; }
        const sizeText = cstr(h, 124, 12).trim();
        const size = h[124] & 0x80 ? 0 : parseInt(sizeText || '0', 8) || 0;
        const type = String.fromCharCode(h[156] || 0x30);
        this.pad = (512 - (size % 512)) % 512;
        const parts = name.replace(/^\.\//, '').split('/').filter(Boolean);
        if ((type !== '0' && type !== '\0') || parts.length !== 2) { this.cur = null; this.remaining = size; return; }
        const kind = parts[1] === 'pathname' ? 'pathname' : parts[1] === 'preview.png' ? 'preview' : parts[1] === 'asset' ? 'asset' : 'other';
        this.cur = { guid: parts[0], kind, size, chunks: [] };
        if (kind === 'asset') this.entry(parts[0]).size = size;
        if ((kind === 'pathname' && size > 4096) || (kind === 'preview' && size > PREVIEW_MAX_BYTES)) this.cur.kind = 'other';
        this.remaining = size;
        if (size === 0) this.finish();
    }

    private entry(guid: string): PackageEntry {
        let e = this.entries.get(guid);
        if (!e) { e = {}; this.entries.set(guid, e); }
        return e;
    }

    private finish(): void {
        const c = this.cur;
        this.cur = null;
        if (!c || !c.chunks.length) return;
        const bytes = new Uint8Array(c.size);
        let at = 0;
        for (const k of c.chunks) { bytes.set(k, at); at += k.length; }
        if (c.kind === 'pathname') this.entry(c.guid).path = utf8(bytes).split(/\r?\n/)[0];
        else if (c.kind === 'preview') this.entry(c.guid).preview = bytes;
    }
}

export async function describeUnityPackage(io: Io): Promise<GameReport> {
    const head = await io.read(0, 4);
    if (head[0] !== 0x1f || head[1] !== 0x8b) fail('not a gzip stream');
    const scan = new TarScan();
    let failure: string | null = null;
    const gunzip = new Gunzip((chunk) => scan.push(chunk));
    let pos = 0;
    const end = Math.min(io.size, PACKAGE_INPUT_LIMIT);
    try {
        while (pos < end) {
            const next = Math.min(end, pos + PIECE);
            gunzip.push(await io.read(pos, next), next >= io.size);
            pos = next;
        }
    } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
    }
    const partial = pos < io.size || failure !== null;
    const rows = [...scan.entries.values()].filter((e) => e.path !== undefined || e.size !== undefined);
    if (!rows.length) fail(failure ?? 'no assets found');
    rows.sort((a, b) => (a.path ?? '').localeCompare(b.path ?? ''));
    const pictures: GamePicture[] = [];
    for (const r of rows) {
        if (r.preview && pictures.length < PACKAGE_PREVIEWS) pictures.push({ caption: (r.path ?? '').split('/').pop() ?? '', encoded: { mime: 'image/png', bytes: r.preview } });
    }
    const sections: GameSection[] = [
        kv(undefined, [['assets', rows.length], ['with preview image', rows.filter((r) => r.preview).length], ['compressed size', sizeText(io.size)]]),
    ];
    if (pictures.length) sections.push({ kind: 'pictures', title: 'previews', pictures });
    sections.push(table('assets', ['path', 'size'], rows.map((r) => [r.path ?? '(no pathname)', r.size === undefined ? '' : sizeText(r.size)])));
    return { summary: `${rows.length} assets`, sections, note: partial ? 'packagePartial' : undefined };
}

// ---- UnityFS ---------------------------------------------------------------

const MAX_INFO = 64 * 1024 * 1024;
const COMPRESSION = ['none', 'LZMA', 'LZ4', 'LZ4HC', 'LZHAM'];

const i64 = (d: DataView, o: number): number => d.getUint32(o) * 4294967296 + d.getUint32(o + 4);

export async function describeUnityFs(io: Io): Promise<GameReport> {
    const first = await io.read(0, 512);
    if (!hasMagic(first, 'UnityFS')) fail('not a UnityFS bundle');
    let p = 8;
    const version = view(first).getUint32(p); p += 4;
    const player = cstr(first, p); p += player.length + 1;
    const engine = cstr(first, p); p += engine.length + 1;
    const d = view(first);
    const size = i64(d, p); p += 8;
    const compSize = d.getUint32(p), rawSize = d.getUint32(p + 4), flags = d.getUint32(p + 8); p += 12;
    if (compSize > MAX_INFO || rawSize > MAX_INFO) fail('directory too large');
    const headerEnd = version >= 7 ? (p + 15) & ~15 : p;
    const infoAt = flags & 0x80 ? io.size - compSize : headerEnd;
    const packed = await io.read(infoAt, infoAt + compSize);
    const kind = flags & 0x3f;
    const info = {
        summary: [['format', `UnityFS version ${version}`], ['player', player], ['engine', engine], ['bundle size', sizeText(size)], ['directory compression', COMPRESSION[kind] ?? `type ${kind}`]] as [string, string][],
    };
    let raw: Uint8Array | null = null;
    if (kind === 0) raw = packed;
    else if (kind === 2 || kind === 3) raw = lz4Block(packed, rawSize);
    else if (kind === 1) raw = lzmaRaw(packed, rawSize);
    if (!raw) return { summary: 'UnityFS', sections: [kv(undefined, info.summary)], note: 'unityNoList' };
    const r = view(raw);
    let q = 16;
    const blockCount = r.getInt32(q); q += 4;
    if (blockCount < 0 || blockCount > 1_000_000) fail('corrupt directory');
    const blocks: string[][] = [];
    let total = 0;
    for (let i = 0; i < blockCount; i++, q += 10) {
        const u = r.getUint32(q), c = r.getUint32(q + 4), f = r.getUint16(q + 8);
        total += u;
        if (i < 600) blocks.push([String(i), sizeText(u), sizeText(c), COMPRESSION[f & 0x3f] ?? `type ${f & 0x3f}`]);
    }
    const nodeCount = r.getInt32(q); q += 4;
    if (nodeCount < 0 || nodeCount > 1_000_000) fail('corrupt directory');
    const nodes: string[][] = [];
    for (let i = 0; i < nodeCount && q + 20 < raw.length; i++) {
        const off = i64(r, q), sz = i64(r, q + 8), nf = r.getUint32(q + 16);
        const name = cstr(raw, q + 20);
        q += 21 + name.length;
        nodes.push([name, sizeText(sz), `0x${hex(off)}`, nf & 4 ? 'serialized file' : 'resource']);
    }
    return {
        summary: `UnityFS · ${nodeCount} files`,
        sections: [
            kv(undefined, [...info.summary, ['uncompressed data', sizeText(total)], ['blocks', blockCount], ['files', nodeCount]]),
            table('files', ['path', 'size', 'offset', 'kind'], nodes),
            table('blocks', ['#', 'uncompressed', 'compressed', 'compression'], blocks),
        ],
    };
}

const PLATFORMS: Record<number, string> = {
    4: 'macOS', 5: 'Windows', 9: 'iOS', 13: 'Android', 19: 'Linux', 20: 'WebGL', 21: 'Windows Store', 24: 'WebGL', 25: 'Windows Store', 27: 'Windows Phone', 38: 'Switch', 19999: 'Unknown',
};

/** A serialized file (`.assets`, `level0`): the header and the engine version. */
export async function describeUnitySerialized(io: Io): Promise<GameReport> {
    const b = await io.read(0, 256);
    const d = view(b);
    const version = d.getUint32(8);
    const big = version >= 22;
    const metadata = big ? d.getUint32(20) : d.getUint32(0);
    const fileSize = big ? i64(d, 24) : d.getUint32(4);
    const dataOffset = big ? i64(d, 32) : d.getUint32(12);
    const endianByte = b[16];
    let q = big ? 48 : 20;
    const little = version >= 9 ? endianByte === 0 : false;
    const unityVersion = version >= 7 ? cstr(b, q) : '';
    q += unityVersion.length + 1;
    const platform = version >= 8 && q + 4 <= b.length ? (little ? d.getInt32(q, true) : d.getInt32(q)) : -1;
    return {
        summary: `serialized file · version ${version}`,
        sections: [kv(undefined, [
            ['format', `Unity serialized file version ${version}`], ['unity version', unityVersion], ['target platform', platform >= 0 ? (PLATFORMS[platform] ?? `platform ${platform}`) : ''],
            ['metadata size', sizeText(metadata)], ['file size', sizeText(fileSize)], ['data offset', `0x${hex(dataOffset)}`], ['byte order', little ? 'little endian' : 'big endian'],
        ])],
        note: 'unitySerialized',
    };
}
