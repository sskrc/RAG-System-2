/* The MUCOM88 MML engine, as the screen sees it: the channels of a YM2608 (the PMD screen's: FM1 to FM6, SSG1 to SSG3, the rhythm, the ADPCM), and what
   the engine says of the song as the song's text.

   The state words are laid out as the PMD engine's (mucCore.ts), so the frame is made by pmdView.ts. What is this engine's own: the tempo is
   the value of timer B, which the screen has no tempo for; the text is UTF-8 (the compiler decoded the file), and carries what the compiler
   said of the file, line by line, which is shown here as the song's memo, with a first line that says what this player is: an approximation. */

import i18n from '../../../../../i18n';
import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmSongInfo } from './engine-protocol';
import type { FmEngineView, FmFrameView } from './fmView';
import { isUnprintable, MAX_LINE_CHARS, type FmSongText } from './fmSongText';
import { MUC_TEXT } from './mucCore';
import { PMD_CHANNELS, decodePmdFrame, pmdChannelsUsingTone, pmdMaskFor, pmdSongTones } from './pmdView';

export const MUC_CHANNELS = PMD_CHANNELS;

export function decodeMucFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    // the tempo is the value of timer B: the frame has none
    return { ...decodePmdFrame(block, meta), tempo: null };
}

/** What the screen shows of a line of the file: no control or hidden characters, cut to the length a line is shown. */
export function mucLine(bytes: Uint8Array | null | undefined): string {
    if (!bytes) return '';
    const text = new TextDecoder('utf-8').decode(bytes.length > 4096 ? bytes.subarray(0, 4096) : bytes);
    return Array.from(text).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').slice(0, MAX_LINE_CHARS).trim();
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** One thing the compiler said, as a line: its kind, where it is in the file, and the sentence for its code. */
export function diagnosticText(line: Uint8Array, translate: Translate = (key, options) => i18n.t(key, options)): string | null {
    const [kind, row, col, code, arg] = mucLine(line).split('\t');
    if (!kind || !code) return null;
    const where = Number(row) > 0 ? translate('preview.fmMusic.muc.at', { line: row, col }) : '';
    const sentence = translate(`preview.fmMusic.muc.diag.${code}`, { arg: arg ?? '', defaultValue: translate('preview.fmMusic.muc.diag.other', { code, arg: arg ?? '' }) });
    return `${translate(`preview.fmMusic.muc.kind.${kind}`, { defaultValue: kind })}${where ? ` ${where}` : ''}: ${sentence}`;
}

/** What the compiler said of the file, counted by kind (the lines of the song's text after the tags'). */
function countDiagnostics(info: FmSongInfo): { errors: number; unsupported: number } {
    let errors = 0;
    let unsupported = 0;
    for (const line of info.text.slice(MUC_TEXT.diagnostics)) {
        const kind = mucLine(line).split('\t', 1)[0];
        if (kind === 'error') errors++;
        else if (kind === 'unsupported') unsupported++;
    }
    return { errors, unsupported };
}

/**
 * The line the header shows for as long as the song is open: this is an approximation, and how many things in the file are not played or are wrong (the
 * list, with the line and column of each, is in the memo).
 */
function mucCaveat(info: FmSongInfo, translate: Translate = (key, options) => i18n.t(key, options)): string {
    const { errors, unsupported } = countDiagnostics(info);
    const parts = [translate('preview.fmMusic.muc.caveat')];
    if (unsupported > 0) parts.push(translate('preview.fmMusic.muc.caveatUnsupported', { count: unsupported }));
    if (errors > 0) parts.push(translate('preview.fmMusic.muc.caveatErrors', { count: errors }));
    return parts.join(' ');
}

/** The song's text: the tags, a line for the header, and a memo that begins with what this player is and goes on with the comment and what was said of the file. */
export function mucSongText(info: FmSongInfo, translate: Translate = (key, options) => i18n.t(key, options)): FmSongText {
    const memo: string[] = [translate('preview.fmMusic.muc.approximate')];
    const comment = mucLine(info.text[MUC_TEXT.comment]);
    if (comment) memo.push(comment);
    for (const line of info.text.slice(MUC_TEXT.diagnostics)) {
        if (!line) continue;
        const text = diagnosticText(line, translate);
        if (text) memo.push(text);
    }
    return {
        title: mucLine(info.text[MUC_TEXT.title]), composer: mucLine(info.text[MUC_TEXT.composer]), arranger: mucLine(info.text[MUC_TEXT.author]), memo,
        caveat: mucCaveat(info, translate),
    };
}

/** The MUCOM88 MML engine's view, given where its environment and its shipped rhythm image come from (the registry gives the real ones; a test gives fakes). */
export function createMucView(createEnvironment: () => FmEnvironment, shippedRhythmRom: () => Promise<Uint8Array | null> = async () => null): FmEngineView {
    return {
        id: 'muc',
        // what the player says it is, in the header's facts: an approximation of MUCOM88, in the language of the page (read when it is drawn)
        get name() {
            return i18n.t('preview.fmMusic.muc.name');
        },
        chips: ['YM2608'],
        channels: MUC_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: true },
        createEnvironment,
        shippedRhythmRom,
        decode: decodeMucFrame,
        maskFor: pmdMaskFor,
        songText: (info) => mucSongText(info),
        songTones: pmdSongTones,
        channelsUsingTone: pmdChannelsUsingTone,
    };
}
