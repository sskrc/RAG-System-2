import { describe, expect, it } from 'vitest';
import { isWebPublishable } from '@rag-system/ui-kit/utils/fileUtils';

describe('isWebPublishable (PA-320)', () => {
    it('offers publishing for HTML and folders only', () => {
        expect(isWebPublishable({ name: 'index.html' })).toBe(true);
        expect(isWebPublishable({ name: 'Page.HTM' })).toBe(true);
        expect(isWebPublishable({ name: 'site', kind: 'Directory' })).toBe(true);
        // A published page serves .tsx as a download, not a page.
        expect(isWebPublishable({ name: 'App.tsx' })).toBe(false);
        expect(isWebPublishable({ name: 'notes.md' })).toBe(false);
    });
});
