import { describe, expect, it } from 'vitest';

import { parseXml, xFind } from '../xmlLite';
import { parseEagleTree } from '../eagleXml';

// security-review-2026-10-10.md SD-39: two quadratic loops in the XML reader.
// The bounds are loose; the old code took seconds to a minute for these.

const timed = <T,>(fn: () => T, ms: number): T => {
    const t0 = performance.now();
    const v = fn();
    expect(performance.now() - t0).toBeLessThan(ms);
    return v;
};

describe('xmlLite close tags (SD-39)', () => {
    it('drops stray close tags without walking the open stack for each of them', () => {
        // 40000 elements left open, then 60000 close tags that match none of them.
        const src = '<a>' + '<b>'.repeat(40_000) + '</c>'.repeat(60_000);
        const root = timed(() => parseXml(src), 500);
        expect(root.tag).toBe('a');
    });

    it('still unwinds to the matching open tag and counts what it popped', () => {
        const root = parseXml('<r><a><b><c></a><d/></r><e/>');
        expect(root.tag).toBe('r');
        // </a> closes c and b and a; d lands in r; after </r> the root is done.
        expect(root.children.map(c => c.tag)).toEqual(['a', 'd']);
        expect(root.children[0].children[0].tag).toBe('b');
    });

    it('treats a name that was closed once as no longer open', () => {
        const root = parseXml('<r><a></a></a><b/></r>');
        expect(root.children.map(c => c.tag)).toEqual(['a', 'b']);
    });
});

describe('breadth-first lookup (SD-39)', () => {
    it('walks an element with 250000 children in linear time, and finds nothing', () => {
        const root = parseXml('<eagle>' + '<a/>'.repeat(250_000) + '</eagle>');
        expect(timed(() => xFind(root, 'board'), 500)).toBeNull();
    });

    it('finds the first match in breadth-first order', () => {
        const root = parseXml('<r><a><t id="deep"/></a><t id="shallow"/></r>');
        expect(xFind(root, 't')?.attrs.id).toBe('shallow');
    });

    it('parseEagleTree on a file with no board or schematic returns for a root with 250000 children', () => {
        const root = parseXml('<eagle><drawing>' + '<x/>'.repeat(250_000) + '</drawing></eagle>');
        const doc = timed(() => parseEagleTree(root, 'big.brd'), 2000);
        expect(doc).toBeTruthy();
    });
});
