import { isElfCore, isMinidump } from './dump';
import { isMsfPdb } from './pdb';
import { sniffLinkerMap } from './linkerMap';
import { isClassFile } from './classfile';
import { isAsl } from './asl';
import { isPrefetch } from './prefetch';
import { sniffRegText } from './hive';

// The extensions the developer / forensic viewer shares with something else, decided
// on the head of the file (`PREVIEW_SNIFF_BYTES`): `.dmp` is also an FM voice patch,
// `.pdb` a molecule or a PalmDoc book, `.class` a Mach-O fat binary, `.map` a source map,
// `.core` plain text, `.reg` an INI-like file, `.pf` a PF firewall rule file, `.asl` anything.

/** The extensions `sniffDevForensic` decides. */
export const DEV_FORENSIC_SHARED_EXTENSIONS = ['dmp', 'pdb', 'class', 'map', 'core', 'reg', 'pf', 'asl'];

export function sniffDevForensic(head: Uint8Array, filename: string): boolean {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    switch (ext) {
        case 'dmp': return isMinidump(head);
        case 'pdb': return isMsfPdb(head);
        case 'class': return isClassFile(head);
        case 'map': return sniffLinkerMap(head);
        case 'core': return isElfCore(head);
        case 'reg': return sniffRegText(head);
        case 'pf': return isPrefetch(head);
        case 'asl': return isAsl(head);
        default: return true;
    }
}
