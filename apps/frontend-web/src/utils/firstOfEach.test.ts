import { describe, expect, it } from 'vitest';
import { firstOfEach } from './firstOfEach';

describe('firstOfEach (Issue #43)', () => {
    it('keeps the first object under each key, in order', () => {
        const first = { id: 1, name: 'first' };
        const other = { id: 2, name: 'other' };
        const kept = firstOfEach([first, other, { id: 1, name: 'again' }], (item) => item.id);
        expect(kept).toHaveLength(2);
        expect(kept[0]).toBe(first);
        expect(kept[1]).toBe(other);
        expect(firstOfEach([], (item) => item)).toEqual([]);
    });

    it('asks each item for its key once, however many there are', () => {
        const items = Array.from({ length: 10_000 }, (_, id) => ({ id }));
        let asked = 0;
        expect(firstOfEach(items, (item) => { asked += 1; return item.id; })).toEqual(items);
        expect(asked).toBe(items.length);
    });
});
