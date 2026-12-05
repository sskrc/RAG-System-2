// What tells this family's files from the others that share an extension
// (`.wav` is every WAV, `.dsf` is DSD, `.fxp` is FoxPro, `.vital` is a Vim
// plugin, `.song` and `.omf` have other users). Each test reads only the head.

import { isCfb } from '../cfb/cfbReader';
import { looksLikeOmf } from './aaf';
import { looksLikeMub } from './mub';
import { looksLikeProTools } from './proTools';
import { looksLikePsf } from './psf';
import { looksLikeRcp } from './rcp';
import { STUDIO_ONE_MARKS } from './studioOne';
import { sniffWavChunks } from './wavChunks';

const latin1 = (head: Uint8Array, n = 4096) => new TextDecoder('latin1').decode(head.subarray(0, n));
const startsWith = (head: Uint8Array, s: string) => head.length >= s.length && s.split('').every((c, i) => head[i] === c.charCodeAt(0));

/** A zip whose first entries are a Studio One song's (Song/song.xml, Devices/audiomixer.xml, metainfo.xml). */
function looksLikeStudioOneSong(head: Uint8Array): boolean {
    if (!startsWith(head, 'PK')) return false;
    const text = latin1(head, 65536);
    return STUDIO_ONE_MARKS.some((m) => text.includes(m));
}

/** For the extensions the audio-project viewer shares with other formats: whether the head is this family's. */
export function sniffAudioProject(head: Uint8Array, filename: string): boolean {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'wav':
        case 'wave': return sniffWavChunks(head);
        case 'ptx':
        case 'ptf':
        case 'pts': return looksLikeProTools(head);
        case 'dsf': return looksLikePsf(head);
        case 'song': return looksLikeStudioOneSong(head);
        case 'omf': return looksLikeOmf(head);
        case 'fxp':
        case 'fxb': return startsWith(head, 'CcnK');
        case 'vital': return /^\s*\{/.test(latin1(head, 64)) && /"(preset_name|synth_version|settings)"/.test(latin1(head));
        case 'h2p': return /\/\*@Meta|^#(cm|defaults|AM)=/m.test(latin1(head));
        case 'aaf': return isCfb(head);
        case 'mub': return looksLikeMub(head);
        default: return true;
    }
}

/** `.rcp` is also an Emacs package recipe: the Recomposer mark decides. */
export function sniffRecomposer(head: Uint8Array): boolean {
    return looksLikeRcp(head);
}
