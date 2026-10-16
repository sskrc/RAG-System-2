import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseXml } from '../xmlLite';
import { parseSchematic } from '../kicadSch';
import { MAX_PACKAGE_SHAPES, eagleBoard, eagleSchematic } from '../eagleXml';
import { MAX_SCH_FRAME_WORK, drawSch, defaultSchOptions } from '../kicadDraw';
import { MAX_TEXT_CHARS, drawText, textBB, textWidth } from '../kicadText';
import { symBB, newSymbolIndex, symFind, type KiSymbol } from '../kicadSym';
import { compBB } from '../kicadSch';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';
import type { Viewport2D } from '../../../Common/useCanvasViewport';

// security-review-fixes-2026-10-10.md SD-37: parts x package shapes (board) and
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

// security-review-2026-10-12.md SE-70: the two ceilings above counted shapes,
// and one polygon / polyline is as many points as the file says.

const viewport: Viewport2D = { k: 1, ox: 0, oy: 0, w: 1000, h: 700, dpr: 1, yUp: false, bbox: null, touched: false, mouse: null, mouseScreen: null };

describe('shapes weighed by their points (SE-70)', () => {
    const pcb = (elements: number, pkgBody: string) => {
        const els = Array.from({ length: elements }, (_, i) => `<element name="E${i}" library="demo" package="BIG" value="v" x="${i}" y="0"/>`).join('');
        return parseXml(`<eagle><drawing><board><plain/><libraries><library name="demo"><packages><package name="BIG">${pkgBody}</package></packages></library></libraries><elements>${els}</elements><signals/></board></drawing></eagle>`);
    };
    const polygon = (vertices: number, curve: string) => `<polygon width="0.1" layer="21">${
        Array.from({ length: vertices }, (_, i) => `<vertex x="${i}" y="${i % 5}"${curve}/>`).join('')}</polygon>`;
    const pointsOf = (P: ReturnType<typeof eagleBoard>) =>
        [...P.byLayer.values()].reduce((n, L) => n + L.polys.reduce((m, q) => m + q.pts.length / 2, 0), 0);

    it('board: 400 parts x a 200-vertex curved polygon stop at the point ceiling', () => {
        // 400 x 200 x 16 = 1,280,000 points; the file is about 36 KB.
        const P = timed(() => eagleBoard(pcb(400, polygon(200, ' curve="30"')), 'poly.brd'), 5000);
        expect(P.fps).toHaveLength(400);
        expect(P.clipped).toBe(true);
        expect(pointsOf(P)).toBeGreaterThan(0);
        expect(pointsOf(P)).toBeLessThanOrEqual(MAX_PACKAGE_SHAPES);
    });

    it('board: 1000 parts x a 1000-vertex straight polygon stop at the point ceiling', () => {
        const P = timed(() => eagleBoard(pcb(1000, polygon(1000, '')), 'poly.brd'), 5000);
        expect(P.clipped).toBe(true);
        expect(pointsOf(P)).toBeLessThanOrEqual(MAX_PACKAGE_SHAPES);
    });

    it('board: curved wires count as the 25 points they become', () => {
        const wires = Array.from({ length: 100 }, (_, i) => `<wire x1="${i}" y1="0" x2="${i + 3}" y2="2" width="0.1" layer="21" curve="40"/>`).join('');
        const P = eagleBoard(pcb(400, wires), 'curved.brd');
        expect(P.clipped).toBe(true);
    });

    const textsOf = (P: ReturnType<typeof eagleBoard>) =>
        [...P.byLayer.values()].reduce((n, L) => n + L.texts.length, 0);

    it('board: 2000 parts x a 100 KB text stop at the ceiling, charged by the text length', () => {
        // The file is about 250 KB; the text was placed and measured once per part.
        const text = `<text x="0" y="0" size="1" layer="25">${'W'.repeat(100_000)}</text>`;
        const P = timed(() => eagleBoard(pcb(2000, text), 'text.brd'), 5000);
        expect(P.fps).toHaveLength(2000);
        expect(P.clipped).toBe(true);
        expect(textsOf(P)).toBeGreaterThan(0);
        expect(textsOf(P)).toBeLessThan(2000);
    });

    it('board: an ordinary package with short texts is not clipped', () => {
        const text = '<text x="0" y="0" size="1" layer="25">REF-1234</text>'.repeat(10);
        const P = eagleBoard(pcb(2000, text), 'short.brd');
        expect(P.clipped).toBeFalsy();
        expect(textsOf(P)).toBe(20000);
    });

    it('drawText and textWidth cut a text at MAX_TEXT_CHARS', () => {
        const drawn: string[] = [];
        const ctx = new Proxy({} as Record<string, unknown>, {
            get: (t, k) => (k in t ? t[k as string] : (...a: unknown[]) => { if (k === 'fillText') drawn.push(String(a[0])); }),
            set: (t, k, v) => { t[k as string] = v; return true; },
        }) as unknown as CanvasRenderingContext2D;
        drawText(ctx, 'W'.repeat(100_000), 0, 0, 1, 1);
        drawText(ctx, 'ab\n' + 'c'.repeat(100_000), 0, 0, 1, 1);
        expect(drawn.every(l => l.length <= MAX_TEXT_CHARS + 1)).toBe(true);
        expect(drawn).toHaveLength(3);
        expect(textWidth('W'.repeat(100_000), 1)).toBe(textWidth('W'.repeat(MAX_TEXT_CHARS + 1), 1));
        const bb = textBB('W'.repeat(100_000), 0, 0, 1, 1);
        expect(bb[2] - bb[0]).toBe(textWidth('W'.repeat(MAX_TEXT_CHARS + 1), 1));
        // A text at the limit and a short one are untouched.
        expect(textWidth('W'.repeat(MAX_TEXT_CHARS), 1)).toBeLessThan(textWidth('W'.repeat(MAX_TEXT_CHARS + 1), 1));
    });

    it('board: an ordinary package with a polygon is not clipped', () => {
        const P = eagleBoard(pcb(50, polygon(8, '') + polygon(8, ' curve="30"')), 'small.brd');
        expect(P.clipped).toBeFalsy();
        expect(pointsOf(P)).toBe(50 * (8 + 8 * 16));
    });

    const lineTos = (D: ReturnType<typeof eagleSchematic>[number], index: ReturnType<typeof newSymbolIndex>) => {
        const { ctx, calls } = countingContext();
        timed(() => drawSch(ctx, viewport, { doc: D, index, opt: defaultSchOptions(), sel: null }), 3000);
        return calls.get('lineTo') ?? 0;
    };

    it('EAGLE schematic: 1000 parts of a 2000-vertex polygon symbol draw at most the frame limit of points', () => {
        const src = read('eagle.sch').replace('<symbol name="R">', `<symbol name="R">${polygon(2000, '').replace('layer="21"', 'layer="94"')}`);
        const instances = Array.from({ length: 1000 }, (_, i) => `<instance part="R1" gate="G$1" x="${(i % 100) * 10}" y="${-Math.floor(i / 100) * 10}"/>`).join('');
        const index = newSymbolIndex();
        const D = eagleSchematic(parseXml(src.replace(/<instances>[\s\S]*?<\/instances>/, `<instances>${instances}</instances>`)), 'poly.sch', index)[0];
        expect(lineTos(D, index)).toBeLessThanOrEqual(MAX_SCH_FRAME_WORK);
        expect(D.clipped).toBe(true);
    });

    it('KiCad schematic: 1000 parts of a 2000-point polyline symbol draw at most the frame limit of points', () => {
        const pts = Array.from({ length: 2000 }, (_, i) => `(xy ${i % 50} ${i % 7})`).join(' ');
        const parts = Array.from({ length: 1000 }, (_, i) =>
            `(symbol (lib_id "Big:P") (at ${(i % 100) * 10} ${Math.floor(i / 100) * 10} 0) (unit 1) (uuid "u${i}")`
            + ` (property "Reference" "U${i}" (at 0 0 0) (effects (font (size 1.27 1.27)))))`).join('\n');
        const src = `(kicad_sch (version 20230121) (generator eeschema) (paper "A4")
  (lib_symbols (symbol "Big:P" (property "Reference" "U" (at 0 0 0))
    (symbol "P_0_1" (polyline (pts ${pts}) (stroke (width 0) (type default)) (fill (type none))))))
  ${parts})`;
        const index = newSymbolIndex();
        const D = parseSchematic(src, 'poly.kicad_sch', index);
        expect(D.comps).toHaveLength(1000);
        expect(lineTos(D, index)).toBeLessThanOrEqual(MAX_SCH_FRAME_WORK);
        expect(D.clipped).toBe(true);
    });

    it('KiCad schematic: 1000 parts of a symbol with a 100 KB text draw at most the frame limit of work', () => {
        const parts = Array.from({ length: 1000 }, (_, i) =>
            `(symbol (lib_id "Big:T") (at ${(i % 100) * 10} ${Math.floor(i / 100) * 10} 0) (unit 1) (uuid "u${i}")`
            + ` (property "Reference" "U${i}" (at 0 0 0) (effects (font (size 1.27 1.27)))))`).join('\n');
        const src = `(kicad_sch (version 20230121) (generator eeschema) (paper "A4")
  (lib_symbols (symbol "Big:T" (property "Reference" "U" (at 0 0 0))
    (symbol "T_0_1" (text "${'W'.repeat(100_000)}" (at 0 0 0) (effects (font (size 1.27 1.27)))))))
  ${parts})`;
        const index = newSymbolIndex();
        const D = parseSchematic(src, 'text.kicad_sch', index);
        expect(D.comps).toHaveLength(1000);
        const { ctx, calls } = countingContext();
        timed(() => drawSch(ctx, viewport, { doc: D, index, opt: defaultSchOptions(), sel: null }), 3000);
        // Each text is cut at 4096 characters and counts as 257 graphics: 200,000 / 257 parts.
        expect(calls.get('fillText') ?? 0).toBeLessThanOrEqual(Math.ceil(MAX_SCH_FRAME_WORK / 257) + 1);
        expect(D.clipped).toBe(true);
    });

    it('a symbol whose points fit is drawn for every part', () => {
        const pts = Array.from({ length: 20 }, (_, i) => `(xy ${i} ${i % 3})`).join(' ');
        const parts = Array.from({ length: 100 }, (_, i) =>
            `(symbol (lib_id "Big:P") (at ${i * 10} 0 0) (unit 1) (uuid "u${i}") (property "Reference" "U${i}" (at 0 0 0)))`).join('\n');
        const src = `(kicad_sch (version 20230121) (generator eeschema) (paper "A4")
  (lib_symbols (symbol "Big:P" (property "Reference" "U" (at 0 0 0))
    (symbol "P_0_1" (polyline (pts ${pts}) (stroke (width 0) (type default)) (fill (type none))))))
  ${parts})`;
        const index = newSymbolIndex();
        const D = parseSchematic(src, 'ok.kicad_sch', index);
        expect(lineTos(D, index)).toBe(100 * 19);
        expect(D.clipped).toBe(false);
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
