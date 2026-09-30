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
