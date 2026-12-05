// Content checks for the extensions this family shares with another format.
// Both take the head of the file (`PREVIEW_SNIFF_BYTES`) and its name, the
// shape the registry's `sniff.test` wants.

import { looksLikeGramsSpc } from './spc';
import { looksLikeLasText } from './las';

/** `.spc` that is a GRAMS spectrum, not an SNES-SPC700 music file. */
export const isGramsSpc = (head: Uint8Array, filename: string): boolean => /\.spc$/i.test(filename) && looksLikeGramsSpc(head);

/** `.las` that is a Log ASCII Standard well log (starts with `~V`), not LiDAR (`LASF`). */
export const isLasWellLog = (head: Uint8Array, filename: string): boolean => /\.las$/i.test(filename) && looksLikeLasText(head);
