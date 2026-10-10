import { describe, expect, it } from 'vitest';
import { sanitizeExcalidrawScene } from '../excalidrawScene';

// security-review-2026-10-10.md SD-83: an iframe element is HTML in a srcdoc,
// an embeddable is a page elsewhere, and a file's dataURL is an image URL.

const rect = { type: 'rectangle', id: 'r1', x: 0, y: 0 };
const image = { type: 'image', id: 'i1', fileId: 'f1' };

describe('sanitizeExcalidrawScene', () => {
    it('drops the elements that load HTML or a page, whatever the case', () => {
        const { elements } = sanitizeExcalidrawScene({
            elements: [
                rect,
                { type: 'iframe', id: 'a', customData: { generationData: { status: 'done', html: '<img src="https://t.example/p.png">' } } },
                { type: 'embeddable', id: 'b', link: 'https://www.youtube.com/embed/x' },
                { type: 'Embeddable', id: 'c' },
                image,
            ],
        });
        expect(elements).toEqual([rect, image]);
    });

    it('drops what is not an element', () => {
        expect(sanitizeExcalidrawScene({ elements: [rect, null, 'x', 3, [rect]] }).elements).toEqual([rect]);
    });

    it('keeps a file only when its bytes are in the data URL', () => {
        const png = { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA', created: 1 };
        const svg = { id: 'f2', mimeType: 'image/svg+xml', dataURL: 'data:image/svg+xml;base64,AAAA', created: 1 };
        const { files } = sanitizeExcalidrawScene({
            elements: [],
            files: {
                f1: png,
                f2: svg,
                f3: { id: 'f3', mimeType: 'image/png', dataURL: 'https://t.example/p.png' },
                f4: { id: 'f4', mimeType: 'image/png', dataURL: '//t.example/p.png' },
                f5: { id: 'f5', mimeType: 'image/png', dataURL: '/api/auth/logout' },
                f6: { id: 'f6', mimeType: 'image/png', dataURL: 'blob:https://t.example/x' },
                f7: { id: 'f7', mimeType: 'text/html', dataURL: 'data:text/html;base64,AAAA' },
                f8: { id: 'f8', mimeType: 'image/png', dataURL: 'javascript:alert(1)' },
                f9: { id: 'f9', mimeType: 'image/png' },
                f10: null,
                f11: 'data:image/png;base64,AAAA',
            },
        });
        expect(Object.keys(files)).toEqual(['f1', 'f2']);
        expect(files.f1).toBe(png);
    });

    it('copes with a scene that has no files or a files that is not an object', () => {
        expect(sanitizeExcalidrawScene({ elements: [rect] })).toEqual({ elements: [rect], files: {} });
        expect(sanitizeExcalidrawScene({ elements: [rect], files: [] as never })).toEqual({ elements: [rect], files: {} });
        expect(sanitizeExcalidrawScene({ elements: [rect], files: 'x' as never })).toEqual({ elements: [rect], files: {} });
    });
});
