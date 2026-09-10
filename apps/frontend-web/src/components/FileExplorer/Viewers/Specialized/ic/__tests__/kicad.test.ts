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
import { looksBinary, sniffKicad } from '../ecadSniff';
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

// Everything below covers the file format changes KiCad made after the
// hand-written fixtures above were captured: footprint fields became
// positioned `property` nodes (8.0), the layer ids were renumbered (9.0) and
// net codes gave way to plain net names (10.0).

const allTexts = (P: ReturnType<typeof parsePCB>) => [...P.byLayer.values()].flatMap(L => L.texts);

describe('the legacy .pro project', () => {
    const P = parseProject(read('legacy.pro'));

    it('is recognised even though it is an INI file, not JSON', () => {
        expect(sniffKicad('legacy.pro', read('legacy.pro'))).toBe('project');
    });

    it('summarises the rules KiCad 4 and 5 spelled differently', () => {
        expect(P.meta.last_client).toBe('pcbnew');
        expect(P.rules).toContainEqual(['board_thickness', '1.6 mm']);
        expect(P.rules).toContainEqual(['min_track_width', '0.15 mm']);
        expect(P.rules).toContainEqual(['copper_layers', '4']);
        // A rule left at zero is unset, not a zero-width track.
        expect(P.rules.map(([k]) => k)).not.toContain('min_microvia_diameter');
    });

    it('reads the net classes out of their own sections', () => {
        expect(P.netClasses.map(c => c.name)).toEqual(['Default', 'Power']);
        expect(P.netClasses[1].trackWidth).toBe(0.6);
    });
});

describe('KiCad 8+ footprint fields', () => {
    const P = parsePCB(read('kicad9.kicad_pcb'), 'kicad9.kicad_pcb');
    const texts = allTexts(P);

    it('draws the reference and value stored as positioned properties', () => {
        expect(texts.find(t => t.t === 'R1')?.kind).toBe('reference');
        expect(texts.find(t => t.t === '10k')?.kind).toBe('value');
        expect(P.byLayer.get('F.SilkS')?.texts.map(t => t.t)).toContain('R1');
        expect(P.byLayer.get('F.Fab')?.texts.map(t => t.t)).toContain('10k');
    });

    it('places the field at the footprint, not at the origin', () => {
        const ref = texts.find(t => t.t === 'R1');
        expect(ref?.x).toBeCloseTo(10);
        expect(ref?.y).toBeCloseTo(13);
    });

    it('skips a hidden property and one with no position', () => {
        expect(texts.some(t => t.kind === 'datasheet')).toBe(false);
        expect(texts.some(t => t.t === 'Resistor')).toBe(false);
    });

    it('still reports the reference and value on the footprint itself', () => {
        expect(P.fps[0].ref).toBe('R1');
        expect(P.fps[0].value).toBe('10k');
    });
});

describe('KiCad 8+ standalone footprint', () => {
    const P = parseFootprintFile(read('kicad9.kicad_mod'), 'kicad9.kicad_mod');
    const texts = allTexts(P).map(t => t.t);

    it('draws the fields and resolves the placeholder against them', () => {
        expect(texts).toContain('REF**');
        expect(texts).toContain('LED_0805');
        expect(texts.filter(t => t === 'REF**')).toHaveLength(2);
    });

    it('survives the round trip through the library tab', () => {
        const again = footprintBoard(parseSexpr(read('kicad9.kicad_mod')), 'again.kicad_mod');
        expect(allTexts(again).map(t => t.t).sort()).toEqual(texts.sort());
    });
});

describe('text variables', () => {
    const P = parsePCB(read('kicad9.kicad_pcb'), 'kicad9.kicad_pcb');
    const texts = allTexts(P).map(t => t.t);

    it('resolves the footprint scope', () => {
        expect(texts).toContain('R1 10k R_0805');
    });

    it('resolves the title block and the layer the text sits on', () => {
        expect(texts).toContain('Modern Board rev C on F.SilkS');
    });

    it('leaves a variable it cannot know as written', () => {
        const one = parsePCB(
            '(kicad_pcb (version 20241229) (layers (0 "F.Cu" signal))'
            + ' (gr_text "${MY_VAR}" (at 1 1) (layer "F.Cu")))', 'x.kicad_pcb');
        expect(allTexts(one)[0].t).toBe('${MY_VAR}');
    });
});

describe('KiCad 9 layer renumbering', () => {
    const P = parsePCB(read('kicad9.kicad_pcb'), 'kicad9.kicad_pcb');
    const at = (n: string) => P.order.indexOf(n);

    it('paints copper bottom-up whichever ids the file uses', () => {
        expect(at('B.Cu')).toBeLessThan(at('In2.Cu'));
        expect(at('In2.Cu')).toBeLessThan(at('In1.Cu'));
        expect(at('In1.Cu')).toBeLessThan(at('F.Cu'));
    });

    it('colours a copper layer by its name, not by its id', () => {
        const stack = (ids: [number, number, number, number]) =>
            `(kicad_pcb (version 20241229) (layers (${ids[0]} "F.Cu" signal) (${ids[1]} "In1.Cu" signal)`
            + ` (${ids[2]} "In2.Cu" signal) (${ids[3]} "B.Cu" signal))`
            + ' (segment (start 0 0) (end 1 0) (width 0.2) (layer "In1.Cu") (net 0))'
            + ' (segment (start 0 1) (end 1 1) (width 0.2) (layer "In2.Cu") (net 0)))';
        const modern = parsePCB(stack([0, 4, 6, 2]), 'm.kicad_pcb');
        const legacy = parsePCB(stack([0, 1, 2, 31]).replace('20241229', '20240108'), 'l.kicad_pcb');
        for (const n of ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu']) {
            expect(modern.colorOf.get(n)).toBe(legacy.colorOf.get(n));
        }
        expect(modern.order).toEqual(legacy.order);
    });
});

describe('KiCad 10 named nets', () => {
    const P = parsePCB(read('kicad10.kicad_pcb'), 'kicad10.kicad_pcb');
    const codeOf = (name: string) => [...P.nets].find(([, n]) => n === name)?.[0];

    it('builds a net table from the names alone', () => {
        expect([...P.nets.values()].sort()).toEqual(['+3V3', 'GND']);
    });

    it('gives every use of one name the same code', () => {
        const gnd = codeOf('GND');
        expect(gnd).toBeGreaterThan(0);
        expect(P.pads.find(p => p.num === '1')?.net).toBe(gnd);
        expect(P.tracks[0].net).toBe(gnd);
        expect(P.zones[0].net).toBe(gnd);
        expect(P.vias[0].net).toBe(codeOf('+3V3'));
    });

    it('names the net of the item under the cursor', () => {
        const hit = pcbHit(P, new Map([['F.Cu', true]]), 5, 10, 0.5);
        expect(hit).toMatchObject({ kind: 'track', netName: 'GND' });
    });

    it('counts each net for the side panel', () => {
        expect(P.netUse.get(codeOf('GND')!)).toBeGreaterThanOrEqual(3);
    });
});
