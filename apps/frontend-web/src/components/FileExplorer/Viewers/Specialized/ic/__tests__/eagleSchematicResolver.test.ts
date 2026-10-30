import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseXml, type XmlNode } from '../xmlLite';
import { MAX_SCH_SYMBOL_POINTS, eagleSchematic } from '../eagleXml';
import { defaultSchOptions, drawSch } from '../kicadDraw';
import { newSymbolIndex, symFind } from '../kicadSym';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';
import type { Viewport2D } from '../../../Common/useCanvasViewport';

// security-review-fixes-2026-10-12.md SE-9: the schematic symbol resolver looked a
// name up by scanning its siblings and built a whole symbol per
// (deviceset, device, gate), so the work and the memory of a load grew with
// (keys x names), (keys x connects) and (keys x symbol points).

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

/**
 * Counts every element read out of a node's `children` array. A scan of N
 * siblings reads N of them, so a lookup done once per key shows up as
 * (keys x N) here, however fast the machine is.
 */
function countChildReads(root: XmlNode): { reads: () => number; nodes: number } {
    let reads = 0;
    let nodes = 0;
    const queue: XmlNode[] = [root];
    for (let head = 0; head < queue.length; head++) {
        const n = queue[head];
        nodes++;
        for (const c of n.children) queue.push(c);
        n.children = new Proxy(n.children, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++;
                return Reflect.get(target, prop, receiver);
            },
        });
    }
    return { reads: () => reads, nodes };
}

const part = (name: string, deviceset = name) => `<part name="${name}" library="L" deviceset="${deviceset}" device=""/>`;

const wrap = (inner: string, parts: string, instances: string) =>
    `<eagle><drawing><schematic><libraries><library name="L">${inner}</library></libraries>`
    + `<parts>${parts}</parts><sheets><sheet><instances>${instances}</instances></sheet></sheets></schematic></drawing></eagle>`;

const tinySymbol = '<symbol name="S"><wire x1="0" y1="0" x2="1" y2="0" width="0.1" layer="94"/>'
    + '<pin name="1" x="0" y="0" length="short"/></symbol>';

const viewport: Viewport2D = { k: 1, ox: 0, oy: 0, w: 1000, h: 700, dpr: 1, yUp: false, bbox: null, touched: false, mouse: null, mouseScreen: null };

describe('EAGLE schematic resolver: lookups by name (SE-9)', () => {
    it('finds each deviceset by name without scanning the others', () => {
        const N = 1500;
        const sets = Array.from({ length: N }, (_, i) =>
            `<deviceset name="D${i}" prefix="U"><gates><gate name="G$1" symbol="S" x="0" y="0"/></gates>`
            + `<devices><device name="" package="P"><connects><connect gate="G$1" pin="1" pad="1"/></connects></device></devices></deviceset>`).join('');
        const instances = Array.from({ length: N }, (_, i) => `<instance part="D${i}" gate="G$1" x="${i}" y="0"/>`).join('');
        const parts = Array.from({ length: N }, (_, i) => part(`D${i}`)).join('');
        const root = parseXml(wrap(`<symbols>${tinySymbol}</symbols><devicesets>${sets}</devicesets>`, parts, instances));
        const probe = countChildReads(root);
        const D = eagleSchematic(root, 'many-sets.sch', newSymbolIndex())[0];
        expect(D.comps).toHaveLength(N);
        // The scan reads about N x N = 2.2 million; a Map built once reads
        // each child a few times.
        expect(probe.reads()).toBeLessThan(probe.nodes * 8);
    });

    it('finds each gate and its connects without scanning the others', () => {
        const G = 1500;
        const gates = Array.from({ length: G }, (_, i) => `<gate name="G${i}" symbol="S" x="0" y="0"/>`).join('');
        const connects = Array.from({ length: G }, (_, i) => `<connect gate="G${i}" pin="1" pad="${i}"/>`).join('');
        const instances = Array.from({ length: G }, (_, i) => `<instance part="D" gate="G${i}" x="${i}" y="0"/>`).join('');
        const root = parseXml(wrap(
            `<symbols>${tinySymbol}</symbols><devicesets><deviceset name="D" prefix="U"><gates>${gates}</gates>`
            + `<devices><device name=""><connects>${connects}</connects></device></devices></deviceset></devicesets>`,
            part('D'), instances));
        const probe = countChildReads(root);
        const index = newSymbolIndex();
        const D = eagleSchematic(root, 'many-gates.sch', index)[0];
        expect(D.comps).toHaveLength(G);
        expect(new Set(D.comps.map(c => c.lib)).size).toBe(G);
        expect(probe.reads()).toBeLessThan(probe.nodes * 8);
    });

    it('still gives each gate its own pad numbers', () => {
        const index = newSymbolIndex();
        const D = eagleSchematic(parseXml(wrap(
            `<symbols><symbol name="S"><pin name="1" x="0" y="0" length="short"/></symbol></symbols>`
            + `<devicesets><deviceset name="D" prefix="U"><gates><gate name="A" symbol="S" x="0" y="0"/><gate name="B" symbol="S" x="0" y="0"/></gates>`
            + `<devices><device name=""><connects><connect gate="A" pin="1" pad="7"/><connect gate="B" pin="1" pad="9"/></connects></device></devices></deviceset></devicesets>`,
            part('D'), '<instance part="D" gate="A" x="0" y="0"/><instance part="D" gate="B" x="5" y="0"/>')), 'pads.sch', index)[0];
        const pad = (i: number) => symFind(index, D.comps[i].lib)?.pins[0].num;
        expect([pad(0), pad(1)]).toEqual(['7', '9']);
    });
});

