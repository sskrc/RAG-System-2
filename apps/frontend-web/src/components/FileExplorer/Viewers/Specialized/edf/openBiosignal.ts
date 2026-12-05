/** Which reader opens a file, by its extension. */

import type { EdfFile } from './edfParser';
import { extensionOf, type OpenContext, type OpenedBiosignal } from './biosignal';
import { openBrainVision } from './brainvision';
import { openGdf } from './gdf';
import { openIshne } from './ishne';
import { openWfdb } from './wfdb';
import { openXdf } from './xdf';

/** Open what the extension says; an EDF / BDF goes to `openEdfBytes`. */
export async function openBiosignal(ctx: OpenContext, openEdfBytes: (bytes: Uint8Array) => EdfFile): Promise<OpenedBiosignal> {
    switch (extensionOf(ctx.filename)) {
        case 'vhdr': case 'vmrk': case 'eeg': return openBrainVision(ctx);
        case 'gdf': return openGdf(ctx);
        case 'xdf': return openXdf(ctx);
        case 'hea': case 'atr': return openWfdb(ctx);
        case 'ishne': return openIshne(ctx);
        default: return { file: openEdfBytes(ctx.main.bytes), headOnly: ctx.main.truncated };
    }
}
