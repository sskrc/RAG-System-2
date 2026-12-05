import { parseAaf, parseOmf } from './aaf';
import { parseMub } from './mub';
import type { AudioProjectInfo } from './model';
import { parsePreset } from './presets';
import { parseProTools } from './proTools';
import { parsePsf } from './psf';
import { parseStudioOneSong } from './studioOne';

/** Bytes of a file read whole (the compound and archive formats need all of it). */
export const MAX_FILE_BYTES = 192 * 1024 * 1024;

/** The extensions whose chunks are read by Range requests, not from the whole file. */
export const isWavFamily = (filename: string): boolean => /\.(wav|wave|bwf|amb)$/i.test(filename);

export function openAudioProject(bytes: Uint8Array, filename: string): AudioProjectInfo {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'song': return parseStudioOneSong(bytes);
        case 'ptx':
        case 'ptf':
        case 'pts': return parseProTools(bytes);
        case 'aaf': return parseAaf(bytes);
        case 'omf': return parseOmf(bytes);
        case 'mub': return parseMub(bytes);
        case 'fxp':
        case 'fxb':
        case 'vstpreset':
        case 'aupreset':
        case 'vital':
        case 'h2p': return parsePreset(bytes, filename);
        default: return parsePsf(bytes);
    }
}
