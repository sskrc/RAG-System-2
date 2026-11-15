import { describe, expect, it } from 'vitest';
import {
    KSS_CHANNELS, createKssView, decodeKssFrame, hzOf, kssMaskFor, kssSongText, noteOfHz, noteTextOf, opllTone, oplTone,
} from '../kssView';
import { KSS_CH, KSS_FIELD, KSS_FLAG, KSS_HEADER, KSS_HEADER_WORDS, KSS_CHANNEL_STRIDE, bytesOfWords, decodeKssState } from '../kssState';
import { PALETTE_GROUPS } from '../palette';
import type { FmBlockState } from '../fmPlayer';
import type { FmEngineMeta, FmSongInfo } from '../engine-protocol';

// The KSS engine's view (kssView.ts): the words of the state (apps/fm-audio/kss/wrapper.c lays them out, kssState.ts mirrors it) as a frame of the channels.

const LAYOUT = { stateWords: 464, headerWords: 32, trackOff: 32, trackStride: 12, trackCount: 36 };
const META: FmEngineMeta = { id: 'kss', sampleRate: 48000, stateLayout: LAYOUT };
const block = (state: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state });
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** State words: the header's flags and loop count, and the records of the channels given by index. */
function words(channels: Record<number, Partial<Record<keyof typeof KSS_FIELD, number>>> = {}, header: Partial<Record<keyof typeof KSS_HEADER, number>> = {}): Uint32Array {
    const out = new Uint32Array(464);
    out[KSS_HEADER.flags] = KSS_FLAG.loaded | KSS_FLAG.playing;
    for (const [key, value] of Object.entries(header)) out[KSS_HEADER[key as keyof typeof KSS_HEADER]] = value;
    for (const [index, record] of Object.entries(channels)) {
        for (const [field, value] of Object.entries(record)) out[KSS_HEADER_WORDS + KSS_CHANNEL_STRIDE * Number(index) + KSS_FIELD[field as keyof typeof KSS_FIELD]] = value;
    }
    return out;
}

describe('the channels', () => {
    it('are the PSG\'s 3 and the SCC\'s 5, then the OPLL\'s 9 and its rhythm, the OPL\'s 9 and its ADPCM, the SN76489\'s tones and noise', () => {
        expect(KSS_CHANNELS.map((spec) => spec.id)).toEqual([
            'psg1', 'psg2', 'psg3', 'scc1', 'scc2', 'scc3', 'scc4', 'scc5',
            ...Array.from({ length: 9 }, (_, n) => `opll${n + 1}`), 'opll-rhythm',
            ...Array.from({ length: 9 }, (_, n) => `opl${n + 1}`), 'opl-adpcm', 'sng1', 'sng2', 'sng3', 'sng-noise',
        ]);
    });

    it('list the chips every song has, and the others once the song has used them', () => {
        expect(KSS_CHANNELS.filter((spec) => !spec.optional).map((spec) => spec.id)).toEqual(['psg1', 'psg2', 'psg3', 'scc1', 'scc2', 'scc3', 'scc4', 'scc5']);
    });

    it('have a mute key each for the PSG and the SCC (1 to 8) and none twice', () => {
        const codes = KSS_CHANNELS.map((spec) => spec.muteCode).filter(Boolean);
        expect(codes).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8']);
        expect(new Set(KSS_CHANNELS.map((spec) => spec.id)).size).toBe(KSS_CHANNELS.length);
    });

    it('use groups the palette has an ink for', () => {
        for (const spec of KSS_CHANNELS) expect(PALETTE_GROUPS, spec.id).toContain(spec.group);
    });
});

describe('pitch', () => {
    it('is worked out from the chip\'s period as the chip makes it: A4 from the PSG\'s 254, the SCC\'s 253 and the SN76489\'s 254', () => {
        for (const chip of ['psg', 'sng'] as const) expect(noteTextOf(noteOfHz(hzOf(chip, 254, 0)), true)).toBe('o4A');
        expect(noteTextOf(noteOfHz(hzOf('scc', 253, 0)), true)).toBe('o4A');
    });

    it('is the OPLL\'s f-number with its octave and the OPL\'s, which is an octave lower for the same numbers', () => {
        // fnum 0x1ac at block 4: 0x1ac * 16 * 49716 / 2^19 = 655.0 Hz? the number is not a round pitch; what is held is the relation of the two chips
        const opll = hzOf('opll', 0x1ac, 4);
        const opl = hzOf('opl', 0x1ac, 4);
        expect(opll! / opl!).toBeCloseTo(2, 9);
        expect(noteOfHz(opll)! - noteOfHz(opl!)!).toBe(12);
    });

    it('is nothing for a period of 0 (the PSG, the OPLL, the OPL), and for a pitch the keyboard has no key for', () => {
        expect(hzOf('psg', 0, 0)).toBeNull();
        expect(hzOf('opll', 0, 3)).toBeNull();
        expect(noteOfHz(null)).toBeNull();
        expect(noteOfHz(5)).toBeNull();
        expect(noteOfHz(100000)).toBeNull();
        expect(noteTextOf(null, true)).toBe('');
        expect(noteTextOf(40, false)).toBe('S');
    });
});

