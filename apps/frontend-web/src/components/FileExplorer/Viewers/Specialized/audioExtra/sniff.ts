/**
 * Extensions the audio-extra viewers share with other formats, and what each head must carry.
 * `.bnk` is also an FM voice bank, `.lab` a plain-text label (or a colour book), `.ir` / `.ki` /
 * `.sdir` carry whatever a vendor wanted, `.acb` an Adobe colour book, `.awb` an AWB script file,
 * `.sph` a molecular-dynamics file, `.avr` and `.paf` have other owners too.
 */

import { startsWithTag } from './bytes';
import { sniffLab } from './annotations';

const isWaveOrAiff = (h: Uint8Array) =>
    (startsWithTag(h, 'RIFF') && startsWithTag(h, 'WAVE', 8)) || startsWithTag(h, 'RF64') || (startsWithTag(h, 'FORM') && (startsWithTag(h, 'AIFF', 8) || startsWithTag(h, 'AIFC', 8)));

/** Game and research audio: taken when the head has the format's own mark. */
export const GAME_AUDIO_SHARED_EXTENSIONS = ['bnk', 'acb', 'awb', 'sph', 'avr', 'paf', 'adx'];

export function sniffGameAudio(head: Uint8Array, filename: string): boolean {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'bnk': return startsWithTag(head, 'BKHD');
        case 'acb': return startsWithTag(head, '@UTF');
        case 'awb': return startsWithTag(head, 'AFS2');
        case 'sph': return startsWithTag(head, 'NIST_1A');
        case 'avr': return startsWithTag(head, '2BIT');
        case 'paf': return startsWithTag(head, ' paf') || startsWithTag(head, 'fap ');
        case 'adx': return head.length > 4 && head[0] === 0x80 && head[1] === 0x00;
        default: return true;
    }
}

/** Impulse responses: only those that hold a WAVE or AIFF. */
export const IMPULSE_SHARED_EXTENSIONS = ['ir', 'ki', 'sdir'];

export const sniffImpulse = (head: Uint8Array): boolean => isWaveOrAiff(head);

/** `.lab` is taken when the head is `start end label` lines. */
export const ANNOTATION_SHARED_EXTENSIONS = ['lab'];

export const sniffAnnotation = (head: Uint8Array): boolean => sniffLab(head);
