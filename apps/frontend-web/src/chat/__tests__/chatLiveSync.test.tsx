// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatChangeListener, ChatTransport } from '../chatTransport';
import type { ChatSessionSummary, StoredMessage } from '../chatSessionsApi';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { useChatSessions } from '../useChatSessions';
import { useChatThread } from '../useChatThread';

// chat-live-sync-2026-12-15.md: what another tab or device does in the chat (a conversation made, renamed,
// deleted, a message, a turn) shows in every screen the user has open.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = (id: string, overrides: Partial<ChatSessionSummary> = {}): ChatSessionSummary => ({
    id, title: id, title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: 1, preview: null, unread: false, writable_places: [], ...overrides,
});

const row = (seq: number, role: 'user' | 'assistant', content: string, status: StoredMessage['status'] = 'complete'): StoredMessage => ({
    id: `m${seq}`, seq, role, content, thinking_chars: 0, thinking_tail: null, tool_trace: null, sources: null,
    presented_files: null, todos: null, status, created_at: seq, updated_at: seq, attachments: [],
});

type Detail = Awaited<ReturnType<ChatTransport['fetchSession']>>;
const detail = (id: string, messages: StoredMessage[]): Detail => ({
    ...summary(id), messages, has_more: false,
}) as unknown as Detail;

