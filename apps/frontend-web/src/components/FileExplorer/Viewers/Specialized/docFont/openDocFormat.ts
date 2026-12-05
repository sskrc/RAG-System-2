import { openDvi } from './dvi';
import { openLit, openLrf, openPalmDatabase, openPml } from './ebook';
import { openIchitaro } from './ichitaro';
import { openCab, openOneNote } from './onenote';
import type { DocInfo } from './model';
import { openWinHelp } from './winhelp';

/** The most the viewer reads of a document. */
export const MAX_DOC_BYTES = 64 * 1024 * 1024;

const extOf = (filename: string): string => filename.toLowerCase().split('.').pop() ?? '';

export function openDocFormat(bytes: Uint8Array, filename: string): DocInfo {
    switch (extOf(filename)) {
        case 'jtd':
        case 'jtdc':
        case 'jtt':
            return openIchitaro(bytes, filename);
        case 'dvi':
        case 'xdv':
            return openDvi(bytes);
        case 'one':
            return openOneNote(bytes);
        case 'onepkg':
            return openCab(bytes);
        case 'hlp':
            return openWinHelp(bytes);
        case 'lit':
            return openLit(bytes);
        case 'lrf':
            return openLrf(bytes);
        case 'pml':
            return openPml(bytes);
        default:
            return openPalmDatabase(bytes);
    }
}
