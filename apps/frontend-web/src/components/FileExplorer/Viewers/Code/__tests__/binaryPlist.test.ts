import { describe, expect, it } from 'vitest';
import { MAX_PLIST_NODES, PLIST_CYCLE, PLIST_TRUNCATED, parseBinaryPlist } from '../binaryPlist';

/**
 * A bplist00 file from raw object encodings: objects in order, a 2-byte offset
 * table, and a trailer whose fields can be overridden to lie.
 */
function bplist(objects: number[][], trailer: Partial<{
    offsetSize: number; refSize: number; numObjects: bigint; top: bigint; tableOffset: bigint;
}> = {}): ArrayBuffer {
    const header = [...'bplist00'].map(c => c.charCodeAt(0));
    const body: number[] = [...header];
    const offsets: number[] = [];
    for (const o of objects) { offsets.push(body.length); body.push(...o); }
    const tableOffset = body.length;
    for (const off of offsets) body.push(off >> 8, off & 0xff);
    const out = new Uint8Array(body.length + 32);
    out.set(body);
    const view = new DataView(out.buffer);
    const t = body.length;
    view.setUint8(t + 6, trailer.offsetSize ?? 2);
    view.setUint8(t + 7, trailer.refSize ?? 1);
    view.setBigUint64(t + 8, trailer.numObjects ?? BigInt(objects.length));
    view.setBigUint64(t + 16, trailer.top ?? 0n);
    view.setBigUint64(t + 24, trailer.tableOffset ?? BigInt(tableOffset));
    return out.buffer;
}

const ascii = (s: string) => [0x50 | s.length, ...[...s].map(c => c.charCodeAt(0))];
/** An array of 1-byte refs (up to 14 entries). */
const array = (...refs: number[]) => [0xa0 | refs.length, ...refs];

describe('parseBinaryPlist', () => {
    it('reads a small dictionary', () => {
        // 0: dict { 1: 2, 3: 4 }
        const buf = bplist([
            [0xd2, 1, 3, 2, 4],
            ascii('name'),
            ascii('demo'),
            ascii('count'),
            [0x10, 7],
        ]);
        expect(parseBinaryPlist(buf)).toEqual({ name: 'demo', count: 7 });
    });

    it('refuses an object count the offset table cannot hold, instead of looping over it', () => {
        // The finding: numObjects = 2^53 made the table loop push NaN until
        // the tab ran out of memory.
        const buf = bplist([ascii('x')], { numObjects: 2n ** 53n });
        const started = Date.now();
        expect(() => parseBinaryPlist(buf)).toThrow(/offset table/);
        expect(Date.now() - started).toBeLessThan(100);
    });

    it('refuses bad trailer sizes and a missing top object', () => {
        expect(() => parseBinaryPlist(bplist([ascii('x')], { offsetSize: 0 }))).toThrow(/integer sizes/);
        expect(() => parseBinaryPlist(bplist([ascii('x')], { refSize: 200 }))).toThrow(/integer sizes/);
        expect(() => parseBinaryPlist(bplist([ascii('x')], { top: 5n }))).toThrow(/top object/);
        expect(() => parseBinaryPlist(bplist([ascii('x')], { tableOffset: 2n ** 60n }))).toThrow(/offset table/);
    });

    it('marks an array that contains itself instead of recursing', () => {
        // 0: [0, 1]  1: "leaf"
        const value = parseBinaryPlist(bplist([array(0, 1), ascii('leaf')]));
        expect(value).toEqual([PLIST_CYCLE, 'leaf']);
    });

    it('keeps a child shared by two parents, which is not a cycle', () => {
        // 0: [1, 1]  1: "shared"
        expect(parseBinaryPlist(bplist([array(1, 1), ascii('shared')]))).toEqual(['shared', 'shared']);
    });

    it('stops a DAG that doubles at every level at the node ceiling, fast', () => {
        // Object i is [i+1, i+1]; forty levels would be 2^40 nodes.
        const levels = 40;
        const objects: number[][] = [];
        for (let i = 0; i < levels; i++) objects.push(array(i + 1, i + 1));
        objects.push(ascii('leaf'));
        const started = Date.now();
        const value = parseBinaryPlist(bplist(objects));
        expect(Date.now() - started).toBeLessThan(5000);

        let nodes = 0;
        let truncated = false;
        const walk = (v: unknown) => {
            nodes++;
            if (v === PLIST_TRUNCATED) truncated = true;
            if (Array.isArray(v)) v.forEach(walk);
        };
        walk(value);
        expect(truncated).toBe(true);
        expect(nodes).toBeLessThanOrEqual(MAX_PLIST_NODES * 2 + 2);
    });

    it('does not read an array length past the end of the objects', () => {
        // Array with an extended length of 0x7fffffff but no refs after it.
        const buf = bplist([[0xaf, 0x12, 0x7f, 0xff, 0xff, 0xff]]);
        expect(parseBinaryPlist(buf)).toEqual([]);
    });
});