describe('EAGLE schematic resolver: symbols kept per key (SE-9)', () => {
    const manyGates = (gates: number, symbolBody: string) => {
        const g = Array.from({ length: gates }, (_, i) => `<gate name="G${i}" symbol="S" x="0" y="0"/>`).join('');
        const instances = Array.from({ length: gates }, (_, i) => `<instance part="D" gate="G${i}" x="${i}" y="0"/>`).join('');
        return parseXml(wrap(
            `<symbols><symbol name="S">${symbolBody}</symbol></symbols>`
            + `<devicesets><deviceset name="D" prefix="U"><gates>${g}</gates><devices><device name=""/></devices></deviceset></devicesets>`,
            part('D'), instances));
    };
    const pointsKept = (index: ReturnType<typeof newSymbolIndex>, libs: string[]) => {
        let n = 0;
        for (const lib of libs) {
            const s = symFind(index, lib);
            if (s) n += s.items.length + s.pins.length;
        }
        return n;
    };

    it('stops building symbols at the ceiling, draws the rest as missing, and says it is clipped', () => {
        // 600 gates x a 1000-wire symbol = 600,000 points; the file is under 100 KB.
        const wires = Array.from({ length: 1000 }, (_, i) => `<wire x1="${i}" y1="0" x2="${i}" y2="1" width="0.1" layer="94"/>`).join('');
        const index = newSymbolIndex();
        const D = eagleSchematic(manyGates(600, wires), 'many-keys.sch', index)[0];
        expect(D.comps).toHaveLength(600);
        const libs = D.comps.map(c => c.lib);
        expect(pointsKept(index, libs)).toBeLessThanOrEqual(MAX_SCH_SYMBOL_POINTS);
        const resolved = libs.filter(l => symFind(index, l));
        expect(resolved.length).toBeGreaterThan(0);
        expect(resolved.length).toBeLessThan(600);
        expect(D.loadClipped).toBe(true);

        // The load-time clip survives the per-frame one drawSch rewrites.
        const { ctx } = countingContext();
        drawSch(ctx, viewport, { doc: D, index, opt: defaultSchOptions(), sel: null });
        expect(D.clipped).toBe(true);
        expect(D.missing.size).toBeGreaterThan(0);
    });

    it('marks as clipped only the sheet that has a part the budget refused (47f)', () => {
        // Sheet 1 spends the whole budget. Sheet 2 holds a part whose symbol
        // was built before that and an empty sheet 3: neither lost anything.
        const wires = Array.from({ length: 1000 }, (_, i) => `<wire x1="${i}" y1="0" x2="${i}" y2="1" width="0.1" layer="94"/>`).join('');
        const G = 600;
        const gates = Array.from({ length: G }, (_, i) => `<gate name="G${i}" symbol="S" x="0" y="0"/>`).join('');
        const first = Array.from({ length: G }, (_, i) => `<instance part="D" gate="G${i}" x="${i}" y="0"/>`).join('');
        const xml = `<eagle><drawing><schematic><libraries><library name="L">`
            + `<symbols><symbol name="S">${wires}</symbol></symbols>`
            + `<devicesets><deviceset name="D" prefix="U"><gates>${gates}</gates><devices><device name=""/></devices></deviceset></devicesets>`
            + `</library></libraries><parts>${part('D')}</parts><sheets>`
            + `<sheet><instances>${first}</instances></sheet>`
            + `<sheet><instances><instance part="D" gate="G0" x="0" y="0"/></instances></sheet>`
            + `<sheet><instances/></sheet></sheets></schematic></drawing></eagle>`;
        const docs = eagleSchematic(parseXml(xml), 'sheets.sch', newSymbolIndex());
        expect(docs.map(d => !!d.loadClipped)).toEqual([true, false, false]);
    });

    it('charges a curved polygon vertex as the 16 points it becomes', () => {
        const poly = (curve: string) => `<polygon width="0.1" layer="94">${
            Array.from({ length: 200 }, (_, i) => `<vertex x="${i}" y="${i % 5}"${curve}/>`).join('')}</polygon>`;
        // 200 vertices x 200 gates is 40,000 points if straight, 640,000 if curved.
        const straight = eagleSchematic(manyGates(200, poly('')), 'straight.sch', newSymbolIndex())[0];
        expect(straight.loadClipped).toBeFalsy();
        const curved = eagleSchematic(manyGates(200, poly(' curve="30"')), 'curved.sch', newSymbolIndex())[0];
        expect(curved.loadClipped).toBe(true);
    });

    it('charges the length of the names a symbol is kept under, not only its points', () => {
        // One deviceset with a 20 KB name and 1000 gates, each gate used once:
        // every gate's variant and key is a new copy of the name, kept for as
        // long as the load (and the index) lives. The symbols are tiny, so the
        // points alone never reach the ceiling.
        const G = 1000;
        const name = 'N'.repeat(20_000);
        const gates = Array.from({ length: G }, (_, i) => `<gate name="G${i}" symbol="S" x="0" y="0"/>`).join('');
        const instances = Array.from({ length: G }, (_, i) => `<instance part="P" gate="G${i}" x="${i}" y="0"/>`).join('');
        const root = parseXml(wrap(
            `<symbols>${tinySymbol}</symbols><devicesets><deviceset name="${name}" prefix="U"><gates>${gates}</gates>`
            + `<devices><device name=""/></devices></deviceset></devicesets>`,
            part('P', name), instances));
        const index = newSymbolIndex();
        const D = eagleSchematic(root, 'long-names.sch', index)[0];
        expect(D.comps).toHaveLength(G);
        let chars = 0;
        for (const k of index.syms.keys()) chars += k.length;
        // Without the charge all 1000 keys are kept: 20,000,000 characters.
        expect(chars).toBeLessThan(5_000_000);
        expect(index.syms.size).toBeGreaterThan(0);
        expect(D.loadClipped).toBe(true);
    });

    it('does not charge an ordinary name more than a point or two', () => {
        const D = eagleSchematic(manyGates(400, '<wire x1="0" y1="0" x2="1" y2="0" width="0.1" layer="94"/>'), 'g.sch', newSymbolIndex())[0];
        expect(D.loadClipped).toBeFalsy();
    });

    it('does not clip an ordinary schematic', () => {
        const D = eagleSchematic(parseXml(read('eagle.sch')), 'eagle.sch', newSymbolIndex())[0];
        expect(D.loadClipped).toBeFalsy();
        const index = newSymbolIndex();
        const sheet = eagleSchematic(parseXml(read('eagle.sch')), 'eagle.sch', index)[0];
        const { ctx } = countingContext();
        drawSch(ctx, viewport, { doc: sheet, index, opt: defaultSchOptions(), sel: null });
        expect(sheet.clipped).toBe(false);
    });
});
