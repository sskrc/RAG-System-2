import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseXml, xAttr, xKid, xKids } from '../xmlLite';
import { curveMid, eagleBoard, eagleLibrary, eagleSchematic, parseEagle, rotSpec } from '../eagleXml';
import { newSymbolIndex, symFind } from '../kicadSym';
import { compBB, schBBox } from '../kicadSch';
import { looksLikeEagle, sniffKicad } from '../ecadSniff';
import { looksLikeXschem } from '../xschemParser';
import { bbOk } from '../kicadSexpr';

// EAGLE files are millimetres with y up; every board and sheet coordinate is
// negated on import, so the assertions below check signs as carefully as values.

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

describe('xmlLite', () => {
    it('reads attributes, nesting and entity-escaped text', () => {
        const root = parseXml('<?xml version="1.0"?><!DOCTYPE eagle SYSTEM "eagle.dtd">'
            + '<eagle version="9.6.2"><!-- c --><drawing><text x="1" y="-2">&gt;NAME</text></drawing></eagle>');
        expect(root.tag).toBe('eagle');
        expect(xAttr(root, 'version')).toBe('9.6.2');
        const text = xKid(xKid(root, 'drawing'), 'text');
        expect(text?.text).toBe('>NAME');
        expect(xAttr(text, 'y')).toBe('-2');
    });

    it('does not mistake a > inside an attribute for the end of a tag', () => {
        const root = parseXml('<a b="x&gt;y"><c/></a>');
        expect(xAttr(root, 'b')).toBe('x>y');
        expect(xKids(root, 'c')).toHaveLength(1);
    });
});

describe('rotSpec / curveMid', () => {
    it('reads EAGLE rotation specs', () => {
        expect(rotSpec('R90')).toEqual({ deg: 90, mirror: false });
        expect(rotSpec('MR180')).toEqual({ deg: 180, mirror: true });
        expect(rotSpec('SR270')).toEqual({ deg: 270, mirror: false });
        expect(rotSpec(undefined)).toEqual({ deg: 0, mirror: false });
    });

    it('bulges a positive curve to the left of the chord', () => {
        // Half circle from (0,0) to (10,0): the arc midpoint sits at +y.
        const mid = curveMid(0, 0, 10, 0, 180);
        expect(mid?.[0]).toBeCloseTo(5);
        expect(mid?.[1]).toBeCloseTo(5);
        const back = curveMid(0, 0, 10, 0, -180);
        expect(back?.[1]).toBeCloseTo(-5);
        expect(curveMid(0, 0, 10, 0, 0)).toBeNull();
    });
});

describe('format detection', () => {
    it('claims EAGLE files without stealing them from KiCad or xschem', () => {
        for (const f of ['eagle.sch', 'eagle.brd', 'eagle.lbr']) {
            expect(looksLikeEagle(read(f))).toBe(true);
            expect(sniffKicad(f, read(f))).toBeNull();
            expect(looksLikeXschem(read(f))).toBe(false);
        }
    });

    it('does not claim KiCad or xschem files', () => {
        expect(looksLikeEagle(read('demo.kicad_sch'))).toBe(false);
        expect(looksLikeEagle(read('legacy.sch'))).toBe(false);
        expect(looksLikeEagle(read('xschem_style.sch'))).toBe(false);
    });
});

