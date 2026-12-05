import { isJascPal, isRiffPal } from '../palette/parse';
import { looksLikeNesChr } from '../headSniff';
import { isNesSystemPalette } from './chr';

/**
 * `.pal` belongs to this viewer when it is a bare NES system palette (192 or 1536 bytes: the
 * whole file is in the head) and not the RIFF / JASC palette of the swatch viewer.
 */
const looksLikeNesPalette = (head: Uint8Array): boolean => isNesSystemPalette(head) && !isRiffPal(head) && !isJascPal(head);

/** The tile row's shared extensions: `.pal` by its size, `.chr` by not being a Borland BGI font. */
export const TILE_SNIFF_EXTENSIONS = ['pal', 'chr'] as const;
export const sniffTile = (head: Uint8Array, filename: string): boolean =>
    /\.chr$/i.test(filename) ? looksLikeNesChr(head) : looksLikeNesPalette(head);
