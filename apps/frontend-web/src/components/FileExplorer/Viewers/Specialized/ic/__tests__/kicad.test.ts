import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { bbOk, parseSexpr } from '../kicadSexpr';
import { footprintBoard, parseFootprintFile, parsePCB, pcbHit } from '../kicadPcb';
import { newSymbolIndex, parseLibLegacy, parseSymLib, symFind } from '../kicadSym';
import { compBB, parseSchematic, schBBox, schHit } from '../kicadSch';
import { parseNetlistText } from '../kicadNetlist';
import { parseProject } from '../kicadProject';
import { looksBinary, sniffKicad } from '../kicadSniff';
import { looksLikeXschem } from '../xschemParser';

// Fixtures are hand-written miniatures of each KiCad format, small enough to
// read but covering the shapes the parsers actually branch on: wildcard pad
// layers, oval drills, arc tracks, zone fills, multi-unit symbols, legacy mil
// coordinates and the extensions KiCad shares with other tools.

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

describe('sniffKicad', () => {
    it.each([
        ['demo.kicad_pcb', 'pcb'],
        ['demo.kicad_sch', 'sch'],
        ['demo.kicad_sym', 'symlib'],
        ['demo.kicad_mod', 'footprint'],
        ['demo.net', 'netlist'],
        ['demo.kicad_pro', 'project'],
        ['legacy.sch', 'sch'],
        ['legacy-cache.lib', 'symlib'],
    ])('recognises %s as %s', (name, kind) => {
        expect(sniffKicad(name, read(name))).toBe(kind);
    });

    it('leaves a non-KiCad .sch and .lib alone', () => {
        expect(sniffKicad('xschem_style.sch', read('xschem_style.sch'))).toBeNull();
        expect(sniffKicad('binary.lib', read('binary.lib'))).toBeNull();
    });

    it('does not fight xschem over the shared extensions', () => {
        expect(looksLikeXschem(read('xschem_style.sch'))).toBe(true);
        expect(looksLikeXschem(read('demo.kicad_sch'))).toBe(false);
        expect(looksLikeXschem(read('legacy.sch'))).toBe(false);
    });

    it('flags binary content so it is not dumped as text', () => {
        expect(looksBinary(read('binary.lib'))).toBe(true);
        expect(looksBinary(read('demo.kicad_pcb'))).toBe(false);
    });
});

describe('parsePCB', () => {
    const P = parsePCB(read('demo.kicad_pcb'), 'demo.kicad_pcb');

    it('reads the title block and stackup', () => {
        expect(P.title.title).toBe('Demo Board');
        expect(P.title.rev).toBe('A');
        expect(P.cu).toEqual(['F.Cu', 'B.Cu']);
        expect(P.thickness).toBeCloseTo(1.6);
    });

    it('collects footprints, pads and holes', () => {
        expect(P.fps.map(f => f.ref)).toEqual(['R1', 'C1']);
        expect(P.pads).toHaveLength(4);
        expect(P.holes).toHaveLength(2);
        expect(P.holes.some(h => h.oval && h.w !== h.h)).toBe(true);
        expect(P.vias).toHaveLength(1);
    });

    it('expands the *.Cu wildcard on through-hole pads', () => {
        const thru = P.pads.filter(p => p.layers.includes('F.Cu') && p.layers.includes('B.Cu'));
        expect(thru).toHaveLength(2);
    });

    it('applies the footprint rotation to its pads', () => {
        const cPads = P.pads.filter(p => p.fp === 'C1').map(p => [p.x, p.y]);
        // The footprint is at (40,20) rotated 90°, so its two pads move onto the y axis.
        expect(cPads).toEqual([[40, 22.5], [40, 17.5]]);
    });

    it('flattens arc tracks and counts net usage', () => {
        expect(P.tracks.some(t => t.arc)).toBe(true);
        expect(P.nets.get(3)).toBe('SIG');
        expect(P.netUse.get(3)).toBeGreaterThanOrEqual(2);
    });

    it('measures the board outline from Edge.Cuts', () => {
        expect(bbOk(P.edge)).toBe(true);
        expect(P.edge[2] - P.edge[0]).toBeCloseTo(60);
        expect(P.edge[3] - P.edge[1]).toBeCloseTo(40);
    });

    it('paints Edge.Cuts last and keeps zone fills', () => {
        expect(P.order[P.order.length - 1]).toBe('Edge.Cuts');
        expect(P.zones).toHaveLength(1);
        expect(P.zones[0].fills).toHaveLength(1);
    });

    it('hit-tests pads before tracks', () => {
        const vis = new Map(P.order.map(n => [n, true]));
        const pad = pcbHit(P, vis, 15 - 0.9375, 20, 0.05);
        expect(pad?.kind).toBe('pad');
        expect(pad?.kind === 'pad' && pad.pad.num).toBe('1');
        expect(pad?.kind === 'pad' && pad.netName).toBe('VCC');

        const track = pcbHit(P, vis, 25, 20, 0.05);
        expect(track?.kind).toBe('track');
        expect(track?.kind === 'track' && track.netName).toBe('SIG');
    });

    it('can re-read one of its footprints on its own', () => {
        const node = P.fpNodes.get('Resistor_SMD:R_0805');
        expect(node).toBeDefined();
        expect(footprintBoard(node!, 'R_0805').pads).toHaveLength(2);
    });
});