describe('a frame', () => {
    it('shows the PSG channel that is on: its key, its volume and the meter', () => {
        const frame = decodeKssFrame(block(words({ [KSS_CH.psg]: { active: 1, period: 254, volume: 12, level: 4000 } })), META);
        expect(frame.channels.psg1).toMatchObject({ active: true, noteText: 'o4A', volume: 12 });
        expect(frame.channels.psg1.note).toBe(57);
        expect(frame.channels.psg1.level).toBeGreaterThan(0.3);
        expect(frame.channels.psg2).toMatchObject({ active: false, note: null, noteText: 'S', level: 0 });
        expect(frame.tones.psg1).toMatchObject({ kind: 'ssg', period: 254, volume: 12 });
    });

    it('shows the SCC, the OPLL (its volume is an attenuation, so 0 is the loudest) and the OPL', () => {
        const frame = decodeKssFrame(block(words({
            [KSS_CH.scc + 2]: { active: 1, period: 253, volume: 15 },
            [KSS_CH.opll]: { active: 1, period: 0x1ac, block: 4, volume: 3, tone: 1, level: 1000 },
            [KSS_CH.opl + 1]: { active: 1, period: 0x198, block: 4, volume: 10 },
        })), META);
        expect(frame.channels.scc3).toMatchObject({ active: true, noteText: 'o4A', volume: 15 });
        expect(frame.channels.opll1).toMatchObject({ active: true, volume: 12, tone: 1 });
        expect(frame.channels.opl2).toMatchObject({ active: true, volume: 53 });
    });

    it('shows the OPLL\'s rhythm as one channel of five sounds, in the order of the chip\'s mask bits', () => {
        const frame = decodeKssFrame(block(words({ [KSS_CH.opllRhythm + 4]: { active: 1, level: 3000 }, [KSS_CH.opllRhythm]: { active: 0 } })), META);
        const rhythm = frame.channels['opll-rhythm'];
        expect(rhythm.drums?.map((drum) => drum.name)).toEqual(['HH', 'CYM', 'TOM', 'SD', 'BD']);
        expect(rhythm.drums?.map((drum) => drum.playing)).toEqual([false, false, false, false, true]);
        expect(rhythm.active).toBe(true);
        expect(frame.rhythmUsed).toBe(true);
    });

    it('carries the loop count, and has no tempo (a Z80 song has none to tell)', () => {
        const frame = decodeKssFrame(block(words({}, { loopCount: 2 })), META);
        expect(frame.loopCount).toBe(2);
        expect(frame.tempo).toBeNull();
    });

    it('rebuilds the tone of an OPLL channel from the bytes of its patch', () => {
        // the violin of the YM2413: 71 61 1e 17 d0 78 00 17
        const frame = decodeKssFrame(block(words({ [KSS_CH.opll]: { active: 1, period: 0x20, block: 3, tone: 1, x0: 387866993, x1: 385906896 } })), META);
        const tone = frame.tones.opll1;
        expect(tone).toMatchObject({ kind: 'op2', chip: 'opll', instrument: 1, fb: 7, connection: null });
        if (tone.kind !== 'op2') throw new Error('not a two-operator tone');
        expect(tone.ops[0]).toEqual({ am: 0, vib: 1, eg: 1, ksr: 1, mult: 1, ksl: 0, tl: 30, ar: 13, dr: 0, sl: 0, rr: 0, ws: 0 });
        expect(tone.ops[1]).toEqual({ am: 0, vib: 1, eg: 1, ksr: 0, mult: 1, ksl: 0, tl: 0, ar: 7, dr: 8, sl: 1, rr: 7, ws: 1 });
    });
});

