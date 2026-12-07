// The game-data viewer's dispatch: which parser reads which extension.

import { cstr, fail, hasMagic, sizeText, type Io } from '../gameAsset/binary';
import { kv } from '../gameAsset/report';
import { describeAtari2600, describeAtari7800, describeColeco, describeLynx, describePcEngine, describeRomImage, describeVectrex } from './consoleRom';
import { describeCia, describe3dsCart, describeGcm, describeNds, describeNsp, describeRvz, describeVirtualBoy, describeWbfs, describeXci } from './rom';
import { describeGcCard, describeGcGci, describePs2Card, describePsCard, describeRawSave } from './saves';
import { describeLcf, describeMarshal, describeRpgMvPicture } from './rpgMaker';
import { describeUnityFs, describeUnityPackage, describeUnitySerialized } from './unity';
import { describeUnrealJson, describeUnrealPackage } from './unreal';
import { describeKag, describeNsArchive, describeRenpy, describeRpa, describeTjs, describeXp3 } from './visualNovel';
import { describeXtrackcad } from './xtrackcad';
import type { GameReport } from './types';

/** The older bundle signatures: named, not listed (their directory is inside an LZMA stream of the whole file). */
async function describeLegacyBundle(io: Io): Promise<GameReport> {
    const b = await io.read(0, 256);
    const sig = cstr(b, 0, 16);
    let p = sig.length + 1;
    const version = new DataView(b.buffer, b.byteOffset).getUint32(p);
    p += 4;
    const player = cstr(b, p); p += player.length + 1;
    const engine = cstr(b, p);
    return { summary: sig, sections: [kv(undefined, [['format', `${sig} bundle version ${version}`], ['player', player], ['engine', engine], ['file size', sizeText(io.size)]])], note: 'unityLegacy' };
}

async function describeBundle(io: Io): Promise<GameReport> {
    const head = await io.read(0, 8);
    return hasMagic(head, 'UnityFS') ? describeUnityFs(io) : describeLegacyBundle(io);
}

export async function describeGameData(io: Io, filename: string): Promise<GameReport> {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'uasset': case 'umap': return describeUnrealPackage(io);
        case 'uproject': case 'uplugin': return describeUnrealJson(io, filename);
        case 'unitypackage': return describeUnityPackage(io);
        case 'unity3d': case 'bundle': case 'ab': return describeBundle(io);
        case 'assets': return describeUnitySerialized(io);
        case 'rpgmvp': case 'png_': return describeRpgMvPicture(io);
        case 'rvdata2': case 'rvdata': case 'rxdata': return describeMarshal(io);
        case 'lmu': case 'ldb': case 'lmt': return describeLcf(io, ext);
        case 'xp3': return describeXp3(io);
        case 'rpa': return describeRpa(io);
        case 'nsa': return describeNsArchive(io, true);
        case 'sar': return describeNsArchive(io, false);
        case 'ks': return describeKag(io);
        case 'tjs': return describeTjs(io);
        case 'rpy': return describeRenpy(io);
        case 'nds': return describeNds(io);
        case '3ds': case 'cci': return describe3dsCart(io);
        case 'cia': return describeCia(io);
        case 'nsp': return describeNsp(io);
        case 'xci': return describeXci(io);
        case 'gcm': return describeGcm(io);
        case 'wbfs': return describeWbfs(io);
        case 'rvz': return describeRvz(io);
        case 'vb': return describeVirtualBoy(io);
        case 'mcr': case 'mcd': {
            const head = await io.read(0, 2);
            return head[0] === 0x4d && head[1] === 0x43 ? describePsCard(io) : describeGcCard(io);
        }
        case 'vmp': return describePsCard(io, true);
        case 'gci': return describeGcGci(io);
        case 'ps2': return describePs2Card(io);
        case 'srm': case 'sram': case 'sav': return describeRawSave(io);
        case 'xtc': return describeXtrackcad(io);
        case 'a26': return describeAtari2600(io);
        case 'a78': return describeAtari7800(io);
        case 'lnx': return describeLynx(io);
        case 'pce': return describePcEngine(io);
        case 'col': return describeColeco(io);
        case 'vec': return describeVectrex(io);
        case 'rom': return describeRomImage(io);
        default: return fail(`unknown format .${ext}`);
    }
}
