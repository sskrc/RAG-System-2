import { describe, expect, it } from 'vitest';
import { MAX_VOX_MODELS, MAX_VOX_VOXELS, parseVox, voxGridFor, voxPlacements } from '../voxParser';

// security-review-fixes-2026-10-10.md SD-36: the XYZI count was the file's word,
// and each chunk could read the bytes of the chunks after it again.

const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const id = (s: string) => [...s].map(c => c.charCodeAt(0));
const chunk = (name: string, content: number[], children: number[] = []) =>
    [...id(name), ...u32(content.length), ...u32(children.length), ...content, ...children];
const file = (...chunks: number[][]) => {
    const body = chunks.flat();
    return new Uint8Array([...id('VOX '), ...u32(150), ...chunk('MAIN', [], body)]).buffer;
};
const size = (x: number, y: number, z: number) => chunk('SIZE', [...u32(x), ...u32(y), ...u32(z)]);
const xyzi = (voxels: number[][], stated = voxels.length) =>
    chunk('XYZI', [...u32(stated), ...voxels.flat()]);

describe('parseVox', () => {
    it('reads an ordinary model', () => {
        const f = parseVox(file(size(4, 4, 4), xyzi([[0, 0, 0, 1], [1, 2, 3, 2]])));
        expect(f.models).toHaveLength(1);
        expect(f.models[0].voxels).toEqual([
            { x: 0, y: 0, z: 0, colorIndex: 1 }, { x: 1, y: 2, z: 3, colorIndex: 2 },
        ]);
        expect(f.truncated).toBe(false);
        expect(f.models[0].sizeX).toBe(4);
    });

    it('keeps a count to the chunk it is in', () => {
        // Each XYZI says it holds everything up to the end of the file. They
        // used to read the following chunks again: voxels grew as the square
        // of the file.
        const total = 3000;
        const chunks: number[][] = [];
        for (let i = 0; i < total; i++) chunks.push(chunk('XYZI', [...u32(10_000_000), 1, 2, 3, 4]));
        const t0 = performance.now();
        const f = parseVox(file(...chunks));
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(f.models).toHaveLength(MAX_VOX_MODELS);
        expect(f.models.reduce((n, m) => n + m.voxels.length, 0)).toBe(MAX_VOX_MODELS);
        expect(f.truncated).toBe(true);
    });

    it('does not read a count that runs off the end of the file', () => {
        const f = parseVox(file(xyzi([[1, 1, 1, 1]], 4_000_000_000)));
        expect(f.models[0].voxels).toHaveLength(1);
    });

    it('stops at the ceiling over all models, and says so', () => {
        const per = 300_000;
        const voxels = Array.from({ length: per }, (_, i) => [i & 255, (i >> 8) & 255, 0, 1]);
        const chunks = Array.from({ length: 8 }, () => xyzi(voxels));
        const f = parseVox(file(...chunks));
        const n = f.models.reduce((m, x) => m + x.voxels.length, 0);
        expect(n).toBe(MAX_VOX_VOXELS);
        expect(f.truncated).toBe(true);
    });

    it('survives 100000 nested MAIN chunks without a stack overflow', () => {
        const mains: number[] = [];
        for (let i = 0; i < 100_000; i++) mains.push(...id('MAIN'), ...u32(0), ...u32(0));
        const bytes = new Uint8Array([...id('VOX '), ...u32(150), ...mains, ...size(1, 1, 1), ...xyzi([[0, 0, 0, 1]])]);
        const f = parseVox(bytes.buffer);
        expect(f.models).toHaveLength(1);
    });

    it('ignores bytes after the last whole chunk', () => {
        const base = new Uint8Array(file(size(1, 1, 1), xyzi([[0, 0, 0, 1]])));
        const padded = new Uint8Array([...base, 1, 2, 3]);
        expect(parseVox(padded.buffer).models).toHaveLength(1);
    });

    it('refuses a file that is not VOX', () => {
        expect(() => parseVox(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).buffer)).toThrow('Not a VOX file');
        expect(() => parseVox(new Uint8Array([1, 2]).buffer)).toThrow('Not a VOX file');
    });
});

