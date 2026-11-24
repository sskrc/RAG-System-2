// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useContentUrl, useFileUrls } from '../ShareContext';
import { ShareProvider } from '../ShareProvider';
import type { DetachedSource } from '../ShareContext';

// chat-attachment-viewer-2026-11-24.md: a file outside the explorer (a
// conversation's) is read at the URL its owner gave, under the key the preview
// names it by; every other file is read as before.
describe('a detached file', () => {
    const DETACHED: DetachedSource = { key: 'detached:a-1', url: '/api/fs/ai/chat/sessions/s/attachments/a-1' };
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    /** What `read` returns, rendered under `detached` (none: no provider). */
    const urlOf = (read: () => string, detached?: DetachedSource) => {
        const Probe = () => <span>{read()}</span>;
        act(() => root.render(detached ? <ShareProvider detached={detached}><Probe /></ShareProvider> : <Probe />));
        return container.textContent;
    };

    it('is read at its own URL', () => {
        expect(urlOf(() => useContentUrl('detached:a-1'), DETACHED)).toBe(DETACHED.url);
    });

    it('leaves the files of the explorer as they are', () => {
        expect(urlOf(() => useFileUrls({ shareToken: 'tok' }).contentUrl('f-1'), DETACHED)).toBe('/api/v1/public/shares/tok/files/f-1');
        expect(urlOf(() => useContentUrl('f-1'))).toBe('/api/fs/files/f-1');
    });
});
