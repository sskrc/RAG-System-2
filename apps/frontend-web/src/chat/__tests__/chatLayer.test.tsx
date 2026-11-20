// @vitest-environment jsdom
import { createInstance } from 'i18next';
import { StrictMode, act, useRef, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import AIChat from '../AIChat';
import { AI_CHAT_ELEMENT, AiChatElement, defineAiChatElement } from '../aiChatElement';
import { elementResources } from '../elementLocales';
import { ChatLayerContext, ChatPortal, useChatLayer } from '../chatLayer';
import type { ChatTransport } from '../chatTransport';
import { unsupportedTransport } from '../unsupportedTransport';
import { WithChatHost } from '../testing/WithChatHost';
import type { ChatTheme } from '../ui/chatTheme';
import { useModalLayer } from '../ui/modalLayer';

// The layer the chat draws its dialogs on (chatLayer.ts): made and kept by `AIChat`, so the same
// whether an app mounts `AIChat` or places `<ai-chat>`, one for each chat, on `<body>`, taken
// off with the chat, in the chat's theme and colours. What the layer does with a dialog on it is
// modalLayer.test.tsx; how it looks in a browser is `examples/check.mjs`.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    defineAiChatElement();
});

const layers = () => [...document.body.querySelectorAll<HTMLElement>(':scope > [data-ai-chat-layer]')];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    host.id = 'root';
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    act(() => root.unmount());
    await act(async () => { document.body.replaceChildren(); });
});

/** A box the layer takes its colours from, with the colours written on it itself (jsdom passes none on to a child). */
const Box = ({ theme, colors, repaintKey, children }: { theme: ChatTheme; colors: Record<string, string>; repaintKey?: number; children?: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme, box, repaintKey });
    return (
        <div ref={box} data-testid="box" style={colors as never}>
            <ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider>
        </div>
    );
};

describe('the layer of a chat', () => {
    it('is made once, on <body>, and taken off with the chat: StrictMode makes no second', () => {
        for (const strict of [false, true]) {
            const ui = <Box theme="dark" colors={{}} />;
            act(() => root.render(strict ? <StrictMode>{ui}</StrictMode> : ui));
            expect(layers()).toHaveLength(1);
            act(() => root.render(null));
            expect(layers()).toHaveLength(0);
        }
    });

    it('is the scope itself, with the chat\'s theme on it and nothing inside it until something is drawn there', () => {
        act(() => root.render(<Box theme="light" colors={{}} />));
        const [layer] = layers();
        expect(layer.getAttribute('data-chat-theme')).toBe('light');
        expect(layer.className).toMatch(/scope/);
        expect(layer.children).toHaveLength(0);
        act(() => root.render(<Box theme="dark" colors={{}} />));
        expect(layers()[0]).toBe(layer);
        expect(layer.getAttribute('data-chat-theme')).toBe('dark');
    });

    it('carries the chat\'s colours: when it is drawn, when the theme changes, when told, and when something is put on it', async () => {
        const colors = (value: string) => ({ '--chat-text-primary': value, '--chat-border-color': 'red' });
        act(() => root.render(<Box theme="dark" colors={colors('rgb(1, 2, 3)')} repaintKey={0} />));
        const [layer] = layers();
        expect(layer.style.getPropertyValue('--chat-text-primary')).toBe('rgb(1, 2, 3)');
        expect(layer.style.getPropertyValue('--chat-border-color')).toBe('red');
        // A name the chat has no colour of is not carried, and one the box no longer has is taken off.
        expect(layer.style.getPropertyValue('--chat-x-text-primary')).toBe('');
        const box = document.querySelector<HTMLElement>('[data-testid="box"]')!;
        box.style.setProperty('--chat-text-primary', 'rgb(4, 5, 6)');
        // Nothing says the box changed: the layer still has what it had.
        expect(layer.style.getPropertyValue('--chat-text-primary')).toBe('rgb(1, 2, 3)');
        act(() => root.render(<Box theme="dark" colors={colors('rgb(4, 5, 6)')} repaintKey={1} />));
        expect(layer.style.getPropertyValue('--chat-text-primary')).toBe('rgb(4, 5, 6)');
        box.style.setProperty('--chat-text-primary', 'rgb(7, 8, 9)');
        act(() => { layer.append(document.createElement('div')); });
        await Promise.resolve();
        expect(layer.style.getPropertyValue('--chat-text-primary')).toBe('rgb(7, 8, 9)');
        box.style.removeProperty('--chat-border-color');
        act(() => root.render(<Box theme="light" colors={colors('rgb(7, 8, 9)')} repaintKey={1} />));
        expect(layer.style.getPropertyValue('--chat-border-color')).toBe('');
    });

    it('is where ChatPortal draws', () => {
        const Probe = () => <ChatPortal><b id="drawn">over the page</b></ChatPortal>;
        act(() => root.render(<Box theme="dark" colors={{}}><Probe /></Box>));
        const [layer] = layers();
        expect(document.getElementById('drawn')?.parentElement).toBe(layer);
    });

    it('is made for ChatPortal when there is no AIChat around it (a part of its own), and goes when it does', () => {
        const Probe = () => <ChatPortal><b id="drawn">over the page</b></ChatPortal>;
        act(() => root.render(<Probe />));
        expect(layers()).toHaveLength(1);
        expect(document.getElementById('drawn')?.parentElement).toBe(layers()[0]);
        act(() => root.render(null));
        expect(layers()).toHaveLength(0);
    });
});

/** A dialog drawn through `ChatPortal`, open from the first render. */
const OpenDialog = ({ theme }: { theme?: ChatTheme }) => {
    const { layerRef, onKeyDown } = useModalLayer<HTMLDivElement>();
    return <ChatPortal theme={theme}><div ref={layerRef} onKeyDown={onKeyDown} role="dialog" aria-modal="true" id="d"><input id="field" /></div></ChatPortal>;
};

