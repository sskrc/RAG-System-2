// Content check for the single Gerber / Excellon layer files.

import { looksLikeExcellon, looksLikeGerberText } from '../gerber/gerberStack';
import { headText } from './text';

/** Excellon drill files are `.drl` and `.xln`; the rest of the Gerber extensions carry copper, mask, silk, paste, outline. */
export const isDrillName = (filename: string): boolean => /\.(drl|xln|drd|txt)$/i.test(filename);

/**
 * `.gbr` (also a GIMP brush) and `.gbs` (also a Game Boy sound file) are a Gerber
 * layer only if the head is the Gerber text: a format-statement, a comment, a
 * unit statement or an aperture definition. The other extensions of the row are
 * taken as they are.
 */
export function isGerberLayer(head: Uint8Array, filename: string): boolean {
    if (!/\.(gbr|gbs)$/i.test(filename)) return true;
    const text = headText(head, 4096);
    return looksLikeGerberText(text) && (/%FS[LTD]?[AI]/.test(text) || /%MO(IN|MM)/.test(text) || /^\s*G04\b/m.test(text) || /%ADD\d+/.test(text) || /^\s*G7[05]\*/m.test(text) || looksLikeExcellon(text));
}
