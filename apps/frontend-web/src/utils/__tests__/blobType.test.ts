import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPAQUE_BLOB_TYPE, rasterImageBlobType, svgDataUrl } from '../blobType';

// security-review-2026-10-06.md SR-40: a blob: URL opened in a tab is a
// document of the app's origin, so its type must never make it a page.

const viewer = (name: string) =>
    readFileSync(
        fileURLToPath(new URL(`../../components/FileExplorer/Viewers/Specialized/${name}`, import.meta.url)),
        'utf8',
    );

describe('blob types', () => {
    it('keeps raster image types', () => {
        expect(rasterImageBlobType('png')).toBe('image/png');
        expect(rasterImageBlobType('JPG')).toBe('image/jpeg');
        expect(rasterImageBlobType('webp')).toBe('image/webp');
    });

    it('gives anything that can be a page no type', () => {
        for (const ext of ['svg', 'html', 'htm', 'xhtml', 'xml', 'js', '']) {
            expect(rasterImageBlobType(ext), ext).toBe(OPAQUE_BLOB_TYPE);
        }
    });

    it('hands an SVG over as a data: URL', () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>日本</text></svg>';
        const url = svgDataUrl(new TextEncoder().encode(svg));
        expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true);
        const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
        expect(new TextDecoder().decode(bytes)).toBe(svg);
    });
});

describe('viewers that make blob: URLs of file bytes', () => {
    it('.eml attachments ignore the type the mail claims', () => {
        const source = viewer('EmailPreview.tsx');
        expect(source).not.toMatch(/type:\s*attachment\.mimeType/);
        expect(source).toMatch(/new Blob\(\[attachment\.content as BlobPart\], \{ type: OPAQUE_BLOB_TYPE \}\)/);
    });

    it('.gz never makes an image/svg+xml blob', () => {
        const source = viewer('GzipPreview.tsx');
        expect(source).not.toContain("'image/svg+xml'");
        expect(source).toContain('svgDataUrl(decompressed)');
    });
});
