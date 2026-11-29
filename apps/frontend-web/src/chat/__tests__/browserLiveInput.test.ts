import { describe, expect, it } from 'vitest';
import { modifiersOf, pagePoint, sentAsKey, viewPoint } from '../browserLiveInput';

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
});
