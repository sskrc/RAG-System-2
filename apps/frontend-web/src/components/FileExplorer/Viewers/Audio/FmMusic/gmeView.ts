/* GME (NSF, NSFE, HES, SPC, GBS, AY, SAP), as the screen sees it: a list of voices, and how the engine's state words become a frame of them.

   These formats have no tone table in the file and no tone in the chip that the screen could show as operators: a voice is a square wave, a
   triangle, noise, a sample. So the view has the voices (a meter and a key for each, and a sample number for a SPC), and no tones: the tone
   panel has nothing to show and says so (fm-music-viewer-f8-2026-11-15.md). The state words are the wrapper's (gmeState.ts decodes them). */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView } from './fmView';
import { meterOf } from './fmMeter';
import { decodeSjis, isUnprintable, MAX_LINE_CHARS, type FmSongText } from './fmSongText';
import { decodeGmeState } from './gmeState';

/** The most voices a song has (an NSF with every expansion chip: 5 + 3 + 8 + 3 + 1 + 3 + 6 = 29); the wrapper's VOICE_MAX is 32. */
export const GME_VOICE_SLOTS = 32;

const SPEC = (n: number): FmChannelSpec => ({
    id: `v${n}`,
    label: `CH${n + 1}`,
    group: 'wave',
    muteId: `v${n}`,
    // a song lists the voices it has sounded
    optional: true,
    // FMDSP's digits: 1 to 9 and 0
    muteCode: n < 9 ? `Digit${n + 1}` : n === 9 ? 'Digit0' : undefined,
});

export const GME_CHANNELS: readonly FmChannelSpec[] = Array.from({ length: GME_VOICE_SLOTS }, (_, n) => SPEC(n));

const NOTE_NAMES = ['C', 'C+', 'D', 'D+', 'E', 'F', 'F+', 'G', 'G+', 'A', 'A+', 'B'];

/** The key as FMDSP writes it: `o4C+` for a note, `~` for a voice with no key that is sounding, `R` for a voice that has sounded and is quiet, `S` for one that has not. */
export function gmeKeyText(note: number | null, sounded: boolean, level: number, noKey: boolean): string {
    if (note !== null) return `o${Math.floor(note / 12)}${NOTE_NAMES[note % 12]}`;
    if (noKey && level > 0) return '~';
    return sounded ? 'R' : 'S';
}

/** The voice a muteId names (`v3` is 3), or null. */
function voiceOf(muteId: string): number | null {
    const m = /^v(\d{1,2})$/.exec(muteId);
    if (!m) return null;
    const n = Number(m[1]);
    return n < GME_VOICE_SLOTS ? n : null;
}

export function gmeMaskFor(silenced: ReadonlySet<string>): FmMask {
    let opna = 0;
    for (const id of silenced) {
        const n = voiceOf(id);
        if (n !== null) opna |= 1 << n;
    }
    return { opna: opna >>> 0, ppz8: 0 };
}

export function decodeGmeFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state = decodeGmeState(block.state, meta.stateLayout);
    const channels: Record<string, FmChannelFrame> = {};
    state.voices.forEach((voice, n) => {
        channels[`v${n}`] = {
            active: voice.sounded,
            note: voice.note,
            noteText: gmeKeyText(voice.note, voice.sounded, voice.level, voice.noKey),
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
export function decodeGmeText(bytes: Uint8Array | null | undefined): string {
    if (!bytes || bytes.length === 0) return '';
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.length > 1024 ? bytes.subarray(0, 1024) : bytes);
        return Array.from(text).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').slice(0, MAX_LINE_CHARS).trim();
    } catch {
        return decodeSjis(bytes);
    }
}

/** The text lines (wrapper.cpp fmgme_text): 0 song, 1 author, 2 game, 3 system, 4 copyright, 5 dumper, 6 comment, 7 the format. */
export function gmeSongText(info: FmSongInfo): FmSongText {
    const line = (n: number) => decodeGmeText(info.text[n]);
    const song = line(0);
    const game = line(2);
    const memo = [song && game ? game : '', line(3), line(4), line(5), line(6)].filter((text) => text !== '');
    return { title: song || game, composer: line(1), arranger: '', memo };
}

/** The names the song's file gives its voices (`Square 1`, `Triangle`, `DSP 3`), by channel id; the engine's text lines from 16 on. */
export function gmeChannelLabels(info: FmSongInfo): Readonly<Record<string, string>> {
    const labels: Record<string, string> = {};
    for (let n = 0; n < GME_VOICE_SLOTS; n++) {
        const name = decodeGmeText(info.text[16 + n]).slice(0, 16);
        if (name) labels[`v${n}`] = name;
    }
    return labels;
}

/** GME's view, given where its environment comes from (the registry gives the real one; a test gives a fake). */
export function createGmeView(createEnvironment: () => FmEnvironment): FmEngineView {
    return {
        id: 'gme',
        name: 'GME',
        chips: ['NES · SNES · PC Engine · Game Boy · AY · POKEY'],
        channels: GME_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: false },
        createEnvironment,
        shippedRhythmRom: async () => null,
        decode: decodeGmeFrame,
        maskFor: gmeMaskFor,
        songText: gmeSongText,
        songTones: (): FmFourOpTone[] => [],
        channelsUsingTone: () => [],
        channelLabels: gmeChannelLabels,
    };
}
