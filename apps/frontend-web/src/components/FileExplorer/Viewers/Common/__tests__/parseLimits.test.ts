import { describe, expect, it } from 'vitest';
import { ExpansionBudget, boundedCount } from '../parseLimits';

describe('boundedCount', () => {
    it('keeps a count the data can hold', () => {
        expect(boundedCount(4, 10, 100)).toBe(4);
    });

    it('cuts a stated count down to what is really there, then to the ceiling', () => {
        expect(boundedCount(999_999_999, 3, 100)).toBe(3);
        expect(boundedCount(1e18, 1e9, 256)).toBe(256);
    });

    it('turns what is not a count into zero', () => {
        expect(boundedCount(NaN, 10, 10)).toBe(0);
        expect(boundedCount(-5, 10, 10)).toBe(0);
        expect(boundedCount(Infinity, 10, 10)).toBe(0);
        expect(boundedCount(5, NaN, 10)).toBe(0);
        expect(boundedCount(2.9, 10, 10)).toBe(2);
    });

    it('reads an infinite `available` or `hardMax` as no bound of that kind', () => {
        expect(boundedCount(7, Infinity, 10)).toBe(7);
        expect(boundedCount(7, 5, Infinity)).toBe(5);
    });
});

describe('ExpansionBudget', () => {
    it('allows the same key twice in sibling branches, which a shared visited set refused', () => {
        const budget = new ExpansionBudget(100);
        const seen: string[] = [];
        budget.enter('parent', () => {
            budget.enter('part', () => seen.push('first'));
            budget.enter('part', () => seen.push('second'));
        });
        expect(seen).toEqual(['first', 'second']);
        expect(budget.cyclic).toBe(false);
    });

    it('refuses a key that is its own ancestor', () => {
        const budget = new ExpansionBudget(100);
        let inner = 0;
        budget.enter('a', () => budget.enter('b', () => budget.enter('a', () => { inner++; })));
        expect(inner).toBe(0);
        expect(budget.cyclic).toBe(true);
        expect(budget.truncated).toBe(false);
    });

    it('stops two references per level over thirty levels at the ceiling, fast', () => {
        // Without the ceiling this is 2^31 - 1 calls; the ancestor stack alone
        // never objects because nothing repeats on one path.
        const budget = new ExpansionBudget(10_000);
        let calls = 0;
        const expand = (level: number): void => {
            calls++;
            if (level === 30) return;
            for (let i = 0; i < 2; i++) {
                if (budget.exhausted) return;
                budget.enter(`L${level + 1}`, () => expand(level + 1));
            }
        };
        const started = Date.now();
        budget.enter('L0', () => expand(0));
        expect(Date.now() - started).toBeLessThan(1000);
        expect(calls).toBeLessThanOrEqual(10_000);
        expect(budget.exhausted).toBe(true);
        expect(budget.truncated).toBe(true);
    });

    it('stays exhausted once a charge is refused, so loops can stop at their next check', () => {
        const budget = new ExpansionBudget(10);
        expect(budget.take(8)).toBe(true);
        expect(budget.take(5)).toBe(false);
        expect(budget.take(1)).toBe(false);
        expect(budget.visits).toBe(8);
    });

    it('refuses a charge that is not a finite count', () => {
        expect(new ExpansionBudget(10).take(NaN)).toBe(false);
        expect(new ExpansionBudget(10).take(Infinity)).toBe(false);
        expect(new ExpansionBudget(10).take(-1)).toBe(false);
    });

    it('drops only the branch that is too deep', () => {
        const budget = new ExpansionBudget(100, 2);
        const reached: string[] = [];
        budget.enter('a', () => budget.enter('b', () => budget.enter('c', () => reached.push('c'))));
        budget.enter('x', () => reached.push('x'));
        expect(reached).toEqual(['x']);
        expect(budget.tooDeep).toBe(true);
        expect(budget.exhausted).toBe(false);
        expect(budget.depth).toBe(0);
    });

    it('unwinds the ancestor stack when the expansion throws', () => {
        const budget = new ExpansionBudget(100);
        expect(() => budget.enter('a', () => { throw new Error('bad'); })).toThrow('bad');
        let ran = false;
        budget.enter('a', () => { ran = true; });
        expect(ran).toBe(true);
    });

    it('charges a reference that is refused as a cycle or as too deep, so a loop of them ends (SD-32)', () => {
        const cyc = new ExpansionBudget(50);
        let rounds = 0;
        cyc.enter('a', () => {
            // An array of 1e9 elements of its own ancestor.
            for (let i = 0; i < 1e9 && !cyc.exhausted; i++, rounds++) cyc.enter('a', () => undefined);
        });
        expect(rounds).toBeLessThanOrEqual(50);
        expect(cyc.cyclic).toBe(true);
        expect(cyc.exhausted).toBe(true);

        const deep = new ExpansionBudget(50, 1);
        let rounds2 = 0;
        deep.enter('a', () => {
            for (let i = 0; i < 1e9 && !deep.exhausted; i++, rounds2++) deep.enter('b', () => undefined);
        });
        expect(rounds2).toBeLessThanOrEqual(50);
        expect(deep.tooDeep).toBe(true);
        expect(deep.exhausted).toBe(true);
    });

    it('does not make a few cycles look like a truncation', () => {
        const budget = new ExpansionBudget(100);
        budget.enter('a', () => { budget.enter('a', () => undefined); budget.enter('a', () => undefined); });
        expect(budget.cyclic).toBe(true);
        expect(budget.truncated).toBe(false);
        expect(budget.visits).toBe(3);
    });

    it('fits() asks whether n more would be allowed without spending them', () => {
        const budget = new ExpansionBudget(10);
        expect(budget.fits(10)).toBe(true);
        expect(budget.visits).toBe(0);
        expect(budget.fits(11)).toBe(false);
        expect(budget.exhausted).toBe(true);
        expect(new ExpansionBudget(10).fits(NaN)).toBe(false);
        expect(new ExpansionBudget(10).fits(Infinity)).toBe(false);
    });
});
