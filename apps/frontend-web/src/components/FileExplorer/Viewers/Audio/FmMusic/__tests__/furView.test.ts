import { describe, expect, it } from 'vitest';
import type { FmBlockState } from '../fmPlayer';
import type { FmEngineMeta, FmSongInfo } from '../engine-protocol';
import { FUR_CHANNELS, FUR_VOICE_SLOTS, createFurView, decodeFurFrame, decodeFurText, furChannelLabels, furKeyText, furMaskFor, furSongText } from '../furView';
import { FUR_HEADER, FUR_VOICE, FUR_VOICE_FLAG, decodeFurState } from '../furState';

// Furnace's view: the channels a song has (a meter and a key for each, no tones), and how the engine's state words become a frame of them
// (fm-music-viewer-f10-2026-11-20.md). The state words are the wrapper's (apps/fm-audio/furnace/wrapper.cpp).

const LAYOUT = { stateWords: 528, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 64, spcOff: 528, spcWords: 0, renderMax: 8192, skipMax: 220500, songMax: 8388608, poolMax: 8388608, textLines: 16, sampleRate: 44100 };
const META: FmEngineMeta = { id: 'furnace', sampleRate: 44100, stateLayout: LAYOUT };
const NONE = 0xffffffff;

interface VoiceInit { level?: number; note?: number | null; sounded?: boolean; noKey?: boolean; tone?: number | null; volume?: number | null }

function stateWords(header: Partial<Record<keyof typeof FUR_HEADER, number>>, voices: VoiceInit[]): Uint32Array {
    const words = new Uint32Array(LAYOUT.stateWords);
    for (const [key, value] of Object.entries(header)) words[FUR_HEADER[key as keyof typeof FUR_HEADER]] = value;
    words[FUR_HEADER.voices] = voices.length;
    for (let v = 0; v < LAYOUT.voiceMax; v++) {
        const o = LAYOUT.voiceOff + LAYOUT.voiceStride * v;
        const init = voices[v] ?? {};
        words[o + FUR_VOICE.level] = init.level ?? 0;
        words[o + FUR_VOICE.note] = init.note === undefined || init.note === null ? NONE : init.note;
        words[o + FUR_VOICE.flags] = (init.sounded ? FUR_VOICE_FLAG.sounded : 0) | (init.noKey ? FUR_VOICE_FLAG.noKey : 0);
        words[o + FUR_VOICE.tone] = init.tone === undefined || init.tone === null ? NONE : init.tone;
        words[o + FUR_VOICE.volume] = init.volume === undefined || init.volume === null ? NONE : init.volume;
    }
    return words;
}
const block = (state: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state });
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const info = (text: (Uint8Array | null)[]): FmSongInfo => ({ text, tones: [], companions: [] });

describe('Furnace\'s channels', () => {
    it('are 64 slots, each listed only once the song has sounded it, and none is a tone-table channel', () => {
        expect(FUR_CHANNELS).toHaveLength(FUR_VOICE_SLOTS);
        expect(FUR_VOICE_SLOTS).toBe(64);
        expect(FUR_CHANNELS.every((spec) => spec.optional && spec.group === 'wave' && spec.muteId === spec.id)).toBe(true);
        expect(new Set(FUR_CHANNELS.map((spec) => spec.id)).size).toBe(64);
        expect(FUR_CHANNELS.slice(0, 10).map((spec) => spec.muteCode)).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']);
        expect(FUR_CHANNELS[10].muteCode).toBeUndefined();
    });
});

