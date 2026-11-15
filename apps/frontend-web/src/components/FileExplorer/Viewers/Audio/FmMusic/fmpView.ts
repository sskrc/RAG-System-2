/* FMP, as the screen sees it: the channels of a YM2608 song of FMP (and PLAY6), and how the engine's state words become a frame of them.

   The engine lays its state out as the PMD engine does (apps/fm-audio/common/fm98_common.h), so the words are read by pmdState.ts and the
   frame is made by pmdView.ts: FMP has the same parts (FM x6 with the three extra parts of FM3, SSG x3, the rhythm, the ADPCM, and the
   PPZ8's channels that PDZF plays through). What is FMP's own is here: the text (three lines, where PMD has a title, a composer, an arranger
   and a memo), and the tempo, which FMP has only as the value of timer B (the screen shows no tempo for it). */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmSongInfo } from './engine-protocol';
import type { FmEngineView, FmFrameView } from './fmView';
import { lineOf, type FmSongText } from './fmSongText';
import { PMD_CHANNELS, decodePmdFrame, pmdChannelsUsingTone, pmdMaskFor, pmdSongTones } from './pmdView';

export const FMP_CHANNELS = PMD_CHANNELS;

export function decodeFmpFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    // FMP's tempo is the value of timer B, not a tempo of a song's own: the frame has none
    return { ...decodePmdFrame(block, meta), tempo: null };
}

/** FMP's text: three lines of comment (fm98_fmp_text). The first is the title; the others are shown as the memo. */
export function fmpSongText(info: FmSongInfo): FmSongText {
    const memo = info.text.slice(1, 3).map(lineOf).filter((line) => line !== '');
    return { title: lineOf(info.text[0]), composer: '', arranger: '', memo };
}

/** FMP's view, given where its environment and its shipped rhythm image come from (the registry gives the real ones; a test gives fakes). */
export function createFmpView(createEnvironment: () => FmEnvironment, shippedRhythmRom: () => Promise<Uint8Array | null> = async () => null): FmEngineView {
    return {
        id: 'fmp',
        name: 'FMP',
        chips: ['YM2608'],
        channels: FMP_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: true },
        createEnvironment,
        shippedRhythmRom,
        decode: decodeFmpFrame,
        maskFor: pmdMaskFor,
        songText: fmpSongText,
        songTones: pmdSongTones,
        channelsUsingTone: pmdChannelsUsingTone,
    };
}
