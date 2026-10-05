import { describe, expect, it } from 'vitest';
import { parseMDL } from '../mdlModel';
import { compileModel, runSim } from '../mdlSim';

const eq = (text: string) => `${text}\n\t~\t\n\t~\t\t|\n`;
const model = (rate: string, extra: string[] = []) => [
    '{UTF-8}',
    eq('level= INTEG (inflow, 1)'),
    eq(`inflow= ${rate}`),
    ...extra.map(eq),
    eq('INITIAL TIME = 0'),
    eq('FINAL TIME = 2'),
    eq('TIME STEP = 1'),
    eq('SAVEPER = TIME STEP'),
].join('');

const levelAt = (text: string, step: number) => {
    const sim = compileModel(parseMDL(text, 't.mdl'));
    expect(sim.errors).toEqual([]);
    const { results, error } = runSim(sim, new Map(), 'euler');
    expect(error).toBeNull();
    const idx = sim.byKey.get('level')!.idx;
    return results!.data[step * results!.n + idx];
};

describe('flat sums and products (PA-325)', () => {
    it('compiles and runs a 5000-term sum', () => {
        // Each step adds level * k, k being the signed sum of the 5000 coefficients.
        const terms = Array.from({ length: 5000 }, (_, i) => `${i % 2 ? '-' : '+'} level*${(i % 7) + 1}e-6`);
        const rate = terms.join(' ').replace(/^\+ /, '');
        let k = 0;
        for (let i = 0; i < 5000; i++) k += (i % 2 ? -1 : 1) * ((i % 7) + 1) * 1e-6;
        // Euler, dt = 1: level(1) = 1 + 1 * k.
        expect(levelAt(model(rate), 1)).toBeCloseTo(1 + k, 12);
    });

    it('compiles and runs a 3000-factor product and a long AND chain', () => {
        const product = Array.from({ length: 3000 }, () => '1.0001').join(' * ');
        expect(levelAt(model(`${product} - 1`), 1)).toBeCloseTo(1 + (1.0001 ** 3000 - 1), 6);
        const chain = Array.from({ length: 3000 }, (_, i) => `level > ${-i}`).join(' :AND: ');
        expect(levelAt(model(`IF THEN ELSE(${chain}, 1, 0)`), 1)).toBe(2);
    });

    it('keeps the stock rate terms that mark flows', () => {
        // Variables summed directly into a stock's rate are flows, however many.
        const names = Array.from({ length: 3000 }, (_, i) => `f${i}`);
        const text = [
            '{UTF-8}',
            eq(`level= INTEG (${names.join(' + ')}, 1)`),
            ...names.map(n => eq(`${n} = time * 0.001`)),
            eq('INITIAL TIME = 0'), eq('FINAL TIME = 2'), eq('TIME STEP = 1'), eq('SAVEPER = TIME STEP'),
        ].join('');
        const m = parseMDL(text, 't.mdl');
        expect(m.errors).toEqual([]);
        expect(names.every(n => m.vars.get(n)?.isFlow)).toBe(true);
    });
});
