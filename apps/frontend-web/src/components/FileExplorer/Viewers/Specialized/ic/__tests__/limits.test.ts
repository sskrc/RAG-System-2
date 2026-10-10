import { describe, expect, it } from 'vitest';

import { parseSexpr } from '../kicadSexpr';
import { MAX_SYMBOL_UNITS, newSymbolIndex, parseLibLegacy, parseSymLib } from '../kicadSym';
import { parseXschem } from '../xschemParser';
import { MAX_FLAT_SHAPES, MAX_FLAT_VERTICES, flattenGDS, parseGDS } from '../gdsParser';

// Crafted inputs for the counts these parsers take from the file (PA-223,
// PA-224, PA-225, PA-226). Each one hung the tab or ran it out of memory
// before; the timing bounds are loose on purpose, the old code did not finish.

const fast = <T,>(fn: () => T, ms = 2000): T => {
    const started = Date.now();
    const value = fn();
    expect(Date.now() - started).toBeLessThan(ms);
    return value;
};

const legacyLib = (def: string, draw: string[]) => [
    'EESchema-LIBRARY Version 2.4',
    def,
    'F0 "U" 0 0 50 H V C CNN',
    'DRAW',
    ...draw,
    'ENDDRAW',
    'ENDDEF',
    '#End Library',
].join('\n');

describe('legacy .lib polylines (PA-223)', () => {
    it('reads only the points on the line when P claims a billion', () => {
        const [sym] = fast(() => parseLibLegacy(
            legacyLib('DEF X U 0 40 Y Y 1 F N', ['P 999999999 0 1 10 0 0 100 100 F']),
            'x.lib', newSymbolIndex(),
        ));
        const poly = sym.items[0];
        expect(poly.k).toBe('poly');
        if (poly.k !== 'poly') return;
        expect(poly.pts).toHaveLength(4);
        expect(poly.pts.every(Number.isFinite)).toBe(true);
    });

    it('does the same for a bezier', () => {
        const [sym] = fast(() => parseLibLegacy(
            legacyLib('DEF X U 0 40 Y Y 1 F N', ['B 999999999 0 1 10 0 0 N']),
            'x.lib', newSymbolIndex(),
        ));
        const poly = sym.items[0];
        expect(poly.k === 'poly' && poly.pts).toHaveLength(2);
    });

    it('still reads a well-formed line and its fill', () => {
        const [sym] = parseLibLegacy(
            legacyLib('DEF X U 0 40 Y Y 1 F N', ['P 3 0 1 10 0 0 100 0 100 100 f']),
            'x.lib', newSymbolIndex(),
        );
        const poly = sym.items[0];
        expect(poly.k === 'poly' && poly.pts).toHaveLength(6);
        expect(poly.k === 'poly' && poly.fill).toBe('f');
    });
});

describe('symbol unit counts (PA-224)', () => {
    it('cuts a DEF unit count to the units that have pins or graphics', () => {
        const [sym] = parseLibLegacy(legacyLib('DEF X U 0 40 Y Y 999999999 F N', [
            'X A 1 0 0 100 R 50 50 1 1 I',
            'X B 2 0 100 100 R 50 50 2 1 I',
        ]), 'x.lib', newSymbolIndex());
        expect(sym.units).toBe(2);
    });

    it('caps a sub-symbol unit number at the ceiling', () => {
        const src = `(kicad_symbol_lib (version 20211014)
  (symbol "X" (symbol "X_999999999_1"
    (pin input line (at 0 0 0) (length 2.54) (name "A") (number "1")))))`;
        const [sym] = fast(() => parseSymLib(parseSexpr(src), 'x.kicad_sym', newSymbolIndex()));
        expect(sym.units).toBe(MAX_SYMBOL_UNITS);
    });

    it('keeps a single-unit symbol at 1', () => {
        const [sym] = parseLibLegacy(legacyLib('DEF X U 0 40 Y Y 0 F N', []), 'x.lib', newSymbolIndex());
        expect(sym.units).toBe(1);
    });
});

describe('xschem polygons (PA-226)', () => {
    it('reads only the vertices on the line', () => {
        const doc = fast(() => parseXschem('P 4 999999999 0 0 10 10 {}\n'));
        expect(doc.polys[0].pts).toEqual([0, 0, 10, 10]);
    });

    it('keeps a closed polygon as written', () => {
        const doc = parseXschem('P 4 4 0 0 10 0 10 10 0 0 {fill=true}\n');
        expect(doc.polys[0].pts).toHaveLength(8);
    });
});

