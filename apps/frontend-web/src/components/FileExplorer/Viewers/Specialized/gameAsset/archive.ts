// The retro-archive viewer's dispatch: a game pack or a disk image becomes a
// list of named entries.

import { fail, readAll, sizeText, type Io } from './binary';
import {
    parseAdf, parseAtariSt, parseAtr, parseD64, parseD88, parseDim, parseFdi, parseHdm, parseMsa, parseT64, parseXdf,
    type DiskListing,
} from './disks';
import { godotPackHeader, parseGodotPack } from './godot';
import { parseVpk } from './vpk';
import { parseWad, readPalette, type Lump, type Wad } from './wad';
import { listZip } from './zip';

export interface ArchiveRow { name: string; size?: number; kind: string; lump?: Lump }

export interface Archive {
    summary: string;
    info: [string, string][];
    rows: ArchiveRow[];
    wad: Wad | null;
    /** PLAYPAL, for the picture lumps of a WAD. */
    palette: Uint8Array | null;
    /** Why the list is empty or short: an i18n key under `preview.gameAsset.note`. */
    note?: string;
    table?: { head: string[]; rows: string[][] };
}

const MAX_DISK = 64 * 1024 * 1024;

const fromDisk = (summary: string, d: DiskListing): Archive => ({
    summary: `${summary} / ${d.entries.length}`,
    info: d.info,
    rows: d.entries.map((e) => ({ name: e.name, size: e.size, kind: e.kind })),
    wad: null, palette: null, note: d.note, table: d.table,
});

export async function openArchive(io: Io, filename: string): Promise<Archive> {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'wad': {
            const wad = await parseWad(io);
            return {
                summary: `${wad.magic} / ${wad.lumps.length} lumps / ${wad.maps.length} maps`,
                info: [['type', wad.magic], ['lumps', String(wad.lumps.length)], ['maps', wad.maps.join(' ')], ['size', sizeText(io.size)]].filter(([, v]) => v) as [string, string][],
                rows: wad.lumps.map((l) => ({ name: l.name, size: l.size, kind: l.kind, lump: l })),
                wad, palette: wad.magic === 'IWAD' || wad.magic === 'PWAD' ? await readPalette(io, wad) : null,
            };
        }
        case 'pk3': {
            const entries = await listZip(io);
            return { summary: `PK3 / ${entries.length} files`, info: [['files', String(entries.length)], ['size', sizeText(io.size)]], rows: entries.map((e) => ({ name: e.name, size: e.size, kind: e.method === 0 ? 'stored' : 'deflate' })), wad: null, palette: null };
        }
        case 'vpk': {
            const v = await parseVpk(io);
            return { summary: `VPK v${v.version} / ${v.entries.length} files`, info: [['version', String(v.version)], ['files', String(v.entries.length)]], rows: v.entries.map((e) => ({ name: e.path, size: e.size, kind: e.archive === 0x7fff ? 'in this file' : `archive ${e.archive}` })), wad: null, palette: null };
        }
        case 'pck': {
            const p = await parseGodotPack(io);
            return { summary: `PCK / ${p.files.length} files`, info: godotPackHeader(p), rows: p.files.map((f) => ({ name: f.path, size: f.size, kind: 'file' })), wad: null, palette: null, note: p.encrypted ? 'encrypted' : undefined };
        }
        case 'd64': return fromDisk('D64', parseD64(await readAll(io, MAX_DISK)));
        case 't64': return fromDisk('T64', parseT64(await readAll(io, MAX_DISK)));
        case 'adf': return fromDisk('ADF', parseAdf(await readAll(io, MAX_DISK)));
        case 'st': return fromDisk('ST', parseAtariSt(await readAll(io, MAX_DISK)));
        case 'msa': return fromDisk('MSA', parseMsa(await readAll(io, MAX_DISK)));
        case 'd88': return fromDisk('D88', parseD88(await readAll(io, MAX_DISK)));
        case 'fdi': return fromDisk('FDI', parseFdi(await readAll(io, MAX_DISK)));
        case 'hdm': return fromDisk('HDM', parseHdm(await readAll(io, MAX_DISK)));
        case 'dim': return fromDisk('DIM', parseDim(await readAll(io, MAX_DISK)));
        case 'xdf': return fromDisk('XDF', parseXdf(await readAll(io, MAX_DISK)));
        case 'atr': return fromDisk('ATR', parseAtr(await readAll(io, MAX_DISK)));
        default: return fail(`unknown format .${ext}`);
    }
}
