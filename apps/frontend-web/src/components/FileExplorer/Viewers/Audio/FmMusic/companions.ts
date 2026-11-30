/* The files a song names: the names, where they are looked for, and what is done with what is found.

   A PMD song names its PCM files (an ADPCM bank, two banks of the PPZ8) by name, without a directory and without an
   extension, and the player looks for them next to the song. The names are bytes of the song, which is not trusted
   (fm-music-viewer-2026-11-14.md 3.6, "名前は曲が持つ ... 呼び手が絞る"): a name that is not a plain DOS-style name is not asked
   for. Nothing here reaches a place the song did not name by a name of this kind: no slash, no backslash, no dots, no drive,
   no control character, and the server's `relative` route is given the name alone (a path of one segment).

   The server compares names byte for byte (the `dir_entries` table has no collation: apps/backend-rs/src/storage/tree/entries.rs
   `entry_child`), so `TEST.PPC` and `test.ppc` are two files. DOS songs are written in upper case and unpacked in either, so a
   name is asked for as the song wrote it, in upper case, in lower case, and then as the file named like the song itself.
   The first that is there is taken. How many names are asked for, how large a file is taken, how long a read may take, and
   how many files, are all limited; nothing a song says makes more requests than MAX_COMPANIONS * MAX_CANDIDATES. */

import type { CompanionSlotRule } from './fmEngines';
import type { FmCompanion, FmFile } from './engine-protocol';
import { decodeSjis, isUnprintable } from './fmSongText';
import { RHYTHM_ROM_SIZE } from './rhythmRom';

/** At most this many of the files a song names are asked for (a PMD song has three slots that are read). */
export const MAX_COMPANIONS = 4;
/** PMD's slot of the voice file a song with notes and no tone table leans on (wrapper.c: FM98_PCM_SLOT_TONE). It is no file the song names and is never asked for: the engine says `unsupported`, and the notice says why the FM parts are off. */
export const EXTERNAL_TONE_SLOT = 4;
/** At most this many names are asked for to find one file. */
export const MAX_CANDIDATES = 24;
/** A DOS name: 8 characters and a dot and 3 characters. The engine gives 8 bytes; a longer name is not a name. */
const MAX_NAME_BYTES = 12;
const MAX_NAME_CHARS = 12;
const MAX_SONG_STEM_CHARS = 64;
/** An invalid name is shown in a few characters. */
const MAX_SHOWN_CHARS = 24;

/** The ROM a person may put next to a song, which the rhythm part plays from instead of the substitute samples. */
export const USER_RHYTHM_ROM_NAME = 'ym2608_adpcm_rom.bin';