describe('eagleBoard', () => {
    const P = eagleBoard(parseXml(read('eagle.brd')), 'eagle.brd');

    it('keeps EAGLE layer names and palette colours', () => {
        expect(P.byLayer.has('Top')).toBe(true);
        expect(P.byLayer.has('Bottom')).toBe(true);
        expect(P.colorOf.get('Top')).toBe('#b40000');     // colour index 4
        expect(P.cu).toEqual(['Top', 'Bottom']);
    });

    it('flips y so the board reads the same way up as a KiCad one', () => {
        expect(bbOk(P.edge)).toBe(true);
        expect(P.edge[2] - P.edge[0]).toBeCloseTo(60);
        expect(P.edge[3] - P.edge[1]).toBeCloseTo(40);
        // y 0..40 in EAGLE becomes -40..0 here.
        expect(P.edge[1]).toBeCloseTo(-40);
        expect(P.edge[3]).toBeCloseTo(0);
    });

    it('places elements and their pads', () => {
        expect(P.fps.map(f => f.ref)).toEqual(['R1', 'R2', 'C1']);
        const r1 = P.pads.filter(p => p.fp === 'R1').map(p => [+p.x.toFixed(4), +p.y.toFixed(4)]);
        expect(r1).toEqual([[14.0625, -20], [15.9375, -20]]);
        expect(P.pads.filter(p => p.fp === 'C1')).toHaveLength(2);
    });

    it('rotates a package about its own origin', () => {
        // C1 sits at (40,20) rotated 90°, so its two pads land above and below it.
        const c1 = P.pads.filter(p => p.fp === 'C1').map(p => [+p.x.toFixed(4), +p.y.toFixed(4)]);
        expect(c1).toEqual([[40, -17.5], [40, -22.5]]);
    });

    it('moves a mirrored element onto the bottom side', () => {
        const r2 = P.fps.find(f => f.ref === 'R2');
        expect(r2?.layer).toBe('Bottom');
        expect(r2?.attr).toBe('mirrored');
        expect(P.pads.filter(p => p.fp === 'R2').every(p => p.layers.includes('Bottom'))).toBe(true);
    });

    it('reads pad shapes and drills', () => {
        const round = P.pads.find(p => p.fp === 'C1' && p.num === '1');
        const square = P.pads.find(p => p.fp === 'C1' && p.num === '2');
        expect(round?.shape).toBe('circle');
        expect(square?.shape).toBe('rect');
        expect(round?.drill?.w).toBeCloseTo(0.8);
        expect(P.holes.filter(h => h.plated)).toHaveLength(2);
    });

    it('substitutes >NAME and >VALUE, and honours a smashed element', () => {
        const names = [...P.byLayer.values()].flatMap(L => L.texts.map(t => t.t));
        expect(names).toContain('R1');
        expect(names).toContain('10k');
        expect(names).toContain('EAGLE DEMO');
        // C1 is smashed: its NAME is placed by the element, not by the package.
        const c1 = [...P.byLayer.values()].flatMap(L => L.texts).filter(t => t.t === 'C1');
        expect(c1).toHaveLength(1);
        expect(c1[0].x).toBeCloseTo(36);
        expect(c1[0].y).toBeCloseTo(-25);
    });

    it('builds nets, tracks, vias and pour outlines', () => {
        expect([...P.nets.values()]).toEqual(['GND', 'SIG']);
        expect(P.vias).toHaveLength(1);
        expect(P.vias[0].layers).toEqual(['Top', 'Bottom']);
        expect(P.tracks.some(t => t.layer === 'Bottom')).toBe(true);
        // The curved track is flattened into segments.
        expect(P.tracks.filter(t => t.arc).length).toBeGreaterThan(1);
        expect(P.zones).toHaveLength(1);
        expect(P.zones[0].netName).toBe('GND');
        expect(P.zones[0].fills).toHaveLength(0);   // EAGLE stores the outline only
    });

    it('paints the board outline last', () => {
        expect(P.order[P.order.length - 1]).toBe('Dimension');
    });
});