describe('parseFootprintFile', () => {
    const FP = parseFootprintFile(read('demo.kicad_mod'), 'demo.kicad_mod');

    it('wraps a bare footprint in a board', () => {
        expect(FP.isFp).toBe(true);
        expect(FP.fps[0].name).toBe('LED_SMD:LED_0603');
        expect(FP.pads).toHaveLength(2);
    });

    it('keeps filled polygons on the fab layer', () => {
        expect(FP.byLayer.get('F.Fab')?.polys.some(p => p.fill)).toBe(true);
    });
});

describe('parseSchematic (s-expression)', () => {
    const index = newSymbolIndex();
    const D = parseSchematic(read('demo.kicad_sch'), 'demo.kicad_sch', index);

    it('reads the page and title block', () => {
        expect(D.fmt).toBe('sexpr');
        expect(D.paper.name).toBe('A4');
        expect(D.paper.w).toBeCloseTo(297);
        expect(D.title.title).toBe('Demo Sheet');
    });

    it('collects the drawing objects', () => {
        expect(D.wires).toHaveLength(4);
        expect(D.junctions).toHaveLength(1);
        expect(D.noconns).toHaveLength(1);
        expect(D.labels.map(l => l.k).sort()).toEqual(['global', 'local']);
        expect(D.comps.map(c => c.ref)).toEqual(['R1', 'C1', '#PWR01', 'U9']);
    });

    it('follows hierarchical sheets by file name', () => {
        expect(D.sheets).toHaveLength(1);
        expect(D.sheets[0].file).toBe('sub.kicad_sch');
        expect(D.sheets[0].pins).toHaveLength(2);
    });

    it('indexes the embedded lib_symbols', () => {
        expect(symFind(index, 'Device:R')?.pins).toHaveLength(2);
        expect(symFind(index, 'power:GND')?.pins[0].hidden).toBe(true);
        expect(symFind(index, 'Nonexistent:Widget')).toBeNull();
    });

    it('places a symbol using its transform matrix', () => {
        const r1 = D.comps.find(c => c.ref === 'R1')!;
        const bb = compBB(r1, symFind(index, r1.lib));
        // 2.032 mm body, 3.81 mm pin stubs on both sides.
        expect(bb[2] - bb[0]).toBeCloseTo(2.032);
        expect(bb[3] - bb[1]).toBeCloseTo(7.62);
    });

    it('never fits smaller than the paper', () => {
        const b = schBBox(D)!;
        expect(b[2]).toBeGreaterThanOrEqual(297);
        expect(b[3]).toBeGreaterThanOrEqual(210);
    });

    it('hit-tests components and sheets', () => {
        expect(schHit(D, index, 100, 55, 0.3)?.kind).toBe('comp');
        const sheet = schHit(D, index, 160, 50, 0.3);
        expect(sheet?.kind === 'sheet' && sheet.sheet.name).toBe('sub');
    });
});

