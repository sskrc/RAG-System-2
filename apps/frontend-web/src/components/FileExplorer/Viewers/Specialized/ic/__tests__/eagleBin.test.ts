import { describe, expect, it } from 'vitest';

import { looksLikeEagleBin } from '../ecadSniff';
import { parseEagleBin, readEagleBinRecords } from '../eagleBin';
import { parseEagleTree } from '../eagleXml';
import { xAttr, xKid, xKids } from '../xmlLite';

// Pre-v6 EAGLE files are binary, so there is no fixture to read: the board
// below is built record by record, which doubles as a written-out example of
// the layout — 24 bytes each, a type word, fixed field offsets, and counts that
// say how many of the records that follow belong to the current one.

const BLOCK = 24;
const DU = 10000; // decimicrons per millimetre

type Field = [offset: number, bytes: number, value: number] | [offset: number, text: string];

function block(cmd: number, ...fields: Field[]): number[] {
    const b = new Array<number>(BLOCK).fill(0);
    b[0] = cmd >> 8;
    b[1] = cmd & 0xff;
    for (const f of fields) {
        if (typeof f[1] === 'string') {
            for (let i = 0; i < f[1].length; i++) b[f[0] + i] = f[1].charCodeAt(i);
            continue;
        }
        let v = f[2] as number;
        for (let i = 0; i < f[1]; i++) { b[f[0] + i] = v & 0xff; v >>= 8; }
    }
    return b;
}

const mm = (v: number) => Math.round(v * DU);

/** Two pads on a resistor package, an element placing it, and one net. */
function demoBoard(): Uint8Array {
    const blocks: number[][] = [
        // 19 records in total, the drawing included.
        block(0x1000, [4, 4, 19]),
        block(0x1300, [2, 1, 0x0e], [3, 1, 1], [6, 1, 4], [15, 'Top']),
        block(0x1300, [2, 1, 0x0e], [3, 1, 16], [6, 1, 1], [15, 'Bottom']),
        block(0x1300, [2, 1, 0x0e], [3, 1, 20], [6, 1, 15], [15, 'Dimension']),
        // board: libraries 4, plain 4, elements 2, signals 4
        block(0x1b00, [2, 2, 4], [12, 4, 4], [16, 4, 2], [20, 4, 4]),
        block(0x1900, [4, 4, 3], [16, 'testlib']),
        // The package name is too long for its field, so it lives in the pool.
        block(0x1e00, [2, 2, 2], [18, 1, 0x7f]),
        block(0x2b00, [3, 1, 1], [4, 4, mm(-0.9)], [8, 4, 0], [12, 2, mm(0.5)], [14, 2, mm(0.6)], [19, '1']),
        block(0x2b00, [3, 1, 1], [4, 4, mm(0.9)], [8, 4, 0], [12, 2, mm(0.5)], [14, 2, mm(0.6)], [19, '2']),
        // plain: a square board outline on the Dimension layer
        block(0x2200, [3, 1, 20], [4, 4, 0], [8, 4, 0], [12, 4, mm(20)], [16, 4, 0], [20, 2, mm(0.05)]),
        block(0x2200, [3, 1, 20], [4, 4, mm(20)], [8, 4, 0], [12, 4, mm(20)], [16, 4, mm(20)], [20, 2, mm(0.05)]),
        block(0x2200, [3, 1, 20], [4, 4, mm(20)], [8, 4, mm(20)], [12, 4, 0], [16, 4, mm(20)], [20, 2, mm(0.05)]),
        block(0x2200, [3, 1, 20], [4, 4, 0], [8, 4, mm(20)], [12, 4, 0], [16, 4, 0], [20, 2, mm(0.05)]),
        // element R1, first package of the first library, turned a quarter turn
        block(0x2e00, [2, 2, 1], [4, 4, mm(10)], [8, 4, mm(10)], [12, 2, 1], [14, 2, 1], [16, 2, 1024]),
        block(0x2f00, [2, 'R1'], [10, '10k']),
        // signal GND: a track, a half-circle track and a via
        block(0x1c00, [2, 2, 3], [16, 'GND']),
        block(0x2200, [3, 1, 1], [4, 4, mm(2)], [8, 4, mm(2)], [12, 4, mm(8)], [16, 4, mm(2)], [20, 2, mm(0.1)]),
        block(0x2200, [3, 1, 1], [4, 4, mm(8)], [8, 4, mm(2)], [12, 4, mm(12)], [16, 4, mm(2)],
            [20, 2, mm(0.1)], [23, 1, 0x7c]),
        block(0x2900, [2, 1, 1], [4, 4, mm(15)], [8, 4, mm(5)], [12, 2, mm(0.3)], [14, 2, mm(0.6)]),
    ];

    const pool = 'LongPackageName\0\0';
    const marker = block(0x1312, [4, 2, pool.length]).slice(0, 8);
    const bytes = [...blocks.flat(), ...marker, ...[...pool].map(c => c.charCodeAt(0))];
    return new Uint8Array(bytes);
}

