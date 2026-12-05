import { ASE_MAGIC } from './aseprite';
import { SGI_MAGIC } from './sgi';

/** `.bw` is an SGI image or a bigWig track: the SGI magic 0x01DA (big-endian) tells them apart. */
const looksLikeSgi = (head: Uint8Array): boolean =>
    head.length >= 4 && ((head[0] << 8) | head[1]) === SGI_MAGIC && (head[2] === 0 || head[2] === 1) && (head[3] === 1 || head[3] === 2);

/** `.ase` is an Aseprite sprite or an Adobe swatch exchange (ASEF): Aseprite has 0xA5E0 at offset 4. */
const looksLikeAseprite = (head: Uint8Array): boolean =>
    head.length >= 8 && (head[4] | (head[5] << 8)) === ASE_MAGIC;

/** The registry's single test for this family's shared extensions: `.bw` is judged by the SGI magic, `.ase` by Aseprite's. */
export const looksLikeRetroImage = (head: Uint8Array, filename: string): boolean =>
    filename.toLowerCase().endsWith('.bw') ? looksLikeSgi(head) : looksLikeAseprite(head);
