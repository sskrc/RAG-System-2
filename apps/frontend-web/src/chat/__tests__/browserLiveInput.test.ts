import { describe, expect, it } from 'vitest';
import { markedArea, modifiersOf, pagePoint, sentAsKey, viewPoint } from '../browserLiveInput';

describe('the live view of the browser', () => {
    it('counts the modifier keys as CDP does', () => {
        expect(modifiersOf({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(1);
        expect(modifiersOf({ altKey: false, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(2 | 4 | 8);
    });

    it('sends the keys that type nothing as keys, and leaves typing (and a paste) to the text', () => {
        for (const key of ['Enter', 'Backspace', 'ArrowLeft', 'Tab', 'Escape']) expect(sentAsKey({ key, ctrlKey: false, metaKey: false }), key).toBe(true);
        for (const key of ['a', 'あ', ' ', 'Process', 'Unidentified', 'Dead']) expect(sentAsKey({ key, ctrlKey: false, metaKey: false }), key).toBe(false);
        expect(sentAsKey({ key: 'a', ctrlKey: true, metaKey: false }), 'a shortcut').toBe(true);
        expect(sentAsKey({ key: 'v', ctrlKey: true, metaKey: false }), 'a paste comes as text').toBe(false);
    });

    it('finds a point of the view on the page drawn whole and centred in it', () => {
        // A 1000x800 page in a 500x500 box: drawn 500x400, 50 from the top.
        expect(pagePoint({ x: 250, y: 250 }, { width: 500, height: 500 }, { width: 1000, height: 800 })).toEqual({ x: 500, y: 400 });
        expect(pagePoint({ x: 0, y: 50 }, { width: 500, height: 500 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0 });
        expect(pagePoint({ x: 600, y: 10 }, { width: 500, height: 500 }, { width: 1000, height: 800 }), 'held to the page').toEqual({ x: 1000, y: 0 });
        expect(pagePoint({ x: 1, y: 1 }, { width: 0, height: 0 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0 });
    });

    it('draws a point of the page where pagePoint would find it', () => {
        const box = { width: 500, height: 500 };
        const page = { width: 1000, height: 800 };
        expect(viewPoint({ x: 500, y: 400 }, box, page)).toEqual({ x: 250, y: 250, scale: 0.5 });
        const back = viewPoint({ x: 120, y: 60 }, box, page);
        expect(pagePoint(back, box, page)).toEqual({ x: 120, y: 60 });
    });

    it("takes a box drawn on the view to the frame's own pixels, held to the frame", () => {
        // A 2000x1600 frame in a 500x500 view: drawn 500x400 (a quarter), 50 from the top.
        const view = { width: 500, height: 500 };
        const bitmap = { width: 2000, height: 1600 };
        expect(markedArea({ x0: 100, y0: 150, x1: 200, y1: 250 }, view, bitmap)).toEqual({ x: 400, y: 400, width: 400, height: 400 });
        expect(markedArea({ x0: 200, y0: 250, x1: 100, y1: 150 }, view, bitmap), 'drawn the other way').toEqual({ x: 400, y: 400, width: 400, height: 400 });
        expect(markedArea({ x0: 400, y0: 0, x1: 600, y1: 100 }, view, bitmap), 'held to the frame').toEqual({ x: 1600, y: 0, width: 400, height: 200 });
        expect(markedArea({ x0: 10, y0: 0, x1: 100, y1: 40 }, view, bitmap), 'only above the frame').toBeNull();
    });
});
