/* KSS, as the screen sees it: the channels of the MSX's five chips (the PSG, the SCC, the OPLL, the OPL of MSX-AUDIO) and of the
   SN76489 of the Sega machines, and how the engine's state words become a frame of them.

   The state words are the wrapper's (kssState.ts decodes them). A channel is listed once the song has used it (all but the PSG's
   and the SCC's are optional: a song is for the chips it says, and most use two or three of the five). Mute and solo reach the
   engine as two words (`FmMask`'s two fields carry them: a: the PSG's 3 bits, the SCC's 5 at 3, the OPLL's 14 at 8; b: the OPL's 15 at 0, the
   SN76489's 3 tones at 16: wrapper.c MASK_*). What a song's file holds is no tone table (the songs write the registers), so the screen's
   tones are the ones rebuilt from the chips' registers. */

import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type {
    FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView, FmSsgTone, FmToneRead, FmTwoOpTone, FmTwoOperator,
} from './fmView';
import { meterOf } from './fmMeter';
import { lineOf, type FmSongText } from './fmSongText';
import { bytesOfWords, decodeKssState, KSS_CH, KSS_FLAG, type KssChannelWords, type KssState } from './kssState';

const SPEC = (id: string, label: string, group: FmChannelSpec['group'], optional: boolean, muteCode?: string): FmChannelSpec => ({ id, label, group, muteId: id, optional, muteCode });

/** The channels in the order they are listed. The digits that mute are FMDSP's habit: the PSG's three, then the SCC's five. */
export const KSS_CHANNELS: readonly FmChannelSpec[] = [
    ...Array.from({ length: 3 }, (_, n) => SPEC(`psg${n + 1}`, `PSG${n + 1}`, 'ssg', false, `Digit${n + 1}`)),
    ...Array.from({ length: 5 }, (_, n) => SPEC(`scc${n + 1}`, `SCC${n + 1}`, 'scc', false, `Digit${n + 4}`)),
    ...Array.from({ length: 9 }, (_, n) => SPEC(`opll${n + 1}`, `FM${n + 1}`, 'fm', true)),
    SPEC('opll-rhythm', 'RHY', 'rhythm', true),
    ...Array.from({ length: 9 }, (_, n) => SPEC(`opl${n + 1}`, `OPL${n + 1}`, 'fm', true)),
    SPEC('opl-adpcm', 'ADPCM', 'adpcm', true),
    ...Array.from({ length: 3 }, (_, n) => SPEC(`sng${n + 1}`, `DCSG${n + 1}`, 'ssg', true)),
    SPEC('sng-noise', 'DCSG-N', 'ssg', true),
];

/** The OPLL's rhythm sounds in the order the chip's mask bits and the state have them. */
const RHYTHM_NAMES = ['HH', 'CYM', 'TOM', 'SD', 'BD'] as const;

/** The clock of the MSX's chips, and the frequencies the periods make (the PSG's tone: clock / 2 / 16 / period; the SCC's wave of 32 samples; the OPLL's fnum: clock / 72). */
const MSX_CLOCK = 3579545;
const PSG_HZ = MSX_CLOCK / 32;
const FM_UNIT_HZ = MSX_CLOCK / 72;
/** C0 (the note 0 of the keyboard: FMDSP's o0C). */
const C0_HZ = 16.351597831287414;
const NOTE_NAMES = ['C', 'C+', 'D', 'D+', 'E', 'F', 'F+', 'G', 'G+', 'A', 'A+', 'B'];
/** The levels the chips give are in their own units (a PSG tone at full volume is 4080, an SCC at full 1920, an OPLL's about 1500); the meter's scale starts at 1 << 15. */
const LEVEL_GAIN = 4;
/** Notes the keyboard shows: o0 to o9 (a period that makes a pitch no key has is no note). */
const NOTE_MAX = 12 * 10;

/** The semitone from C0 of a frequency; null for what is not a pitch the keyboard has. */
export function noteOfHz(hz: number | null): number | null {
    if (hz === null || !(hz > 0) || !Number.isFinite(hz)) return null;
    const note = Math.round(12 * Math.log2(hz / C0_HZ));
    return note >= 0 && note < NOTE_MAX ? note : null;
}

export function noteTextOf(note: number | null, active: boolean): string {
    if (!active) return 'S';
    if (note === null) return '';
    return `o${Math.floor(note / 12)}${NOTE_NAMES[note % 12]}`;
}

