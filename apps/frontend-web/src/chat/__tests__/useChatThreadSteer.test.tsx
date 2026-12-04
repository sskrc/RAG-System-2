// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatTransport, ChatTurnRequest } from '../chatTransport';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { useChatThread } from '../useChatThread';

// chat-steer-and-stop-restore-2026-11-23.md: what is sent while an answer
// comes waits over the box until the turn says the model read it; what the
// turn did not read goes as the next message, or back to the box on a stop.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Thread = ReturnType<typeof useChatThread>;

/** A server whose turns stream what the test says, and that remembers what it was sent. */
const server = () => {
    const turns: Array<{ request: ChatTurnRequest; say: (event: object) => void; end: () => void }> = [];
    const steers: Array<{ id: string; text: string }> = [];
    let stops = 0;
    const encoder = new TextEncoder();
    const transport: ChatTransport = fakeChatTransport({
        fetchSession: async (id) => ({
            id, title: null, title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
            created_at: 1, updated_at: 1, message_count: 0, preview: null, unread: false, writable_places: [], messages: [], has_more: false,
        }) as unknown as Awaited<ReturnType<ChatTransport['fetchSession']>>,
        startTurn: async (request) => {
            let controller!: ReadableStreamDefaultController<Uint8Array>;
            const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
            const say = (event: object) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            turns.push({ request, say, end: () => { say({ type: 'done' }); controller.close(); } });
            return body;
        },
        steerTurn: async (_sessionId, id, text) => {
            steers.push({ id, text });
            return true;
        },
        stopTurn: async () => {
            stops += 1;
            // The stopped turn's stream ends at once.
            turns.at(-1)?.end();
        },
        followTurn: async () => 'idle',
    });
    return { transport, turns, steers, stops: () => stops };
};

let host: HTMLDivElement;
let root: Root;
let thread: Thread;
let givenBack: string[];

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
        giveBackText: (text) => givenBack.push(text),
    }));
    return null;
};

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });

const mount = async (transport: ChatTransport) => {
    await act(async () => root.render(<WithChatHost transport={transport}><Probe out={(value) => { thread = value; }} /></WithChatHost>));
    await settle();
};

beforeEach(() => {
    givenBack = [];
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

describe('a message sent while the answer comes', () => {
    it('waits until the turn says it went in, and what was not read goes as the next message', async () => {
        const fake = server();
        await mount(fake.transport);
        await act(async () => { void thread.send({ text: 'まとめて' }); });
        await settle();
        expect(fake.turns).toHaveLength(1);

        expect(thread.steer('短く')).toBe(true);
        await settle();
        expect(thread.steers.map((steer) => steer.text)).toEqual(['短く']);
        expect(fake.steers.map((steer) => steer.text)).toEqual(['短く']);

        // The turn read it: it leaves the list and is drawn in the trace.
        await act(async () => fake.turns[0].say({ type: 'steer', id: fake.steers[0].id, content: '短く', step: 2 }));
        await settle();
        expect(thread.steers).toEqual([]);
        const trace = thread.messages.at(-1)?.toolTrace ?? [];
        expect(trace.map((item) => [item.type, item.content])).toEqual([['steer', '短く']]);

        // One the turn never read goes as the next message once it is over.
        thread.steer('英語で');
        await settle();
        await act(async () => fake.turns[0].end());
        await settle();
        expect(fake.turns).toHaveLength(2);
        expect(fake.turns[1].request.text).toBe('英語で');
        expect(thread.steers).toEqual([]);
    });

    it('goes back to the box when the turn stops for a card, and does not go past it', async () => {
        const fake = server();
        await mount(fake.transport);
        await act(async () => { void thread.send({ text: 'まとめて' }); });
        await settle();
        thread.steer('短く');
        await settle();
        const card = { operation_id: 'op1', kind: 'ask_user', arguments: { questions: [{ question: 'どれ?', options: ['a', 'b'] }] } };
        await act(async () => fake.turns[0].say({ type: 'tool_result', tool: 'ask_user', call_id: 'c1', step: 1, content: '', pending_operation: card }));
        await act(async () => fake.turns[0].end());
        await settle();
        expect(fake.turns).toHaveLength(1);
        expect(givenBack).toEqual(['短く']);
        expect(thread.steers).toEqual([]);
    });

    it('is given back by a stop, with the message the turn answered, and sends nothing', async () => {
        const fake = server();
        await mount(fake.transport);
        await act(async () => { void thread.send({ text: 'まとめて' }); });
        await settle();
        thread.steer('短く');
        await settle();

        const stopped = thread.stoppedMessage();
        expect(stopped?.message.content).toBe('まとめて');
        expect(stopped?.nothingShown).toBe(true);
        let unread: string[] = [];
        await act(async () => { unread = thread.stop(); });
        await settle();
        expect(unread).toEqual(['短く']);
        expect(fake.stops()).toBe(1);
        expect(thread.steers).toEqual([]);
        expect(fake.turns).toHaveLength(1);
    });

    it('goes with the answer an edit walks back, and is not sent after it', async () => {
        const fake = server();
        await mount(fake.transport);
        await act(async () => { void thread.send({ text: 'まとめて' }); });
        await settle();
        thread.steer('短く');
        await settle();
        const message = thread.messages[0];
        await act(async () => thread.truncateFrom(0, message, Promise.resolve()));
        await settle();
        expect(thread.steers).toEqual([]);
        expect(fake.turns).toHaveLength(1);
        expect(givenBack).toEqual([]);
    });

    it('says what the stopped turn showed', async () => {
        const fake = server();
        await mount(fake.transport);
        await act(async () => { void thread.send({ text: 'まとめて' }); });
        await settle();
        await act(async () => fake.turns[0].say({ type: 'draft_token', content: '途中', step: 1 }));
        await settle();
        expect(thread.stoppedMessage()?.nothingShown).toBe(false);
        expect(thread.steer('   ')).toBe(false);
    });
});
