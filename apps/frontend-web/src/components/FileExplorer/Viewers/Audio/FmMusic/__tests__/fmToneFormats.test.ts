import { describe, expect, it } from 'vitest';
import { toneToPmdMml, toneToVopm, tonesToOpmFile } from '../fmToneFormats';
import { ALGORITHMS, algorithmOf } from '../fmAlgorithms';
import type { FmFourOpTone, FmOperator } from '../fmView';

const op = (ar: number, dr: number, sr: number, rr: number, sl: number, tl: number, ks: number, ml: number, dt: number, am: number): FmOperator => ({ ar, dr, sr, rr, sl, tl, ks, ml, dt, am });
const TONE: FmFourOpTone = {
    kind: 'fm4', number: 3, alg: 4, fb: 5,
    ops: [op(31, 10, 4, 7, 2, 20, 1, 2, 3, 0), op(30, 9, 3, 6, 1, 21, 0, 4, 2, 1), op(29, 8, 2, 5, 0, 22, 2, 6, 1, 0), op(28, 7, 1, 4, 3, 123, 3, 8, 0, 1)],
};

describe('a tone as PMD\'s MML', () => {
    it('is the definition line and one line of ten numbers per operator, in the widths 98fmplayer\'s tone viewer uses', () => {
        expect(toneToPmdMml(TONE, 3)).toBe([
            '@  3 4 5',
            ' 31 10  4  7  2  20 1  2 3 0',
            ' 30  9  3  6  1  21 0  4 2 1',
            ' 29  8  2  5  0  22 2  6 1 0',
            ' 28  7  1  4  3 123 3  8 0 1',
        ].join('\n'));
    });
});

describe('a tone as VOPM text', () => {
    it('is the number and name, the (unused) LFO, the channel line with FB and ALG, and the four operators M1 C1 M2 C2', () => {
        const text = toneToVopm(TONE, 3, 'Lead');
        const lines = text.split('\n');
        expect(lines[0]).toBe('@:3 Lead');
        expect(lines[1]).toBe('LFO:  0   0   0   0   0');
        expect(lines[2]).toBe('CH: 64   5   4   0   0 120   0');
        // the last column is the operator's AMS-EN flag, from the tone (not fixed at 0): M1 0, C1 1, M2 0, C2 1
        expect(lines[3]).toBe('M1: 31  10   4   7   2  20   1   2   3   0   0');
        expect(lines[4]).toBe('C1: 30   9   3   6   1  21   0   4   2   0   1');
        expect(lines[5]).toBe('M2: 29   8   2   5   0  22   2   6   1   0   0');
        expect(lines[6]).toBe('C2: 28   7   1   4   3 123   3   8   0   0   1');
        expect(toneToVopm(TONE, 3)).toMatch(/^@:3\n/);
    });
});

describe('a bank of tones as an .opm file', () => {
    it('has the bank\'s header and every tone, numbered from 0, with its name', () => {
        const file = tonesToOpmFile([{ tone: TONE, name: 'song #3' }, { tone: { ...TONE, alg: 0 }, name: 'song #4' }]);
        expect(file.startsWith('//MiOPMdrv sound bank Paramer Ver2002.04.22\n')).toBe(true);
        expect(file).toContain('@:0 song #3');
        expect(file).toContain('@:1 song #4');
        expect(file.match(/^CH: /gm)).toHaveLength(2);
        expect(file.match(/^M1:/gm)).toHaveLength(2);
        expect(file.match(/^C1: .* 1$/gm)).toHaveLength(2);
    });
});

describe('the algorithms', () => {
    // The chip's wiring: which operator feeds which, and which are heard (YM2608 application manual, algorithms 0 to 7).
    const WIRING: Record<number, { edges: string[]; carriers: number[] }> = {
        0: { edges: ['1>2', '2>3', '3>4'], carriers: [4] },
        1: { edges: ['1>3', '2>3', '3>4'], carriers: [4] },
        2: { edges: ['1>4', '2>3', '3>4'], carriers: [4] },
        3: { edges: ['1>2', '2>4', '3>4'], carriers: [4] },
        4: { edges: ['1>2', '3>4'], carriers: [2, 4] },
        5: { edges: ['1>2', '1>3', '1>4'], carriers: [2, 3, 4] },
        6: { edges: ['1>2'], carriers: [2, 3, 4] },
        7: { edges: [], carriers: [1, 2, 3, 4] },
    };

    it('wire the operators as the chip does', () => {
        ALGORITHMS.forEach((algorithm, i) => {
            expect(algorithm.edges.map(([a, b]) => `${a}>${b}`).sort(), `algorithm ${i}`).toEqual([...WIRING[i].edges].sort());
            expect(algorithm.carriers, `algorithm ${i}`).toEqual(WIRING[i].carriers);
        });
        expect(ALGORITHMS).toHaveLength(8);
    });

    it('draw each edge to the next column, and no two operators in the same place', () => {
        ALGORITHMS.forEach((algorithm, i) => {
            for (const [from, to] of algorithm.edges) expect(algorithm.nodes[to - 1].col - algorithm.nodes[from - 1].col, `algorithm ${i}`).toBe(1);
            const places = algorithm.nodes.map((node) => `${node.col},${node.row}`);
            expect(new Set(places).size, `algorithm ${i}`).toBe(4);
        });
    });

    it('clamp a number that is not an algorithm (a damaged tone still draws)', () => {
        expect(algorithmOf(9)).toBe(ALGORITHMS[7]);
        expect(algorithmOf(-1)).toBe(ALGORITHMS[0]);
        expect(algorithmOf(Number.NaN)).toBe(ALGORITHMS[0]);
        expect(algorithmOf(3.7)).toBe(ALGORITHMS[3]);
    });
});
