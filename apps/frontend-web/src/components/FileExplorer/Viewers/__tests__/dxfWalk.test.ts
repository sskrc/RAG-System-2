import { describe, expect, it } from 'vitest';
import DxfParser from 'dxf-parser';
import { ExpansionBudget } from '../Common/parseLimits';
import { MAX_DXF_EXPANDED, walkDxfEntities, type DxfBlockLike, type DxfEntityLike } from '../Specialized/dxfWalk';

type E = DxfEntityLike & { id?: string };

const count = (entities: E[], blocks: Record<string, DxfBlockLike<E>>) => {
    let drawn = 0;
    const started = Date.now();
    const result = walkDxfEntities<E>(entities, blocks, () => { drawn++; }, (_e, _b, expand) => expand());
    return { drawn, ms: Date.now() - started, ...result };
};

describe('walkDxfEntities (PA-230)', () => {
    it('expands a block once per INSERT, and the same block from two INSERTs twice', () => {
        const blocks = { B: { entities: [{ type: 'LINE' }, { type: 'CIRCLE' }] } };
        const r = count([{ type: 'INSERT', name: 'B' }, { type: 'INSERT', name: 'B' }, { type: 'LINE' }], blocks);
        expect(r.drawn).toBe(5);
        expect(r.truncated).toBe(false);
    });

    it('stops blocks that each insert the next one twice, thirty levels deep, at the budget', () => {
        // 2^30 draws before; the ancestor stack alone never objects.
        const blocks: Record<string, DxfBlockLike<E>> = {};
        for (let i = 0; i < 30; i++) {
            blocks[`B${i}`] = { entities: [{ type: 'INSERT', name: `B${i + 1}` }, { type: 'INSERT', name: `B${i + 1}` }] };
        }
        blocks.B30 = { entities: [{ type: 'LINE' }] };
        const r = count([{ type: 'INSERT', name: 'B0' }], blocks);
        expect(r.ms).toBeLessThan(2000);
        expect(r.drawn).toBeLessThanOrEqual(MAX_DXF_EXPANDED);
        expect(r.truncated).toBe(true);
    });

    it('does not follow a block that inserts itself through another', () => {
        const blocks = {
            A: { entities: [{ type: 'LINE' }, { type: 'INSERT', name: 'B' }] },
            B: { entities: [{ type: 'INSERT', name: 'A' }, { type: 'CIRCLE' }] },
        };
        const r = count([{ type: 'INSERT', name: 'A' }], blocks);
        expect(r.drawn).toBe(2);
        expect(r.truncated).toBe(false);
    });

    it('stops a long chain of distinct blocks at the depth limit instead of the call stack', () => {
        const blocks: Record<string, DxfBlockLike<E>> = {};
        for (let i = 0; i < 20_000; i++) blocks[`C${i}`] = { entities: [{ type: 'LINE' }, { type: 'INSERT', name: `C${i + 1}` }] };
        const r = count([{ type: 'INSERT', name: 'C0' }], blocks);
        expect(r.truncated).toBe(true);
        expect(r.drawn).toBeLessThan(100);
    });

    it('never cuts top-level entities, only what blocks multiply', () => {
        let drawn = 0;
        const entities: E[] = Array.from({ length: 50 }, () => ({ type: 'LINE' }));
        const r = walkDxfEntities<E>(entities, {}, () => { drawn++; }, (_e, _b, expand) => expand(), new ExpansionBudget(10, 32));
        expect(drawn).toBe(50);
        expect(r.truncated).toBe(false);
    });

    it('walks what dxf-parser makes of a file with nested blocks', () => {
        // Two blocks, OUTER inserting INNER twice; drawn from the parser's own output.
        const pairs: Array<[number, string]> = [
            [0, 'SECTION'], [2, 'BLOCKS'],
            [0, 'BLOCK'], [2, 'INNER'], [70, '0'], [10, '0'], [20, '0'], [30, '0'], [3, 'INNER'],
            [0, 'LINE'], [8, '0'], [10, '0'], [20, '0'], [30, '0'], [11, '1'], [21, '1'], [31, '0'],
            [0, 'ENDBLK'],
            [0, 'BLOCK'], [2, 'OUTER'], [70, '0'], [10, '0'], [20, '0'], [30, '0'], [3, 'OUTER'],
            [0, 'INSERT'], [8, '0'], [2, 'INNER'], [10, '0'], [20, '0'], [30, '0'],
            [0, 'INSERT'], [8, '0'], [2, 'INNER'], [10, '5'], [20, '0'], [30, '0'],
            [0, 'ENDBLK'],
            [0, 'ENDSEC'],
            [0, 'SECTION'], [2, 'ENTITIES'],
            [0, 'INSERT'], [8, '0'], [2, 'OUTER'], [10, '0'], [20, '0'], [30, '0'],
            [0, 'ENDSEC'], [0, 'EOF'],
        ];
        const text = pairs.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
        const doc = new DxfParser().parseSync(text) as unknown as { entities: E[]; blocks: Record<string, DxfBlockLike<E>> };
        const r = count(doc.entities, doc.blocks);
        expect(r.drawn).toBe(2);
    });
});

describe('walkDxfEntities: points count (42c)', () => {
    it('charges the points of an expanded polyline, not just the entity', () => {
        // One block of a 10,000-point polyline, inserted 1,000 times: 1,000
        // entities by the old count, 10 million points to stroke.
        const points = Array.from({ length: 10_000 }, () => ({}));
        const blocks = { P: { entities: [{ type: 'LWPOLYLINE', vertices: points }] } };
        const inserts: E[] = Array.from({ length: 1_000 }, () => ({ type: 'INSERT', name: 'P' }));
        let stroked = 0;
        const r = walkDxfEntities<E>(inserts, blocks, e => { stroked += e.vertices?.length ?? 0; }, (_e, _b, expand) => expand());
        expect(r.truncated).toBe(true);
        expect(stroked).toBeLessThanOrEqual(MAX_DXF_EXPANDED);
    });

    it('draws a block of ordinary entities at full size', () => {
        const blocks = { B: { entities: [{ type: 'LWPOLYLINE', vertices: [{}, {}, {}, {}] }, { type: 'CIRCLE' }] } };
        const inserts: E[] = Array.from({ length: 20_000 }, () => ({ type: 'INSERT', name: 'B' }));
        const r = walkDxfEntities<E>(inserts, blocks, () => {}, (_e, _b, expand) => expand());
        expect(r.truncated).toBe(false);
    });
});
