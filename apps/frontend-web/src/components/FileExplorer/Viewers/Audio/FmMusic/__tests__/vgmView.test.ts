import { describe, expect, it } from 'vitest';
import type { FmBlockState } from '../fmPlayer';
import type { FmEngineMeta, FmSongInfo } from '../engine-protocol';
import { VGM_CHANNELS, VGM_VOICE_SLOTS, createVgmView, decodeVgmFrame, vgmCaveat, vgmChannelLabels, vgmLine, vgmMaskFor, vgmSongText } from '../vgmView';
import { VGM_CHIP, VGM_HEADER, VGM_VOICE, VGM_VOICE_FLAG, decodeVgmState } from '../vgmState';

// The register-log view: the voices a song has (a meter, a key and a note for each, no tones), how the engine's state words become a frame of them, and what the
// header says of what is not played (fm-music-viewer-f5-2026-11-20.md). The state words are the wrapper's (apps/fm-audio/vgm/wrapper.cpp).

const LAYOUT = { stateWords: 528, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 64, renderMax: 8192, skipMax: 220500, songMax: 16777216, poolMax: 16777216, textLines: 16, sampleRate: 44100 };
const META: FmEngineMeta = { id: 'vgm', sampleRate: 44100, stateLayout: LAYOUT };
const NONE = 0xffffffff;

interface VoiceInit { level?: number; note?: number | null; sounded?: boolean; noKey?: boolean; chip?: number; inst?: number; channel?: number; tone?: number | null }

function stateWords(header: Partial<Record<keyof typeof VGM_HEADER, number>>, voices: VoiceInit[]): Uint32Array {
    const words = new Uint32Array(LAYOUT.stateWords);
    for (const [key, value] of Object.entries(header)) words[VGM_HEADER[key as keyof typeof VGM_HEADER]] = value;
    words[VGM_HEADER.voices] = voices.length;
    voices.forEach((init, v) => {
        const o = LAYOUT.voiceOff + LAYOUT.voiceStride * v;
        words[o + VGM_VOICE.level] = init.level ?? 0;
        words[o + VGM_VOICE.note] = init.note === undefined || init.note === null ? NONE : init.note;
        words[o + VGM_VOICE.flags] = (init.sounded ? VGM_VOICE_FLAG.sounded : 0) | (init.noKey ? VGM_VOICE_FLAG.noKey : 0);
        words[o + VGM_VOICE.chip] = init.chip ?? 0;
        words[o + VGM_VOICE.inst] = init.inst ?? 0;
        words[o + VGM_VOICE.channel] = init.channel ?? 0;
        words[o + VGM_VOICE.tone] = init.tone === undefined || init.tone === null ? NONE : init.tone;
    });
    return words;
}
const block = (state: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state });
const text = (value: string) => new TextEncoder().encode(value);
const info = (lines: Record<number, string | Uint8Array>): FmSongInfo => {
    const out: (Uint8Array | null)[] = [];
    for (const [line, value] of Object.entries(lines)) out[Number(line)] = typeof value === 'string' ? text(value) : value;
    for (let i = 0; i < out.length; i++) out[i] ??= null;
    return { text: out, tones: [], companions: [] };
};
const identity = (key: string, options?: Record<string, unknown>) => (options && Object.keys(options).length ? `${key} ${JSON.stringify(options)}` : key);

describe('the channels', () => {
    it('are 64 voice slots, each listed only once the song has sounded it', () => {
        expect(VGM_CHANNELS).toHaveLength(VGM_VOICE_SLOTS);
        expect(VGM_CHANNELS.every((spec) => spec.optional && spec.group === 'wave' && spec.muteId === spec.id)).toBe(true);
        expect(new Set(VGM_CHANNELS.map((spec) => spec.id)).size).toBe(64);
        expect(VGM_CHANNELS.slice(0, 10).map((spec) => spec.muteCode)).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);
    });

    it('are masked in two words: the voices 0 to 31 and 32 to 63', () => {
        expect(vgmMaskFor(new Set(['v0', 'v5', 'v31']))).toEqual({ opna: (1 | (1 << 5) | (1 << 31)) >>> 0, ppz8: 0 });
        expect(vgmMaskFor(new Set(['v32', 'v63']))).toEqual({ opna: 0, ppz8: (1 | (1 << 31)) >>> 0 });
        expect(vgmMaskFor(new Set(['v64', 'x', 'v-1', 'rhythm']))).toEqual({ opna: 0, ppz8: 0 });
    });
});

