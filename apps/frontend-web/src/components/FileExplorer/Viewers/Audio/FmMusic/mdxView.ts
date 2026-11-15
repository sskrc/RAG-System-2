/* MDX, as the screen sees it: the channels of an X68000 song (the YM2151's eight FM channels and the PCM tracks, 1 or 8), and how the
   engine's state words become a frame of them.

   The state words are the wrapper's (mdxState.ts decodes them). This file is the only place the screen knows that MDX's note 0 is a
   D sharp, that the PCM tracks are the tracks after the eighth, and that the mask's bits are the track numbers: everything else asks
   `FmEngineView`. */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView, FmOperator, FmToneRead } from './fmView';
import { meterOf } from './fmMeter';
import { lineOf, type FmSongText } from './fmSongText';
import { decodeMdxState, decodeMdxTone, type MdxState, type MdxTone, type MdxTrack } from './mdxState';

const SPEC = (id: string, label: string, group: FmChannelSpec['group'], optional = false, muteCode?: string): FmChannelSpec => ({ id, label, group, muteId: id, optional, muteCode });

/** The FM channels with FMDSP's digits, and the PCM tracks: the first of them is always there (the song's own PCM track), the others are the PCM8 mode's. */
export const MDX_CHANNELS: readonly FmChannelSpec[] = [
    ...Array.from({ length: 8 }, (_, n) => SPEC(`fm${n + 1}`, `FM${n + 1}`, 'fm', false, `Digit${n + 1}`)),
    SPEC('pcm1', 'PCM1', 'adpcm', false, 'Digit9'),
    SPEC('pcm2', 'PCM2', 'adpcm', true, 'Digit0'),
    SPEC('pcm3', 'PCM3', 'adpcm', true, 'Minus'),
    ...Array.from({ length: 5 }, (_, n) => SPEC(`pcm${n + 4}`, `PCM${n + 4}`, 'adpcm', true)),
];

/** The track (the engine's order: 0 to 7 the FM, 8 to 15 the PCM) each channel is drawn from. */
const TRACK_OF: Readonly<Record<string, number>> = Object.fromEntries(MDX_CHANNELS.map((spec, n) => [spec.id, n]));

const NOTE_NAMES = ['C', 'C+', 'D', 'D+', 'E', 'F', 'F+', 'G', 'G+', 'A', 'A+', 'B'];

/** The distance from C0 of MDX's note 0 in semitones: it sounds a D sharp, and note 54 (octave 4's seventh) is A4, 440 Hz (measured on the core's output: fm-music-viewer-f6-2026-11-15.md). */
const NOTE_ORIGIN = 3;

/** What muting each muteId means to the engine: the bit of its track in the FM mask or the PCM mask. */
function bitsOf(muteId: string): FmMask {
    const fm = /^fm([1-8])$/.exec(muteId);
    if (fm) return { opna: 1 << (Number(fm[1]) - 1), ppz8: 0 };
    const pcm = /^pcm([1-8])$/.exec(muteId);
    if (pcm) return { opna: 0, ppz8: 1 << (Number(pcm[1]) - 1) };
    return { opna: 0, ppz8: 0 };
}

export function mdxMaskFor(silenced: ReadonlySet<string>): FmMask {
    let opna = 0;
    let ppz8 = 0;
    for (const id of silenced) {
        const bits = bitsOf(id);
        opna |= bits.opna;
        ppz8 |= bits.ppz8;
    }
    return { opna: opna >>> 0, ppz8: ppz8 >>> 0 };
}

/** The key of a track as FMDSP writes it: `o4A` for a note, `R` for a rest or a key that is off, `S` when the track has ended. */
export function mdxKeyText(track: Pick<MdxTrack, 'playing' | 'note'>): string {
    if (!track.playing) return 'S';
    if (track.note < 0 || track.note > 95) return 'R';
    const semitone = track.note + NOTE_ORIGIN;
    return `o${Math.floor(semitone / 12)}${NOTE_NAMES[semitone % 12]}`;
}

/** Semitones from C0 for the key a keyboard lights; null for a rest, a track that has ended or a PCM track (its note is the number of a tone). */
export function mdxNoteOf(track: Pick<MdxTrack, 'playing' | 'note'>, pcm: boolean): number | null {
    if (pcm || !track.playing || track.note < 0 || track.note > 95) return null;
    return track.note + NOTE_ORIGIN;
}

function operatorsOf(tone: MdxTone): FmFourOpTone['ops'] {
    // the chip's order is operators 1, 3, 2, 4; the diagrams and the MML are 1, 2, 3, 4
    const at = (slot: number): FmOperator => ({ ...tone.slots[slot], dt2: tone.dt2[slot] });
    return [at(0), at(2), at(1), at(3)];
}

function fourOp(tone: MdxTone, numbered: boolean): FmFourOpTone {
    return { kind: 'fm4', number: numbered ? tone.id : null, alg: tone.alg, fb: tone.fb, ams: tone.ams, pms: tone.pms, ops: operatorsOf(tone) };
}

function channelFrame(track: MdxTrack, pcm: boolean): FmChannelFrame {
    return {
        active: track.playing,
        note: mdxNoteOf(track, pcm),
        noteText: mdxKeyText(track),
        level: meterOf(track.level),
        // a PCM track's voice is the bank of the PDX; the tone panel has nothing for it
        tone: pcm ? null : track.voice,
        volume: track.volume,
        gate: track.gate,
        detune: pcm ? null : track.detune,
        drums: null,
    };
}

export function decodeMdxFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state: MdxState = decodeMdxState(block.state, meta.stateLayout);
    const channels: Record<string, FmChannelFrame> = {};
    const tones: Record<string, FmToneRead> = {};
    for (const spec of MDX_CHANNELS) {
        const index = TRACK_OF[spec.id];
        const track = state.tracks[index];
        if (!track) continue;
        const pcm = spec.group !== 'fm';
        channels[spec.id] = channelFrame(track, pcm);
        if (!pcm) {
            const chip = state.fm[index];
            if (chip) tones[spec.id] = fourOp(chip, chip.numbered);
        }
    }
    // MDX gives a tempo as the value of timer B, as FMP does: the frame has none
    return { channels, tones, tempo: null, loopCount: state.loopCount, rhythmUsed: false };
}

/** MDX's text: the title (fm98_mdx_text line 0). */
export function mdxSongText(info: FmSongInfo): FmSongText {
    return { title: lineOf(info.text[0]), composer: '', arranger: '', memo: [] };
}

/** The song's voices, as the file has them (numbered by the song). */
export function mdxSongTones(info: FmSongInfo): FmFourOpTone[] {
    return info.tones.map((words) => fourOp(decodeMdxTone(words), true));
}

export function mdxChannelsUsingTone(frame: FmFrameView, number: number): string[] {
    return MDX_CHANNELS.filter((spec) => spec.group === 'fm' && frame.channels[spec.id]?.active && frame.channels[spec.id].tone === number).map((spec) => spec.id);
}

/** MDX's view, given where its environment comes from (the registry gives the real one; a test gives a fake). */
export function createMdxView(createEnvironment: () => FmEnvironment): FmEngineView {
    return {
        id: 'mdx',
        name: 'MDX',
        chips: ['YM2151'],
        channels: MDX_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: false },
        createEnvironment,
        shippedRhythmRom: async () => null,
        decode: decodeMdxFrame,
        maskFor: mdxMaskFor,
        songText: mdxSongText,
        songTones: mdxSongTones,
        channelsUsingTone: mdxChannelsUsingTone,
    };
}
