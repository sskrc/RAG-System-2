// What the head of a file says it is, for the extensions other formats share
// (`.mdl` is Vensim too, `.xdf` an LSL recording, `.atr` a WFDB annotation) or
// that any text could carry. Self-contained and light: the registry imports it
// without loading a parser.

const magic = (b: Uint8Array, s: string, at = 0): boolean => {
    if (b.length < at + s.length) return false;
    for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
    return true;
};
const u32 = (b: Uint8Array, o: number, little = true): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, little);
const u16 = (b: Uint8Array, o: number, little = true): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(o, little);

const looksLikeGodotBinary = (head: Uint8Array): boolean => magic(head, 'RSRC') || magic(head, 'RSCC');
const looksLikeGodotPack = (head: Uint8Array): boolean => magic(head, 'GDPC');
export const looksLikeWad = (head: Uint8Array): boolean => magic(head, 'IWAD') || magic(head, 'PWAD') || magic(head, 'WAD2') || magic(head, 'WAD3');
export const looksLikeVpk = (head: Uint8Array): boolean => head.length >= 8 && u32(head, 0) === 0x55aa1234;
export const looksLikeVtf = (head: Uint8Array): boolean => magic(head, 'VTF\0');
/** Quake 1 / Half-Life BSP (a version word 29 or 30 and a lump table), `IBSP`, `VBSP`, `BSP2`. */
const looksLikeBsp = (head: Uint8Array): boolean =>
    magic(head, 'IBSP') || magic(head, 'VBSP') || magic(head, 'BSP2') || magic(head, '2PSB')
    || (head.length >= 4 + 15 * 8 && [29, 30].includes(u32(head, 0)));
/** Quake 1 model; Source's `IDST` is another format. */
export const looksLikeQuakeMdl = (head: Uint8Array): boolean => magic(head, 'IDPO');
/** ATR: the 0x0296 word. The WFDB annotation sniff refuses this head, so the two never both say yes. */
export const looksLikeAtr = (head: Uint8Array): boolean => head.length >= 16 && head[0] === 0x96 && head[1] === 0x02;

export interface Bpb { bytesPerSector: number; perCluster: number; reserved: number; fats: number; rootEntries: number; totalSectors: number; sectorsPerFat: number; media: number; human68k: boolean }

/** The BIOS parameter block of a FAT12 boot sector: the DOS layout, or Human68k's (big endian, at 0x12). */
export function readBpb(b: Uint8Array): Bpb | null {
    if (b.length < 64) return null;
    const ok = (p: Bpb): boolean => [128, 256, 512, 1024, 2048, 4096].includes(p.bytesPerSector)
        && p.perCluster > 0 && (p.perCluster & (p.perCluster - 1)) === 0 && p.fats >= 1 && p.fats <= 2 && p.reserved >= 1
        && p.rootEntries > 0 && p.sectorsPerFat > 0 && (p.reserved + p.fats * p.sectorsPerFat) * p.bytesPerSector < b.length;
    const dos: Bpb = {
        bytesPerSector: u16(b, 11), perCluster: b[13], reserved: u16(b, 14), fats: b[16],
        rootEntries: u16(b, 17), totalSectors: u16(b, 19) || u32(b, 32),
        sectorsPerFat: u16(b, 22), media: b[21], human68k: false,
    };
    if (ok(dos)) return dos;
    const x68: Bpb = {
        bytesPerSector: u16(b, 0x12, false), perCluster: b[0x14], reserved: u16(b, 0x16, false) || 1, fats: b[0x15],
        rootEntries: u16(b, 0x18, false), totalSectors: u16(b, 0x1a, false), sectorsPerFat: b[0x1d], media: b[0x1c], human68k: true,
    };
    return ok(x68) ? x68 : null;
}

/** An Atari ST disk (`.st`): a jump and a BPB that adds up. */
// No jump opcode is required: only a bootable ST disk carries a branch there.
const looksLikeBootSector = (head: Uint8Array): boolean => head.length >= 64 && readBpb(head) !== null;
/** An X68000 disk (`.xdf`): not an LSL recording (`XDF:`); a Human68k or FAT boot sector. */
const looksLikeX68kDisk = (head: Uint8Array): boolean =>
    !magic(head, 'XDF:') && head.length >= 64 && (magic(head, 'X68IPL', 2) || magic(head, 'X68IPL', 6) || magic(head, 'Hudson', 3) || readBpb(head) !== null);
const looksLikeDim = (head: Uint8Array): boolean => magic(head, 'DIFC HEADER', 171);
/** PC-98 FDI: a zero word, a header size that is a multiple of 256, a plausible sector size. */
const looksLikePc98Fdi = (head: Uint8Array): boolean =>
    head.length >= 32 && (magic(head, 'FDI') || (u32(head, 0) === 0 && u32(head, 8) >= 32 && u32(head, 8) % 256 === 0 && [128, 256, 512, 1024].includes(u32(head, 16))));

