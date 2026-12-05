import { looksLikeBigBed, looksLikeBigWig } from './bigwig';
import { looksLikeMultipleAlignmentMaf } from './alignment';

// Content tests for the extensions the genomics viewers share with other
// formats (`.bw` is an SGI image too, `.sto` is OpenSim's, `.maf` is also the
// cancer Mutation Annotation Format).

const text = (head: Uint8Array, n = 64) => new TextDecoder().decode(head.subarray(0, Math.min(head.length, n)));

/** bigWig or bigBed: the 4-byte mark, in either byte order. */
export const looksLikeBigTrack = (head: Uint8Array): boolean => looksLikeBigWig(head) || looksLikeBigBed(head);

const looksLikeStockholm = (head: Uint8Array): boolean => text(head).trimStart().startsWith('# STOCKHOLM');

/** `.maf` / `.sto` files this family draws: Multiple Alignment Format, Stockholm. */
export const looksLikeAlignmentFile = (head: Uint8Array): boolean => looksLikeMultipleAlignmentMaf(head) || looksLikeStockholm(head);
