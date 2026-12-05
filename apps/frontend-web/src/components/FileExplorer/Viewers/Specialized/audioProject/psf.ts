// Portable Sound Format (.psf, .minipsf, .psf2, .ssf, .dsf, .gsf, .usf, .2sf,
// .qsf and their mini- forms): "PSF" and a version byte, three sizes, a
// zlib-compressed program, then optionally "[TAG]" and lines of key=value
// text. What is shown is the header and the tags (title, game, artist, length,
// the library files a mini file needs); the program is machine code of a
// console and is not run (the layout is Neill Corlett's psf_format.txt).

import { fmtNum, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const PSF_VERSIONS: Record<number, string> = {
    0x01: 'Sony PlayStation (PSF)',
    0x02: 'Sony PlayStation 2 (PSF2)',
    0x11: 'Sega Saturn (SSF)',
    0x12: 'Sega Dreamcast (DSF)',
    0x13: 'Sega Genesis',
    0x21: 'Nintendo 64 (USF)',
    0x22: 'Game Boy Advance (GSF)',
    0x23: 'Super NES (SNSF)',
    0x24: 'Capcom QSound (QSF)',
    0x41: 'Nintendo DS (2SF)',
};

/** "PSF" and a version byte a PSF family knows. */
export function looksLikePsf(head: Uint8Array): boolean {
    return head.length >= 16 && head[0] === 0x50 && head[1] === 0x53 && head[2] === 0x46 && head[3] in PSF_VERSIONS;
}

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const MAX_TAG_BYTES = 1024 * 1024;

/** `1:23.45`, `83.5` or `1:02:03` as seconds. */
function seconds(text: string): number | null {
    const parts = text.trim().split(':');
    if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
    return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

export function parsePsf(bytes: Uint8Array): AudioProjectInfo {
    if (!looksLikePsf(bytes)) throw new ProjectFormatError('Not a PSF file (no PSF header).');
    const reserved = u32(bytes, 4);
    const program = u32(bytes, 8);
    const tagAt = 16 + reserved + program;
    const notes: string[] = [];
    const tags: [string, string][] = [];
    if (tagAt + 5 <= bytes.length && String.fromCharCode(...bytes.subarray(tagAt, tagAt + 5)) === '[TAG]') {
        const raw = bytes.subarray(tagAt + 5, Math.min(bytes.length, tagAt + 5 + MAX_TAG_BYTES));
        // tags are UTF-8; some old files are Latin-1
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = new TextDecoder('latin1').decode(raw); }
        for (const line of text.split(/\r?\n|\n/)) {
            const eq = line.indexOf('=');
            if (eq <= 0) continue;
            const key = line.slice(0, eq).trim();
            const value = line.slice(eq + 1).trim();
            const last = tags[tags.length - 1];
            if (last && last[0] === key) last[1] += `\n${value}`;
            else tags.push([key, value]);
        }
    } else notes.push('The file has no [TAG] section.');
    const tag = (k: string) => tags.find(([key]) => key.toLowerCase() === k)?.[1] ?? '';
    const length = seconds(tag('length'));
    const fade = seconds(tag('fade'));
    const main: [string, string][] = [
        ['Platform', PSF_VERSIONS[bytes[3]] ?? `version 0x${bytes[3].toString(16)}`],
        ['Title', tag('title')],
        ['Artist', tag('artist')],
        ['Game', tag('game')],
        ['Year', tag('year')],
        ['Genre', tag('genre')],
        ['Copyright', tag('copyright')],
        ['Ripped by', tag('psfby') || tag('usfby') || tag('gsfby') || tag('2sfby') || tag('ssfby') || tag('dsfby') || tag('qsfby')],
        ['Length', length !== null ? `${fmtNum(length, 2)} s` : tag('length')],
        ['Fade', fade !== null ? `${fmtNum(fade, 2)} s` : tag('fade')],
        ['Comment', tag('comment')],
    ];
    const libs = tags.filter(([k]) => /^_lib\d*$/i.test(k));
    const shown = new Set(['title', 'artist', 'game', 'year', 'genre', 'copyright', 'psfby', 'usfby', 'gsfby', '2sfby', 'ssfby', 'dsfby', 'qsfby', 'length', 'fade', 'comment']);
    const rest = tags.filter(([k]) => !shown.has(k.toLowerCase()) && !/^_lib\d*$/i.test(k));
    const sections: Section[] = [{ kind: 'kv', title: 'Tags', rows: main.filter(([, v]) => v) }];
    sections.push({ kind: 'kv', title: 'File', rows: [['Reserved area', `${reserved} bytes`], ['Program (compressed)', `${program} bytes`], ['File size', `${bytes.length} bytes`]] });
    if (libs.length) sections.push({ kind: 'table', title: 'Library files', columns: ['Tag', 'File'], rows: libs.map(([k, v]) => [k, v]) });
    if (rest.length) sections.push({ kind: 'table', title: 'Other tags', columns: ['Tag', 'Value'], rows: rest.map(([k, v]) => [k, v]) });
    notes.push('The program is the console\'s own code; it is not played here.');
    if (libs.length && program === 0) notes.push('A mini file: its music data is in the library files named above.');
    return { format: PSF_VERSIONS[bytes[3]] ?? 'PSF', sections, notes };
}
