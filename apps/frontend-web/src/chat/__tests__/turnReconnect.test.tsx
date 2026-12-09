// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatTransportError, type ChatTransport, type ChatTurnRequest } from '../chatTransport';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { isLostOnTheWay, isStartSentAgain, RECONNECTS, reconnectWaitMs } from '../turnReconnect';
import { useChatThread } from '../useChatThread';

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

    it('says the connection failed when a start lost on the way began no turn', async () => {
        const sent: ChatTurnRequest[] = [];
        let follows = 0;
        const transport = fakeChatTransport({
            fetchSession: async (id) => session(id),
            startTurn: async (request) => {
                sent.push(request);
                throw new ChatTransportError({ message: 'Network Error' });
            },
            followTurn: async () => {
                follows += 1;
                return 'idle';
            },
        });
        await mount(transport);
        await act(async () => { void thread.send({ text: 'やあ' }); });
        await settle(1_300);
        expect([sent.length, follows]).toEqual([1, 1]);
        expect(thread.messages.at(-1)?.content).toBe('chat.errors.failedToConnect');
        expect(thread.messages.at(-2)?.content).toBe('やあ');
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
