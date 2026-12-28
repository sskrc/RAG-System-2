// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../../types';
import type { ChatFileRow } from '../chatFilesApi';

// chat-files-view-2026-12-15.md: every conversation's files on a page of their own, drawn by the
// explorer's list, chosen by where they came from and which conversation, read again when a
// conversation changes on any screen.

vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
    const i18n = { language: 'ja' };
    return { useTranslation: () => ({ t, i18n }), initReactI18next: { type: '3rdParty', init: () => undefined } };
});

const drawn = vi.hoisted(() => ({ list: [] as Inode[][], grid: [] as Inode[][] }));
vi.mock('../../FileExplorer/Components/FileList', () => ({
    FileList: ({ files, onFileDoubleClick }: { files: Inode[]; onFileDoubleClick: (file: Inode) => void }) => {
        drawn.list.push(files);
        return <ul>{files.map((file) => <li key={file.id}><button type="button" onDoubleClick={() => onFileDoubleClick(file)}>{file.name}</button></li>)}</ul>;
    },
}));
vi.mock('../../FileExplorer/Components/FileGrid', () => ({
    FileGrid: ({ files }: { files: Inode[] }) => {
        drawn.grid.push(files);
        return null;
    },
}));
vi.mock('../../FileExplorer/LazyPreviewOverlay', () => ({
    default: ({ filename, detachedFile }: { filename: string; detachedFile: { url: string } }) => <div data-testid="preview" data-url={detachedFile.url}>{filename}</div>,
}));
vi.mock('../../common/PathPickerModal', () => ({ default: () => null }));

const fetched = vi.hoisted(() => ({ rows: [] as ChatFileRow[], calls: 0 }));
vi.mock('../chatFilesApi', async (original) => ({
    ...(await original<typeof import('../chatFilesApi')>()),
    fetchChatFiles: async () => {
        fetched.calls += 1;
        return { files: fetched.rows, more: false };
    },
}));

const news = vi.hoisted(() => ({ listeners: [] as Array<{ onItem: (item: unknown) => void; onResync: () => void }> }));
vi.mock('../../../lib/userNews', () => ({
    watchUserNews: (listener: { onItem: (item: unknown) => void; onResync: () => void }) => {
        news.listeners.push(listener);
        return () => {
            news.listeners = news.listeners.filter((one) => one !== listener);
        };
    },
}));

import ChatFilesView from '../ChatFilesView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, name: string, origin: ChatFileRow['origin'], session: string, at: number): ChatFileRow => ({
    id, session_id: session, session_title: `title-${session}`, name, mime: name.endsWith('.png') ? 'image/png' : 'text/plain',
    kind: 'document', size: 3, created_at: at, origin,
});

let host: HTMLElement;
let root: Root;

const shownNames = () => [...host.querySelectorAll('li')].map((item) => item.textContent);
const settle = async () => {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

beforeEach(() => {
    drawn.list = [];
    drawn.grid = [];
    fetched.calls = 0;
    fetched.rows = [
        row('a', 'old.txt', 'uploaded', 's1', 100),
        row('b', 'chart.png', 'generated', 's1', 300),
        row('c', 'notes.txt', 'uploaded', 's2', 200),
    ];
    window.history.replaceState(null, '', '/chat?view=files');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
});

const mount = async (props: Partial<React.ComponentProps<typeof ChatFilesView>> = {}) => {
    await act(async () => root.render(<ChatFilesView onClose={() => {}} onOpenSession={() => {}} {...props} />));
    await settle();
};

describe('the conversation files page', () => {
    it('lists every conversation\'s files, newest first', async () => {
        await mount();
        expect(shownNames()).toEqual(['chart.png', 'notes.txt', 'old.txt']);
    });

    it('says the files go with their conversation, once there are any (feature-gaps-2026-12-28.md)', async () => {
        await mount();
        expect(host.textContent).toContain('chatFiles.withConversation');
    });

    it('says nothing of it while there are none', async () => {
        fetched.rows = [];
        await mount();
        expect(host.textContent).not.toContain('chatFiles.withConversation');
    });

    it('shows what was uploaded or what was made apart, and one conversation\'s, as the address says', async () => {
        window.history.replaceState(null, '', '/chat?view=files&from=uploaded');
        await mount();
        expect(shownNames()).toEqual(['notes.txt', 'old.txt']);
        const generated = [...host.querySelectorAll('button')].find((button) => button.textContent === 'chatFiles.origin.generated')!;
        await act(async () => generated.click());
        expect(window.location.search).toContain('from=generated');
        expect(shownNames()).toEqual(['chart.png']);
        const select = host.querySelector('select')!;
        await act(async () => {
            select.value = 's2';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(window.location.search).toContain('chat=s2');
        expect(shownNames()).toEqual([]);
    });

    it('puts the oldest first when asked', async () => {
        await mount();
        const oldest = [...host.querySelectorAll('button')].find((button) => button.textContent === 'chatFiles.order.oldest')!;
        await act(async () => oldest.click());
        expect(shownNames()).toEqual(['old.txt', 'notes.txt', 'chart.png']);
    });

    it('opens a file through its own conversation', async () => {
        await mount();
        const notes = [...host.querySelectorAll('li button')].find((button) => button.textContent === 'notes.txt')!;
        await act(async () => notes.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
        const preview = host.querySelector('[data-testid="preview"]')!;
        expect(preview.textContent).toBe('notes.txt');
        expect(preview.getAttribute('data-url')).toContain('/ai/chat/sessions/s2/attachments/c');
    });

    it('reads the list again when a conversation changes on any screen, once the changes stop', async () => {
        await mount();
        expect(fetched.calls).toBe(1);
        vi.useFakeTimers();
        fetched.rows = [...fetched.rows, row('d', 'new.png', 'generated', 's2', 400)];
        act(() => {
            news.listeners.forEach((listener) => listener.onItem({ type: 'chat', session_id: 's2', change: 'turn_started' }));
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        expect(fetched.calls).toBe(1);
        act(() => {
            news.listeners.forEach((listener) => listener.onItem({ type: 'chat', session_id: 's2', change: 'messages' }));
            news.listeners.forEach((listener) => listener.onItem({ type: 'chat', session_id: 's2', change: 'turn_ended' }));
        });
        await act(async () => {
            vi.advanceTimersByTime(1000);
        });
        vi.useRealTimers();
        await settle();
        expect(fetched.calls).toBe(2);
        expect(shownNames()[0]).toBe('new.png');
    });
});
