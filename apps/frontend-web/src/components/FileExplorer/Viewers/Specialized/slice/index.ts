import { isAnycubic, parseAnycubic } from './anycubic';
import { isBgcode, parseBgcode } from './bgcode';
import { isChitu, parseChitu } from './chitu';
import { isGoo, parseGoo } from './goo';
import { parseSl1 } from './sl1';
import type { SliceModel } from './types';

export type { SliceModel } from './types';

/** The file read by what it is (its magic), not only by its name. */
export const parseSlice = (b: Uint8Array): SliceModel => {
    if (isBgcode(b)) return parseBgcode(b);
    if (isChitu(b)) return parseChitu(b);
    if (isGoo(b)) return parseGoo(b);
    if (isAnycubic(b)) return parseAnycubic(b);
    if (b[0] === 0x50 && b[1] === 0x4b) return parseSl1(b);
    throw new Error('not a supported slice file');
};