/** The characters no file name here has: a path separator, a drive, a path pattern. */
const FORBIDDEN = /[/\\:*?"<>|\u{fffd}]/u;

/**
 * A name as text, made fit to ask the server for, or null. A name has no separator, no control character or character that
 * hides or reorders what is shown, none of a path's pattern characters, no space at its ends, and is not nothing but dots;
 * `dots` says whether a dot may be inside (the song's own file name may have some; a name the song gives may not, the engine
 * having cut it at the first). It is returned in its composed form.
 */
export function cleanCompanionStem(text: string, { maxChars, dots }: { maxChars: number; dots: boolean }): string | null {
    const stem = text.normalize('NFC');
    if (!stem || /^\s|\s$/u.test(stem)) return null;
    if (FORBIDDEN.test(stem)) return null;
    if (!dots && stem.includes('.')) return null;
    if (/^\.+$/.test(stem)) return null;
    let chars = 0;
    for (const char of stem) {
        const code = char.codePointAt(0) ?? 0;
        if (code < 0x20 || isUnprintable(code)) return null;
        if (++chars > maxChars) return null;
    }
    return stem;
}

export type CompanionName = { kind: 'name'; name: string } | { kind: 'empty' } | { kind: 'invalid'; shown: string };

/** The name a song gave a file (the engine's bytes, in Shift_JIS), judged. */
export function cleanCompanionName(nameBytes: Uint8Array): CompanionName {
    let end = nameBytes.length;
    while (end > 0 && nameBytes[end - 1] === 0x20) end--;
    if (end === 0) return { kind: 'empty' };
    const shown = () => decodeSjis(nameBytes.subarray(0, Math.min(end, 4 * MAX_SHOWN_CHARS))).slice(0, MAX_SHOWN_CHARS);
    if (end > MAX_NAME_BYTES) return { kind: 'invalid', shown: shown() };
    let text: string;
    try {
        text = new TextDecoder('shift_jis').decode(nameBytes.subarray(0, end));
    } catch {
        return { kind: 'invalid', shown: shown() };
    }
    const name = cleanCompanionStem(text, { maxChars: MAX_NAME_CHARS, dots: false });
    return name === null ? { kind: 'invalid', shown: shown() } : { kind: 'name', name };
}

/** Case as DOS had it: only the letters of ASCII change. */
const asciiUpper = (text: string) => text.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
const asciiLower = (text: string) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/** The song's own name without its last extension, if it is something a file can be named after. */
function songStemOf(songFilename: string): string | null {
    const base = songFilename.split('/').pop() ?? '';
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : '';
    return cleanCompanionStem(stem, { maxChars: MAX_SONG_STEM_CHARS, dots: true }) === null ? null : stem;
}

/**
 * The file names to ask for, in the order they are tried: the name as the song wrote it with the extension in upper case,
 * in upper case, in lower case, as written with the extension in lower case; the same for the name decomposed, where that
 * is another spelling (a file made on a Mac); then the song's own name. `extensions` are in upper case and in the order
 * they are tried. Never the same name twice, never more than MAX_CANDIDATES.
 */
export function companionCandidates(name: string, extensions: readonly string[], songFilename: string): string[] {
    const out: string[] = [];
    const add = (stem: string, extension: string) => {
        const candidate = `${stem}.${extension}`;
        if (!out.includes(candidate)) out.push(candidate);
    };
    const upper = (extension: string) => extension.toUpperCase();
    const lower = (extension: string) => extension.toLowerCase();
    const composed = name.normalize('NFC');
    const decomposed = name.normalize('NFD');
    const styles: [(stem: string) => string, (extension: string) => string][] = [
        [(stem) => stem, upper],
        [asciiUpper, upper],
        [asciiLower, lower],
        [(stem) => stem, lower],
    ];
    for (const [stemOf, extensionOf] of styles) for (const extension of extensions) add(stemOf(composed), extensionOf(extension));
    if (decomposed !== composed) {
        for (const [stemOf, extensionOf] of [styles[0], styles[3]]) for (const extension of extensions) add(stemOf(decomposed), extensionOf(extension));
    }
    const songStem = songStemOf(songFilename);
    if (songStem !== null) {
        for (const [stemOf, extensionOf] of [styles[0], styles[1], styles[2]]) for (const extension of extensions) add(stemOf(songStem), extensionOf(extension));
    }
    return out.slice(0, MAX_CANDIDATES);
}

// ── asking the server

/** What the server said about one name next to the song. */
export type RelativeAnswer =
    | { kind: 'found'; bytes: Uint8Array }
    | { kind: 'missing' }
    /** There is such a file and it is larger than was asked for; none of it is given. */
    | { kind: 'tooLarge' }
    /** The server failed, did not answer in time, or answered what is not a file. */
    | { kind: 'unreadable' }
    /** The song was opened through a link that is one file: it has no neighbours. */
    | { kind: 'shared' };

export interface RelativeReader {
    /**
     * The file called `path` next to the song, at most `limit` bytes of it. A larger file is `tooLarge` and none of it is read
     * (`refuse`), or its first `limit` bytes are what is given (`prefix`). `signal` ends the request (the song was left: nothing more is wanted).
     */
    read(path: string, limit: number, onLarge: 'refuse' | 'prefix', signal?: AbortSignal): Promise<RelativeAnswer>;
}

export type CompanionProblemReason = 'invalid' | 'tooLarge' | 'unreadable' | 'shared';

/** A file the song names that was not taken, and why; the screen says it. (A file that is simply not there is not a problem here: the engine's own notice says it.) */
export interface CompanionProblem {
    slot: number;
    name: string;
    reason: CompanionProblemReason;
}

type Outcome = { kind: 'found'; bytes: Uint8Array } | { kind: 'missing' } | { kind: 'problem'; reason: Exclude<CompanionProblemReason, 'invalid'> };

async function lookFor(name: string, rule: CompanionSlotRule, songFilename: string, reader: RelativeReader, signal?: AbortSignal): Promise<Outcome> {
    for (const candidate of companionCandidates(name, rule.extensions, songFilename)) {
        const answer = await reader.read(candidate, rule.maxBytes, 'refuse', signal);
        // a song that is left is not looked for any more, and what the end of the request made of the answer is not an answer
        if (signal?.aborted) return { kind: 'missing' };
        if (answer.kind === 'found') return { kind: 'found', bytes: answer.bytes };
        if (answer.kind === 'missing') continue;
        // a file that is there and cannot be had is not a reason to take another with a likeness of its name
        return { kind: 'problem', reason: answer.kind };
    }
    return { kind: 'missing' };
}

/**
 * The files a song needs, looked for next to it. Only a file the engine says is `needed` is asked for, once for each slot; a
 * name that is not a name is not asked for at all. What is found is given with its slot (to be loaded with the song); what
 * could not be taken is a problem with its reason. A name that is not there under any of its spellings is neither: the engine's
 * notice already says it is not found. `signal` ends the search: from then on nothing is asked for, and what it ended is neither a file nor a problem.
 */
export async function resolveCompanions(
    needed: readonly FmCompanion[],
    rules: readonly CompanionSlotRule[],
    songFilename: string,
    reader: RelativeReader,
    signal?: AbortSignal,
): Promise<{ files: FmFile[]; problems: CompanionProblem[] }> {
    const files: FmFile[] = [];
    const problems: CompanionProblem[] = [];
    const slots = new Set<number>();
    const looked = new Map<string, Outcome>();
    let shared = false;
    for (const item of needed) {
        if (signal?.aborted) break;
        if (item.status !== 'needed' || slots.has(item.slot)) continue;
        const rule = rules.find((candidate) => candidate.slot === item.slot);
        if (!rule) continue;
        if (slots.size >= MAX_COMPANIONS) break;
        slots.add(item.slot);
        const cleaned = cleanCompanionName(item.nameBytes);
        if (cleaned.kind === 'empty') continue;
        if (cleaned.kind === 'invalid') {
            problems.push({ slot: item.slot, name: cleaned.shown, reason: 'invalid' });
            continue;
        }
        if (shared) {
            problems.push({ slot: item.slot, name: cleaned.name, reason: 'shared' });
            continue;
        }
        // two slots that name the same file in the same way are one look
        const key = `${rule.extensions.join('/')}:${rule.maxBytes}:${cleaned.name}`;
        let outcome = looked.get(key);
        if (!outcome) {
            outcome = await lookFor(cleaned.name, rule, songFilename, reader, signal);
            looked.set(key, outcome);
        }
        if (outcome.kind === 'found') files.push({ slot: item.slot, bytes: outcome.bytes });
        else if (outcome.kind === 'problem') {
            problems.push({ slot: item.slot, name: cleaned.name, reason: outcome.reason });
            if (outcome.reason === 'shared') shared = true;
        }
    }
    return { files, problems };
}

/**
 * The ROM a person put next to the song, as far as it is worth reading: at most one byte more than a ROM is, so that a
 * file of another size is told by its size (the screen says why it is not used) without a large file being read. Null where
 * there is none or it could not be had. Whether it is used is the screen's to say (rhythmRom.ts `chooseRhythm`): the
 * engine is only ever given an image of exactly 8192 bytes.
 */
export async function fetchUserRhythmRom(reader: RelativeReader, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    const answer = await reader.read(USER_RHYTHM_ROM_NAME, RHYTHM_ROM_SIZE + 1, 'prefix', signal);
    return answer.kind === 'found' ? answer.bytes : null;
}
