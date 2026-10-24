import { describe, expect, it } from 'vitest';
import { ANI_LIMITS, DEFAULT_JIFFIES, frameAsIco, parseAni } from '../aniFormat';

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** An icon directory with one entry pointing at `payload` (the image itself is not decoded here). */
const icon = (cur = false, payload = 40) => [
    ...u16(0), ...u16(cur ? 2 : 1), ...u16(1),
    16, 16, 0, 0, ...u16(cur ? 3 : 1), ...u16(cur ? 300 : 32), ...u32(payload), ...u32(22),
    // A bitmap header of 16 x 16 (its height counts the mask: 32), then filler.
    ...u32(40), ...u32(16), ...u32(32), ...new Array<number>(Math.max(0, payload - 12)).fill(7),
];

const chunk = (id: string, data: number[]) => [...ascii(id), ...u32(data.length), ...data, ...(data.length % 2 ? [0] : [])];
const anih = (frames: number, steps: number, jifRate = 10, flags = 1) =>
    [36, frames, steps, 0, 0, 0, 0, jifRate, flags].flatMap(u32);
const frames = (icons: number[][]) => chunk('LIST', [...ascii('fram'), ...icons.flatMap((i) => chunk('icon', i))]);
const riff = (...chunks: number[][]) => {
    const body = [...ascii('ACON'), ...chunks.flat()];
    return new Uint8Array([...ascii('RIFF'), ...u32(body.length), ...body]);
};

describe('parseAni', () => {
    it('reads the frames in order when there is no seq', () => {
        const ani = parseAni(riff(chunk('anih', anih(3, 3, 6)), frames([icon(), icon(), icon()])));
        expect(ani.frames).toHaveLength(3);
        expect(ani.steps.map((s) => s.frame)).toEqual([0, 1, 2]);
        expect(ani.steps[0].durationMs).toBeCloseTo(100);
    });

    it('reads rate and seq one word per step', () => {
        const ani = parseAni(riff(
            chunk('anih', anih(2, 3)),
            chunk('rate', [5, 0, 30].flatMap(u32)),
            chunk('seq ', [1, 0, 1].flatMap(u32)),
            frames([icon(), icon()]),
        ));
        expect(ani.steps.map((s) => s.frame)).toEqual([1, 0, 1]);
        // A rate of 0 is the header's default, not a busy loop.
        expect(ani.steps.map((s) => Math.round(s.durationMs))).toEqual([83, 167, 500]);
    });

    it('takes the default rate when jifRate is 0', () => {
        const ani = parseAni(riff(chunk('anih', anih(1, 1, 0)), frames([icon()])));
        expect(ani.steps[0].durationMs).toBeCloseTo(DEFAULT_JIFFIES * 1000 / 60);
    });

    it('refuses a second anih', () => {
        expect(() => parseAni(riff(chunk('anih', anih(1, 1)), chunk('anih', anih(1, 1)), frames([icon()]))))
            .toThrow('a second anih');
    });

    it('refuses an anih of another length', () => {
        expect(() => parseAni(riff(chunk('anih', [...anih(1, 1), ...new Array<number>(64).fill(0)]), frames([icon()]))))
            .toThrow('anih is not 36 bytes');
    });

    it('refuses lengths that lie', () => {
        const file = riff(chunk('anih', anih(1, 1)), frames([icon()]));
        const longChunk = file.slice();
        longChunk.set(u32(0xfffffff0), 16);
        expect(() => parseAni(longChunk)).toThrow('a chunk is longer than its parent');
        const longRiff = file.slice();
        longRiff.set(u32(0xffffffff), 4);
        expect(() => parseAni(longRiff)).toThrow('the RIFF length runs past the file');
    });

    it('refuses a seq naming a missing frame', () => {
        expect(() => parseAni(riff(chunk('anih', anih(1, 2)), chunk('seq ', [0, 1].flatMap(u32)), frames([icon()]))))
            .toThrow('seq names a frame that does not exist');
    });

    it('refuses a rate of the wrong length', () => {
        expect(() => parseAni(riff(chunk('anih', anih(1, 2)), chunk('rate', u32(1)), frames([icon()]))))
            .toThrow('rate is not one word per step');
    });

    it('refuses zero frames and a huge frame count', () => {
        expect(() => parseAni(riff(chunk('anih', anih(0, 0)), frames([])))).toThrow('frame or step count out of range');
        expect(() => parseAni(riff(chunk('anih', anih(ANI_LIMITS.maxFrames + 1, 1)), frames([icon()]))))
            .toThrow('frame or step count out of range');
    });

    it('refuses frames the header does not count', () => {
        expect(() => parseAni(riff(chunk('anih', anih(2, 2)), frames([icon()])))).toThrow('the frame count does not match the icons');
    });

    it('refuses a truncated file anywhere', () => {
        const file = riff(chunk('anih', anih(2, 2)), frames([icon(), icon()]));
        for (const cut of [3, 11, 20, Math.floor(file.length / 2), file.length - 1]) {
            expect(() => parseAni(file.subarray(0, cut)), `cut at ${cut}`).toThrow();
        }
    });

    it('refuses lists nested deeper than the frames', () => {
        const nested = chunk('LIST', [...ascii('INFO'), ...chunk('LIST', ascii('fram'))]);
        expect(() => parseAni(riff(chunk('anih', anih(1, 1)), nested, frames([icon()])))).toThrow('nested too deep');
    });

    it('refuses something that is not an ANI', () => {
        expect(() => parseAni(new Uint8Array(ascii('RIFF\x04\x00\x00\x00WAVE')))).toThrow('not an ANI');
    });
});

describe('frameAsIco', () => {
    it('rewrites a CUR as an ICO without its hotspot', () => {
        const ico = frameAsIco(new Uint8Array(icon(true)));
        const view = new DataView(ico.buffer);
        expect(view.getUint16(2, true)).toBe(1);
        expect(view.getUint16(10, true)).toBe(1);
        expect(view.getUint16(12, true)).toBe(0);
    });

    it('refuses an image outside the frame', () => {
        const bad = new Uint8Array(icon());
        bad.set(u32(10_000), 18);
        expect(() => frameAsIco(bad)).toThrow('an icon image lies outside the frame');
    });

    it('refuses an image whose own header claims more than a cursor', () => {
        const bitmap = new Uint8Array(icon());
        new DataView(bitmap.buffer).setInt32(22 + 4, 60000, true);
        expect(() => frameAsIco(bitmap)).toThrow('larger than a cursor');
        const png = [...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0, 0, 0, 13, ...ascii('IHDR'), 0, 1, 17, 112, 0, 1, 17, 112, 8, 6, 0, 0, 0];
        const frame = new Uint8Array([0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0, ...u32(png.length), ...u32(22), ...png]);
        expect(() => frameAsIco(frame)).toThrow('larger than a cursor');
    });

    it('refuses too many entries', () => {
        const bad = new Uint8Array(icon());
        bad.set(u16(ANI_LIMITS.maxIconEntries + 1), 4);
        expect(() => frameAsIco(bad)).toThrow('icon entry count out of range');
    });
});
