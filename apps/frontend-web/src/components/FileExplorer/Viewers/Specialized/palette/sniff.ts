import { isJascPal, isRiffPal } from './parse';

/** `.ase` is Adobe Swatch Exchange ('ASEF') or an Aseprite sprite: only the first is the swatch viewer's. */
const looksLikeAse = (head: Uint8Array): boolean => head.length >= 4 && head[0] === 0x41 && head[1] === 0x53 && head[2] === 0x45 && head[3] === 0x46;

/** `.pal` is a RIFF palette or a JASC palette here; the NES palette (bare 192 bytes) is the tile viewer's. */
const looksLikeColorPal = (head: Uint8Array): boolean => isRiffPal(head) || isJascPal(head);

/** The registry's one test for this viewer's shared extensions. */
export const looksLikeSwatchFile = (head: Uint8Array, filename: string): boolean =>
    filename.toLowerCase().endsWith('.ase') ? looksLikeAse(head) : looksLikeColorPal(head);
