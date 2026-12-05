import { ASE_MAGIC } from './aseprite';
import { SGI_MAGIC } from './sgi';

/** `.bw` is an SGI image or a bigWig track, `.rgb` an SGI image or anything: the SGI magic 0x01DA (big-endian) tells them apart. */
const looksLikeSgi = (head: Uint8Array): boolean =>
    head.length >= 4 && ((head[0] << 8) | head[1]) === SGI_MAGIC && (head[2] === 0 || head[2] === 1) && (head[3] === 1 || head[3] === 2);

/** `.ase` is an Aseprite sprite or an Adobe swatch exchange (ASEF): Aseprite has 0xA5E0 at offset 4. */
const looksLikeAseprite = (head: Uint8Array): boolean =>
    head.length >= 8 && (head[4] | (head[5] << 8)) === ASE_MAGIC;

/** `.pic` and `.pi`: Pi's `Pi` and a comment that ends at 0x1A; MAG's `MAKI02` and MAKI's `MAKI01A ` / `MAKI01B `. */
const looksLikePi = (head: Uint8Array): boolean => head.length >= 20 && head[0] === 0x50 && head[1] === 0x69 && head.subarray(2, 1024).includes(0x1a);
const looksLikeMagOrMaki = (head: Uint8Array): boolean => {
    const sig = String.fromCharCode(...head.subarray(0, 8));
    return sig.startsWith('MAKI02') || sig === 'MAKI01A ' || sig === 'MAKI01B ';
};

/** `.ff` is farbfeld: its `farbfeld` signature and a header. */
const looksLikeFarbfeld = (head: Uint8Array): boolean => head.length >= 16 && String.fromCharCode(...head.subarray(0, 8)) === 'farbfeld';

/** The extensions of this family that other formats use too: the sniff below is asked of these only. */
export const RETRO_IMAGE_SNIFF_EXTENSIONS = ['bw', 'rgb', 'rgba', 'ase', 'pic', 'pi', 'ff'] as const;

/**
 * The registry's single test for this family's shared extensions: `.bw` / `.rgb` / `.rgba` by the SGI magic,
 * `.ase` by Aseprite's, `.pic` / `.pi` by the Japanese formats' signatures, `.ff` by farbfeld's.
 * A file with no mark opens as text or hex.
 */
export const looksLikeRetroImage = (head: Uint8Array, filename: string): boolean => {
    switch (filename.toLowerCase().split('.').pop()) {
        case 'bw': case 'rgb': case 'rgba': return looksLikeSgi(head);
        case 'pic': return looksLikePi(head) || looksLikeMagOrMaki(head);
        case 'pi': return looksLikePi(head);
        case 'ff': return looksLikeFarbfeld(head);
        default: return looksLikeAseprite(head);
    }
};
