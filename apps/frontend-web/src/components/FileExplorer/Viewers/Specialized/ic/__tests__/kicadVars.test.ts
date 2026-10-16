import { describe, expect, it } from 'vitest';
import { MAX_EXPANSION_GROWTH, expandVars } from '../kicadSexpr';

// security-review-fixes-2026-10-10.md SD-33: a title-block value that holds
// references to itself multiplied the length by its reference count on each of
// the four passes.

describe('expandVars (SD-33)', () => {
    const look = (vars: Record<string, string>) => (name: string) => vars[name];

    it('expands ordinary variables, also one inside another', () => {
        expect(expandVars('${REFERENCE}: ${VALUE}', look({ REFERENCE: 'R1', VALUE: '10k' }))).toBe('R1: 10k');
        expect(expandVars('${A}', look({ A: '<${B}>', B: 'x' }))).toBe('<x>');
        expect(expandVars('${NOPE}', look({}))).toBe('${NOPE}');
    });

    it('shows the text as written when a self-referencing title would grow past the limit', () => {
        const title = '${TITLE}'.repeat(50);
        const text = '${TITLE}'.repeat(50);
        const t0 = performance.now();
        const out = expandVars(text, look({ TITLE: title }));
        expect(performance.now() - t0).toBeLessThan(500);
        expect(out).toBe(text);
    });

    it('never returns a text longer than the original plus the growth limit', () => {
        const big = 'y'.repeat(5000);
        const text = '${V}'.repeat(100);
        const out = expandVars(text, look({ V: big }));
        expect(out.length).toBeLessThanOrEqual(text.length + MAX_EXPANSION_GROWTH);
        // Short enough values are expanded as before.
        expect(expandVars('${V}${V}', look({ V: big }))).toBe(big + big);
    });

    it('does not build a huge string for a text full of references to a big value', () => {
        const big = 'z'.repeat(2_000_000);
        const text = '${V}'.repeat(5000);
        const t0 = performance.now();
        const out = expandVars(text, look({ V: big }));
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(out).toBe(text);
    });
});
