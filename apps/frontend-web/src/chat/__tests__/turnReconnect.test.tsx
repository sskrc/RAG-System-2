// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatTransportError, type ChatTransport, type ChatTurnRequest } from '../chatTransport';
import { holdsSentMessage } from '../chatSessionsApi';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { isLostOnTheWay, isStartSentAgain, RECONNECTS, reconnectWaitMs } from '../turnReconnect';
import { useChatThread, type SendRefusal } from '../useChatThread';

// chat-upstream-errors-2026-12-09.md: the connection to the chat's server
// breaking while a turn answers is not the turn failing. The screen joins the
// turn again, and sends again a message the server never got.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Thread = ReturnType<typeof useChatThread>;

const encoder = new TextEncoder();
const sse = (events: object[]) => new ReadableStream<Uint8Array>({
    start: (controller) => {
        for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        controller.close();
    },
});

const session = (id: string) => ({
    id, title: null, title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: 0, preview: null, unread: false, writable_places: [], messages: [], has_more: false,
}) as unknown as Awaited<ReturnType<ChatTransport['fetchSession']>>;

let host: HTMLDivElement;
let root: Root;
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

const settle = (ms = 40) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

const mount = async (transport: ChatTransport) => {
    await act(async () => root.render(<WithChatHost transport={transport}><Probe out={(value) => { thread = value; }} /></WithChatHost>));
    await settle();
};

beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

describe('the waits and what is sent again', () => {
    it('waits 1, 2, 4, 8 seconds, then 10, ten times', () => {
        expect(RECONNECTS).toBe(10);
        expect(Array.from({ length: RECONNECTS }, (_, index) => reconnectWaitMs(index + 1) / 1000)).toEqual([1, 2, 4, 8, 10, 10, 10, 10, 10, 10]);
    });

    it('sends again every start that failed with an answer, but the one held back for the answer before', () => {
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', status: 502 }))).toBe(true);
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', status: 500, code: 'internal' }))).toBe(true);
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', status: 429, code: 'chat_busy' }))).toBe(true);
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', status: 400 }))).toBe(true);
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', status: 409, code: 'turn_in_progress' }))).toBe(false);
        expect(isStartSentAgain(new ChatTransportError({ message: 'x', canceled: true }))).toBe(false);
        expect(isStartSentAgain(new ChatTransportError({ message: 'Network Error' }))).toBe(false);
        expect(isStartSentAgain(new TypeError('Failed to fetch'))).toBe(false);
    });

    it('reads a start with no answer at all as lost on the way', () => {
        expect(isLostOnTheWay(new ChatTransportError({ message: 'Network Error' }))).toBe(true);
        expect(isLostOnTheWay(new TypeError('Failed to fetch'))).toBe(true);
        expect(isLostOnTheWay(new ChatTransportError({ message: 'x', canceled: true }))).toBe(false);
        expect(isLostOnTheWay(new ChatTransportError({ message: 'x', status: 502 }))).toBe(false);
    });
});

