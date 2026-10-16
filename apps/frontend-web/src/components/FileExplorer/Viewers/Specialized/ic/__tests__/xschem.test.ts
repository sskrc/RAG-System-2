import { describe, expect, it } from 'vitest';
import { parseXschem, resolveSym, type SymbolLibrary } from '../xschemParser';

// PA-273: a symbol is looked up (and requested) by the path the schematic
// writes, not by its basename.
describe('xschem symbol references', () => {
    const sch = parseXschem([
        'v {xschem version=3.4.5 file_version=1.2}',
        'C {cells/inv.sym} 0 0 0 0 {name=x1}',
        'C {other/inv.sym} 100 0 0 0 {name=x2}',
        'C {devices\\\\lab_pin.sym} 200 0 0 0 {name=l1 lab=A}',
    ].join('\n'));
    const [inv, otherInv, pin] = sch.comps;

    it('reports the path as written, separators normalised', () => {
        const lib: SymbolLibrary = { syms: new Map(), missing: new Set() };
        for (const c of sch.comps) expect(resolveSym(c, lib).exact).toBe(false);
        expect([...lib.missing]).toEqual(['cells/inv.sym', 'other/inv.sym', 'devices/lab_pin.sym']);
    });

    it('does not let two symbols of one name stand in for each other', () => {
        const cell = parseXschem('v {xschem version=3.4.5 file_version=1.2}\nL 4 0 0 10 0 {}');
        const lib: SymbolLibrary = { syms: new Map([['cells/inv.sym', cell]]), missing: new Set() };
        expect(resolveSym(inv, lib)).toEqual({ d: cell, exact: true });
        expect(resolveSym(otherInv, lib).exact).toBe(false);
        expect(resolveSym(pin, lib).exact).toBe(false);
        expect([...lib.missing]).toEqual(['other/inv.sym', 'devices/lab_pin.sym']);
    });
});

// security-review-fixes-2026-10-12.md SE-71 (xschem の props): the property pattern
// started a match at every position of a run of name characters that no `=`
// follows, so a `{...}` of 80000 such characters took seconds.
describe('xschem properties (SE-71)', () => {
    const timed = <T,>(fn: () => T, ms: number): T => {
        const t0 = performance.now();
        const v = fn();
        expect(performance.now() - t0).toBeLessThan(ms);
        return v;
    };

    it('reads a 160000-character run of name characters with no = in linear time', () => {
        const doc = timed(() => parseXschem('C {a.sym} 0 0 0 0 {' + 'a'.repeat(160_000) + '}'), 500);
        expect(doc.comps[0].p).toEqual({});
    });

    it('reads a run of letters, digits and dots with no = in linear time', () => {
        const doc = timed(() => parseXschem('T {x} 0 0 0 0 0.4 {' + 'a1.'.repeat(60_000) + '}'), 500);
        expect(doc.texts[0].p).toEqual({});
    });

    it('reads a long run of short names with no = in linear time', () => {
        const doc = timed(() => parseXschem('B 4 0 0 1 1 {' + 'ab '.repeat(60_000) + '}'), 500);
        expect(doc.rects[0].p).toEqual({});
    });

    it('still reads the properties of an ordinary line, and the run after a long non-property', () => {
        const doc = parseXschem([
            'C {a.sym} 0 0 0 0 {name=x1 value="1 k" lab=A_1 w.x=2}',
            'C {b.sym} 0 0 0 0 {' + 'q'.repeat(1000) + ' name=x2}',
        ].join('\n'));
        expect(doc.comps[0].p).toEqual({ name: 'x1', value: '1 k', lab: 'A_1', 'w.x': '2' });
        expect(doc.comps[1].p).toEqual({ name: 'x2' });
    });

    it('keeps the name that begins at the first letter of a run that opens with digits or dots', () => {
        const doc = parseXschem('C {a.sym} 0 0 0 0 {1abc=5 .$x=6 a="q"b=7}');
        expect(doc.comps[0].p).toEqual({ abc: '5', x: '6', a: 'q', b: '7' });
    });
});
