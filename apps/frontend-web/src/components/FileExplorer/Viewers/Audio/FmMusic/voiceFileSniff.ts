/* Whether the first bytes of a file are an FM voice of one of the four voice formats: VOPM's bank (`.opm`), TFM Music Maker's instrument (`.tfi`), DefleMask's preset (`.dmp`) and
   Gens KMod's dump (`.y12`).

   None has a mark inside. `.dmp` is the extension of a Windows memory dump and of others, and the other three are not marked either, so the row takes a file only when the head is laid
   out as the format says: its length where it has one (`.tfi` is 42 bytes, `.y12` 128, `.dmp` 50 or 51: a longer file is not one) and every field inside the range the format gives it.
   A `.dmp` of a macro instrument (the Game Boy's, the NES's, ...) has no operators and is not taken. The server's sniffs (core/src/song_text.rs: `looks_like_dmp` and the others) are
   these, and the two must agree; voiceFileSniff.test.ts and the Rust tests hold the same examples.

   `.dmp`: version 11 is `0B` system mode FMS FB ALG AMS and 4 operators of 11 bytes (MULT TL AR D1R D1L RR AM RS DT D2R SSG-EG); version 10 has no system byte and version 9 has
   an operator count there (DefleMask's own DMP_SPECS files). The system is 2 (the Genesis, the YM2612) or 8 (the YM2151, whose DT byte carries DT2 in its upper nibble). */

export type VoiceFileFormat = 'opm' | 'tfi' | 'dmp' | 'y12';

/** The largest `.opm` file the viewer reads: a bank of voices as VOPM writes them, a few hundred bytes each. A larger file is not a bank. */
export const OPM_FILE_MAX = 256 * 1024;
export const TFI_FILE_BYTES = 42;
export const Y12_FILE_BYTES = 128;
/** The `.dmp` file of version 10 is 50 bytes; versions 9 and 11 are 51. */
export const DMP_FILE_MAX = 51;
/** How much of an `.opm` file is looked at to say whether it is one (the registry reads this much of any file). */
export const OPM_SNIFF_BYTES = 64 * 1024;

const dmpOperatorOk = (head: Uint8Array, at: number, arcade: boolean): boolean =>
    head[at] <= 15 && head[at + 1] <= 127 && head[at + 2] <= 31 && head[at + 3] <= 31 && head[at + 4] <= 15 && head[at + 5] <= 15 && head[at + 6] <= 1 && head[at + 7] <= 3
    && (arcade ? (head[at + 8] & 15) <= 7 && head[at + 8] >> 4 <= 3 : head[at + 8] <= 7) && head[at + 9] <= 31 && head[at + 10] <= 15;

export function looksLikeDmp(head: Uint8Array): boolean {
    let system: number;
    let fields: number;
    if (head.length === 51 && head[0] === 9 && head[1] === 1 && head[2] === 1) [system, fields] = [2, 3];
    else if (head.length === 50 && head[0] === 10 && head[1] === 1) [system, fields] = [2, 2];
    else if (head.length === 51 && head[0] === 11 && (head[1] === 2 || head[1] === 8) && head[2] === 1) [system, fields] = [head[1], 3];
    else return false;
    if (head[fields] > 7 || head[fields + 1] > 7 || head[fields + 2] > 7 || head[fields + 3] > 3) return false;
    for (let at = fields + 4; at < head.length; at += 11) if (!dmpOperatorOk(head, at, system === 8)) return false;
    return true;
}

export function looksLikeTfi(head: Uint8Array): boolean {
    if (head.length !== TFI_FILE_BYTES || head[0] > 7 || head[1] > 7) return false;
    for (let at = 2; at < head.length; at += 10) {
        const ok = head[at] <= 15 && head[at + 1] <= 7 && head[at + 2] <= 127 && head[at + 3] <= 3 && head[at + 4] <= 31 && head[at + 5] <= 31 && head[at + 6] <= 31
            && head[at + 7] <= 15 && head[at + 8] <= 15 && head[at + 9] <= 15;
        if (!ok) return false;
    }
    return true;
}

export function looksLikeY12(head: Uint8Array): boolean {
    if (head.length !== Y12_FILE_BYTES || head[64] > 7 || head[65] > 7) return false;
    for (let at = 0; at < 64; at += 16) {
        // DT/MUL, TL (0 to 127), RS/AR (bit 5 unused), AM/D1R (bits 5 and 6 unused), D2R (0 to 31), SL/RR, SSG-EG (0 to 15)
        if (head[at + 1] > 127 || (head[at + 2] & 0x20) !== 0 || (head[at + 3] & 0x60) !== 0 || head[at + 4] > 31 || head[at + 6] > 15) return false;
    }
    return true;
}

const OPM_TAGS = ['@:', 'CH:', 'M1:', 'C1:', 'M2:', 'C2:'] as const;

/** A text with a line `@:`, a line `CH:` and the four operator lines (a line may start with spaces or tabs); a NUL byte is not text. */
export function looksLikeOpm(head: Uint8Array): boolean {
    if (head.length > OPM_SNIFF_BYTES) return false;
    const seen = new Set<string>();
    let start = 0;
    for (let i = 0; i <= head.length; i++) {
        if (head[i] === 0) return false;
        if (i < head.length && head[i] !== 0x0a && head[i] !== 0x0d) continue;
        let at = start;
        while (at < i && (head[at] === 0x20 || head[at] === 0x09 || head[at] === 0x0c)) at++;
        for (const tag of OPM_TAGS) {
            let matches = at + tag.length <= i;
            for (let k = 0; matches && k < tag.length; k++) matches = head[at + k] === tag.charCodeAt(k);
            if (matches) seen.add(tag);
        }
        start = i + 1;
    }
    return seen.size === OPM_TAGS.length;
}
