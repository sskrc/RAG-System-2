import { describe, expect, it } from 'vitest';
import type { FmBlockState } from '../fmPlayer';
import type { FmEngineMeta, FmSongInfo } from '../engine-protocol';
import { GME_CHANNELS, GME_VOICE_SLOTS, createGmeView, decodeGmeFrame, decodeGmeText, gmeChannelLabels, gmeKeyText, gmeMaskFor, gmeSongText } from '../gmeView';
import { GME_HEADER, GME_VOICE, GME_VOICE_FLAG, decodeGmeState } from '../gmeState';

// GME's view: the voices a song has (a meter and a key for each, no tones), and how the engine's state words become a frame of them
// (fm-music-viewer-f8-2026-11-15.md). The state words are the wrapper's (apps/fm-audio/gme/wrapper.cpp).

const LAYOUT = { stateWords: 304, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 32, spcOff: 272, spcWords: 32, renderMax: 8192, skipMax: 220500, songMax: 4194304, poolMax: 4194304, textLines: 16, sampleRate: 44100 };
const META: FmEngineMeta = { id: 'gme', sampleRate: 44100, stateLayout: LAYOUT };
const NONE = 0xffffffff;

interface VoiceInit { level?: number; note?: number | null; sounded?: boolean; noKey?: boolean; tone?: number | null; volume?: number | null; pitch?: number }

function stateWords(header: Partial<Record<keyof typeof GME_HEADER, number>>, voices: VoiceInit[], dsp: number[] = []): Uint32Array {
    const words = new Uint32Array(LAYOUT.stateWords);
    for (const [key, value] of Object.entries(header)) words[GME_HEADER[key as keyof typeof GME_HEADER]] = value;
    words[GME_HEADER.voices] = voices.length;
    for (let v = 0; v < LAYOUT.voiceMax; v++) {
        const o = LAYOUT.voiceOff + LAYOUT.voiceStride * v;
        const init = voices[v] ?? {};
        words[o + GME_VOICE.level] = init.level ?? 0;
        words[o + GME_VOICE.note] = init.note === undefined || init.note === null ? NONE : init.note;
        words[o + GME_VOICE.flags] = (init.sounded ? GME_VOICE_FLAG.sounded : 0) | (init.noKey ? GME_VOICE_FLAG.noKey : 0);
        words[o + GME_VOICE.tone] = init.tone === undefined || init.tone === null ? NONE : init.tone;
        words[o + GME_VOICE.volume] = init.volume === undefined || init.volume === null ? NONE : init.volume;
        words[o + GME_VOICE.pitch] = init.pitch ?? 0;
    }
    dsp.forEach((byte, i) => { words[LAYOUT.spcOff + (i >> 2)] |= byte << (8 * (i & 3)); });
    return words;
}
const block = (state: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state });
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const info = (text: (Uint8Array | null)[]): FmSongInfo => ({ text, tones: [], companions: [] });

describe('GME\'s channels', () => {
    it('are 32 voice slots, each listed only once the song has sounded it, and none is a tone-table channel', () => {
        expect(GME_CHANNELS).toHaveLength(GME_VOICE_SLOTS);
        expect(GME_CHANNELS.every((spec) => spec.optional && spec.group === 'wave' && spec.muteId === spec.id)).toBe(true);
        expect(new Set(GME_CHANNELS.map((spec) => spec.id)).size).toBe(32);
        // FMDSP's digits 1 to 9 and 0 mute the first ten voices
        expect(GME_CHANNELS.slice(0, 10).map((spec) => spec.muteCode)).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);
        expect(GME_CHANNELS[10].muteCode).toBeUndefined();
    });
});