describe('the view', () => {
    it('is the Furnace row\'s view: its own id, no rhythm ROM, and no tones', () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createFurView(environment);
        expect(view.id).toBe('furnace');
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: false });
        expect(view.createEnvironment).toBe(environment);
        expect(view.songTones(info([]))).toEqual([]);
    });

    it('makes a frame of the channels the song has: the key, the meter, the instrument and the volume, and no tone to show', () => {
        const words = stateWords({ loopCount: 1 }, [
            { level: 8000, note: 57, sounded: true, tone: 2, volume: 120 },
            { level: 0, sounded: true },
            { level: 0 },
        ]);
        const frame = decodeFurFrame(block(words), META);
        expect(Object.keys(frame.channels)).toEqual(['v0', 'v1', 'v2']);
        expect(frame.channels.v0).toMatchObject({ active: true, note: 57, noteText: 'o4A', tone: 2, volume: 120, gate: null, detune: null, drums: null });
        expect(frame.channels.v0.level).toBeGreaterThan(0.5);
        expect(frame.channels.v1).toMatchObject({ active: true, note: null, noteText: 'R', level: 0 });
        expect(frame.channels.v2).toMatchObject({ active: false, noteText: 'S' });
        expect(frame.tones).toEqual({});
        expect(frame.loopCount).toBe(1);
        expect(furKeyText(61, true, 1, false)).toBe('o5C+');
    });

    it('reads the header: the end, the loop count, the position in 64 bits, the subsongs, the format and both words of the mask', () => {
        const words = stateWords({ flags: 3, loopCount: 255, framesLo: 5, framesHi: 2, track: 1, trackCount: 3, format: 2, mask: 0x0a, maskHi: 0x5 }, Array.from({ length: 8 }, () => ({})));
        const state = decodeFurState(words, LAYOUT);
        expect(state).toMatchObject({ ended: true, loopCount: 255, track: 1, trackCount: 3, format: 2, mask: 0x0a, maskHi: 5, voiceCount: 8 });
        expect(state.frames).toBe(5 + 2 * 2 ** 32);
        const wild = stateWords({}, []);
        wild[FUR_HEADER.voices] = 0xffffffff;
        expect(decodeFurState(wild, LAYOUT).voices).toHaveLength(64);
    });

    it('turns mute and solo into the bits of the channels (the first 32 in opna, the next 32 in ppz8), and ignores what is not a channel', () => {
        expect(furMaskFor(new Set())).toEqual({ opna: 0, ppz8: 0 });
        expect(furMaskFor(new Set(['v0', 'v3']))).toEqual({ opna: 0b1001, ppz8: 0 });
        expect(furMaskFor(new Set(['v31', 'v32', 'v63']))).toEqual({ opna: 0x80000000, ppz8: 0x80000001 });
        expect(furMaskFor(new Set(['v64', 'fm1', 'v', 'v-1', 'v007x']))).toEqual({ opna: 0, ppz8: 0 });
    });
});

describe('the song\'s words', () => {
    it('are the name, the author, and the memo of what else the module says', () => {
        const text = [bytes('Stage 1'), bytes('Composer'), bytes('Game music'), bytes('Sega Genesis'), null, null, bytes('Subsong'), bytes('some notes')];
        expect(furSongText(info(text))).toEqual({ title: 'Stage 1', composer: 'Composer', arranger: '', memo: ['Game music', 'Sega Genesis', 'Subsong', 'some notes'] });
        expect(furSongText(info([]))).toEqual({ title: '', composer: '', arranger: '', memo: [] });
    });

    it('are UTF-8 when they are, Shift_JIS otherwise, and made printable', () => {
        expect(decodeFurText(new TextEncoder().encode('ゼルダ'))).toBe('ゼルダ');
        expect(decodeFurText(Uint8Array.from([131, 91, 131, 139, 131, 95]))).toBe('ゼルダ');
        expect(decodeFurText(new TextEncoder().encode('a\u0001b‮c'))).toBe('abc');
        expect(decodeFurText(null)).toBe('');
    });

    it('name the channels (from line 16)', () => {
        const text: (Uint8Array | null)[] = Array(16).fill(null);
        text.push(bytes('FM 1'), bytes('FM 2'), null, bytes('A name that is much longer than sixteen characters'));
        expect(furChannelLabels(info(text))).toEqual({ v0: 'FM 1', v1: 'FM 2', v3: 'A name that is m' });
    });
});
