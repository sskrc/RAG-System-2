// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TextEditor from '../TextEditor';
import { apiUrl, routes } from '../../../../../lib/api';

// security-review-fixes-2026-10-12.md SE-8: the text inside a .gz is not a file of
// its own, so TextEditor takes the .gz as `assetBaseFileUuid`. GzipPreview
// passing it is tested in gzipPreviewAssetBase.test.tsx with the editor
// mocked; this is the other half, with the real TextEditor: that the base
// reaches the Markdown preview's resolver, and that an HTML document is still
// not embedded with the files beside it.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Monaco is not what is under test, and does not run in jsdom.
vi.mock('@monaco-editor/react', () => ({ default: () => null }));
vi.mock('../../../../../lib/monacoLoader', () => ({}));
vi.mock('../CollaborativeMonacoEditor', () => ({ default: () => null }));

const fetched = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../../../../../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../lib/api')>();
    return {
        ...actual,
        apiFetchOptional: async (url: string) => {
            fetched.urls.push(url);
            return null;
        },
    };
});

let host: HTMLDivElement | null = null;
beforeEach(() => {
    fetched.urls = [];
});
afterEach(() => {
    host?.remove();
    host = null;
});

const mount = async (props: Partial<React.ComponentProps<typeof TextEditor>> & { filename: string; value: string }) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(<TextEditor onChange={() => {}} readOnly {...props} />);
    });
    // The second tab of the toolbar is the preview.
    const tabs = host.querySelectorAll<HTMLButtonElement>('.ui-tab-btn');
    expect(tabs.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
        tabs[1].click();
    });
    // The preview is loaded on demand (editorPreviews.tsx).
    for (let i = 0; i < 50 && !host.querySelector('img'); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
    }
    return root;
};

const imageSources = () => Array.from(host!.querySelectorAll('img')).map((img) => img.getAttribute('src'));

describe('TextEditor with an assetBaseFileUuid', () => {
    it('resolves a relative image of a Markdown document against that file', async () => {
        const root = await mount({ filename: 'notes.md', value: '![a](pic.png)', assetBaseFileUuid: 'gz' });
        const sources = imageSources();
        expect(sources).toHaveLength(1);
        expect(sources[0]).toContain(apiUrl(routes.fileRelative, { uuid: 'gz' }));
        expect(sources[0]).toContain('pic.png');
        act(() => root.unmount());
    });

    it('resolves it through the share when it was opened from one', async () => {
        const root = await mount({ filename: 'notes.md', value: '![a](pic.png)', assetBaseFileUuid: 'gz', shareToken: 'tok' });
        const sources = imageSources();
        expect(sources).toHaveLength(1);
        expect(sources[0]).toContain(apiUrl(routes.fileRelative, { uuid: 'gz' }, { share: 'tok' }));
        expect(sources[0]).not.toContain(apiUrl(routes.fileRelative, { uuid: 'gz' }));
        act(() => root.unmount());
    });

    it('draws no image of the document\'s own when there is no base, and none of another host\'s', async () => {
        const root = await mount({
            filename: 'notes.md',
            value: '![a](pic.png)\n\n<img src="/\\\\other.test/a.png">\n\n<img src="\\\\\\\\other.test\\\\b.png">',
        });
        const html = host!.innerHTML;
        expect(html).not.toContain('other.test');
        expect(html).not.toContain('files/gz/relative');
        act(() => root.unmount());
    });

    it('does not embed the files beside an HTML document (a .html.gz never did)', async () => {
        const root = await mount({ filename: 'page.html', value: '<img src="pic.png">', assetBaseFileUuid: 'gz' });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 600));
        });
        expect(fetched.urls).toEqual([]);
        act(() => root.unmount());
    });

    it('embeds them for an HTML file of its own, as before', async () => {
        const root = await mount({ filename: 'page.html', value: '<img src="pic.png">', fileUuid: 'own' });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 600));
        });
        expect(fetched.urls.some((url) => url.includes('files/own/relative'))).toBe(true);
        act(() => root.unmount());
    });
});
