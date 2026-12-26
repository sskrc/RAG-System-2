// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../../lib/api';
import { forgetWebmSounds } from '../../FileExplorer/utils/webmSound';

// chat-files-view-2026-12-15.md: the page's rows are no explorer files (their ids are their place
// in the list, their uuid at most the attachment's). Drawn by the explorer's own list and grid,
// they must ask for nothing but the list and the conversations' attachments: an owner's route
// asked with a made-up uuid would be refused, and a refusal sends the user to the sign-in page.

vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
    const i18n = { language: 'ja' };
    return { useTranslation: () => ({ t, i18n }), initReactI18next: { type: '3rdParty', init: () => undefined } };
});
vi.mock('../../../lib/userNews', () => ({ watchUserNews: () => () => {} }));

import ChatFilesView from '../ChatFilesView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

const files = [
    { id: 'pic', session_id: 's1', session_title: 'a', name: 'chart.png', mime: 'image/png', kind: 'image', size: 3, created_at: 300, origin: 'generated' },
    { id: 'doc', session_id: 's1', session_title: 'a', name: 'notes.txt', mime: 'text/plain', kind: 'document', size: 3, created_at: 200, origin: 'uploaded' },
    { id: 'rec', session_id: 's2', session_title: 'b', name: 'voice.webm', mime: 'audio/webm', kind: 'audio', size: 3, created_at: 100, origin: 'uploaded' },
];

let host: HTMLElement;
let root: Root;
let asked: string[];
const ownAdapter = apiClient.defaults.adapter;

beforeEach(() => {
    forgetWebmSounds();
    asked = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        if (url.includes('/ai/chat/files')) {
            return new Response(JSON.stringify({ files, next: null }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(new Uint8Array(16), { status: 206 });
    }));
    // Every axios call (the list) comes here too, as does every fetch (a head read).
    apiClient.defaults.adapter = async (config) => {
        const url = config.url ?? '';
        asked.push(url);
        if (url.includes('/ai/chat/files')) {
            return { data: { files, next: null }, status: 200, statusText: 'OK', headers: {}, config };
        }
        return { data: '', status: 404, statusText: 'Not Found', headers: {}, config };
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    apiClient.defaults.adapter = ownAdapter;
});

const draw = async (address: string) => {
    window.history.replaceState(null, '', address);
    await act(async () => root.render(<ChatFilesView onClose={() => {}} onOpenSession={() => {}} />));
    for (let turn = 0; turn < 5; turn += 1) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
};

const onlyOwnRoutes = () => {
    const pictures = [...host.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '').filter(Boolean);
    for (const url of [...asked, ...pictures]) {
        expect(url).toMatch(/\/api\/fs\/ai\/chat\/(files|sessions\/s[12]\/attachments\/(pic|doc|rec))/);
    }
};

describe('the conversation files page, drawn by the explorer\'s own parts', () => {
    it('lists the files and asks only for the list and the attachments', async () => {
        await draw('/chat?view=files');
        for (const name of ['chart.png', 'notes.txt', 'voice.webm']) expect(host.textContent).toContain(name);
        expect(asked.some((url) => url.includes('/ai/chat/files'))).toBe(true);
        // The recording's head is read through its conversation, and the picture shows its lighter self.
        expect(asked.some((url) => url.endsWith('/sessions/s2/attachments/rec'))).toBe(true);
        expect([...host.querySelectorAll('img')].some((img) => img.getAttribute('src')?.endsWith('/sessions/s1/attachments/pic?preview=1'))).toBe(true);
        onlyOwnRoutes();
    });

    it('draws the grid the same way', async () => {
        await draw('/chat?view=files&as=grid');
        for (const name of ['chart.png', 'notes.txt', 'voice.webm']) expect(host.textContent).toContain(name);
        onlyOwnRoutes();
    });
});
