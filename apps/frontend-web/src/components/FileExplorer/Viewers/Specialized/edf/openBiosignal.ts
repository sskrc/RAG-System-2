/** Which reader opens a file, by its extension. */

import type { EdfFile } from './edfParser';
import { extensionOf, type OpenContext, type OpenedBiosignal } from './biosignal';
import { openBrainVision } from './brainvision';
import { openAbf } from './abf';
import { openAcq } from './acq';
import { openCnt } from './cnt';
import { openEeglab } from './eeglab';
import { openFif } from './fif';
import { openGdf } from './gdf';
import { openIshne } from './ishne';
import { openMff } from './mff';
import { openMfer } from './mfer';
import { openNeuroExplorer } from './neuroexplorer';
import { openNirs } from './nirs';
import { openPlexon } from './plexon';
import { openScp } from './scp';
import { openSpike2 } from './spike2';
import { openWfdb } from './wfdb';
import { openWin } from './win';
import { openXdf } from './xdf';

/** Open what the extension says; an EDF / BDF goes to `openEdfBytes`. */
export async function openBiosignal(ctx: OpenContext, openEdfBytes: (bytes: Uint8Array) => EdfFile): Promise<OpenedBiosignal> {
    switch (extensionOf(ctx.filename)) {
        case 'vhdr': case 'vmrk': case 'eeg': return openBrainVision(ctx);
        case 'gdf': return openGdf(ctx);
        case 'xdf': return openXdf(ctx);
        case 'hea': case 'atr': return openWfdb(ctx);
        case 'ishne': return openIshne(ctx);
        case 'fif': return openFif(ctx);
        case 'cnt': return openCnt(ctx);
        case 'abf': return openAbf(ctx);
        case 'smr': return openSpike2(ctx);
        case 'acq': return openAcq(ctx);
        case 'plx': return openPlexon(ctx);
        case 'set': case 'fdt': return openEeglab(ctx);
        case 'nirs': return openNirs(ctx);
        case 'scp': return openScp(ctx);
        case 'mfer': case 'mwf': return openMfer(ctx);
        case 'mff': return openMff(ctx);
        case 'win': case 'win32': return openWin(ctx);
        case 'nex': case 'nex5': return openNeuroExplorer(ctx);
        default: return { file: openEdfBytes(ctx.main.bytes), headOnly: ctx.main.truncated };
    }
}
