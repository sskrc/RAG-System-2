import { describe, expect, it } from 'vitest';
import { MAX_NOTE_MS, TrackPlayer } from '../TrackPlayer';
import type { Voicebank } from '../Voicebank';
import type { WorldSynth } from '../WorldSynth';

/*
 * A voicebank with one 0.2 s sample per alias and a WORLD stand-in that
 * returns tiny analyses and records the frame count it is asked to
 * synthesize. Enough to see how much renderNote allocates for a note.
 */
const SPEC = 1025;
const fakes = () => {
    const synthesized: number[] = [];
    const voicebank = {
        async getAudioForAlias() {
            const data = new Float32Array(8820).fill(0.1);
            return {
                buffer: { sampleRate: 44100, getChannelData: () => data } as unknown as AudioBuffer,
                oto: { offset: 0, blank: 0, consonant: 20, preutterance: 50, overlap: 10 },
            };
        },
    } as unknown as Voicebank;
    const frames = 41;
    const synth = {
        analyzePitchData: () => ({ f0: new Float64Array(frames).fill(220), f0Length: frames, temporalPositions: new Float64Array(frames) }),
        analyzeSpectrogram: () => ({ spectrogram: new Float64Array(frames * SPEC).fill(1e-3), fftSize: 2048, specSize: SPEC }),
        analyzeAperiodicity: () => ({ aperiodicity: new Float64Array(frames * SPEC).fill(0.5) }),
        synthesize: (f0: Float64Array) => {
            synthesized.push(f0.length);
            const out = new Float32Array(16);
            return { getChannelData: () => out } as unknown as AudioBuffer;
        },
    } as unknown as WorldSynth;
    return { player: new TrackPlayer(voicebank, synth), synthesized };
};

describe('TrackPlayer note length (PA-215)', () => {
    it('renders an hour-long note as MAX_NOTE_MS, quickly', async () => {
        const { player, synthesized } = fakes();
        const t0 = performance.now();
        // 3 600 000 ms would be 720 000 frames x 1025 x 2 Float64Arrays: 11.8 GB.
        const result = await player.renderNote({ lyric: 'あ', note: 60, lengthMs: 3_600_000 });
        expect(result).not.toBeNull();
        expect(synthesized[0]).toBeLessThanOrEqual(Math.floor((MAX_NOTE_MS + 250) / 5) + 1);
        expect(performance.now() - t0).toBeLessThan(3000);
    });

    it('turns away a length that is not a number', async () => {
        const { player, synthesized } = fakes();
        expect(await player.renderNote({ lyric: 'あ', note: 60, lengthMs: NaN })).toBeNull();
        expect(synthesized).toEqual([]);
    });

    it('renders an ordinary note at its own length', async () => {
        const { player, synthesized } = fakes();
        await player.renderNote({ lyric: 'あ', note: 60, lengthMs: 500 });
        // leadMs 50 + 500 ms at 5 ms per frame.
        expect(synthesized[0]).toBe(Math.floor(550 / 5) + 1);
    });
});