describe('a dialog drawn through ChatPortal, open from the first render', () => {
    const expectOpen = (opener: HTMLElement) => {
        // The layer was on <body> before the dialog opened: the page behind it is out of reach, focus is in it.
        expect(host.hasAttribute('inert')).toBe(true);
        expect(document.activeElement?.id).toBe('d');
        const dialog = document.getElementById('d')!;
        expect(dialog.closest('[data-ai-chat-layer]')?.parentElement).toBe(document.body);
        act(() => root.render(null));
        expect(host.hasAttribute('inert')).toBe(false);
        expect(document.activeElement).toBe(opener);
    };

    it('on the chat\'s layer, when the chat was drawn in the same commit', () => {
        const opener = document.createElement('button');
        document.body.append(opener);
        opener.focus();
        act(() => root.render(<Box theme="dark" colors={{}}><OpenDialog /></Box>));
        expectOpen(opener);
    });

    it('on a layer of its own, outside an AIChat (a part of its own), in the theme it is given, else the page\'s, else dark', () => {
        const opener = document.createElement('button');
        document.body.append(opener);
        opener.focus();
        act(() => root.render(<OpenDialog theme="light" />));
        expect(layers()[0].getAttribute('data-chat-theme')).toBe('light');
        expectOpen(opener);
        opener.focus();
        document.documentElement.setAttribute('data-theme', 'light');
        try {
            act(() => root.render(<OpenDialog />));
            expect(layers()[0].getAttribute('data-chat-theme')).toBe('light');
            act(() => root.render(null));
            document.documentElement.setAttribute('data-theme', 'nonsense');
            act(() => root.render(<OpenDialog />));
            expect(layers()[0].getAttribute('data-chat-theme')).toBe('dark');
        } finally {
            document.documentElement.removeAttribute('data-theme');
        }
    });
});

// --- the same layer from React and from the element --------------------------

const transport = (): ChatTransport => unsupportedTransport({
    listSessions: async () => [],
    createSession: async () => ({ id: 's1', title: '', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null, created_at: 1, updated_at: 1, message_count: 0, preview: null }),
    fetchSession: async () => ({ id: 's1', title: '', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null, created_at: 1, updated_at: 1, message_count: 0, preview: null, messages: [], has_more: false }),
    getPreferences: async () => ({ custom_instructions: '', enabled: true, max_chars: 2000, prompt_section: '' }),
    fetchStatus: async () => ({ status: 'online', voice_input: false, speech_output: false, models: { chat: { provider: 'x', model: 'x', available: [] } } }),
});

const i18n = createInstance();
void i18n.init({ resources: elementResources, lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false }, initAsync: false });

/** An `AIChat` in a host: the words, the server and the app's pieces, as a React app would give them. */
const chat = (theme?: ChatTheme) => (
    <I18nextProvider i18n={i18n}>
        <WithChatHost transport={transport()}><AIChat theme={theme} /></WithChatHost>
    </I18nextProvider>
);

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

/** What a layer is, as a page sees it: its attributes (not the colours it copied), its classes' count, and what it holds. */
const shapeOf = (layer: HTMLElement) => ({
    attributes: layer.getAttributeNames().filter((name) => name !== 'style').sort(),
    inBody: layer.parentElement === document.body,
    children: layer.children.length,
    theme: layer.getAttribute('data-chat-theme'),
});

describe('AIChat\'s layer, however the chat is placed', () => {
    it('is the same from React and from <ai-chat>: one on <body>, the same attributes, the theme it is given, none inside', async () => {
        act(() => root.render(chat('light')));
        await settle();
        expect(layers()).toHaveLength(1);
        const fromReact = shapeOf(layers()[0]);
        act(() => root.render(null));
        expect(layers()).toHaveLength(0);

        const element = document.createElement(AI_CHAT_ELEMENT) as AiChatElement;
        element.setAttribute('theme', 'light');
        element.transport = transport();
        await act(async () => { document.body.append(element); });
        await settle();
        expect(layers()).toHaveLength(1);
        expect(shapeOf(layers()[0])).toEqual(fromReact);
        expect(fromReact).toEqual({ attributes: ['class', 'data-ai-chat-layer', 'data-chat-theme'], inBody: true, children: 0, theme: 'light' });
        // The element leaves, and takes the layer with it.
        await act(async () => { element.remove(); });
        await settle();
        expect(layers()).toHaveLength(0);
    });

    it('is dark unless the app says light, and its box says so too', async () => {
        act(() => root.render(chat()));
        await settle();
        expect(layers()[0].getAttribute('data-chat-theme')).toBe('dark');
        const box = document.querySelector('[data-chat-ui]');
        expect(box).not.toBeNull();
        expect(box!.getAttribute('data-chat-theme')).toBe('dark');
        expect(box!.className).toMatch(/scope/);
        expect(box!.classList.contains('chat-scope')).toBe(false);
        act(() => root.render(chat('light')));
        await settle();
        expect(box!.getAttribute('data-chat-theme')).toBe('light');
        expect(layers()[0].getAttribute('data-chat-theme')).toBe('light');
    });

    it('is one for each chat: two chats on a page keep their own, in their own themes', async () => {
        const second = document.createElement('div');
        document.body.append(second);
        const secondRoot = createRoot(second);
        act(() => root.render(chat('dark')));
        act(() => secondRoot.render(chat('light')));
        await settle();
        expect(layers().map((layer) => layer.getAttribute('data-chat-theme'))).toEqual(['dark', 'light']);
        act(() => secondRoot.unmount());
        expect(layers().map((layer) => layer.getAttribute('data-chat-theme'))).toEqual(['dark']);
    });
});
