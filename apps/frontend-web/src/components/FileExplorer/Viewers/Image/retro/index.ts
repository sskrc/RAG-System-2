import { decodeAseprite } from './aseprite';
import { decodeCineon, decodeDpx } from './dpx';
import { decodeFarbfeld } from './farbfeld';
import { decodeIff } from './iff';
import { decodeMag, decodeMaki, decodePi } from './japan';
import { decodePcx } from './pcx';
import { decodePfm } from './pfm';
import { decodePict } from './pict';
import { decodePiskel, decodePyxel } from './dotEditors';
import { decodeQoi } from './qoi';
import { decodeRas } from './ras';
import { decodeSgi } from './sgi';
import { ascii, fail, type Decoder } from './types';

/** `.pic` and the other Japanese extensions: told apart by their signatures. */
const decodeJapanese: Decoder = (b) => {
    if (b[0] === 0x50 && b[1] === 0x69) return decodePi(b);
    const sig = ascii(b, 0, 6);
    if (sig === 'MAKI02') return decodeMag(b);
    if (sig === 'MAKI01') return decodeMaki(b);
    return fail('unsupported Japanese image format');
};

const BY_EXTENSION: Record<string, Decoder> = {
    qoi: decodeQoi,
    pcx: decodePcx,
    sgi: decodeSgi, rgb: decodeSgi, rgba: decodeSgi, bw: decodeSgi,
    ras: decodeRas, sun: decodeRas,
    pict: decodePict, pct: decodePict,
    iff: decodeIff, ilbm: decodeIff, lbm: decodeIff,
    pi: decodePi, mag: decodeMag, mki: decodeMaki, pic: decodeJapanese, q0: decodeJapanese, q4: decodeJapanese,
    farbfeld: decodeFarbfeld, ff: decodeFarbfeld,
    pfm: decodePfm, cin: decodeCineon, dpx: decodeDpx,
    ase: decodeAseprite, aseprite: decodeAseprite,
    pyxel: decodePyxel, piskel: decodePiskel,
};

/** The decoder for a file name's extension, or null. */
export const retroDecoderFor = (filename: string): Decoder | null => {
    const dot = filename.lastIndexOf('.');
    return dot < 0 ? null : (BY_EXTENSION[filename.slice(dot + 1).toLowerCase()] ?? null);
};

/** The largest file the viewer reads. */
export const RETRO_MAX_BYTES = 256 * 1024 * 1024;
