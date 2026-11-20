/* Furnace (`.fur`) and DefleMask (`.dmf`) songs, as the screen sees it: a list of channels, and how the engine's state words become a frame of them.

   A Furnace song may use any of dozens of chips and has no tone table the screen could show as operators (an instrument is a bundle of macros and chip
   parameters): so the view has the channels (a meter and a key for each, and the instrument's number), and no tones: the tone panel has nothing to show and
   says so (fm-music-viewer-f10-2026-11-20.md). The meter is the volume the channel's state holds while a note is on, not the sound it makes. The state
   words are the wrapper's (furState.ts decodes them). */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView } from './fmView';
import { meterOf } from './fmMeter';
import { decodeSjis, isUnprintable, MAX_LINE_CHARS, type FmSongText } from './fmSongText';
import { decodeFurState } from './furState';

/** The most channels the screen lists (the wrapper's VOICE_MAX: the mask has 64 bits); a song with more plays the rest and shows them not. */
export const FUR_VOICE_SLOTS = 64;

const SPEC = (n: number): FmChannelSpec => ({
    id: `v${n}`,
    label: `CH${n + 1}`,
    group: 'wave',
    muteId: `v${n}`,
    // a song lists the voices it has sounded
    optional: true,
    // FMDSP's digits: 1 to 9 and 0 (the first ten channels)
    muteCode: n < 9 ? `Digit${n + 1}` : n === 9 ? 'Digit0' : undefined,
});

export const FUR_CHANNELS: readonly FmChannelSpec[] = Array.from({ length: FUR_VOICE_SLOTS }, (_, n) => SPEC(n));

const NOTE_NAMES = ['C', 'C+', 'D', 'D+', 'E', 'F', 'F+', 'G', 'G+', 'A', 'A+', 'B'];

/** The key as FMDSP writes it: `o4C+` for a note, `~` for a voice with no key that is sounding, `R` for a voice that has sounded and is quiet, `S` for one that has not. */
export function furKeyText(note: number | null, sounded: boolean, level: number, noKey: boolean): string {
    if (note !== null) return `o${Math.floor(note / 12)}${NOTE_NAMES[note % 12]}`;
    if (noKey && level > 0) return '~';
    return sounded ? 'R' : 'S';
}

/** The voice a muteId names (`v3` is 3), or null. */
function voiceOf(muteId: string): number | null {
    const m = /^v(\d{1,2})$/.exec(muteId);
    if (!m) return null;
    const n = Number(m[1]);
    return n < FUR_VOICE_SLOTS ? n : null;
}

export function furMaskFor(silenced: ReadonlySet<string>): FmMask {
    // the mask has two words: the first 32 channels in `opna`, the next 32 in `ppz8` (the page's two masks; Furnace has no such chips)
    let opna = 0;
    let ppz8 = 0;
    for (const id of silenced) {
        const n = voiceOf(id);
        if (n === null) continue;
        if (n < 32) opna |= 1 << n;
        else ppz8 |= 1 << (n - 32);
    }
    return { opna: opna >>> 0, ppz8: ppz8 >>> 0 };
}

export function decodeFurFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state = decodeFurState(block.state, meta.stateLayout);
    const channels: Record<string, FmChannelFrame> = {};
    state.voices.forEach((voice, n) => {
        channels[`v${n}`] = {
            active: voice.sounded,
            note: voice.note,
            noteText: furKeyText(voice.note, voice.sounded, voice.level, voice.noKey),
            level: meterOf(voice.level),
            tone: voice.tone,
            volume: voice.volume,
            gate: null,
            detune: null,
            drums: null,
        };
    });
    return { channels, tones: {}, tempo: null, loopCount: state.loopCount, rhythmUsed: false };
}

/** A text of the file: UTF-8 when it is (an NSFE's text is), otherwise Shift_JIS (a SPC's and an NSF's are the ripper's: ASCII or Japanese), made fit to show. */
export function decodeFurText(bytes: Uint8Array | null | undefined): string {
    if (!bytes || bytes.length === 0) return '';
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.length > 1024 ? bytes.subarray(0, 1024) : bytes);
        return Array.from(text).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').slice(0, MAX_LINE_CHARS).trim();
    } catch {
        return decodeSjis(bytes);
    }
}

/** The text lines (wrapper.cpp fmfur_text): 0 song name, 1 author, 2 category, 3 system name, 6 the subsong's name, 7 the song's notes. */
export function furSongText(info: FmSongInfo): FmSongText {
    const line = (n: number) => decodeFurText(info.text[n]);
    const song = line(0);
    const category = line(2);
    const memo = [category, line(3), line(6), line(7)].filter((text) => text !== '');
    return { title: song, composer: line(1), arranger: '', memo };
}

/** The names the song gives its channels (or the chip's own: `FM 1`, `Square 1`), by channel id; the engine's text lines from 16 on. */
export function furChannelLabels(info: FmSongInfo): Readonly<Record<string, string>> {
    const labels: Record<string, string> = {};
    for (let n = 0; n < FUR_VOICE_SLOTS; n++) {
        const name = decodeFurText(info.text[16 + n]).slice(0, 16);
        if (name) labels[`v${n}`] = name;
    }
    return labels;
}

/** Furnace's view, given where its environment comes from (the registry gives the real one; a test gives a fake). */
export function createFurView(createEnvironment: () => FmEnvironment): FmEngineView {
    return {
        id: 'furnace',
        name: 'Furnace',
        chips: ['Furnace (YM2612 · YM2151 · YM2608 · OPL · NES · SN76489 · many more)'],
        channels: FUR_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: false },
        createEnvironment,
        shippedRhythmRom: async () => null,
        decode: decodeFurFrame,
        maskFor: furMaskFor,
        songText: furSongText,
        songTones: (): FmFourOpTone[] => [],
        channelsUsingTone: () => [],
        channelLabels: furChannelLabels,
    };
}