/** The frequency a channel sounds at, from the chip's period (null: the chip makes no pitch there). */
export function hzOf(chip: 'psg' | 'scc' | 'sng' | 'opll' | 'opl', period: number, block: number): number | null {
    switch (chip) {
        case 'psg':
        case 'sng':
            return period > 0 ? PSG_HZ / period : null;
        case 'scc':
            return PSG_HZ / (period + 1);
        case 'opll':
            return period > 0 ? (period * 2 ** block * FM_UNIT_HZ) / 2 ** 19 : null;
        case 'opl':
            return period > 0 ? (period * 2 ** block * FM_UNIT_HZ) / 2 ** 20 : null;
    }
}

function frameOf(chip: Parameters<typeof hzOf>[0], c: KssChannelWords, active: boolean, volume: number | null, tone: number | null): FmChannelFrame {
    const note = active ? noteOfHz(hzOf(chip, c.period, c.block)) : null;
    return {
        active, note, noteText: noteTextOf(note, active), level: meterOf(c.level * LEVEL_GAIN), tone, volume, gate: null, detune: null, drums: null,
    };
}

/** The OPLL's tone from the 8 bytes of its patch (the chip's own order of registers 0 to 7: the modulator's and the carrier's settings, the modulator's KSL and TL, the carrier's KSL with the waves and the feedback, AR and DR, SL and RR of each). */
export function opllTone(bytes: readonly number[], instrument: number): FmTwoOpTone {
    const b = bytes;
    const modulator: FmTwoOperator = {
        am: b[0] >> 7, vib: (b[0] >> 6) & 1, eg: (b[0] >> 5) & 1, ksr: (b[0] >> 4) & 1, mult: b[0] & 15, ksl: b[2] >> 6, tl: b[2] & 63,
        ar: b[4] >> 4, dr: b[4] & 15, sl: b[6] >> 4, rr: b[6] & 15, ws: (b[3] >> 3) & 1,
    };
    // the carrier has no total level of its own (the channel's volume stands for it)
    const carrier: FmTwoOperator = {
        am: b[1] >> 7, vib: (b[1] >> 6) & 1, eg: (b[1] >> 5) & 1, ksr: (b[1] >> 4) & 1, mult: b[1] & 15, ksl: b[3] >> 6, tl: 0,
        ar: b[5] >> 4, dr: b[5] & 15, sl: b[7] >> 4, rr: b[7] & 15, ws: (b[3] >> 4) & 1,
    };
    return { kind: 'op2', chip: 'opll', instrument, fb: b[3] & 7, connection: null, ops: [modulator, carrier] };
}

/** The OPL's tone from the 11 bytes: the modulator's registers 0x20 0x40 0x60 0x80 0xe0, the carrier's, and register 0xc0. */
export function oplTone(b: readonly number[]): FmTwoOpTone {
    const op = (o: number): FmTwoOperator => ({
        am: b[o] >> 7, vib: (b[o] >> 6) & 1, eg: (b[o] >> 5) & 1, ksr: (b[o] >> 4) & 1, mult: b[o] & 15, ksl: b[o + 1] >> 6, tl: b[o + 1] & 63,
        ar: b[o + 2] >> 4, dr: b[o + 2] & 15, sl: b[o + 3] >> 4, rr: b[o + 3] & 15, ws: b[o + 4] & 3,
    });
    return { kind: 'op2', chip: 'opl', instrument: null, fb: (b[10] >> 1) & 7, connection: b[10] & 1, ops: [op(0), op(5)] };
}

