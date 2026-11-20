import { describe, expect, it } from 'vitest';
import { FRAME_BYTES, FRAME_SAMPLES, FrameChopper, floatToPcm16, pcm16ToFloat } from '../dialogueFrames';

const ramp = (length: number, from = 0): Float32Array => Float32Array.from({ length }, (_, index) => ((from + index) % 100) / 200);

describe('the dialogue frames', () => {
    it('cuts chunks of any size into exact frames of 3,200 samples, in order', () => {
        const chopper = new FrameChopper();
        const total = FRAME_SAMPLES * 3 + 700;
        const all = ramp(total);
        const frames: ArrayBuffer[] = [];
        // 1, 127, 128, a prime, and a chunk bigger than a frame: none of them lines up with 3,200.
        let at = 0;
        for (const size of [1, 127, 128, 1021, 3300, 5000]) {
            const chunk = all.subarray(at, Math.min(at + size, total));
            at += chunk.length;
            frames.push(...chopper.push(chunk));
        }
        frames.push(...chopper.push(all.subarray(at)));
        expect(frames).toHaveLength(3);
        for (const frame of frames) expect(frame.byteLength).toBe(FRAME_BYTES);
        expect(chopper.pending).toBe(700);
        // The samples are the input's, little-endian, with nothing dropped or repeated at the seams.
        const view = new DataView(frames[1]!);
        for (const index of [0, 1, 1599, 3199]) expect(view.getInt16(index * 2, true)).toBe(floatToPcm16(all[FRAME_SAMPLES + index]!));
    });

    it('clips what is past the range and takes a number that is none as silence', () => {
        expect(floatToPcm16(2)).toBe(0x7fff);
        expect(floatToPcm16(-3)).toBe(-0x8000);
        expect(floatToPcm16(1)).toBe(0x7fff);
        expect(floatToPcm16(-1)).toBe(-0x8000);
        expect(floatToPcm16(0)).toBe(0);
        expect(floatToPcm16(Number.NaN)).toBe(0);
        const chopper = new FrameChopper();
        const [frame] = chopper.push(new Float32Array(FRAME_SAMPLES).fill(5));
        expect(new DataView(frame!).getInt16(0, true)).toBe(0x7fff);
    });

    it('turns the model\'s frame back into floats', () => {
        const chopper = new FrameChopper();
        const input = ramp(FRAME_SAMPLES);
        const [frame] = chopper.push(input);
        const back = pcm16ToFloat(frame!);
        expect(back).toHaveLength(FRAME_SAMPLES);
        expect(Math.abs(back[10]! - input[10]!)).toBeLessThan(1e-4);
    });
});