/* A GDSII stream writer, just enough for the flattener's inputs. */
const rec = (type: number, dataType: number, payload: number[] = []) => {
    const len = 4 + payload.length;
    return [len >> 8, len & 0xff, type, dataType, ...payload];
};
const i16 = (...v: number[]) => v.flatMap(n => [(n >> 8) & 0xff, n & 0xff]);
const i32 = (...v: number[]) => v.flatMap(n => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const str = (s: string) => {
    const b = [...s].map(c => c.charCodeAt(0));
    return b.length % 2 ? [...b, 0] : b;
};
const cell = (name: string, body: number[][]) => [
    rec(0x05, 0x02, i16(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)),   // BGNSTR
    rec(0x06, 0x06, str(name)),                                  // STRNAME
    ...body,
    rec(0x07, 0x00),                                             // ENDSTR
].flat();
const box = () => [
    rec(0x08, 0x00),                                             // BOUNDARY
    rec(0x0d, 0x02, i16(1)),                                     // LAYER
    rec(0x0e, 0x02, i16(0)),                                     // DATATYPE
    rec(0x10, 0x03, i32(0, 0, 10, 0, 10, 10, 0, 10, 0, 0)),      // XY
    rec(0x11, 0x00),                                             // ENDEL
];
const sref = (target: string) => [
    rec(0x0a, 0x00), rec(0x12, 0x06, str(target)), rec(0x10, 0x03, i32(0, 0)), rec(0x11, 0x00),
];
const aref = (target: string, cols: number, rows: number) => [
    rec(0x0b, 0x00),                                             // AREF
    rec(0x12, 0x06, str(target)),                                // SNAME
    rec(0x13, 0x02, i16(cols, rows)),                            // COLROW
    rec(0x10, 0x03, i32(0, 0, cols * 20, 0, 0, rows * 20)),      // XY
    rec(0x11, 0x00),
];
const gds = (...cells: number[][]) => new Uint8Array([
    ...rec(0x00, 0x02, i16(600)),                                // HEADER
    ...rec(0x01, 0x02, i16(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)), // BGNLIB
    ...rec(0x02, 0x06, str('LIB')),                              // LIBNAME
    ...cells.flat(),
    ...rec(0x04, 0x00),                                          // ENDLIB
]).buffer;

describe('GDS flattening (PA-225)', () => {
    it('skips a 32767 x 32767 array of an empty cell and of a missing one without expanding it', () => {
        const lib = parseGDS(gds(
            cell('EMPTY', []),
            cell('TOP', [...aref('EMPTY', 32767, 32767), ...aref('MISSING', 32767, 32767), ...box()]),
        ));
        const flat = fast(() => flattenGDS(lib, 'TOP'));
        expect(flat.shapes).toHaveLength(1);
        expect(flat.truncated).toBe(false);
    });

    it('stops a 32767 x 32767 array of a real cell at the shape ceiling', () => {
        const lib = parseGDS(gds(cell('UNIT', box()), cell('TOP', aref('UNIT', 32767, 32767))));
        const flat = fast(() => flattenGDS(lib, 'TOP'), 5000);
        expect(flat.shapes.length).toBeLessThanOrEqual(MAX_FLAT_SHAPES);
        expect(flat.truncated).toBe(true);
    });

    it('stops references that double at every level on the work budget, with little output', () => {
        // L0 places L1 twice, ... and only L20 has a shape: 2^20 leaves. Each
        // level also places an empty cell 200 times, so the walk spends far
        // more than it draws and the shape ceiling is never what stops it.
        const empties: number[][] = [];
        for (let k = 0; k < 200; k++) empties.push(...sref('EMPTY'));
        const cells: number[][] = [cell('EMPTY', [])];
        for (let i = 0; i < 20; i++) cells.push(cell(`L${i}`, [...sref(`L${i + 1}`), ...sref(`L${i + 1}`), ...empties]));
        cells.push(cell('L20', box()));
        const lib = parseGDS(gds(...cells));
        const flat = fast(() => flattenGDS(lib, 'L0'), 5000);
        expect(flat.truncated).toBe(true);
        expect(flat.shapes.length).toBeGreaterThan(0);
        expect(flat.shapes.length).toBeLessThan(MAX_FLAT_SHAPES);
    });

    it('draws a cell placed twice by siblings, and refuses one that places itself', () => {
        const lib = parseGDS(gds(
            cell('PART', box()),
            cell('LOOP', [...sref('LOOP'), ...box()]),
            cell('TOP', [...sref('PART'), ...sref('PART'), ...sref('LOOP')]),
        ));
        const flat = flattenGDS(lib, 'TOP');
        expect(flat.shapes).toHaveLength(3);
        expect(flat.truncated).toBe(false);
    });
});

describe('GDS flattening, round two (SD-32, SD-34, SD-87)', () => {
    const bigPoly = (points: number) => [
        rec(0x08, 0x00),
        rec(0x0d, 0x02, i16(1)),
        rec(0x0e, 0x02, i16(0)),
        rec(0x10, 0x03, i32(...Array.from({ length: points * 2 }, (_, i) => i))),
        rec(0x11, 0x00),
    ];

    it('does not loop over an array whose cell is its own ancestor (SD-32)', () => {
        // TOP -> LOOP, LOOP draws and holds a 2000 x 2000 array of itself:
        // every placement was refused as a cycle, for free, 4 million times.
        const lib = parseGDS(gds(
            cell('LOOP', [...box(), ...aref('LOOP', 2000, 2000)]),
            cell('TOP', sref('LOOP')),
        ));
        const flat = fast(() => flattenGDS(lib, 'TOP'), 3000);
        expect(flat.shapes).toHaveLength(1);
    });

    it('refuses an array that does not fit what is left of the budget, as a whole (SD-32)', () => {
        const lib = parseGDS(gds(
            cell('LOOP', [...box(), ...aref('LOOP', 32767, 32767)]),
            cell('TOP', sref('LOOP')),
        ));
        const flat = fast(() => flattenGDS(lib, 'TOP'), 200);
        expect(flat.truncated).toBe(true);
    });

    it('does not loop over an array placed at the depth ceiling (SD-32)', () => {
        // L0 -> L1 -> ... -> L30, the last one holds a 2000 x 2000 array of a
        // drawing cell, 30 levels down: tooDeep refused every placement for free.
        const cells: number[][] = [cell('LEAF', box())];
        for (let i = 0; i < 30; i++) cells.push(cell(`L${i}`, i === 29 ? aref('LEAF', 2000, 2000) : sref(`L${i + 1}`)));
        const lib = parseGDS(gds(...cells));
        const flat = fast(() => flattenGDS(lib, 'L0'), 3000);
        expect(flat.truncated).toBe(true);
    });

    it('stops one big polygon placed in an array on the vertex ceiling, not at the heap (SD-34)', () => {
        const lib = parseGDS(gds(cell('BIG', bigPoly(8191)), cell('TOP', aref('BIG', 1000, 1000))));
        const flat = fast(() => flattenGDS(lib, 'TOP'), 5000);
        const vertices = flat.shapes.reduce((n, s) => n + (s.type === 'text' ? 1 : s.pts.length / 2), 0);
        expect(vertices).toBeLessThanOrEqual(MAX_FLAT_VERTICES);
        expect(vertices).toBeGreaterThan(MAX_FLAT_VERTICES - 8191);
        expect(flat.truncated).toBe(true);
    });

    it('still draws an ordinary layout in full', () => {
        const lib = parseGDS(gds(cell('UNIT', box()), cell('TOP', aref('UNIT', 100, 100))));
        const flat = flattenGDS(lib, 'TOP');
        expect(flat.shapes).toHaveLength(10000);
        expect(flat.truncated).toBe(false);
    });

    it('decides which cells draw along a chain of 30000 distinct cells without recursing (SD-87)', () => {
        const cells: number[][] = [];
        const n = 30000;
        for (let i = 0; i < n; i++) cells.push(cell(`C${i}`, i === n - 1 ? box() : sref(`C${i + 1}`)));
        const lib = parseGDS(gds(...cells));
        const flat = fast(() => flattenGDS(lib, 'C0'), 5000);
        // The chain draws, so the walk goes in until the depth ceiling cuts it.
        expect(flat.truncated).toBe(true);
        expect(flat.shapes).toHaveLength(0);
    });

    it('decides the chain from its far end too, and reuses what it found (SD-87)', () => {
        const cells: number[][] = [];
        const n = 30000;
        for (let i = 0; i < n; i++) cells.push(cell(`C${i}`, i === n - 1 ? box() : [...sref(`C${i + 1}`), ...sref('C0')]));
        const lib = parseGDS(gds(...cells));
        const flat = fast(() => flattenGDS(lib, 'C0'), 5000);
        expect(flat.truncated).toBe(true);
    });

    it('keeps the old answers for cycles and empty cells', () => {
        const lib = parseGDS(gds(
            cell('A', [...sref('B')]),
            cell('B', [...sref('A'), ...sref('E')]),
            cell('E', []),
            cell('D', [...sref('A'), ...box()]),
            cell('TOP', [...sref('A'), ...sref('D')]),
        ));
        const flat = flattenGDS(lib, 'TOP');
        expect(flat.shapes).toHaveLength(1);
        expect(flat.truncated).toBe(false);
    });
});
