import { isJascPal, isRiffPal } from '../palette/parse';
import { isNesSystemPalette } from './chr';

/**
 * `.pal` belongs to this viewer when it is a bare NES system palette (192 or 1536 bytes: the
 * whole file is in the head) and not the RIFF / JASC palette of the swatch viewer.
 */
export const looksLikeNesPalette = (head: Uint8Array): boolean => isNesSystemPalette(head) && !isRiffPal(head) && !isJascPal(head);
