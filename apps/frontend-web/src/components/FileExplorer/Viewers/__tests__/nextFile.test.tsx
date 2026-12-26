// @vitest-environment jsdom
import { act, type FC, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// project-review-fixes-2026-12-26.md: the host keeps a viewer mounted from one file to the next. The
// answer for the file before must not appear under the next one, and neither may its error.

interface Request { url: string; signal: AbortSignal; resolve: (body: string) => void; reject: (error: unknown) => void }
const requests: Request[] = [];
const decoded: string[] = [];

vi.mock('../../../../lib/api', async (importOriginal) => {
    const ask = (url: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => { requests.push({ url, signal, resolve, reject }); });
    return {
        ...(await importOriginal<typeof import('../../../../lib/api')>()),
        apiFetch: async (url: string, init: { signal: AbortSignal }) => {
            const body = await ask(url, init.signal);
            return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
        },
        apiClient: { get: async (url: string, config: { signal: AbortSignal }) => ({ data: await ask(url, config.signal) }) },
    };
});
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('@monaco-editor/react', () => ({ default: () => null }));
vi.mock('../../../../lib/monacoLoader', () => ({}));
vi.mock('../../../Markdown/GrowiMarkdownPreview', () => ({ default: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock('../Image/LayeredImageShell', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../Image/LayerTree', () => ({ default: ({ nodes }: { nodes: { name?: string }[] }) => <p>{nodes.map((node) => node.name).join()}</p> }));
vi.mock('ag-psd', () => ({
    readPsd: (name: string) => {
        decoded.push(name);
        return { width: 1, height: 1, children: [{ name }] };
    },
}));
vi.mock('@theprogrammingiantpanda/xcfreader/browser', () => ({
    XCFParser: {
        parseBuffer: (name: string) => {
            decoded.push(name);
            return { width: 1, height: 1, layers: [], groupLayers: { children: [{ layer: { name, isVisible: true, isGroup: false }, children: [] }] } };
        },
    },
}));

import IpynbPreview from '../Code/IpynbPreview';
import PsdPreview from '../Image/PsdPreview';
import XcfPreview from '../Image/XcfPreview';
import UrlPreview from '../Specialized/UrlPreview';

type Viewer = FC<{ fileUuid: string; filename: string }>;
const plain = (name: string) => name;
const cases: [string, Viewer, (name: string) => string][] = [
    ['PSD', PsdPreview, plain],
    ['XCF', XcfPreview, plain],
    ['notebook', IpynbPreview, (name) => JSON.stringify({ cells: [{ cell_type: 'markdown', source: name }] })],
    ['.url', UrlPreview, (name) => `[InternetShortcut]\nURL=https://${name}.example/`],
];

describe.each(cases)('%s viewer, on the next file', (_label, Component, body) => {
    let container: HTMLDivElement;
    let root: Root;
    const show = (fileUuid: string) => act(async () => root.render(<Component fileUuid={fileUuid} filename="file" />));
    const requestFor = (fileUuid: string) => requests.find((request) => request.url.includes(fileUuid))!;

    beforeEach(() => {
        requests.length = 0;
        decoded.length = 0;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        // jsdom has no canvas; the pictures are not what is looked at here.
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        container = document.createElement('div');
        root = createRoot(container);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
    });

    it('shows the next file even when the one before answers last', async () => {
        await show('uuid-a');
        await show('uuid-b');
        expect(requestFor('uuid-a').signal.aborted).toBe(true);
        await act(async () => requestFor('uuid-b').resolve(body('second')));
        await act(async () => requestFor('uuid-a').resolve(body('first')));
        expect(container.textContent).toContain('second');
        expect(container.textContent).not.toContain('first');
        expect(decoded).not.toContain('first');
    });

    it('starts the next file without the error of the one before', async () => {
        await show('uuid-a');
        await act(async () => requestFor('uuid-a').reject(new Error('broken')));
        await show('uuid-b');
        await act(async () => requestFor('uuid-b').resolve(body('second')));
        expect(container.textContent).toContain('second');
        expect(container.textContent).not.toContain('broken');
    });

    it('stops the read when it closes', async () => {
        await show('uuid-a');
        await act(async () => root.render(null));
        expect(requestFor('uuid-a').signal.aborted).toBe(true);
    });
});