describe('a broken connection while the turn answers', () => {
    it('joins the turn again and draws its answer, not a failed connection', async () => {
        let follows = 0;
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async () => new ReadableStream<Uint8Array>({
                start: (controller) => {
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'こん' })}\n\n`));
                    controller.error(new TypeError('network error'));
                },
            }),
            followTurn: async () => {
                follows += 1;
                return sse([{ type: 'token', content: 'こんにちは' }, { type: 'done' }]);
            },
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect(follows).toBe(1);
        const answer = thread.messages.at(-1);
        expect(answer?.content).toBe('こんにちは');
        expect(answer?.isStreaming).toBe(false);
    });

    it('sends the message again when the proxy said the server was not reached', async () => {
        const sent: ChatTurnRequest[] = [];
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                if (sent.length === 1) throw new ChatTransportError({ message: 'Bad Gateway', status: 502 });
                return sse([{ type: 'token', content: 'はい' }, { type: 'done' }]);
            },
            followTurn: async () => 'idle',
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect(sent.map((request) => request.text)).toEqual(['やあ', 'やあ']);
        expect(thread.messages.at(-1)?.content).toBe('はい');
    });

    it('joins the turn a start lost on the way began, without sending it twice', async () => {
        const sent: ChatTurnRequest[] = [];
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                throw new ChatTransportError({ message: 'Network Error' });
            },
            followTurn: async () => sse([{ type: 'token', content: 'はい' }, { type: 'done' }]),
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect(sent).toHaveLength(1);
        expect(thread.messages.at(-1)?.content).toBe('はい');
    });

    it('joins the turn a 502 hid instead of sending the message again', async () => {
        const sent: ChatTurnRequest[] = [];
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                throw new ChatTransportError({ message: 'Bad Gateway', status: 502 });
            },
            followTurn: async () => sse([{ type: 'token', content: 'はい' }, { type: 'done' }]),
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect(sent).toHaveLength(1);
        expect(thread.messages.at(-1)?.content).toBe('はい');
    });

    it('sends again what the server failed itself', async () => {
        const sent: ChatTurnRequest[] = [];
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                if (sent.length === 1) throw new ChatTransportError({ message: 'x', status: 500, code: 'internal' });
                return sse([{ type: 'token', content: 'はい' }, { type: 'done' }]);
            },
            followTurn: async () => 'idle',
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect(sent).toHaveLength(2);
        expect(thread.messages.at(-1)?.content).toBe('はい');
    });

    it('gives back, not sends again, a message held back for the answer before', async () => {
        const sent: ChatTurnRequest[] = [];
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                throw new ChatTransportError({ message: 'x', status: 409, code: 'turn_in_progress' });
            },
            followTurn: async () => 'idle',
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(300);
        expect(sent).toHaveLength(1);
    });
});

describe('a step asked again', () => {
    it('draws the thinking and text of the try that passed, not of the broken one', async () => {
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async () => sse([
                { type: 'thinking', content: '考え', step: 1 },
                { type: 'draft_token', content: 'は', step: 1 },
                { type: 'assistant_text', content: '', step: 1 },
                { type: 'status', stage: 'step_retry', completed: 1, total: 10, step: 1 },
                { type: 'thinking', content: '考え', step: 1 },
                { type: 'draft_token', content: 'はい', step: 1 },
                { type: 'token', content: '' },
                { type: 'done' },
            ]),
            followTurn: async () => 'idle',
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(200);
        const answer = thread.messages.at(-1);
        expect(answer?.content).toBe('はい');
        expect((answer?.toolTrace ?? []).filter((item) => item.type === 'thinking').map((item) => item.content)).toEqual(['考え']);
    });
});

/** A stored message as the server sends it. */
const row = (id: string, seq: number, role: 'user' | 'assistant', content: string, extra: object = {}) => ({
    id, seq, role, content, status: 'complete', created_at: 1, updated_at: 1, attachments: [], thinking_chars: 0, thinking_tail: null,
    tool_trace: null, sources: null, presented_files: null, todos: null, row_id: null, ...extra,
});
const sessionOf = (rows: object[]) => ({ ...session('s1'), messages: rows }) as Awaited<ReturnType<ChatTransport['fetchSession']>>;

// feature-gaps-2026-12-28.md: a message the server never got was gone from the
// box and, once the conversation was opened again, from the thread too.
describe('a message that may not have reached the server', () => {
    const before = [row('u1', 1, 'user', 'やあ'), row('a1', 2, 'assistant', 'はい')];
    const lost = () => new ChatTransportError({ message: 'Network Error' });
    let refusals: SendRefusal[];
    const send = async (text = 'やあ') => {
        refusals = [];
        await act(async () => { void thread.send({ text, onRefused: (reason) => refusals.push(reason) }); });
    };
    const shown = () => thread.messages.map((message) => message.content);
    /** Past every wait between the tries (about 75 seconds), without waiting for them. */
    const allTries = async () => {
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    };

    afterEach(() => { vi.useRealTimers(); });

    it('comes back when the conversation does not hold it, though an older message has the same words', async () => {
        const sent: ChatTurnRequest[] = [];
        await mount(fakeChatTransport({
            fetchSession: async () => sessionOf(before),
            startTurn: async (request) => {
                sent.push(request);
                throw lost();
            },
            followTurn: async () => 'idle',
        }));
        await send();
        await settle(1_300);
        expect(sent).toHaveLength(1);
        expect(refusals).toEqual(['notSent']);
        expect(shown()).toEqual(['やあ', 'はい']);
        expect(thread.loading).toBe(false);
    });

    it('is shown as stored when it did arrive, and is not given back', async () => {
        let arrived = false;
        await mount(fakeChatTransport({
            fetchSession: async () => sessionOf(arrived ? [...before, row('u2', 3, 'user', 'やあ'), row('a2', 4, 'assistant', '二度目')] : before),
            startTurn: async () => {
                arrived = true;
                throw lost();
            },
            followTurn: async () => 'idle',
        }));
        await send();
        await settle(1_300);
        expect(refusals).toEqual([]);
        expect(shown()).toEqual(['やあ', 'はい', 'やあ', '二度目']);
        expect(thread.loading).toBe(false);
    });

    it('keeps its bubble and comes back too when nobody can say whether it arrived', async () => {
        let offline = false;
        await mount(fakeChatTransport({
            fetchSession: async () => {
                if (offline) throw lost();
                return sessionOf(before);
            },
            startTurn: async () => {
                offline = true;
                throw lost();
            },
            followTurn: async () => { throw lost(); },
        }));
        vi.useFakeTimers();
        await send('新しい');
        await allTries();
        expect(refusals).toEqual(['maybeSent']);
        expect(shown()).toEqual(['やあ', 'はい', '新しい', 'chat.errors.failedToConnect']);
        expect(thread.messages.at(-1)?.isStreaming).toBe(false);
        expect(thread.loading).toBe(false);
    });

    it.each([
        ['notSent', { message: 'x', status: 500, code: 'internal' }],
        ['busy', { message: 'x', status: 429, code: 'chat_busy' }],
    ] as const)('comes back as %s when every try of its start failed', async (reason, failure) => {
        let starts = 0;
        await mount(fakeChatTransport({
            fetchSession: async () => sessionOf(before),
            startTurn: async () => {
                starts += 1;
                throw new ChatTransportError(failure);
            },
            followTurn: async () => 'idle',
        }));
        vi.useFakeTimers();
        await send();
        await allTries();
        expect(starts).toBe(RECONNECTS + 1);
        expect(refusals).toEqual([reason]);
        expect(shown()).toEqual(['やあ', 'はい']);
    });

    it('comes back when it is an edit, whose first version has the same words', async () => {
        await mount(fakeChatTransport({
            fetchSession: async () => sessionOf(before),
            startTurn: async () => { throw lost(); },
            followTurn: async () => 'idle',
        }));
        const given: SendRefusal[] = [];
        await act(async () => { void thread.sendVersion(0, thread.messages[0], 'やあ', (reason) => given.push(reason)); });
        await settle(1_300);
        expect(given).toEqual(['notSent']);
        // The version that was there is shown again.
        expect(shown()).toEqual(['やあ', 'はい']);
    });
});

describe('holdsSentMessage', () => {
    const known = new Set(['u1', 'a1']);
    const stored = (rows: object[]) => sessionOf(rows);
    it('reads only what came after the messages the screen knew', () => {
        const old = [row('u1', 1, 'user', 'x'), row('a1', 2, 'assistant', 'y')];
        expect(holdsSentMessage(stored(old), { text: 'x', known })).toBe(false);
        expect(holdsSentMessage(stored([...old, row('a2', 3, 'assistant', 'x')]), { text: 'x', known })).toBe(false);
        expect(holdsSentMessage(stored([...old, row('u2', 3, 'user', 'x')]), { text: ' x\n', known })).toBe(true);
    });
    it('finds a message the server kept cut', () => {
        const long = 'あ'.repeat(70_000);
        expect(holdsSentMessage(stored([row('u2', 3, 'user', long.slice(0, 64_000))]), { text: long, known })).toBe(true);
    });
    it('tells an edit by its versions', () => {
        expect(holdsSentMessage(stored([row('u1', 1, 'user', 'x')]), { text: 'x', known, editOf: 'u1' })).toBe(false);
        expect(holdsSentMessage(stored([row('u9', 1, 'user', 'x', { versions: ['u1', 'u9'] })]), { text: 'x', known, editOf: 'u1' })).toBe(true);
    });
});
