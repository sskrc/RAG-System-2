/**
 * The biosignal extensions another format also uses: `.gdf` (a GUESS graph),
 * `.xdf` (an X68000 disk image), `.atr` (an Atari disk image). The viewer takes
 * the file only when the head carries this format's own mark.
 */

import { sniffGdf } from './gdf';
import { sniffWfdbAnnotation } from './wfdb';
import { sniffXdf } from './xdf';

/** Extensions the registry's sniff applies to; the rest of the family is taken unseen. */
export const BIOSIGNAL_SHARED_EXTENSIONS = ['gdf', 'xdf', 'atr'];

export function sniffBiosignal(head: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if (name.endsWith('.gdf')) return sniffGdf(head, name);
    if (name.endsWith('.xdf')) return sniffXdf(head, name);
    if (name.endsWith('.atr')) return sniffWfdbAnnotation(head, name);
    return true;
}