describe('eagleSchematic', () => {
    const index = newSymbolIndex();
    const sheets = eagleSchematic(parseXml(read('eagle.sch')), 'eagle.sch', index);

    it('returns one document per sheet', () => {
        expect(sheets).toHaveLength(2);
        expect(sheets[0].title.title).toBe('Input stage');
        expect(sheets[1].title.title).toBe('Output stage');
        expect(sheets[0].paperless).toBe(true);
    });

    it('uses the EAGLE frame in place of a KiCad page', () => {
        expect(sheets[0].frame).toEqual([0, -215.9, 279.4, 0]);
        const b = schBBox(sheets[0]);
        expect(b?.[2]).toBeGreaterThanOrEqual(279.4);
        // Nothing invents an A4 around a sheet that is not A4.
        expect(b?.[1]).toBeLessThan(0);
    });

    it('collects wires, junctions, labels and buses', () => {
        const s = sheets[0];
        expect(s.wires).toHaveLength(5);
        expect(s.junctions).toHaveLength(1);
        expect(s.junctions[0].y).toBeCloseTo(-147.32);
        expect(s.labels.filter(l => l.k === 'local').map(l => l.t).sort()).toEqual(['IN', 'MID']);
        expect(s.buses).toHaveLength(1);
        expect(s.labels.find(l => l.k === 'global')?.t).toBe('DATA[0..3]');
        expect(s.texts[0].t).toBe('EAGLE smoke test');
    });

    it('places instances and resolves their symbols', () => {
        const s = sheets[0];
        expect(s.comps.map(c => c.ref)).toEqual(['R1', 'C1', 'IC1', 'SUPPLY1']);
        expect(s.comps[0].y).toBeCloseTo(-147.32);
        expect(symFind(index, s.comps[0].lib)?.pins).toHaveLength(2);
        // A two-gate device gets one symbol entry per gate.
        expect(s.comps[2].lib).toBe('demo:LM358:A');
        expect(sheets[1].comps[0].lib).toBe('demo:LM358:B');
    });

    it('takes pad numbers from the chosen device', () => {
        const a = symFind(index, 'demo:LM358:A');
        expect(a?.pins.map(p => `${p.name}=${p.num}`).sort()).toEqual(['IN+=3', 'IN-=2', 'OUT=1']);
        const b = symFind(index, 'demo:LM358:B');
        expect(b?.pins.map(p => `${p.name}=${p.num}`).sort()).toEqual(['IN+=5', 'IN-=6', 'OUT=7']);
    });

    it('hides pin names EAGLE marks invisible', () => {
        const r = symFind(index, 'demo:R0805');
        expect(r?.pins.every(p => p.name === '' && p.num === '')).toBe(true);
    });

    it('maps pin function to the shared pin shapes', () => {
        const a = symFind(index, 'demo:LM358:A');
        expect(a?.pins.find(p => p.name === 'IN-')?.shape).toBe('inverted');
    });

    it('turns >NAME / >VALUE anchors into absolute fields', () => {
        const r1 = sheets[0].comps[0];
        expect(r1.fields.map(f => f.t)).toEqual(['R1', '10k']);
        // Anchor (-3.81, 1.4) in symbol space, component at (66.04, -147.32).
        expect(r1.fields[0].x).toBeCloseTo(66.04 - 3.81);
        expect(r1.fields[0].y).toBeCloseTo(-147.32 - 1.4);
    });

    it('lets a smashed instance position its own field', () => {
        const supply = sheets[0].comps[3];
        expect(supply.fields).toHaveLength(1);
        expect(supply.fields[0].t).toBe('GND');
        expect(supply.fields[0].x).toBeCloseTo(86.36);
        expect(supply.fields[0].y).toBeCloseTo(-124.46);
    });

    it('gives every component a usable outline', () => {
        for (const c of sheets[0].comps) {
            const bb = compBB(c, symFind(index, c.lib));
            expect(bbOk(bb)).toBe(true);
            expect(bb[2]).toBeGreaterThan(bb[0]);
        }
    });
});

describe('eagleLibrary', () => {
    const index = newSymbolIndex();
    const { symbols, packages } = eagleLibrary(parseXml(read('eagle.lbr')), 'eagle.lbr', index);

    it('exposes symbols with the deviceset prefix', () => {
        expect(symbols.map(s => s.name)).toEqual(['NPN']);
        expect(symbols[0].ref).toBe('Q');
        // `visible="pad"` hides the pin name; only B asks for both.
        expect(symbols[0].pins.map(p => p.name)).toEqual(['B', '', '']);
        // A library has no device context, so no pad numbers are resolved.
        expect(symbols[0].pins.every(p => p.num === '')).toBe(true);
        expect(symbols[0].items.some(i => i.k === 'poly' && i.fill === 'F')).toBe(true);
    });

    it('exposes each package as a standalone board', () => {
        expect(packages.map(p => p.name)).toEqual(['SOT23', 'TO92']);
        const sot = packages[0].pcb;
        expect(sot.isFp).toBe(true);
        expect(sot.pads).toHaveLength(3);
        expect(sot.fps[0].descr).toBe('Small outline transistor');
        // The curved silkscreen wire on TO92 is flattened, not dropped.
        const to92 = packages[1].pcb;
        expect((to92.byLayer.get('tPlace')?.lines.size ?? 0)).toBeGreaterThan(0);
    });
});

describe('parseEagle', () => {
    it('routes each document type', () => {
        expect(parseEagle(read('eagle.brd'), 'eagle.brd').kind).toBe('board');
        expect(parseEagle(read('eagle.sch'), 'eagle.sch').kind).toBe('schematic');
        expect(parseEagle(read('eagle.lbr'), 'eagle.lbr').kind).toBe('library');
        expect(parseEagle(read('eagle.brd'), 'eagle.brd').version).toBe('9.6.2');
    });

    it('rejects XML that is not EAGLE', () => {
        expect(() => parseEagle('<?xml version="1.0"?><root/>', 'x.sch')).toThrow();
    });
});