describe('parseSchematic (legacy EESchema)', () => {
    const index = newSymbolIndex();
    const D = parseSchematic(read('legacy.sch'), 'legacy.sch', index);

    it('reads the descriptor block', () => {
        expect(D.fmt).toBe('legacy');
        expect(D.title.title).toBe('Legacy Demo');
        expect(D.title.rev).toBe('B');
        expect(D.paper.w).toBeCloseTo(297, 0);
    });

    it('converts mils to millimetres', () => {
        expect(D.comps[0].x).toBeCloseTo(4000 * 0.0254);
    });

    it('collects components, wires and labels', () => {
        expect(D.comps.map(c => `${c.ref}/${c.val}`)).toEqual(['R1/4k7', 'C1/22u']);
        expect(D.wires).toHaveLength(4);
        expect(D.junctions).toHaveLength(1);
        expect(D.noconns).toHaveLength(1);
        expect(D.labels.map(l => l.k).sort()).toEqual(['global', 'local']);
        expect(D.texts[0].t).toContain('Legacy');
        expect(D.sheets[0].file).toBe('power.sch');
    });

    it('draws nothing until the cache library is loaded', () => {
        expect(symFind(index, 'Device:R')).toBeNull();
        const syms = parseLibLegacy(read('legacy-cache.lib'), 'legacy-cache.lib', index);
        expect(syms.map(s => s.name)).toEqual(['Device_R', 'Device_C']);
        // The schematic says "Device:R"; the library file says "Device_R".
        expect(symFind(index, 'Device:R')).not.toBeNull();
        expect(symFind(index, 'Device_C_Small')).not.toBeNull();   // ALIAS
    });

    it('converts legacy symbol geometry from mils', () => {
        parseLibLegacy(read('legacy-cache.lib'), 'legacy-cache.lib', index);
        const r = symFind(index, 'Device:R')!;
        expect(r.items[0].k).toBe('rect');
        expect((r.items[0] as { x2: number }).x2).toBeCloseTo(40 * 0.0254);
        expect(r.pins.map(p => p.dir)).toEqual(['D', 'U']);
        expect(symFind(index, 'Device_C')!.items.some(i => i.k === 'arc')).toBe(true);
    });
});

describe('parseSymLib', () => {
    const index = newSymbolIndex();
    const syms = parseSymLib(parseSexpr(read('demo.kicad_sym')), 'demo.kicad_sym', index);

    it('reads every symbol', () => {
        expect(syms.map(s => s.name)).toEqual(['OpAmp_Dual', 'Inverter']);
    });

    it('splits multi-unit symbols', () => {
        const op = syms[0];
        expect(op.units).toBe(2);
        expect(op.pins.filter(p => p.unit === 1)).toHaveLength(3);
        expect(op.pins.filter(p => p.unit === 2)).toHaveLength(1);
        expect(op.items.some(i => i.k === 'poly' && i.fill === 'f')).toBe(true);
    });

    it('keeps pin shapes and curved primitives', () => {
        const inv = syms[1];
        expect(inv.pins.some(p => p.shape === 'inverted')).toBe(true);
        expect(inv.items.some(i => i.k === 'circle')).toBe(true);
        expect(inv.items.some(i => i.k === 'arc')).toBe(true);
    });
});

describe('parseNetlistText', () => {
    const N = parseNetlistText(read('demo.net'), 'demo.net');

    it('reads the design block and components', () => {
        expect(N.design.tool).toBe('Eeschema 7.0.0');
        expect(N.comps.map(c => c.ref)).toEqual(['R1', 'C1']);
        expect(N.comps[0].lib).toBe('Device:R');
        expect(N.libparts).toBe(2);
    });

    it('sorts nets by code and keeps their nodes', () => {
        expect(N.nets.map(n => n.code)).toEqual([1, 2, 3]);
        expect(N.nets.find(n => n.name === 'SIG')?.nodes).toHaveLength(2);
    });
});

describe('parseProject', () => {
    const P = parseProject(read('demo.kicad_pro'));

    it('summarises the design rules', () => {
        expect(P.meta.filename).toBe('demo.kicad_pro');
        expect(P.rules).toContainEqual(['min_clearance', '0.2 mm']);
        expect(P.rules).toContainEqual(['board_thickness', '1.6 mm']);
    });

    it('counts the nets assigned to each class', () => {
        expect(P.netClasses.map(c => c.name)).toEqual(['Default', 'Power']);
        expect(P.netClasses.find(c => c.name === 'Power')?.nets).toBe(2);
    });

    it('lists sheets and text variables', () => {
        expect(P.sheets.map(s => s.name)).toEqual(['Root', 'sub']);
        expect(P.textVars).toEqual([['PROJECT', 'Demo']]);
    });
});