describe('the tones', () => {
    it('are an OPLL patch\'s 8 bytes, in the chip\'s order of registers (the custom instrument is 0)', () => {
        const tone = opllTone([0xe3, 0x51, 0xc7, 0x1b, 0x12, 0x34, 0x56, 0x78], 0);
        expect(tone.instrument).toBe(0);
        expect(tone.fb).toBe(3);
        expect(tone.ops[0]).toMatchObject({ am: 1, vib: 1, eg: 1, ksr: 0, mult: 3, ksl: 3, tl: 7, ws: 1, ar: 1, dr: 2, sl: 5, rr: 6 });
        expect(tone.ops[1]).toMatchObject({ am: 0, vib: 1, eg: 0, ksr: 1, mult: 1, ksl: 0, tl: 0, ws: 1, ar: 3, dr: 4, sl: 7, rr: 8 });
    });

    it('are an OPL channel\'s two operators and its feedback and connection', () => {
        const tone = oplTone([0x21, 0x8f, 0xf2, 0x73, 0x01, 0x42, 0x10, 0xa5, 0x07, 0x03, 0x0d]);
        expect(tone).toMatchObject({ chip: 'opl', instrument: null, fb: 6, connection: 1 });
        expect(tone.ops[0]).toEqual({ am: 0, vib: 0, eg: 1, ksr: 0, mult: 1, ksl: 2, tl: 15, ar: 15, dr: 2, sl: 7, rr: 3, ws: 1 });
        expect(tone.ops[1]).toEqual({ am: 0, vib: 1, eg: 0, ksr: 0, mult: 2, ksl: 0, tl: 16, ar: 10, dr: 5, sl: 0, rr: 7, ws: 3 });
    });

    it('are read little endian from the words the wrapper packs four bytes to', () => {
        expect(bytesOfWords([0x04030201, 0x08070605, 0x0b0a09], 11)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    });
});

describe('the mask', () => {
    it('puts the PSG\'s 3 bits at 0, the SCC\'s 5 at 3 and the OPLL\'s at 8 of the first word, and the OPL\'s at 0 and the SN76489\'s tones at 16 of the second', () => {
        expect(kssMaskFor(new Set(['psg1', 'psg3']))).toEqual({ opna: 0b101, ppz8: 0 });
        expect(kssMaskFor(new Set(['scc1', 'scc5']))).toEqual({ opna: (1 << 3) | (1 << 7), ppz8: 0 });
        expect(kssMaskFor(new Set(['opll1', 'opll9']))).toEqual({ opna: (1 << 8) | (1 << 16), ppz8: 0 });
        expect(kssMaskFor(new Set(['opll-rhythm']))).toEqual({ opna: 0x1f << 17, ppz8: 0 });
        expect(kssMaskFor(new Set(['opl1', 'opl9', 'opl-adpcm']))).toEqual({ opna: 0, ppz8: 1 | (1 << 8) | (1 << 14) });
        expect(kssMaskFor(new Set(['sng1', 'sng3']))).toEqual({ opna: 0, ppz8: (1 << 16) | (1 << 18) });
    });

    it('is nothing for no channel, and for the SN76489\'s noise (the chip cannot silence it by itself)', () => {
        expect(kssMaskFor(new Set())).toEqual({ opna: 0, ppz8: 0 });
        expect(kssMaskFor(new Set(['sng-noise']))).toEqual({ opna: 0, ppz8: 0 });
    });

    it('stays a number a Uint32 holds (the OPLL\'s rhythm reaches bit 21)', () => {
        expect(kssMaskFor(new Set(KSS_CHANNELS.map((spec) => spec.id))).opna).toBeLessThan(2 ** 22);
    });
});

describe('the state', () => {
    it('is read with the header\'s numbers: the flags, the loop count, the stop, the frames and the songs', () => {
        const state = decodeKssState(words({}, { loopCount: 255, stop: 1, framesLo: 10, framesHi: 1, trackMin: 0, trackMax: 3, song: 2 }), LAYOUT);
        expect(state).toMatchObject({ loopCount: 255, stopped: true, trackMin: 0, trackMax: 3, song: 2, playing: true });
        expect(state.frames).toBe(2 ** 32 + 10);
        expect(state.channels).toHaveLength(KSS_CH.count);
    });
});

describe('the text', () => {
    it('is the title, and the lines the format has besides as the memo', () => {
        const info = (text: (Uint8Array | null)[]): FmSongInfo => ({ text, tones: [], companions: [], core: { chip: 'libopna', ssg: 'libopna' } });
        expect(kssSongText(info([bytes('Title'), bytes('Composer: A'), bytes('Arranger: B'), null]))).toEqual({ title: 'Title', composer: '', arranger: '', memo: ['Composer: A', 'Arranger: B'] });
        expect(kssSongText(info([]))).toEqual({ title: '', composer: '', arranger: '', memo: [] });
    });
});

describe('the view', () => {
    it('is the KSS row\'s: its id (MoonBlaster\'s is its own), the chips, the features the engine has, and no rhythm ROM', async () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createKssView(environment);
        expect(view).toMatchObject({ id: 'kss', name: 'KSS', features: { mute: true, seek: true, loops: true, rhythmRom: false } });
        expect(view.chips).toEqual(['PSG', 'SCC', 'OPLL', 'Y8950', 'SN76489']);
        expect(view.createEnvironment).toBe(environment);
        expect(createKssView(environment, 'kss-mbm').id).toBe('kss-mbm');
        expect(await view.shippedRhythmRom()).toBeNull();
        expect(view.songTones({ text: [], tones: [], companions: [], core: { chip: 'libopna', ssg: 'libopna' } })).toEqual([]);
    });
});