// security-review-fixes-2026-10-12.md SE-72: SIZE is a uint32 and the models are set
// side by side without limit, so the box the floor grid is sized from, and its
// divisions (three's GridHelper builds them in JS arrays), followed the file.
describe('voxGridFor', () => {
    // The sizing the viewer used before: no ceiling on the divisions.
    const oldDivisions = (f: ReturnType<typeof parseVox>) => {
        let offset = 0;
        let min = Infinity, max = -Infinity;
        for (const m of f.models) {
            for (const v of m.voxels) {
                const x = offset + v.x - m.sizeX / 2;
                min = Math.min(min, x); max = Math.max(max, x);
            }
            offset += m.sizeX + 4;
        }
        return Math.ceil((max - min + 1) * 2 / 4);
    };

    it('stops a SIZE of 4e9 at 256 and the grid at its ceiling', () => {
        const f = parseVox(file(size(4_000_000_000, 4, 4), xyzi([[0, 0, 0, 1]]), size(4, 4, 4), xyzi([[0, 0, 0, 1]])));
        expect(f.models[0].sizeX).toBe(256);
        const g = voxGridFor(f);
        expect(g.divisions).toBeLessThanOrEqual(200);
        expect(g.divisions).toBeGreaterThanOrEqual(1);
    });

    it('keeps the models of 256 to the ceiling (the box still spreads)', () => {
        const chunks: number[][] = [];
        for (let i = 0; i < MAX_VOX_MODELS; i++) chunks.push(size(256, 256, 256), xyzi([[0, 0, 0, 1], [255, 0, 0, 1]]));
        const f = parseVox(file(...chunks));
        // Without a ceiling this is over 2.5 million.
        expect(oldDivisions(f)).toBeGreaterThan(30_000);
        const t0 = performance.now();
        const g = voxGridFor(f);
        expect(performance.now() - t0).toBeLessThan(500);
        expect(g.divisions).toBe(200);
        expect(g.maxDim).toBeGreaterThan(60_000);
    });

    it('does not clip an ordinary model: the grid is the same as before', () => {
        const f = parseVox(file(size(64, 64, 64), xyzi([[0, 0, 0, 1], [63, 63, 63, 1]])));
        expect(f.models[0].sizeX).toBe(64);
        const g = voxGridFor(f);
        expect(g.maxDim).toBe(64);
        expect(g.size).toBe(128);
        expect(g.divisions).toBe(oldDivisions(f));
        expect(g.divisions).toBe(32);
    });

    it('gives a sane grid for a file with no voxels', () => {
        const g = voxGridFor(parseVox(file(size(4, 4, 4), xyzi([]))));
        expect(g.maxDim).toBe(10);
        expect(g.divisions).toBeGreaterThanOrEqual(1);
        expect(g.divisions).toBeLessThanOrEqual(200);
    });
});

describe('voxParser limits on models and placement (47f)', () => {
    it('keeps at most MAX_VOX_MODELS models, however many XYZI chunks the file has', () => {
        const chunks: number[][] = [];
        for (let i = 0; i < MAX_VOX_MODELS * 20; i++) chunks.push(size(256, 256, 256), xyzi([]));
        const f = parseVox(file(...chunks));
        expect(f.models).toHaveLength(MAX_VOX_MODELS);
        expect(f.truncated).toBe(true);
    });

    it('does not mark a file with as many models as the ceiling as truncated', () => {
        const chunks: number[][] = [];
        for (let i = 0; i < MAX_VOX_MODELS; i++) chunks.push(size(4, 4, 4), xyzi([[0, 0, 0, 1]]));
        expect(parseVox(file(...chunks)).truncated).toBe(false);
    });

    it('centres the row of models on the origin, so no cube sits far along X', () => {
        const chunks: number[][] = [];
        for (let i = 0; i < MAX_VOX_MODELS; i++) chunks.push(size(256, 4, 4), xyzi([[0, 0, 0, 1], [255, 0, 0, 1]]));
        const f = parseVox(file(...chunks));
        const p = voxPlacements(f.models);
        const xs = p.flatMap((q, i) => f.models[i].voxels.map(v => q.offsetX + v.x - q.centerX));
        // The row is 66,000 units long; the old placement ran from 0 to 66,000.
        expect(Math.max(...xs)).toBeLessThan(34_000);
        expect(Math.min(...xs)).toBeGreaterThan(-34_000);
        expect(Math.abs(Math.max(...xs) + Math.min(...xs))).toBeLessThan(300);
    });

    it('leaves one model where it was', () => {
        const f = parseVox(file(size(64, 64, 64), xyzi([[0, 0, 0, 1]])));
        expect(voxPlacements(f.models)[0].offsetX).toBe(0);
    });
});