/** A transport whose changes a test says out loud. */
const heard = () => {
    const listeners = new Set<ChatChangeListener>();
    return {
        watchChanges: (listener: ChatChangeListener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        say: (sessionId: string, change: Parameters<ChatChangeListener['onChange']>[0]['change']) => {
            for (const listener of listeners) listener.onChange({ sessionId, change });
        },
        resync: () => {
            for (const listener of listeners) listener.onResync();
        },
        count: () => listeners.size,
    };
};

let host: HTMLDivElement;
let root: Root;

const settle = (ms = 40) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

describe('the list of conversations', () => {
    type Sessions = ReturnType<typeof useChatSessions>;
    let sessions: Sessions;
    const Probe = ({ out }: { out: (value: Sessions) => void }) => {
        out(useChatSessions(true));
        return null;
    };
    const mount = async (transport: ChatTransport) => {
        await act(async () => root.render(<WithChatHost transport={transport}><Probe out={(value) => { sessions = value; }} /></WithChatHost>));
        await settle();
    };

    it('reads the list again a moment after a conversation is made or renamed elsewhere', async () => {
        const changes = heard();
        let listed = [summary('a', { message_count: 0 })];
        const listSessions = vi.fn(async () => listed);
        await mount(fakeChatTransport({ listSessions, watchChanges: changes.watchChanges }));
        expect(sessions.activeId).toBe('a');
        const reads = listSessions.mock.calls.length;

        listed = [summary('b', { title: '別のタブ' }), summary('a', { message_count: 0 })];
        act(() => {
            changes.say('b', 'created');
            changes.say('b', 'updated');
            changes.say('b', 'messages');
        });
        await settle(400);
        // Several changes at once are one read, and the open conversation stays this screen's choice.
        expect(listSessions.mock.calls.length).toBe(reads + 1);
        expect(sessions.sessions.map((session) => session.id)).toEqual(['b', 'a']);
        expect(sessions.activeId).toBe('a');
    });

    it('keeps the open conversation when it is older than the page the list reads', async () => {
        const changes = heard();
        let listed = [summary('new', { message_count: 0 })];
        await mount(fakeChatTransport({
            listSessions: async () => listed,
            fetchSession: async (id) => detail(id, []),
            watchChanges: changes.watchChanges,
        }));
        // Opened from a link: looked up past the list's page.
        await act(async () => { await sessions.lookUp('old'); });
        act(() => sessions.select('old'));
        listed = [summary('other'), summary('new', { message_count: 0 })];
        act(() => changes.say('other', 'created'));
        await settle(400);
        expect(sessions.activeId).toBe('old');
        expect(sessions.sessions.map((session) => session.id)).toEqual(['other', 'new', 'old']);
    });

    it('moves off the open conversation when it is deleted elsewhere', async () => {
        const changes = heard();
        // The empty one is what the first open reuses.
        let listed = [summary('a', { message_count: 0 }), summary('b')];
        await mount(fakeChatTransport({ listSessions: async () => listed, watchChanges: changes.watchChanges }));
        expect(sessions.activeId).toBe('a');
        listed = [summary('b')];
        act(() => changes.say('a', 'deleted'));
        // At once, before the list is read again.
        expect(sessions.activeId).toBe('b');
        expect(sessions.sessions.map((session) => session.id)).toEqual(['b']);
        await settle(400);
        expect(sessions.activeId).toBe('b');
    });

    it('does not make a conversation of its own when every one was deleted elsewhere', async () => {
        const changes = heard();
        let listed = [summary('a', { message_count: 0 })];
        const createSession = vi.fn(async () => summary('made'));
        await mount(fakeChatTransport({ listSessions: async () => listed, createSession, watchChanges: changes.watchChanges }));
        expect(sessions.activeId).toBe('a');
        listed = [];
        act(() => changes.say('a', 'deleted'));
        await settle(400);
        // Each open screen would have left an empty one; a message sent here makes one (useChatThread's send).
        expect(createSession).not.toHaveBeenCalled();
        expect(sessions.activeId).toBeNull();
        expect(sessions.sessions).toEqual([]);

        // The one the other screen made comes in the list; it is not opened here by itself.
        listed = [summary('there', { message_count: 0 })];
        act(() => changes.say('there', 'created'));
        await settle(400);
        expect(sessions.sessions.map((session) => session.id)).toEqual(['there']);
        expect(createSession).not.toHaveBeenCalled();
    });

    it('reads the list again when the stream says it missed something', async () => {
        const changes = heard();
        const listSessions = vi.fn(async () => [summary('a')]);
        await mount(fakeChatTransport({ listSessions, watchChanges: changes.watchChanges }));
        const reads = listSessions.mock.calls.length;
        act(() => changes.resync());
        await settle(400);
        expect(listSessions.mock.calls.length).toBe(reads + 1);
    });

    it('stops listening when the chat closes', async () => {
        const changes = heard();
        await mount(fakeChatTransport({ listSessions: async () => [summary('a')], watchChanges: changes.watchChanges }));
        expect(changes.count()).toBe(1);
        act(() => root.render(null));
        expect(changes.count()).toBe(0);
    });
});

describe('the conversation on screen', () => {
    type Thread = ReturnType<typeof useChatThread>;
    let thread: Thread;
    const Probe = ({ out }: { out: (value: Thread) => void }) => {
        out(useChatThread({
            sessions: { activeId: 's1', startNew: async () => 's1', noteTitle: () => undefined } as unknown as Parameters<typeof useChatThread>[0]['sessions'],
            agent: {
                current: () => ({ modelId: null, permissionMode: 'ask', autoApproveKinds: [], thinking: undefined, thinkingLevel: undefined }),
                adoptConversationModel: () => undefined,
            } as unknown as Parameters<typeof useChatThread>[0]['agent'],
            jobs: { registerJobs: () => undefined, reset: () => undefined } as unknown as Parameters<typeof useChatThread>[0]['jobs'],
            jobRows: { lookUp: () => undefined },
            notify: () => undefined,
            giveBackText: () => undefined,
        }));
        return null;
    };
    const mount = async (transport: ChatTransport) => {
        await act(async () => root.render(<WithChatHost transport={transport}><Probe out={(value) => { thread = value; }} /></WithChatHost>));
        await settle();
    };
    const encoder = new TextEncoder();
    const sse = (events: object[]) => new ReadableStream<Uint8Array>({
        start: (controller) => {
            for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            controller.close();
        },
    });

    it('shows a message written in another tab', async () => {
        const changes = heard();
        let rows = [row(1, 'user', 'やあ'), row(2, 'assistant', 'こんにちは')];
        const fetchSession = vi.fn(async (id: string) => detail(id, rows));
        await mount(fakeChatTransport({ fetchSession, watchChanges: changes.watchChanges }));
        expect(thread.messages.map((message) => message.content)).toEqual(['やあ', 'こんにちは']);

        rows = [...rows, row(3, 'user', '別のタブから'), row(4, 'assistant', 'はい')];
        act(() => {
            changes.say('s1', 'messages');
            changes.say('s1', 'messages');
            // Another conversation's change, and the list's own, are not this thread's.
            changes.say('s2', 'messages');
            changes.say('s1', 'updated');
        });
        await settle(300);
        expect(fetchSession).toHaveBeenCalledTimes(2);
        expect(thread.messages.map((message) => message.content)).toEqual(['やあ', 'こんにちは', '別のタブから', 'はい']);
    });

    it('joins a turn begun in another tab', async () => {
        const changes = heard();
        let rows = [row(1, 'user', 'やあ'), row(2, 'assistant', 'こんにちは')];
        const followTurn = vi.fn(async () => sse([{ type: 'token', content: '続きです' }, { type: 'done' }]));
        await mount(fakeChatTransport({ fetchSession: async (id) => detail(id, rows), followTurn, watchChanges: changes.watchChanges }));

        rows = [...rows, row(3, 'user', '続けて'), row(4, 'assistant', '', 'streaming')];
        act(() => changes.say('s1', 'turn_started'));
        await settle(300);
        expect(followTurn).toHaveBeenCalledTimes(1);
        expect(thread.messages.at(-2)?.content).toBe('続けて');
        expect(thread.messages.at(-1)?.content).toBe('続きです');
        expect(thread.messages.at(-1)?.isStreaming).toBe(false);
    });

    it('does not read the conversation again around a turn this screen reads, however long it ran', async () => {
        const changes = heard();
        const fetchSession = vi.fn(async (id: string) => detail(id, []));
        let release: () => void = () => undefined;
        const startTurn = vi.fn(async () => new ReadableStream<Uint8Array>({
            start: (controller) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'こたえ' })}\n\n`));
                release = () => {
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
                    controller.close();
                };
            },
        }));
        await mount(fakeChatTransport({ fetchSession, startTurn, watchChanges: changes.watchChanges }));
        await act(async () => { void thread.send({ text: 'しつもん' }); });
        await settle();
        act(() => changes.say('s1', 'turn_started'));
        // A long turn: nothing is heard for longer than the quiet after a turn, then it ends.
        await settle(1_700);
        act(() => release());
        await settle();
        act(() => {
            changes.say('s1', 'messages');
            changes.say('s1', 'turn_ended');
        });
        await settle(300);
        // Its own turn's rows: the stream drew them.
        expect(fetchSession).toHaveBeenCalledTimes(1);
        expect(thread.messages.at(-1)?.content).toBe('こたえ');

        // Later, another tab's change is read.
        await settle(1_300);
        act(() => changes.say('s1', 'messages'));
        await settle(300);
        expect(fetchSession).toHaveBeenCalledTimes(2);
    });

    it('does not read the conversation again when the tab comes back while this screen reads its turn', async () => {
        // A tab hidden for a while closes the user's stream and, shown again, says resync (editor-open-speed-2026-12-15.md S1).
        const changes = heard();
        const fetchSession = vi.fn(async (id: string) => detail(id, []));
        let release: () => void = () => undefined;
        const startTurn = vi.fn(async () => new ReadableStream<Uint8Array>({
            start: (controller) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'こたえ' })}\n\n`));
                release = () => {
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'の続き' })}\n\n`));
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
                    controller.close();
                };
            },
        }));
        const followTurn = vi.fn();
        await mount(fakeChatTransport({ fetchSession, startTurn, followTurn, watchChanges: changes.watchChanges }));
        await act(async () => { void thread.send({ text: 'しつもん' }); });
        await settle();
        act(() => changes.resync());
        await settle(300);
        expect(fetchSession).toHaveBeenCalledTimes(1);
        expect(followTurn).not.toHaveBeenCalled();
        act(() => release());
        await settle();
        expect(thread.messages.at(-1)?.content).toBe('こたえの続き');
        expect(startTurn).toHaveBeenCalledTimes(1);
    });

    it('does not join again the turn this screen stopped while it winds down', async () => {
        const changes = heard();
        let rows: StoredMessage[] = [];
        const fetchSession = vi.fn(async (id: string) => detail(id, rows));
        let windDown: () => void = () => undefined;
        const followTurn = vi.fn(async () => new ReadableStream<Uint8Array>({
            start: (controller) => {
                windDown = () => controller.close();
            },
        }));
        await mount(fakeChatTransport({
            fetchSession,
            startTurn: async () => new ReadableStream<Uint8Array>({
                start: (controller) => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'とちゅう' })}\n\n`)),
            }),
            stopTurn: async () => undefined,
            followTurn,
            watchChanges: changes.watchChanges,
        }));
        await act(async () => { void thread.send({ text: 'しつもん' }); });
        await settle();
        act(() => { thread.stop(); });
        await settle();
        // The one follow is the wait for the stopped turn to end.
        expect(followTurn).toHaveBeenCalledTimes(1);

        // While the server winds the turn down, a tool row is written; the answer's row still says streaming.
        rows = [row(1, 'user', 'しつもん'), row(2, 'assistant', 'とちゅう', 'streaming')];
        await settle(1_600);
        act(() => changes.say('s1', 'messages'));
        await settle(300);
        expect(followTurn).toHaveBeenCalledTimes(1);
        expect(thread.messages.at(-1)?.content).toContain('とちゅう');

        // Once it has ended, the stored conversation is read.
        rows = [row(1, 'user', 'しつもん'), row(2, 'assistant', 'とちゅう', 'stopped')];
        await act(async () => { windDown(); });
        await settle();
        act(() => changes.say('s1', 'turn_ended'));
        await settle(300);
        expect(followTurn).toHaveBeenCalledTimes(1);
        expect(fetchSession).toHaveBeenCalledTimes(2);
    });
});
