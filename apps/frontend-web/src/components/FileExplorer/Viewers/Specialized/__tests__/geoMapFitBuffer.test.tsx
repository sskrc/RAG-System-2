// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// security-review-2026-10-12.md SE-45: importFit hands its buffer to the
// worker, so the buffer is detached on the page. A GeoMapPreview given the
// bytes of a .fit as `initialData` must parse a copy: the prop is the caller's,
// and the effect runs on it again (a new filename, the dev double run).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const imports = vi.hoisted(() => ({ buffers: [] as ArrayBuffer[], failed: 0 }));
vi.mock('../fitImport', () => ({
    importFit: async (buffer: ArrayBuffer) => {
        imports.buffers.push(buffer);
        // What postMessage(…, [buffer]) does to it.
        try {
            structuredClone(buffer, { transfer: [buffer] });
        } catch {
            imports.failed += 1;
            throw new Error('detached');
        }
        return { recordCount: 1, points: [{ lat: 35, lon: 139, alt: null, time: null }], sessions: [] };
    },
}));
vi.mock('../../../../../config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../config')>();
    return { ...actual, useExternalService: () => ({ available: true, loading: false }) };
});

import GeoMapPreview from '../GeoMapPreview';

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    imports.buffers = [];
    imports.failed = 0;
});

describe('GeoMapPreview with the bytes of a .fit', () => {
    it('parses a copy, so the caller\'s buffer is whole and a second parse of it works', async () => {
        const initialData = new Uint8Array([1, 2, 3, 4]).buffer;
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        for (const filename of ['a.fit', 'b.fit']) {
            await act(async () => {
                root.render(<GeoMapPreview filename={filename} initialData={initialData} />);
            });
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 20));
            });
        }
        expect(imports.buffers).toHaveLength(2);
        expect(imports.buffers.every((buffer) => buffer !== initialData)).toBe(true);
        expect(initialData.byteLength).toBe(4);
        expect(imports.failed).toBe(0);
        act(() => root.unmount());
    });
});
