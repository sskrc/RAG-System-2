// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatSessionDetail, ChatSessionSummary } from '../chatSessionsApi';
import { ChatTransportError } from '../chatTransport';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { useChatSessions, type UseChatSessions } from '../useChatSessions';

// The chat's tab opens the conversation its address names (`/chat/<id>`,
// chat-share-link-2026-11-22.md): one in the list, one older than the list's
// page (asked of the server and put in the list), and one the caller may not
// open, which is said and the chat opens as it would without.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = (id: string, messageCount: number): ChatSessionSummary => ({
    id, title: id, title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: messageCount, preview: null, unread: false, writable_places: [],
});

const server = (listed: ChatSessionSummary[], older: ChatSessionSummary[] = []) => {
    let made = 0;
    const transport = fakeChatTransport({
        listSessions: async () => listed,
        createSession: async () => {
            made += 1;
            return summary(`new-${made}`, 0);
        },
        fetchSession: async (id): Promise<ChatSessionDetail> => {
            const found = older.find((session) => session.id === id);
            if (!found) throw new ChatTransportError({ message: 'Chat session not found', status: 404 });
            return { ...found, messages: [], has_more: false };
        },
    });
    return { transport, made: () => made };
};

let host: HTMLDivElement;
let root: Root;
let sessions: UseChatSessions;
let notFound = 0;

// The hook's value handed out after each render (react-compiler-hook-order: a test's probe
// gives what it holds through a prop, not by writing a variable of the module).
const Probe = ({ wanted, out }: { wanted: string | null; out: (value: UseChatSessions) => void }) => {
    const value = useChatSessions(true, { wanted, onNotFound: () => { notFound += 1; } });
    useEffect(() => { out(value); });
    return null;
};
const seen = (value: UseChatSessions) => { sessions = value; };

beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
    notFound = 0;
});

afterEach(() => {
    act(() => root.unmount());
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const mount = async (fake: ReturnType<typeof server>, wanted: string | null) => {
    await act(async () => root.render(<WithChatHost transport={fake.transport}><Probe wanted={wanted} out={seen} /></WithChatHost>));
    await flush();
    await flush();
};

describe('the conversation the address names', () => {
    it('opens when it is in the list, and no new one is made', async () => {
        const fake = server([summary('a', 3), summary('b', 2)]);
        await mount(fake, 'b');
        expect(sessions.activeId).toBe('b');
        expect(fake.made()).toBe(0);
        expect(notFound).toBe(0);
    });

    it('opens when it is older than the list, and joins the list', async () => {
        const fake = server([summary('a', 3)], [summary('old', 9)]);
        await mount(fake, 'old');
        expect(sessions.activeId).toBe('old');
        expect(sessions.sessions.map((session) => session.id)).toEqual(['a', 'old']);
    });

    it('is said when the caller may not open it, and the chat opens as without', async () => {
        const fake = server([summary('a', 3)]);
        await mount(fake, 'someone-elses');
        expect(notFound).toBe(1);
        expect(sessions.activeId).toBe('new-1');
    });

    it('is looked up later without opening it', async () => {
        const fake = server([summary('a', 3)], [summary('old', 9)]);
        await mount(fake, null);
        let found = false;
        await act(async () => { found = await sessions.lookUp('old'); });
        expect(found).toBe(true);
        expect(sessions.activeId).toBe('new-1');
        await act(async () => { found = await sessions.lookUp('missing'); });
        expect(found).toBe(false);
    });
});
