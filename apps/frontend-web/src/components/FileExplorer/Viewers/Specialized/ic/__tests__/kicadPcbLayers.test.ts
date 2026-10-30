import { describe, expect, it } from 'vitest';

import { MAX_COPPER_LAYERS, MAX_DECLARED_LAYERS, MAX_PCB_POLY_POINTS, parsePCB } from '../kicadPcb';

// security-review-fixes-2026-10-12.md SE-10: the copper layers a board declares were
// kept without a ceiling, and every `*.Cu` shape expanded to all of them with
// an indexOf de-duplication (layers^2 per shape, layers x shapes stored).

const board = (cu: number, wild: number, extra = ''): string => {
    const layers = ['(0 "F.Cu" signal)', ...Array.from({ length: cu }, (_, i) => `(${i + 1} "In${i + 1}.Cu" signal)`), '(31 "B.Cu" signal)'];
    const lines = Array.from({ length: wild }, (_, i) => `(gr_line (start ${i} 0) (end ${i} 5) (layer "*.Cu") (width 0.1))`);
    const pads = Array.from({ length: wild }, (_, i) => `(footprint "F${i}" (layer "F.Cu") (at ${i} 9) (pad "1" smd rect (at 0 0) (size 1 1) (layers "*.Cu")))`);
    return `(kicad_pcb (version 20240108) (generator "pcbnew") (layers ${layers.join(' ')}) ${lines.join(' ')} ${pads.join(' ')} ${extra})`;
};

const timed = <T,>(fn: () => T, ms: number): T => {
    const t0 = performance.now();
    const v = fn();
    expect(performance.now() - t0).toBeLessThan(ms);
    return v;
};

describe('parsePCB copper layer ceiling (SE-10)', () => {
    it('cuts the declared copper layers at the ceiling and marks the board clipped', () => {
        const P = timed(() => parsePCB(board(4000, 80), 'x.kicad_pcb'), 500);
        expect(P.cu.length).toBeLessThanOrEqual(MAX_COPPER_LAYERS);
        expect(P.clipped).toBe(true);
        for (const pad of P.pads) expect(pad.layers.length).toBeLessThanOrEqual(MAX_COPPER_LAYERS);
    });

    it('cuts the total number of declared layers too', () => {
        const user = Array.from({ length: 5000 }, (_, i) => `(${100 + i} "U${i}" user)`).join(' ');
        const P = timed(() => parsePCB(`(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) ${user}))`, 'x.kicad_pcb'), 500);
        expect(P.layers.length).toBeLessThanOrEqual(MAX_DECLARED_LAYERS);
        expect(P.clipped).toBe(true);
    });

    it('leaves a real 32-layer board whole and unclipped', () => {
        const P = parsePCB(board(30, 3), 'x.kicad_pcb');
        expect(P.cu.length).toBe(32);
        expect(P.clipped).toBeFalsy();
        expect(P.pads[0].layers).toEqual(P.cu);
    });

    it('keeps the declared order and drops repeats when expanding', () => {
        const src = '(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))'
            + ' (footprint "A" (layer "F.Cu") (at 0 0) (pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu" "*.Cu" "F.Cu" "*.Mask"))))';
        const P = parsePCB(src, 'x.kicad_pcb');
        expect(P.pads[0].layers).toEqual(['B.Cu', 'F.Cu', 'F.Mask', 'B.Mask']);
    });

    it('de-duplicates a long explicit layer list in linear time', () => {
        const names = Array.from({ length: 100000 }, (_, i) => `"L${i % 50000}"`).join(' ');
        const src = `(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))`
            + ` (footprint "A" (layer "F.Cu") (at 0 0) (pad "1" smd rect (at 0 0) (size 1 1) (layers ${names}))))`;
        const P = timed(() => parsePCB(src, 'x.kicad_pcb'), 500);
        expect(P.pads[0].layers.length).toBe(50000);
        expect(P.pads[0].layers.slice(0, 3)).toEqual(['L0', 'L1', 'L2']);
    });
});

describe('parsePCB polygon points are budgeted per layer (47f)', () => {
    const polys = (n: number, pts: number, layer: string) => {
        const xy = Array.from({ length: pts }, (_, i) => `(xy ${i} ${i % 7})`).join(' ');
        return Array.from({ length: n }, () => `(footprint "F" (layer "F.Cu") (at 0 0) (fp_poly (pts ${xy}) (layer "${layer}") (width 0.1)))`).join(' ');
    };
    const head = (cu: number) => {
        const inner = Array.from({ length: cu }, (_, i) => `(${i + 1} "In${i + 1}.Cu" signal)`).join(' ');
        return `(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal) ${inner} (31 "B.Cu" signal))`;
    };
    const stored = (P: ReturnType<typeof parsePCB>) => {
        let n = 0;
        for (const L of P.byLayer.values()) for (const p of L.polys) n += p.pts.length / 2;
        return n;
    };

    it('stops keeping polygons once their points times layers pass the ceiling', () => {
        // 200 polygons x 2,000 points x 33 copper layers is 13.2 million points drawn per frame.
        const P = parsePCB(`${head(31)} ${polys(200, 2000, '*.Cu')})`, 'x.kicad_pcb');
        expect(P.clipped).toBe(true);
        let drawn = 0;
        for (const L of P.byLayer.values()) for (const p of L.polys) drawn += p.pts.length / 2;
        expect(drawn).toBeLessThanOrEqual(MAX_PCB_POLY_POINTS);
        expect(stored(P)).toBeGreaterThan(0);
    });

    it('does not clip an ordinary board', () => {
        const P = parsePCB(`${head(2)} ${polys(50, 20, 'F.SilkS')})`, 'x.kicad_pcb');
        expect(P.clipped).toBeFalsy();
        expect(stored(P)).toBe(50 * 20);
    });
});
