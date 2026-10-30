// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { beginRowDrag, draggedRowInos, isRowDragOnRecord, resetRowDragForTest } from '../internalRowDrag';

// SE-49 left one gap: a row taken out of the DOM while it was dragged never
// sends dragend, and the record stayed until the next dragstart, drop or blur
// (47e). The first pointer activity after the drag ends it.

const transfer = () => {
    const data = new Map<string, string>();
    return {
        get types() { return Array.from(data.keys()); },
        setData: (type: string, value: string) => { data.set(type, value); },
        getData: (type: string) => data.get(type) ?? '',
    } as unknown as DataTransfer;
};

const pointer = (type: string, buttons: number) => {
    const event = new MouseEvent(type, { buttons, bubbles: true });
    document.body.dispatchEvent(event);
};

afterEach(resetRowDragForTest);

describe('the record of a row drag whose dragend never came', () => {
    it('stays while the drag runs, even if a pointer event with a button down arrives', () => {
        const dt = transfer();
        beginRowDrag([1, 2], dt);
        pointer('pointermove', 1);
        expect(isRowDragOnRecord(dt)).toBe(true);
        expect(draggedRowInos(dt)).toEqual([1, 2]);
    });

    it('ends at the first pointer move with no button down', () => {
        const dt = transfer();
        beginRowDrag([1, 2], dt);
        pointer('pointermove', 0);
        expect(isRowDragOnRecord(dt)).toBe(false);
        expect(draggedRowInos(dt)).toEqual([]);
    });

    it('ends at a pointer press', () => {
        const dt = transfer();
        beginRowDrag([3], dt);
        pointer('pointerdown', 1);
        expect(draggedRowInos(dt)).toEqual([]);
    });

    it('still ends at dragend', () => {
        const dt = transfer();
        beginRowDrag([3], dt);
        window.dispatchEvent(new Event('dragend'));
        expect(draggedRowInos(dt)).toEqual([]);
    });
});