describe('the view', () => {
    it('is the GME row\'s view: its own id, no rhythm ROM, and no tones', () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createGmeView(environment);
        expect(view.id).toBe('gme');
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: false });
        expect(view.createEnvironment).toBe(environment);
        expect(view.songTones(info([]))).toEqual([]);
        expect(view.channelsUsingTone({ channels: {}, tones: {}, tempo: null, loopCount: 0, rhythmUsed: false }, 3)).toEqual([]);
    });

    it('makes a frame of the voices the file has: the key, the meter, the SPC\'s sample number and volume, and no tone to show', () => {
        const words = stateWords({ loopCount: 1 }, [
            { level: 8000, note: 57, sounded: true },
            { level: 0, sounded: true, noKey: true },
            { level: 3000, sounded: true, noKey: true },
            { level: 0 },
            { level: 6000, note: 48, sounded: true, tone: 5, volume: 100, pitch: 0x1000 },
        ]);
        const frame = decodeGmeFrame(block(words), META);
        expect(Object.keys(frame.channels)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4']);
        expect(frame.channels.v0).toMatchObject({ active: true, note: 57, noteText: 'o4A', tone: null, volume: null, gate: null, detune: null, drums: null });
        expect(frame.channels.v0.level).toBeGreaterThan(0.5);
        expect(frame.channels.v1).toMatchObject({ active: true, note: null, noteText: 'R', level: 0 });
        expect(frame.channels.v2).toMatchObject({ active: true, note: null, noteText: '~' });
        expect(frame.channels.v3).toMatchObject({ active: false, noteText: 'S' });
        expect(frame.channels.v4).toMatchObject({ note: 48, noteText: 'o4C', tone: 5, volume: 100 });
        expect(frame.tones).toEqual({});
        expect(frame.tempo).toBeNull();
        expect(frame.loopCount).toBe(1);
        expect(frame.rhythmUsed).toBe(false);
    });

    it('writes the key as FMDSP does: the octave and the note, a rest, a part that has not sounded', () => {
        expect(gmeKeyText(0, true, 1, false)).toBe('o0C');
        expect(gmeKeyText(119, true, 1, false)).toBe('o9B');
        expect(gmeKeyText(61, true, 1, false)).toBe('o5C+');
        expect(gmeKeyText(null, true, 0, false)).toBe('R');
        expect(gmeKeyText(null, false, 0, false)).toBe('S');
        expect(gmeKeyText(null, true, 5, true)).toBe('~');
    });

    it('reads the header: the end, the loop count, the position in 64 bits, the tracks, the format and the SPC\'s registers', () => {
        const dsp = Array.from({ length: 128 }, (_, i) => i);
        const words = stateWords({ flags: 3, loopCount: 255, framesLo: 5, framesHi: 2, track: 3, trackCount: 9, format: 4, mask: 0x0a, voices: 8 }, [{}, {}, {}, {}, {}, {}, {}, {}], dsp);
        const state = decodeGmeState(words, LAYOUT);
        expect(state).toMatchObject({ ended: true, loopCount: 255, track: 3, trackCount: 9, format: 4, mask: 0x0a, voiceCount: 8 });
        expect(state.frames).toBe(5 + 2 * 2 ** 32);
        expect(Array.from(state.dsp)).toEqual(dsp);
        // a voice count larger than the slots is cut to them (the words are the engine's, and are not trusted to the end of the array)
        const wild = stateWords({}, []);
        wild[GME_HEADER.voices] = 0xffffffff;
        expect(decodeGmeState(wild, LAYOUT).voices).toHaveLength(32);
    });

    it('turns mute and solo into the bits of the voices, and ignores what is not a voice', () => {
        expect(gmeMaskFor(new Set())).toEqual({ opna: 0, ppz8: 0 });
        expect(gmeMaskFor(new Set(['v0', 'v3']))).toEqual({ opna: 0b1001, ppz8: 0 });
        expect(gmeMaskFor(new Set(['v31']))).toEqual({ opna: 0x80000000, ppz8: 0 });
        expect(gmeMaskFor(new Set(['v32', 'fm1', 'v', 'v-1', 'v007x']))).toEqual({ opna: 0, ppz8: 0 });
    });
});

describe('the song\'s words', () => {
    it('are the title (or the game), the author, and the memo of what else the file says', () => {
        const text = [bytes('Stage 1'), bytes('Composer'), bytes('The Game'), bytes('Nintendo NES'), bytes('(c) Someone'), null, bytes('a comment'), bytes('NSF')];
        expect(gmeSongText(info(text))).toEqual({ title: 'Stage 1', composer: 'Composer', arranger: '', memo: ['The Game', 'Nintendo NES', '(c) Someone', 'a comment'] });
        // no title: the game is the title and is not said twice
        expect(gmeSongText(info([null, bytes('Composer'), bytes('The Game'), bytes('Famicom')]))).toEqual({ title: 'The Game', composer: 'Composer', arranger: '', memo: ['Famicom'] });
        expect(gmeSongText(info([]))).toEqual({ title: '', composer: '', arranger: '', memo: [] });
    });

    it('are UTF-8 when they are (an NSFE\'s), Shift_JIS otherwise (a ripper\'s), and made printable', () => {
        expect(decodeGmeText(new TextEncoder().encode('ゼルダ'))).toBe('ゼルダ');
        expect(decodeGmeText(Uint8Array.from([131, 91, 131, 139, 131, 95]))).toBe('ゼルダ');
        expect(decodeGmeText(new TextEncoder().encode('a\u0001b\u202ec'))).toBe('abc');
        expect(decodeGmeText(null)).toBe('');
        expect(decodeGmeText(new Uint8Array(0))).toBe('');
        expect(decodeGmeText(new Uint8Array(5000).fill(65)).length).toBeLessThanOrEqual(512);
    });

    it('name the voices (from line 16)', () => {
        const text: (Uint8Array | null)[] = Array(16).fill(null);
        text.push(bytes('DSP 1'), bytes('DSP 2'), null, bytes('A name that is much longer than sixteen characters'));
        const song = info(text);
        expect(gmeChannelLabels(song)).toEqual({ v0: 'DSP 1', v1: 'DSP 2', v3: 'A name that is m' });
    });
});
