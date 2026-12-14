// @vitest-environment jsdom
import { act, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatSessionList from '../ChatSessionList';
import { ChatLayerContext, useChatLayer } from '../chatLayer';
import type { ChatSessionSummary } from '../chatSessionsApi';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import type { ChatHost } from '../chatHost';

// chat-files-view-2026-12-15.md: the list of conversations offers the app's page of every
// conversation's files when the host has one (`showFiles`), and nothing when it has none.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
});

const sessions: ChatSessionSummary[] = [{
    id: 's1', title: 'First', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: 0, preview: null, unread: false, writable_places: [],
}];

const Chat = ({ children }: { children: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return <div ref={box}><ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider></div>;
};

let mount: HTMLElement;
let root: Root;

beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    root = createRoot(mount);
});

afterEach(() => {
    act(() => root.unmount());
    mount.remove();
});

const draw = async (host: Partial<ChatHost>) => {
    await act(async () => root.render(
        <WithChatHost host={fakeChatHost(host)} transport={fakeChatTransport({ searchSessions: async () => [] })}>
            <Chat>
                <ChatSessionList
                    sessions={sessions}
                    activeId="s1"
                    open
                    onClose={() => undefined}
                    onSelect={() => undefined}
                    onNew={() => undefined}
                    onRename={() => undefined}
                    onTogglePin={() => undefined}
                    onDelete={() => undefined}
                />
            </Chat>
        </WithChatHost>,
    ));
};

const filesButton = () => [...document.querySelectorAll('button')].find((button) => ['ファイル', 'Files', 'chat.files.open'].includes(button.textContent ?? ''));

describe('the way to every conversation\'s files', () => {
    it('is in the list when the host has the page, and opens it', async () => {
        const showFiles = vi.fn();
        await draw({ showFiles });
        const button = filesButton();
        expect(button).toBeDefined();
        await act(async () => button!.click());
        expect(showFiles).toHaveBeenCalledTimes(1);
    });

    it('is not there when the host has none (a shared conversation\'s visitor)', async () => {
        await draw({});
        expect(filesButton()).toBeUndefined();
    });
});