describe('the frame', () => {
    it('has what the state words say of each voice: the key, the note, the level, the YM2413 instrument', () => {
        const words = stateWords({ loopCount: 1 }, [
            { level: 20000, note: 48, sounded: true, chip: VGM_CHIP.YM2612, channel: 0 },
            { level: 0, sounded: false, chip: VGM_CHIP.YM2612, channel: 1 },
            { level: 9000, sounded: true, noKey: true, chip: VGM_CHIP.SN76489, channel: 3 },
            { level: 100, note: 57, sounded: true, chip: VGM_CHIP.YM2413, channel: 2, tone: 3 },
            { level: 5000, sounded: true, noKey: true, chip: VGM_CHIP.YM2608, channel: 10 },
        ]);
        const frame = decodeVgmFrame(block(words), META);
        expect(frame.loopCount).toBe(1);
        expect(frame.channels.v0).toMatchObject({ active: true, note: 48, noteText: 'o4C' });
        expect(frame.channels.v1).toMatchObject({ active: false, note: null, noteText: 'S' });
        expect(frame.channels.v2).toMatchObject({ active: true, noteText: '~' });
        expect(frame.channels.v3).toMatchObject({ tone: 3, noteText: 'o4A' });
        expect(frame.channels.v5).toBeUndefined();
        // a drum of the YM2608 sounded: the note about the rhythm's sound is for this song
        expect(frame.rhythmUsed).toBe(true);
        expect(decodeVgmFrame(block(stateWords({}, [{ sounded: true, chip: VGM_CHIP.YM2608, channel: 0 }])), META).rhythmUsed).toBe(false);
    });

    it('reads the header: the end, the format, the number of chips', () => {
        const state = decodeVgmState(stateWords({ flags: 3, format: 2, chips: 2, framesLo: 5, framesHi: 1 }, []), LAYOUT);
        expect(state).toMatchObject({ ended: true, format: 2, chipCount: 2, frames: 5 + 2 ** 32, voiceCount: 0 });
    });
});

describe('the song\'s text', () => {
    it('is the tag\'s English line, else the Japanese one; the rest is the memo', () => {
        const song = info({ 0: 'Title', 1: 'Composer', 2: 'Game', 3: 'Mega Drive', 4: '1991', 7: 'VGM 1.71', 8: 'タイトル', 12: 'YM2612 7670454 Hz' });
        expect(vgmSongText(song, identity)).toEqual({ title: 'Title', composer: 'Composer', arranger: '', memo: ['Game', 'Mega Drive', 'タイトル', '1991', 'VGM 1.71', 'YM2612 7670454 Hz'] });
        expect(vgmSongText(info({ 8: 'タイトル', 11: '作者' }), identity)).toMatchObject({ title: 'タイトル', composer: '作者' });
    });

    it('is decoded as UTF-8, or Shift_JIS where the bytes are not UTF-8 (an S98 tag may be either)', () => {
        expect(vgmLine(text('テスト'))).toBe('テスト');
        expect(vgmLine(Uint8Array.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]))).toBe('テスト');
        expect(vgmLine(text('a\u0007b‮c'))).toBe('abc');
        expect(vgmLine(null)).toBe('');
    });

    it('names the voices after the chips they are of', () => {
        const song = info({ 16: 'YM2612 FM1', 17: 'SN76489 Noise', 18: '' });
        expect(vgmChannelLabels(song)).toEqual({ v0: 'YM2612 FM1', v1: 'SN76489 Noise' });
    });
});

describe('what is not played', () => {
    it('is said in the header for as long as the song is open: the chips by name, and the other things by their sentences', () => {
        const song = info({ 13: 'GameBoy DMG;NES APU', 14: 'dacstream;truncated' });
        expect(vgmCaveat(song, identity)).toBe(
            'preview.fmMusic.vgm.notPlayed {"chips":"GameBoy DMG, NES APU"} preview.fmMusic.vgm.flag.dacstream {"defaultValue":"dacstream"} preview.fmMusic.vgm.flag.truncated {"defaultValue":"truncated"}',
        );
        expect(vgmSongText(song, identity).caveat).toContain('notPlayed');
    });

    it('is nothing when the file is played whole (no caveat line)', () => {
        expect(vgmCaveat(info({ 0: 'T' }), identity)).toBe('');
        expect('caveat' in vgmSongText(info({ 0: 'T' }), identity)).toBe(false);
    });
});

describe('the view', () => {
    it('is the register-log view: its own id, the YM2608 drums from the bundle\'s image, and no tones', () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createVgmView(environment);
        expect(view.id).toBe('vgm');
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: true });
        expect(view.songTones(info({}))).toEqual([]);
        expect(view.channelsUsingTone(decodeVgmFrame(block(stateWords({}, [])), META), 1)).toEqual([]);
    });
});
