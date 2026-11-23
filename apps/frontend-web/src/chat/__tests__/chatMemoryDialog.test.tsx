// @vitest-environment jsdom
import { act, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMemories } from '../types/chatApi.generated';
import ChatMemoryDialog from '../ChatMemoryDialog';
import { ChatLayerContext, useChatLayer } from '../chatLayer';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

// The memory's dialog (chat-design-memory-schedule-2026-11-23.md M2): it lists the notes the
// server answers, removes one, adds one, and turns the memory off, each by the answer it gets back.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});

const listing = (texts: string[], enabled = true): ChatMemories => ({
    memories: texts.map((text, at) => ({ id: `m_${at}`, text, created_at: at, updated_at: at })),
    enabled,
    allowed: true,
    max_chars: 400,
    max_total_chars: 6000,
});

let state: ChatMemories;
const calls: string[] = [];
const transport = fakeChatTransport({
    memories: {
        list: async () => state,
        add: async (text) => { calls.push(`add:${text}`); state = listing([...state.memories.map((memory) => memory.text), text], state.enabled); return state; },
        forget: async (id) => { calls.push(`forget:${id}`); state = { ...state, memories: state.memories.filter((memory) => memory.id !== id) }; return state; },
        setEnabled: async (enabled) => { calls.push(`enabled:${enabled}`); state = { ...state, enabled }; return state; },
    },
});

const Chat = ({ children }: { children: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return <div ref={box}><ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider></div>;
};

let root: Root;
beforeEach(() => {
    document.body.replaceChildren();
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    root = createRoot(mount);
    calls.length = 0;
    state = listing(['回答は箇条書きを好む', '札幌に住んでいる']);
});
afterEach(() => act(() => root.unmount()));

const draw = async () => {
    await act(async () => root.render(<WithChatHost host={fakeChatHost()} transport={transport}><Chat><ChatMemoryDialog onClose={() => {}} /></Chat></WithChatHost>));
    await act(async () => {});
};
const items = () => [...document.querySelectorAll('li')].map((item) => item.textContent);
const press = async (element: Element | null | undefined) => {
    if (!element) throw new Error('not drawn');
    await act(async () => (element as HTMLElement).click());
};

describe('the memory dialog', () => {
    it('lists the notes and removes the one asked', async () => {
        await draw();
        expect(items()).toEqual(['回答は箇条書きを好む', '札幌に住んでいる']);
        await press(document.querySelector('li button'));
        expect(calls).toEqual(['forget:m_0']);
        expect(items()).toEqual(['札幌に住んでいる']);
    });

    it('adds a note the user writes', async () => {
        await draw();
        const input = document.querySelector<HTMLInputElement>('input[type="text"]')!;
        await act(async () => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            set.call(input, '猫を飼っている');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await press(document.querySelector('input[type="text"] + button'));
        expect(calls).toEqual(['add:猫を飼っている']);
        expect(items()).toContain('猫を飼っている');
    });

    it('turns the memory off, and then offers no field to add', async () => {
        await draw();
        await press(document.querySelector('input[type="checkbox"]'));
        expect(calls).toEqual(['enabled:false']);
        expect(document.querySelector('input[type="text"]')).toBeNull();
    });
});
