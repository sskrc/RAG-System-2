// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.fn<(url: string) => Promise<unknown>>();
vi.mock('react-i18next', async (importOriginal) => {
    const t = (key: string) => key;
    return { ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});
vi.mock('../../../lib/api/client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/api/client')>();
    return { ...actual, apiClient: { get: (url: string) => get(url) } };
});

const { default: FullPreviewOverlay } = await import('../FullPreviewOverlay');

let host: HTMLDivElement;
let root: Root;
let listing: () => Promise<unknown>;

beforeEach(() => {
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    get.mockReset().mockImplementation(async (url) => {
        if (url.includes('/archive/contents')) return listing();
        if (url.includes('/metadata/rich')) return { data: { state: 'none' } };
        return { data: {} };
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});
const open = async () => {
    await act(async () => root.render(<FullPreviewOverlay fileUuid="u-1" filename="a.tar.gz" shareToken="t" note="until then" onClose={() => {}} />));
};
/** The viewer is a chunk of its own, which may take a while to come in. */
const shows = (text: string) => vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.body.textContent).toContain(text);
}, { timeout: 10_000 });

vi.setConfig({ testTimeout: 15_000 });

// feature-gaps-2026-12-28.md 69
describe('the listing of an archive', () => {
    it('that failed is an error, not an empty archive', async () => {
        listing = () => Promise.reject(new Error('down'));
        await open();
        await shows('preview.archive.listFailed');
        expect(document.body.textContent).not.toContain('preview.archive.emptyArchive');
    });

    it('that was cut short says so', async () => {
        listing = async () => ({ data: { entries: [{ name: 'a.txt', size: 1, is_dir: false, last_modified: null }], truncated: true } });
        await open();
        await shows('a.txt');
        await shows('preview.archive.truncated');
        // What the page says of the file goes in the header (row 21).
        expect(document.body.querySelector('.full-preview-meta')?.textContent).toContain('until then');
    });

    it('that is whole does not', async () => {
        listing = async () => ({ data: { entries: [], truncated: false } });
        await open();
        await shows('preview.archive.emptyArchive');
        expect(document.body.textContent).not.toContain('preview.archive.truncated');
    });
});
