// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { pageSizeOf, paperSizeOf, sheetWidthOf } from '../designPaper';

// design-canvas-paper-and-preview-2026-11-23.md P1: the paper a design is made for.
describe('the paper of a design', () => {
    it('reads the named sizes, turned for landscape', () => {
        expect(paperSizeOf('A4')).toEqual({ width: 794, height: 1123 });
        expect(paperSizeOf('a4 portrait')).toEqual({ width: 794, height: 1123 });
        expect(paperSizeOf('A4 landscape')).toEqual({ width: 1123, height: 794 });
        expect(paperSizeOf('landscape letter')).toEqual({ width: 1056, height: 816 });
    });

    it('reads lengths, one for a square', () => {
        expect(paperSizeOf('210mm 297mm')).toEqual({ width: 794, height: 1123 });
        expect(paperSizeOf('100mm')).toEqual({ width: 378, height: 378 });
        expect(paperSizeOf('8.5in 11in')).toEqual({ width: 816, height: 1056 });
        expect(paperSizeOf('1280px 720px')).toEqual({ width: 1280, height: 720 });
    });

    it('has no size for auto, a bare turn or what it cannot read', () => {
        expect(paperSizeOf('auto')).toBeNull();
        expect(paperSizeOf('landscape')).toBeNull();
        expect(paperSizeOf('huge')).toBeNull();
        expect(paperSizeOf('0mm 10mm')).toBeNull();
    });

    it('finds the first @page that names a size', () => {
        const html = '<style>@page :first { margin: 0 } @page { size: A4; margin: 0 } body { color: red }</style>';
        expect(pageSizeOf(html)).toEqual({ width: 794, height: 1123 });
        expect(pageSizeOf('<style>@media print { @page { size: A5 landscape !important } }</style>')).toEqual({ width: 794, height: 559 });
        expect(pageSizeOf('<style>body { size: A4 }</style>')).toBeNull();
        expect(pageSizeOf('<p>no style</p>')).toBeNull();
    });
});

describe('the width of a running design\'s sheets', () => {
    it('is the widest sheet written on it, or none', () => {
        expect(sheetWidthOf('<section data-design-page style="width:210mm;height:297mm"></section><section data-design-page style="width: 300px"></section>')).toBe(794);
        expect(sheetWidthOf('<section data-design-page class="a4"></section>')).toBeNull();
        expect(sheetWidthOf('<section style="width:210mm"></section>')).toBeNull();
    });
});