export type PatchKind = 'ips' | 'bps' | 'ups' | 'ppf' | 'vcdiff';
export function patchKind(head: Uint8Array): PatchKind | null {
    if (magic(head, 'PATCH')) return 'ips';
    if (magic(head, 'BPS1')) return 'bps';
    if (magic(head, 'UPS1')) return 'ups';
    if (magic(head, 'PPF') && head.length > 56) return 'ppf';
    if (head.length > 5 && head[0] === 0xd6 && head[1] === 0xc3 && head[2] === 0xc4) return 'vcdiff';
    return null;
}

const extOf = (name: string): string => name.toLowerCase().split('.').pop() ?? '';

/** Binary movie heads (`.m64` `.smv` `.vbm`) and a Doom demo (`.lmp`). */
const looksLikeReplay = (head: Uint8Array, ext: string): boolean => {
    if (ext === 'm64') return magic(head, 'M64\x1a');
    if (ext === 'smv') return magic(head, 'SMV\x1a');
    if (ext === 'vbm') return magic(head, 'VBM\x1a');
    if (ext === 'lmp') return head.length >= 14 && head[0] >= 104 && head[0] <= 111 && head[1] <= 4 && head[2] <= 9 && head[3] <= 99 && head[4] <= 2 && head[5] <= 1;
    return true;
};

/** A plausible chain of TIC-80 chunks: a type, a size, a pad byte. */
const looksLikeTic = (head: Uint8Array): boolean => {
    const known = new Set([1, 2, 3, 4, 5, 6, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    const whole = head.length < 64 * 1024; // a shorter head is the whole file
    let p = 0, n = 0;
    while (p + 4 <= head.length && n < 6) {
        const type = head[p] & 31;
        // A code or binary chunk of size 0 is a whole 64 KiB bank; a default-palette chunk is empty.
        const size = (head[p + 1] | (head[p + 2] << 8)) || (type === 5 || type === 19 ? 0x10000 : 0);
        if (!known.has(type) || (size === 0 && type !== 17) || (whole && p + 4 + size > head.length)) return n > 0;
        p += 4 + size;
        n++;
    }
    return n > 0;
};

/** Extensions of the retro-archive row that need the look. The rest (`.pk3`, `.d64`, `.t64`, `.adf`, `.msa`, `.d88`, `.hdm`) are taken unseen. */
export const RETRO_ARCHIVE_SNIFF_EXTENSIONS = ['wad', 'pck', 'vpk', 'st', 'xdf', 'atr', 'dim', 'fdi'] as const;
export function sniffRetroArchive(head: Uint8Array, filename: string): boolean {
    switch (extOf(filename)) {
        case 'wad': return looksLikeWad(head);
        case 'pck': return looksLikeGodotPack(head);
        case 'vpk': return looksLikeVpk(head);
        case 'st': return looksLikeBootSector(head);
        case 'xdf': return looksLikeX68kDisk(head);
        case 'atr': return looksLikeAtr(head);
        case 'dim': return looksLikeDim(head);
        case 'fdi': return looksLikePc98Fdi(head);
        default: return true;
    }
}

/** `.bsp` `.mdl` `.vtf`: each by its signature. `.mdl` must be asked before the Vensim row. */
export const SOURCE_ASSET_SNIFF_EXTENSIONS = ['bsp', 'mdl', 'vtf'] as const;
export function sniffSourceAsset(head: Uint8Array, filename: string): boolean {
    switch (extOf(filename)) {
        case 'bsp': return looksLikeBsp(head);
        case 'mdl': return looksLikeQuakeMdl(head);
        case 'vtf': return looksLikeVtf(head);
        default: return true;
    }
}

/** The report viewer's extensions that any text or binary could carry: `.scn`, the patches, the binary movies, `.lmp`. */
export const GAME_REPORT_SNIFF_EXTENSIONS = ['scn', 'ips', 'bps', 'ups', 'ppf', 'xdelta', 'vcdiff', 'm64', 'smv', 'vbm', 'lmp'] as const;
export function sniffGameReport(head: Uint8Array, filename: string): boolean {
    const ext = extOf(filename);
    if (ext === 'scn') return looksLikeGodotBinary(head);
    if (['ips', 'bps', 'ups', 'ppf', 'xdelta', 'vcdiff'].includes(ext)) return patchKind(head) !== null;
    return looksLikeReplay(head, ext);
}

/** `.tic` is TIC-80 only when its chunks add up. */
export const FANTASY_SNIFF_EXTENSIONS = ['tic'] as const;
export const sniffFantasyConsole = (head: Uint8Array, filename: string): boolean => extOf(filename) !== 'tic' || looksLikeTic(head);
