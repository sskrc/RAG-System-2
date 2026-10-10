import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseXml } from '../xmlLite';
import { MAX_PACKAGE_SHAPES, eagleBoard, eagleSchematic } from '../eagleXml';
import { MAX_SCH_FRAME_WORK, drawSch, defaultSchOptions } from '../kicadDraw';
import { symBB, newSymbolIndex, symFind, type KiSymbol } from '../kicadSym';
import { compBB } from '../kicadSch';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';
import type { Viewport2D } from '../../../Common/useCanvasViewport';

// security-review-2026-10-10.md SD-37: parts x package shapes (board) and
// parts x symbol graphics (schematic) multiplied without a ceiling.

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const timed = <T,>(fn: () => T, ms: number): T => {
    const t0 = performance.now();
    const v = fn();
    expect(performance.now() - t0).toBeLessThan(ms);
    return v;
};

describe('EAGLE board: elements x package shapes (SD-37)', () => {
    const board = (elements: number, wires: number) => {
        const w = Array.from({ length: wires }, (_, i) => `<wire x1="${i}" y1="0" x2="${i}" y2="1" width="0.1" layer="21"/>`).join('');
        const els = Array.from({ length: elements }, (_, i) => `<element name="E${i}" library="demo" package="BIG" value="v" x="${i}" y="0"/>`).join('');
        return parseXml(`<eagle><drawing><board><plain/><libraries><library name="demo"><packages><package name="BIG">${w}</package></packages></library></libraries><elements>${els}</elements><signals/></board></drawing></eagle>`);
    };

    it('stops adding package shapes at the ceiling, lists every part, and says it is clipped', () => {
        // 3000 elements x 3000 wires = 9 million shapes; the file is under 1 MB.
        const root = board(3000, 3000);
        const P = timed(() => eagleBoard(root, 'big.brd'), 5000);
        expect(P.fps).toHaveLength(3000);
        expect(P.clipped).toBe(true);
        const shapes = [...P.byLayer.values()].reduce((n, L) => n + [...L.lines.values()].reduce((m, a) => m + a.length / 4, 0), 0);
        expect(shapes).toBeGreaterThan(0);
        expect(shapes).toBeLessThanOrEqual(MAX_PACKAGE_SHAPES);
    });

    it('does not clip an ordinary board', () => {
        const P = eagleBoard(parseXml(read('eagle.brd')), 'eagle.brd');
        expect(P.clipped).toBeFalsy();
    });
});

describe('EAGLE schematic: symbol per part (SD-37)', () => {
    const big = (parts: number, graphics: number, unique: boolean) => {
        const src = read('eagle.sch');
        const wires = Array.from({ length: graphics }, (_, i) => `<wire x1="${i % 50}" y1="0" x2="${i % 50}" y2="${1 + (i % 7)}" width="0.1" layer="94"/>`).join('');
        const withBigSymbol = src.replace('<symbol name="R">', `<symbol name="R">${wires}`);
        const instances = Array.from({ length: parts }, (_, i) =>
            `<instance part="R1" gate="${unique ? `X${i}` : 'G$1'}" x="${(i % 100) * 10}" y="${-Math.floor(i / 100) * 10}"/>`).join('');
        return withBigSymbol.replace(/<instances>[\s\S]*?<\/instances>/, `<instances>${instances}</instances>`);
    };

    it('builds the symbol once for parts whose gate name the device does not have', () => {
        const index = newSymbolIndex();
        const sheets = timed(() => eagleSchematic(parseXml(big(4000, 1500, true)), 'big.sch', index), 3000);
        expect(sheets[0].comps).toHaveLength(4000);
        // One symbol for the resolved gate, however many names the parts gave.
        const libs = new Set(sheets[0].comps.map(c => c.lib));
        expect(libs.size).toBe(1);
    });

    it('draws at most the frame limit of graphics, and says so', () => {
        const index = newSymbolIndex();
        const sheets = eagleSchematic(parseXml(big(4000, 1500, false)), 'big.sch', index);
        const D = sheets[0];
        const v: Viewport2D = { k: 1, ox: 0, oy: 0, w: 1000, h: 700, dpr: 1, yUp: false, bbox: null, touched: false, mouse: null, mouseScreen: null };
        const { ctx, calls } = countingContext();
        timed(() => drawSch(ctx, v, { doc: D, index, opt: defaultSchOptions(), sel: null }), 3000);
        expect(D.clipped).toBe(true);
        expect(calls.get('stroke') ?? 0).toBeLessThan(MAX_SCH_FRAME_WORK * 2);
    });

    it('keeps drawing every part of an ordinary sheet', () => {
        const index = newSymbolIndex();
        const sheets = eagleSchematic(parseXml(read('eagle.sch')), 'eagle.sch', index);
        const v: Viewport2D = { k: 1, ox: 0, oy: 0, w: 1000, h: 700, dpr: 1, yUp: false, bbox: null, touched: false, mouse: null, mouseScreen: null };
        const { ctx } = countingContext();
        drawSch(ctx, v, { doc: sheets[0], index, opt: defaultSchOptions(), sel: null });
        expect(sheets[0].clipped).toBe(false);
    });
});

describe('symbol outline cache (SD-37)', () => {
    it('gives the same outline each time, and a copy nobody else holds', () => {
        const index = newSymbolIndex();
        const sheets = eagleSchematic(parseXml(read('eagle.sch')), 'eagle.sch', index);
        const c = sheets[0].comps[0];
        const sym = symFind(index, c.lib) as KiSymbol;
        const a = symBB(sym, 1, 1, false);
        const b = symBB(sym, 1, 1, false);
        expect(b).toEqual(a);
        a[0] = 1e9;
        expect(symBB(sym, 1, 1, false)).toEqual(b);
        expect(compBB(c, sym)).toEqual(compBB(c, sym));
    });

    it('asks for the outline of a symbol once, however many parts hit-test against it', () => {
        const index = newSymbolIndex();
        const src = read('eagle.sch').replace('<symbol name="R">', `<symbol name="R">${Array.from({ length: 3000 }, (_, i) => `<wire x1="${i}" y1="0" x2="${i}" y2="1" width="0.1" layer="94"/>`).join('')}`);
        const D = eagleSchematic(parseXml(src), 'big.sch', index)[0];
        const sym = symFind(index, D.comps[0].lib) as KiSymbol;
        timed(() => { for (let i = 0; i < 20000; i++) compBB(D.comps[0], sym); }, 500);
    });
});
