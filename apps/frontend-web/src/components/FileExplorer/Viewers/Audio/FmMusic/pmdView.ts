/* PMD, as the screen sees it: the channels of a YM2608 song, and how the engine's state words become a frame of them.

   The state words are the wrapper's (pmdState.ts decodes them). This file is the only place the screen knows that
   track 3 is FM3's first extra part or that the drum bits are 0x7e00: everything else asks `FmEngineView`. */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView, FmOperator, FmToneRead } from './fmView';
import { meterOf } from './fmMeter';
import { lineOf, type FmSongText } from './fmSongText';
import { decodePmdState, decodePmdTone, PMD_TRACK, type PmdState, type PmdTone, type PmdTrack } from './pmdState';

/** libopna's channel bits (`LIBOPNA_CHAN_*`: libopna/opna.h) and the PPZ8's. */
const OPNA_BIT = {
    fm: [0x0001, 0x0002, 0x0004, 0x0008, 0x0010, 0x0020],
    ssg: [0x0040, 0x0080, 0x0100],
    drumAll: 0x7e00,
    adpcm: 0x8000,
} as const;

const SPEC = (id: string, label: string, group: FmChannelSpec['group'], optional = false, muteCode?: string, muteId = id): FmChannelSpec => ({ id, label, group, muteId, optional, muteCode });

/** The channels in the order FMDSP lists them. The digit that mutes one is FMDSP's own: 1 to 6 the FM, 7 to 9 the SSG, 0 the rhythm, - the ADPCM. */
export const PMD_CHANNELS: readonly FmChannelSpec[] = [
    SPEC('fm1', 'FM1', 'fm', false, 'Digit1'),
    SPEC('fm2', 'FM2', 'fm', false, 'Digit2'),
    SPEC('fm3', 'FM3', 'fm', false, 'Digit3'),
    SPEC('fm3b', 'FM3-2', 'fm', true, undefined, 'fm3'),
    SPEC('fm3c', 'FM3-3', 'fm', true, undefined, 'fm3'),
    SPEC('fm3d', 'FM3-4', 'fm', true, undefined, 'fm3'),
    SPEC('fm4', 'FM4', 'fm', false, 'Digit4'),
    SPEC('fm5', 'FM5', 'fm', false, 'Digit5'),
    SPEC('fm6', 'FM6', 'fm', false, 'Digit6'),
    SPEC('ssg1', 'SSG1', 'ssg', false, 'Digit7'),
    SPEC('ssg2', 'SSG2', 'ssg', false, 'Digit8'),
    SPEC('ssg3', 'SSG3', 'ssg', false, 'Digit9'),
    SPEC('rhythm', 'RHY', 'rhythm', false, 'Digit0'),
    SPEC('adpcm', 'PCM', 'adpcm', false, 'Minus'),
    ...Array.from({ length: 8 }, (_, n) => SPEC(`ppz${n + 1}`, `PPZ${n + 1}`, 'ppz', true)),
];

/** The track (the engine's order: pmdState.ts) each channel is drawn from. The rhythm has none. */
const TRACK_OF: Readonly<Record<string, number>> = {
    fm1: PMD_TRACK.FM1, fm2: PMD_TRACK.FM2, fm3: PMD_TRACK.FM3, fm3b: PMD_TRACK.FM3EX1, fm3c: PMD_TRACK.FM3EX2, fm3d: PMD_TRACK.FM3EX3,
    fm4: PMD_TRACK.FM4, fm5: PMD_TRACK.FM5, fm6: PMD_TRACK.FM6, ssg1: PMD_TRACK.SSG1, ssg2: PMD_TRACK.SSG2, ssg3: PMD_TRACK.SSG3,
    adpcm: PMD_TRACK.ADPCM, ...Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`ppz${n + 1}`, PMD_TRACK.PPZ1 + n])),
};

/** The chip's FM channel (0 to 5) each FM channel sounds on: FM3's extra parts are the same channel. */
const CHIP_FM_OF: Readonly<Record<string, number>> = { fm1: 0, fm2: 1, fm3: 2, fm3b: 2, fm3c: 2, fm3d: 2, fm4: 3, fm5: 4, fm6: 5 };

const DRUM_NAMES = ['BD', 'SD', 'TOP', 'HH', 'TOM', 'RIM'] as const;
const NOTE_NAMES = ['C', 'C+', 'D', 'D+', 'E', 'F', 'F+', 'G', 'G+', 'A', 'A+', 'B'];

/** What muting each muteId means to the engine. */
function bitsOf(muteId: string): FmMask {
    const fm = /^fm([1-6])$/.exec(muteId);
    if (fm) return { opna: OPNA_BIT.fm[Number(fm[1]) - 1], ppz8: 0 };
    const ssg = /^ssg([1-3])$/.exec(muteId);
    if (ssg) return { opna: OPNA_BIT.ssg[Number(ssg[1]) - 1], ppz8: 0 };
    const ppz = /^ppz([1-8])$/.exec(muteId);
    if (ppz) return { opna: 0, ppz8: 1 << (Number(ppz[1]) - 1) };
    if (muteId === 'rhythm') return { opna: OPNA_BIT.drumAll, ppz8: 0 };
    if (muteId === 'adpcm') return { opna: OPNA_BIT.adpcm, ppz8: 0 };
    return { opna: 0, ppz8: 0 };
}

