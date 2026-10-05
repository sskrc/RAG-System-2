import { describe, expect, it } from 'vitest';
import { parseMDL } from '../mdlModel';
import { compileModel, runSim } from '../mdlSim';

const eq = (text: string) => `${text}\n\t~\t\n\t~\t\t|\n`;
const model = (finalTime: number, rate: string) => [
    '{UTF-8}',
    eq('level= INTEG (inflow, 0)'),
    eq(`inflow= ${rate}`),
    eq('INITIAL TIME = 0'),
    eq(`FINAL TIME = ${finalTime}`),
    eq('TIME STEP = 1'),
    eq('SAVEPER = TIME STEP'),
].join('');

describe('runSim (PA-228)', () => {
    it('runs a small model to the end', () => {
        const sim = compileModel(parseMDL(model(10, '1'), 'small.mdl'));
        const { results, error } = runSim(sim, new Map(), 'euler');
        expect(error).toBeNull();
        expect(results!.nsave).toBe(11);
    });

    it('stops a model with few variables and one huge equation on the clock', () => {
        // Four variables pass the steps x variables ceiling at a million steps;
        // the rate is a 3000-term sum (in groups, to keep the parser's
        // recursion shallow), so each step is thousands of operations.
        const group = Array.from({ length: 50 }, (_, i) => `level*${(i % 7) + 1}e-9`).join(' + ');
        const rate = Array.from({ length: 60 }, () => `(${group})`).join(' + ');
        const sim = compileModel(parseMDL(model(1_000_000, rate), 'heavy.mdl'));
        expect(sim.errors).toEqual([]);
        const started = Date.now();
        const { results, error } = runSim(sim, new Map(), 'rk4', 200);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(error).toMatch(/stopped after/);
        // What ran is kept.
        expect(results!.nsave).toBeGreaterThan(1);
        expect(results!.nsave).toBeLessThan(1_000_001);
    });
});
