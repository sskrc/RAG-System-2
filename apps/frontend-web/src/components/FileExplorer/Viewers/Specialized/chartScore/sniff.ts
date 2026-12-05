/**
 * Registry sniffs for the extensions these formats share with others: the head of the file
 * (`PREVIEW_SNIFF_BYTES`) says whether it is this family's. Extensions not named in a sniff are
 * the family's alone and are taken without reading.
 */

import { isPgs } from './pgs';
import { extOf } from './text';

const headText = (head: Uint8Array): string => new TextDecoder('latin1').decode(head);

/** `.sub` is MicroDVD text or a VobSub / CD image; `.smi` is SAMI or SMILES; `.idx` is a VobSub index or any index; `.sup` is PGS or any file. */
export function sniffCaption(head: Uint8Array, filename: string): boolean {
    const ext = extOf(filename);
    const text = headText(head);
    switch (ext) {
        case 'smi': return /<sami\b/i.test(text);
        case 'sub': return /^\s*\{\d+\}\{\d+\}/.test(text);
        case 'idx': return /^# VobSub index file|^\s*timestamp:\s*\d\d:\d\d:\d\d:\d+\s*,\s*filepos:/im.test(text);
        case 'sup': return isPgs(head);
        default: return true;
    }
}

/** `.chart` is Clone Hero's, `.sm` is StepMania's, `.sus` and `.usc` have other uses; the rest is the family's alone. */
export function sniffRhythmChart(head: Uint8Array, filename: string): boolean {
    const ext = extOf(filename);
    const text = headText(head);
    switch (ext) {
        case 'chart': return /^\s*\[(Song|SyncTrack|Events|(Easy|Medium|Hard|Expert)\w+)\]/im.test(text);
        case 'sm': return /^\s*#(TITLE|BPMS|NOTES|OFFSET|ARTIST|MUSIC)\s*:/im.test(text);
        case 'sus': return /^\s*#(\d{3}[0-9a-z]{2,3}|BPM\d*|TITLE|REQUEST|WAVE|ARTIST)\b/im.test(text);
        case 'usc': return /"usc"\s*:|"objects"\s*:/.test(text);
        default: return true;
    }
}
