// Which files of the game-data row are really its formats. Several extensions are shared (`.3ds` is
// a 3D model too, `.sav` an SPSS data file, `.xtc` a GROMACS trajectory, `.ldb` a LevelDB table,
// `.sar` a sysstat file, `.vb` Visual Basic source), and a battery save or a ROM has no extension of
// its own. Each test looks at the head only and refuses what is another format. Self-contained,
// so the registry imports it without loading a parser.

import { headLooksBinary } from '../../../utils/previewText';
import { looksLikeNsDirectory } from './visualNovel';
import { looksLikeXtrackcad } from './xtrackcad';

const magic = (b: Uint8Array, s: string, at = 0): boolean => {
    if (b.length < at + s.length) return false;
    for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
    return true;
};
const dv = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
const extOf = (name: string): string => name.toLowerCase().split('.').pop() ?? '';

const looksLikeUnreal = (h: Uint8Array): boolean => h.length >= 8 && dv(h).getUint32(0, true) === 0x9e2a83c1;
const looksLikeLcf = (h: Uint8Array, header: string): boolean => h.length > header.length + 1 && h[0] === header.length && magic(h, header, 1);
const looksLikeMarshal = (h: Uint8Array): boolean => h.length >= 3 && h[0] === 4 && h[1] <= 8;
const looksLikeNds = (h: Uint8Array): boolean => h.length >= 0x160 && dv(h).getUint16(0x15c, true) === 0xcf56;
const looksLikeCia = (h: Uint8Array): boolean => h.length >= 0x20 && dv(h).getUint32(0, true) === 0x2020;
const looksLikeDisc = (h: Uint8Array): boolean => h.length >= 0x20 && (dv(h).getUint32(0x1c) === 0xc2339f3d || dv(h).getUint32(0x18) === 0x5d1c9ea3);
const looksLikeGcCard = (h: Uint8Array): boolean => {
    if (h.length < 0x26) return false;
    const d = dv(h);
    return [4, 8, 16, 32, 64, 128].includes(d.getUint16(0x22)) && d.getUint16(0x20) === 0 && d.getUint16(0x24) <= 1;
};
const looksLikeSerialized = (h: Uint8Array): boolean => {
    if (h.length < 24) return false;
    const d = dv(h);
    const version = d.getUint32(8);
    if (version < 9 || version > 40) return false;
    return version >= 22 ? h[16] <= 1 && d.getUint32(20) > 0 : d.getUint32(0) > 0 && d.getUint32(0) < d.getUint32(12) && d.getUint32(4) >= d.getUint32(12) && h[16] <= 1;
};

const looksLikeColeco = (h: Uint8Array): boolean => h.length >= 0x24 && ((h[0] === 0xaa && h[1] === 0x55) || (h[0] === 0x55 && h[1] === 0xaa)) && h[0x0b] >= 0x80 && h[0x0b] < 0xa0;
const looksLikeKickstart = (h: Uint8Array): boolean => h.length >= 16 && h[2] === 0x4e && h[3] === 0xf9 && h[0] === 0x11 && (h[1] === 0x11 || h[1] === 0x14);
/** An MSX cartridge: AB (or CD) with the INIT / STATEMENT / DEVICE / TEXT words after it, at the start of the file or of its second 16 KB page. */
const looksLikeMsx = (h: Uint8Array): boolean => [0, 0x4000].some((at) => h.length >= at + 10 && ((h[at] === 0x41 && h[at + 1] === 0x42) || (h[at] === 0x43 && h[at + 1] === 0x44))
    && [2, 4, 6, 8].every((n) => { const v = h[at + n] | (h[at + n + 1] << 8); return v === 0 || (v >= 0x4000 && v < 0xc000); }));

/** Extensions of the row that are taken without a look: JSON, and scripts that are plain text. */
const UNSEEN = new Set(['uproject', 'uplugin', 'ks', 'tjs', 'rpy']);

export const GAME_DATA_SNIFF_EXTENSIONS = [
    'uasset', 'umap', 'unitypackage', 'unity3d', 'assets', 'bundle', 'ab', 'rpgmvp', 'png_', 'rvdata2', 'rvdata', 'rxdata', 'lmu', 'ldb', 'lmt', 'xp3', 'rpa', 'nsa', 'sar',
    'nds', '3ds', 'cci', 'cia', 'nsp', 'xci', 'gcm', 'wbfs', 'rvz', 'vb', 'mcr', 'mcd', 'gci', 'vmp', 'ps2', 'srm', 'sram', 'sav', 'xtc',
    'a78', 'lnx', 'col', 'vec', 'rom',
] as const;

/** `.3ds` must be asked before the 3D row, `.sav` and `.xtc` are refused to SPSS and GROMACS by their own marks. */
export function sniffGameData(head: Uint8Array, filename: string): boolean {
    const ext = extOf(filename);
    if (UNSEEN.has(ext)) return true;
    switch (ext) {
        case 'uasset': case 'umap': return looksLikeUnreal(head);
        case 'unitypackage': return head[0] === 0x1f && head[1] === 0x8b;
        case 'unity3d': case 'bundle': case 'ab': return magic(head, 'UnityFS') || magic(head, 'UnityWeb') || magic(head, 'UnityRaw');
        case 'assets': return looksLikeSerialized(head);
        case 'rpgmvp': case 'png_': return magic(head, 'RPGMV');
        case 'rvdata2': case 'rvdata': case 'rxdata': return looksLikeMarshal(head);
        case 'lmu': return looksLikeLcf(head, 'LcfMapUnit');
        case 'ldb': return looksLikeLcf(head, 'LcfDataBase');
        case 'lmt': return looksLikeLcf(head, 'LcfMapTree');
        case 'xp3': return magic(head, 'XP3\r');
        case 'rpa': return magic(head, 'RPA-');
        case 'nsa': return looksLikeNsDirectory(head, true);
        case 'sar': return looksLikeNsDirectory(head, false);
        case 'nds': return looksLikeNds(head);
        case '3ds': case 'cci': return magic(head, 'NCSD', 0x100);
        case 'cia': return looksLikeCia(head);
        case 'nsp': return magic(head, 'PFS0');
        case 'xci': return magic(head, 'HEAD', 0x100);
        case 'gcm': return looksLikeDisc(head);
        case 'wbfs': return magic(head, 'WBFS');
        case 'rvz': return magic(head, 'RVZ\x01') || magic(head, 'WIA\x01');
        case 'vb': return headLooksBinary(head);
        case 'mcr': case 'mcd': return magic(head, 'MC') || looksLikeGcCard(head);
        case 'gci': return head.length >= 0x40 && head[6] === 0xff && head[0] >= 0x20 && head[0] < 0x7f;
        case 'vmp': return head[0] === 0 && magic(head, 'PMV', 1);
        case 'ps2': return magic(head, 'Sony PS2 Memory Card Format');
        case 'srm': case 'sram': return headLooksBinary(head);
        case 'sav': return !magic(head, '$FL') && headLooksBinary(head);
        case 'xtc': return looksLikeXtrackcad(head);
        case 'a78': return magic(head, 'ATARI7800', 1);
        case 'lnx': return magic(head, 'LYNX');
        case 'col': return looksLikeColeco(head);
        case 'vec': return magic(head, 'g GCE');
        case 'rom': return looksLikeKickstart(head) || looksLikeMsx(head);
        default: return true;
    }
}