export function pmdMaskFor(silenced: ReadonlySet<string>): FmMask {
    let opna = 0;
    let ppz8 = 0;
    for (const id of silenced) {
        const bits = bitsOf(id);
        opna |= bits.opna;
        ppz8 |= bits.ppz8;
    }
    return { opna: opna >>> 0, ppz8: ppz8 >>> 0 };
}

/** The key of a track as FMDSP writes it: `o4C+` for a note, `R` for a rest, `S` when the part is not playing. */
export function pmdKeyText(track: Pick<PmdTrack, 'playing' | 'key'>): string {
    if (!track.playing) return 'S';
    const note = track.key & 0xf;
    if (note === 0xf) return 'R';
    if (note >= NOTE_NAMES.length) return '';
    return `o${track.key >> 4}${NOTE_NAMES[note]}`;
}

/** Semitones from C0 for the key a keyboard lights; null for a rest, an unplayed part or a note number the table does not have. */
export function pmdNoteOf(track: Pick<PmdTrack, 'playing' | 'key'>): number | null {
    if (!track.playing) return null;
    const note = track.key & 0xf;
    if (note >= 12) return null;
    return (track.key >> 4) * 12 + note;
}

function operatorsOf(tone: PmdTone): FmFourOpTone['ops'] {
    // the chip's order is operators 1, 3, 2, 4; the diagrams and the MML are 1, 2, 3, 4
    const at = (slot: number): FmOperator => ({ ...tone.slots[slot] });
    return [at(0), at(2), at(1), at(3)];
}

function fourOp(tone: PmdTone, numbered: boolean): FmFourOpTone {
    return { kind: 'fm4', number: numbered ? tone.id : null, alg: tone.alg, fb: tone.fb, ops: operatorsOf(tone) };
}

function channelFrame(track: PmdTrack): FmChannelFrame {
    return {
        active: track.playing,
        note: pmdNoteOf(track),
        noteText: pmdKeyText(track),
        level: meterOf(track.level),
        tone: track.tone,
        volume: track.volume,
        gate: track.gate,
        detune: track.detune,
        drums: null,
    };
}

function rhythmFrame(state: PmdState): FmChannelFrame {
    const drums = state.drums.map((drum, i) => ({ name: DRUM_NAMES[i], level: meterOf(drum.level), playing: drum.playing }));
    return {
        active: drums.some((drum) => drum.playing) || state.rhythmActive !== 0,
        note: null,
        noteText: '',
        level: drums.reduce((top, drum) => Math.max(top, drum.level), 0),
        tone: null,
        volume: null,
        gate: null,
        detune: null,
        drums,
    };
}

export function decodePmdFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state = decodePmdState(block.state, meta.stateLayout);
    const channels: Record<string, FmChannelFrame> = {};
    const tones: Record<string, FmToneRead> = {};
    for (const spec of PMD_CHANNELS) {
        if (spec.id === 'rhythm') {
            channels.rhythm = rhythmFrame(state);
            continue;
        }
        const track = state.tracks[TRACK_OF[spec.id]];
        if (!track) continue;
        channels[spec.id] = channelFrame(track);
        if (spec.group === 'fm') {
            const chip = state.fm[CHIP_FM_OF[spec.id]];
            if (chip) tones[spec.id] = fourOp(chip, true);
        } else if (spec.group === 'ssg') {
            const ssg = state.ssg[Number(spec.id.slice(3)) - 1];
            if (ssg) {
                tones[spec.id] = {
                    kind: 'ssg', newEnvelope: ssg.newEnv, envelope: ssg.env, sl: ssg.sl, al: ssg.al,
                    tone: track.ssgTone, noise: track.ssgNoise, volume: ssg.vol, period: ssg.chipPeriod,
                };
            }
        }
    }
    return {
        channels,
        tones,
        tempo: state.tempo,
        loopCount: state.loopCount,
        rhythmUsed: channels.rhythm.active,
    };
}

/** PMD's text lines: 0 title, 1 composer, 2 arranger, 3 and on the memo (fm98_pmd_text). */
export function pmdSongText(info: FmSongInfo): FmSongText {
    const memo = info.text.slice(3).map(lineOf).filter((line) => line !== '');
    return { title: lineOf(info.text[0]), composer: lineOf(info.text[1]), arranger: lineOf(info.text[2]), memo };
}

export function pmdSongTones(info: FmSongInfo): FmFourOpTone[] {
    return info.tones.map((words) => fourOp(decodePmdTone(words), true));
}

export function pmdChannelsUsingTone(frame: FmFrameView, number: number): string[] {
    return PMD_CHANNELS.filter((spec) => spec.group === 'fm' && frame.channels[spec.id]?.active && frame.channels[spec.id].tone === number).map((spec) => spec.id);
}

/** PMD's view, given where its environment and its shipped rhythm image come from (the registry gives the real ones; a test gives fakes). */
export function createPmdView(createEnvironment: () => FmEnvironment, shippedRhythmRom: () => Promise<Uint8Array | null> = async () => null): FmEngineView {
    return {
        id: 'pmd',
        name: 'PMD',
        chips: ['YM2608'],
        channels: PMD_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: true },
        createEnvironment,
        shippedRhythmRom,
        decode: decodePmdFrame,
        maskFor: pmdMaskFor,
        songText: pmdSongText,
        songTones: pmdSongTones,
        channelsUsingTone: pmdChannelsUsingTone,
    };
}
