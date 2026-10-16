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

// security-review-fixes-2026-10-12.md SE-71: the attribute pattern started a match at
// every position of a run of name characters that no `=` follows.
describe('xmlLite attributes (SE-71)', () => {
    it('reads a 160000-character run of name characters with no = in linear time', () => {
        const root = timed(() => parseXml('<eagle ' + 'a'.repeat(160_000) + '></eagle>'), 500);
        expect(root.tag).toBe('eagle');
        expect(root.attrs).toEqual({});
    });

    it('stays linear for the other runs that no value follows', () => {
        const spaced = 'a' + ' '.repeat(160_000) + 'b';
        expect(timed(() => parseXml(`<x ${spaced}/>`), 500).attrs).toEqual({});
        const noValue = 'a=' + ' '.repeat(160_000);
        expect(timed(() => parseXml(`<x ${noValue}/>`), 500).attrs).toEqual({});
        const many = 'a:b.c-d '.repeat(20_000);
        expect(timed(() => parseXml(`<x ${many}/>`), 500).attrs).toEqual({});
        const dots = 'a.'.repeat(80_000);
        expect(timed(() => parseXml(`<x ${dots}/>`), 500).attrs).toEqual({});
    });

    it('reads ordinary attributes the same as before', () => {
        const node = parseXml(
            `<t a="1" b='two' c=three d = "four" e="5"f="6" xlink:href="#x" g.h-i:j="k&amp;l" lone x=""/>`,
        );
        expect(node.attrs).toEqual({
            a: '1', b: 'two', c: 'three', d: 'four', e: '5', f: '6',
            'xlink:href': '#x', 'g.h-i:j': 'k&l', x: '',
        });
    });

    it('finds an attribute after a long name that has no value', () => {
        const node = parseXml('<t ' + 'n'.repeat(5000) + ' k="v"/>');
        expect(node.attrs).toEqual({ k: 'v' });
    });
});