describe('looksLikeEagleBin', () => {
    it('recognises a binary drawing and nothing else', () => {
        expect(looksLikeEagleBin(demoBoard())).toBe(true);
        expect(looksLikeEagleBin(new TextEncoder().encode('<?xml version="1.0"?><eagle/>'))).toBe(false);
        expect(looksLikeEagleBin(new Uint8Array([0x10]))).toBe(false);
    });
});

describe('parseEagleBin', () => {
    const root = parseEagleBin(demoBoard());
    const drawing = xKid(root, 'drawing');

    it('reads the record tree without meeting a type it cannot place', () => {
        expect(readEagleBinRecords(demoBoard()).unknown.size).toBe(0);
    });

    it('produces the same node shape the XML reader takes', () => {
        expect(root.tag).toBe('eagle');
        expect(xKids(xKid(drawing, 'layers'), 'layer').map(l => xAttr(l, 'name')))
            .toEqual(['Top', 'Bottom', 'Dimension']);
        expect(xKid(drawing, 'board')).not.toBeNull();
    });

    it('nests each group under the record that counts it', () => {
        const board = xKid(drawing, 'board');
        const lib = xKids(xKid(board, 'libraries'), 'library')[0];
        expect(xAttr(lib, 'name')).toBe('testlib');
        expect(xKids(xKid(lib, 'packages'), 'package')).toHaveLength(1);
        expect(xKids(xKid(board, 'plain'), 'wire')).toHaveLength(4);
        expect(xKids(xKid(board, 'elements'), 'element')).toHaveLength(1);
        expect(xKids(xKid(board, 'signals'), 'signal')).toHaveLength(1);
    });

    it('pulls a name too long for its field out of the string pool', () => {
        const pkg = xKids(xKid(xKids(xKid(xKid(drawing, 'board'), 'libraries'), 'library')[0], 'packages'), 'package')[0];
        expect(xAttr(pkg, 'name')).toBe('LongPackageName');
    });

    it('converts decimicrons to millimetres', () => {
        const el = xKids(xKid(xKid(drawing, 'board'), 'elements'), 'element')[0];
        expect(xAttr(el, 'x')).toBe('10');
        expect(xAttr(el, 'y')).toBe('10');
        expect(xAttr(el, 'rot')).toBe('R90');
    });
});

describe('a binary board through the shared converter', () => {
    const doc = parseEagleTree(parseEagleBin(demoBoard()), 'demo.brd');

    it('lands on the same model an XML board does', () => {
        expect(doc.kind).toBe('board');
        expect(doc.pcb?.fps.map(f => [f.ref, f.value, f.name])).toEqual([['R1', '10k', 'LongPackageName']]);
        expect(doc.pcb?.pads).toHaveLength(2);
        expect(doc.pcb?.vias).toHaveLength(1);
    });

    it('names the layers the way the file does', () => {
        expect(doc.pcb?.order).toContain('Top');
        expect(doc.pcb?.order).toContain('Dimension');
    });

    it('keeps the net every copper item belongs to', () => {
        expect([...(doc.pcb?.nets.values() ?? [])]).toContain('GND');
        const gnd = [...(doc.pcb?.nets ?? [])].find(([, n]) => n === 'GND')?.[0];
        expect(doc.pcb?.vias[0].net).toBe(gnd);
        expect(doc.pcb?.tracks.every(t => t.net === gnd)).toBe(true);
    });

    it('flattens a curved track into segments', () => {
        const arcs = doc.pcb?.tracks.filter(t => t.arc) ?? [];
        expect(arcs.length).toBeGreaterThan(1);
        // The half circle spans the chord and bulges off the straight line.
        expect(Math.max(...arcs.map(t => Math.abs(t.y1 - -2)))).toBeGreaterThan(1);
    });

    it('places the element pads where the rotation puts them', () => {
        const [a, b] = (doc.pcb?.pads ?? []).map(p => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);
        // A quarter turn counter-clockwise swings pad 1 from -x to +y, and y is
        // negated on the way in because EAGLE measures up and the model down.
        expect(a).toEqual([10, -9.1]);
        expect(b).toEqual([10, -10.9]);
    });
});

describe('nesting depth (SD-84)', () => {
    // A board record whose "libraries" group holds one more board record,
    // and so on: the file's length alone made the recursion this deep.
    const chain = (depth: number): Uint8Array => {
        const blocks: number[][] = [block(0x1000, [4, 4, depth + 1])];
        for (let i = 0; i < depth; i++) blocks.push(block(0x1b00, [12, 4, 1]));
        return new Uint8Array(blocks.flat());
    };

    it('stops a chain of 200000 nested records with a message, not a stack overflow', () => {
        const run = () => readEagleBinRecords(chain(200_000));
        expect(run).toThrow(/nested too deeply/);
        expect(() => parseEagleBin(chain(200_000))).toThrow(/nested too deeply/);
    });

    it('reads a chain as deep as a drawing ever is', () => {
        const { root } = readEagleBinRecords(chain(20));
        let depth = 0;
        for (let r = root; r && r.kids.length; r = r.kids[0].kids.length ? r.kids[0] : undefined) depth++;
        expect(depth).toBeGreaterThan(5);
    });
});