export function decodeKssFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state: KssState = decodeKssState(block.state, meta.stateLayout);
    const ch = (index: number): KssChannelWords => state.channels[index];
    const channels: Record<string, FmChannelFrame> = {};
    const tones: Record<string, FmToneRead> = {};
    for (let n = 0; n < 3; n++) {
        const c = ch(KSS_CH.psg + n);
        channels[`psg${n + 1}`] = frameOf('psg', c, c.active, c.volume, null);
        const ssg: FmSsgTone = { kind: 'ssg', newEnvelope: true, envelope: [0, 0, 0, 0], sl: 0, al: 0, tone: (c.x[0] & 1) !== 0, noise: (c.x[0] & 2) !== 0, volume: c.volume, period: c.period };
        tones[`psg${n + 1}`] = ssg;
    }
    for (let n = 0; n < 5; n++) {
        const c = ch(KSS_CH.scc + n);
        channels[`scc${n + 1}`] = frameOf('scc', c, c.active, c.volume, null);
    }
    for (let n = 0; n < 9; n++) {
        const c = ch(KSS_CH.opll + n);
        // the OPLL's volume is an attenuation: 0 the loudest
        channels[`opll${n + 1}`] = frameOf('opll', c, c.active, 15 - c.volume, c.tone);
        tones[`opll${n + 1}`] = opllTone(bytesOfWords(c.x, 8), c.tone);
    }
    const drums = RHYTHM_NAMES.map((name, i) => {
        const c = ch(KSS_CH.opllRhythm + i);
        return { name, level: meterOf(c.level * LEVEL_GAIN), playing: c.active };
    });
    channels['opll-rhythm'] = {
        active: drums.some((d) => d.playing), note: null, noteText: '', level: drums.reduce((top, d) => Math.max(top, d.level), 0),
        tone: null, volume: null, gate: null, detune: null, drums,
    };
    for (let n = 0; n < 9; n++) {
        const c = ch(KSS_CH.opl + n);
        channels[`opl${n + 1}`] = frameOf('opl', c, c.active, 63 - c.volume, null);
        tones[`opl${n + 1}`] = oplTone(bytesOfWords(c.x, 11));
    }
    const adpcm = ch(KSS_CH.oplAdpcm);
    channels['opl-adpcm'] = { active: adpcm.active, note: null, noteText: adpcm.active ? '' : 'S', level: meterOf(adpcm.level * LEVEL_GAIN), tone: null, volume: null, gate: null, detune: null, drums: null };
    for (let n = 0; n < 3; n++) {
        const c = ch(KSS_CH.sng + n);
        channels[`sng${n + 1}`] = frameOf('sng', c, c.active, 15 - c.volume, null);
    }
    const noise = ch(KSS_CH.sng + 3);
    channels['sng-noise'] = { active: noise.active, note: null, noteText: noise.active ? '' : 'S', level: meterOf(noise.level * LEVEL_GAIN), tone: null, volume: 15 - noise.volume, gate: null, detune: null, drums: null };
    return { channels, tones, tempo: null, loopCount: state.loopCount, rhythmUsed: channels['opll-rhythm'].active };
}

/** The mask words for the muteIds that are silenced. The SN76489's noise has no bit: the chip cannot silence it by itself. */
export function kssMaskFor(silenced: ReadonlySet<string>): FmMask {
    let a = 0;
    let b = 0;
    for (const id of silenced) {
        let m: RegExpExecArray | null;
        if ((m = /^psg([1-3])$/.exec(id))) a |= 1 << (Number(m[1]) - 1);
        else if ((m = /^scc([1-5])$/.exec(id))) a |= 1 << (3 + Number(m[1]) - 1);
        else if ((m = /^opll([1-9])$/.exec(id))) a |= 1 << (8 + Number(m[1]) - 1);
        else if (id === 'opll-rhythm') a |= 0x1f << 17;
        else if ((m = /^opl([1-9])$/.exec(id))) b |= 1 << (Number(m[1]) - 1);
        else if (id === 'opl-adpcm') b |= 1 << 14;
        else if ((m = /^sng([1-3])$/.exec(id))) b |= 1 << (16 + Number(m[1]) - 1);
    }
    return { opna: a >>> 0, ppz8: b >>> 0 };
}

/** KSS's text: line 0 is the title; the lines after it are what the format has besides (an MPK song's composer, arranger and memo). */
export function kssSongText(info: FmSongInfo): FmSongText {
    const memo = info.text.slice(1).map(lineOf).filter((line) => line !== '');
    return { title: lineOf(info.text[0]), composer: '', arranger: '', memo };
}

export const kssSongTones = (): FmFourOpTone[] => [];

export function kssChannelsUsingTone(): string[] {
    return [];
}

/** The chips a song uses, from the flags word (the bar names them). */
export function kssChipsOf(flags: number): string[] {
    const chips = [(flags & KSS_FLAG.sn76489) !== 0 ? 'SN76489' : 'PSG', 'SCC'];
    if (flags & KSS_FLAG.fmpac) chips.push('OPLL');
    if (flags & KSS_FLAG.msxAudio) chips.push('Y8950');
    return chips;
}

/** KSS's view, given where its environment comes from (the registry gives the real one; a test gives a fake). `id` is 'kss', or 'kss-mbm' for MoonBlaster's songs. */
export function createKssView(createEnvironment: () => FmEnvironment, id: 'kss' | 'kss-mbm' = 'kss'): FmEngineView {
    return {
        id,
        name: 'KSS',
        chips: ['PSG', 'SCC', 'OPLL', 'Y8950', 'SN76489'],
        channels: KSS_CHANNELS,
        features: { mute: true, seek: true, loops: true, rhythmRom: false },
        createEnvironment,
        shippedRhythmRom: async () => null,
        decode: decodeKssFrame,
        maskFor: kssMaskFor,
        songText: kssSongText,
        songTones: kssSongTones,
        channelsUsingTone: kssChannelsUsingTone,
    };
}
