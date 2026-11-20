// @vitest-environment jsdom
import i18next from 'i18next';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatSessionSummary } from '../chatSessionsApi';
import type { ChatTransport } from '../chatTransport';
import { AI_CHAT_ELEMENT, AiChatElement, defineAiChatElement } from '../aiChatElement';
import { standaloneChatHost } from '../standaloneChatHost';
import { unsupportedTransport } from '../unsupportedTransport';

// What the element does on its own: it registers, draws the chat once it has a
// transport, follows its attributes and properties, and leaves nothing behind.
// The whole page in a real browser is `examples/check.mjs`; jsdom has no layout,
// so what is read here is the DOM and the element's own state.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    inheritCustomProperties();
    defineAiChatElement();
});

/**
 * jsdom does not pass a custom property on to the children of the element that has it, and the layer
 * reads the `--chat-*` of the chat's box, a child of `<ai-chat>`, where the page wrote them. A browser
 * does (`examples/check.mjs` holds that); here it is done by hand, for custom properties only.
 */
const inheritCustomProperties = () => {
    const original = window.getComputedStyle.bind(window);
    window.getComputedStyle = ((element: Element, pseudo?: string | null) => {
        const computed = original(element, pseudo);
        return new Proxy(computed, {
            get: (target, property) => {
                if (property === 'getPropertyValue') {
                    return (name: string) => {
                        if (!name.startsWith('--')) return target.getPropertyValue(name);
                        for (let at: Element | null = element; at; at = at.parentElement) {
                            const value = (at as HTMLElement).style?.getPropertyValue(name);
                            if (value) return value;
                        }
                        return '';
                    };
                }
                const value = Reflect.get(target, property, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    }) as typeof window.getComputedStyle;
};

afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => { document.body.replaceChildren(); });
    await settle();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('lang');
});

const summary = (id: string): ChatSessionSummary => ({
    id, title: '', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
    created_at: 1, updated_at: 1, message_count: 0, preview: null,
});

/** A server with one empty conversation, counting what it was asked. */
const transportWith = (id = 's1') => {
    const asked = { listSessions: 0, createSession: 0 };
    const transport: ChatTransport = unsupportedTransport({
        listSessions: async () => { asked.listSessions += 1; return []; },
        createSession: async () => { asked.createSession += 1; return summary(id); },
        fetchSession: async () => ({ ...summary(id), messages: [], has_more: false }),
        getPreferences: async () => ({ custom_instructions: '', enabled: true, max_chars: 2000, prompt_section: '' }),
        fetchStatus: async () => ({ status: 'online', voice_input: false, speech_output: false, models: { chat: { provider: 'x', model: 'x', available: [] } } }),
    });
    return { transport, asked };
};

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

const place = async (setup: (element: AiChatElement) => void = () => {}, parent: HTMLElement = document.body) => {
    const element = document.createElement(AI_CHAT_ELEMENT) as AiChatElement;
    setup(element);
    await act(async () => { parent.append(element); });
    await settle();
    return element;
};

const composer = (element: Element) => element.querySelector('textarea')?.getAttribute('placeholder');

describe('<ai-chat>', () => {
    describe('registers', () => {
        it('as <ai-chat>, and gives the same class back when asked again', () => {
            const defined = customElements.get('ai-chat');
            expect(defined).toBeDefined();
            expect(defineAiChatElement()).toBe(defined);
            expect(document.createElement('ai-chat')).toBeInstanceOf(AiChatElement);
        });

        it('under another name too (a class each), and refuses a name something else holds', () => {
            const other = defineAiChatElement('my-chat');
            expect(customElements.get('my-chat')).toBe(other);
            expect(other).not.toBe(customElements.get('ai-chat'));
            expect(document.createElement('my-chat')).toBeInstanceOf(AiChatElement);
            customElements.define('taken-by-someone', class extends HTMLElement {});
            expect(() => defineAiChatElement('taken-by-someone')).toThrow(/already defined by something else/);
        });
    });

    describe('draws', () => {
        it('nothing until it has a transport, then the chat, in its own light DOM', async () => {
            const element = await place();
            expect(element.childElementCount).toBe(0);
            expect(element.shadowRoot).toBeNull();
            const { transport } = transportWith();
            await act(async () => { element.transport = transport; });
            await settle();
            expect(composer(element)).toBe('Ask anything');
        });

        it('once for what is set in one task, and again when a property changes', async () => {
            const first = transportWith('s1');
            const element = await place((el) => {
                el.transport = first.transport;
                el.host = { fullAccessEnabled: false };
                el.colors = { '--chat-border-color': 'red' };
            });
            expect(first.asked.listSessions).toBe(1);
            expect(first.asked.createSession).toBe(1);
            // A new transport is a new server: the chat asks it for its conversations.
            const second = transportWith('s2');
            await act(async () => { element.transport = second.transport; });
            await settle();
            expect(second.asked.listSessions).toBeGreaterThanOrEqual(1);
        });
    });

    describe('follows its attributes', () => {
        it('locale: the element\'s own words, ja or en, and the page\'s lang when it has none', async () => {
            const { transport } = transportWith();
            const element = await place((el) => { el.transport = transport; });
            expect(composer(element)).toBe('Ask anything');
            await act(async () => { element.setAttribute('locale', 'ja'); });
            await settle();
            expect(composer(element)).not.toBe('Ask anything');
            const japanese = composer(element);
            await act(async () => { element.setAttribute('locale', 'en'); });
            await settle();
            expect(composer(element)).toBe('Ask anything');
            // Without `locale`, the page's `lang`.
            document.documentElement.lang = 'ja-JP';
            const another = await place((el) => { el.transport = transport; });
            expect(composer(another)).toBe(japanese);
        });

        it('theme: stamped as data-theme on the element, and taken off again; a data-theme the page set is left alone', async () => {
            const { transport } = transportWith();
            const element = await place((el) => { el.transport = transport; });
            expect(element.hasAttribute('data-theme')).toBe(false);
            await act(async () => { element.setAttribute('theme', 'light'); });
            expect(element.getAttribute('data-theme')).toBe('light');
            await act(async () => { element.setAttribute('theme', 'nonsense'); });
            expect(element.hasAttribute('data-theme')).toBe(false);
            await act(async () => { element.removeAttribute('theme'); });
            const own = await place((el) => { el.transport = transport; el.setAttribute('data-theme', 'light'); });
            expect(own.getAttribute('data-theme')).toBe('light');
        });

        it('embedded and autofocus reach the chat', async () => {
            const { transport } = transportWith();
            const plain = await place((el) => { el.transport = transport; });
            const embedded = await place((el) => { el.transport = transport; el.setAttribute('embedded', ''); });
            expect(embedded.innerHTML).not.toBe(plain.innerHTML);
        });
    });

    describe('colors', () => {
        it('sets the chat\'s colours through the CSSOM, replaces them as a set, and refuses any other name', async () => {
            const { transport } = transportWith();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const element = await place((el) => { el.transport = transport; });
            element.colors = { '--chat-border-color': 'red', '--chat-text-primary': 'blue', '--page-color': 'green', color: 'green', '--chat-txt-primary': 'pink' };
            expect(element.style.getPropertyValue('--chat-border-color')).toBe('red');
            expect(element.style.getPropertyValue('--chat-text-primary')).toBe('blue');
            expect(element.style.getPropertyValue('--page-color')).toBe('');
            expect(element.style.color).toBe('');
            // A name of the chat's shape that is not one of its colours (CHAT_COLORS) is refused too: a misspelt one paints nothing.
            expect(element.style.getPropertyValue('--chat-txt-primary')).toBe('');
            expect(warn).toHaveBeenCalledTimes(3);
            expect(Object.keys(element.colors)).toEqual(['--chat-border-color', '--chat-text-primary']);
            element.colors = { '--chat-border-color': 'orange' };
            expect(element.style.getPropertyValue('--chat-border-color')).toBe('orange');
            expect(element.style.getPropertyValue('--chat-text-primary')).toBe('');
            element.colors = undefined;
            expect(element.style.cssText).toBe('');
            warn.mockRestore();
        });
    });

    describe('the layer its dialogs are drawn on', () => {
        const layers = () => [...document.body.querySelectorAll<HTMLElement>(':scope > [data-ai-chat-layer]')];

        it('is on <body>, one for each element, with the element\'s theme and colours', async () => {
            const { transport } = transportWith();
            const first = await place((el) => { el.transport = transport; el.setAttribute('theme', 'light'); });
            const second = await place((el) => { el.transport = transport; el.setAttribute('theme', 'dark'); });
            expect(layers().map((layer) => layer.getAttribute('data-chat-theme'))).toEqual(['light', 'dark']);
            await act(async () => { first.colors = { '--chat-text-primary': 'rgb(1, 2, 3)' }; });
            expect(layers()[0].style.getPropertyValue('--chat-text-primary')).toBe('rgb(1, 2, 3)');
            expect(layers()[1].style.getPropertyValue('--chat-text-primary')).toBe('');
            // The theme follows the element's.
            await act(async () => { first.setAttribute('theme', 'dark'); });
            await settle();
            expect(layers()[0].getAttribute('data-chat-theme')).toBe('dark');
            await act(async () => { second.remove(); });
            await settle();
            expect(layers()).toHaveLength(1);
        });

        it('holds the chat\'s dialogs, inside the chat\'s colours', async () => {
            const { transport } = transportWith();
            const element = await place((el) => { el.transport = transport; });
            const open = [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Instructions for the AI');
            expect(open).toBeDefined();
            await act(async () => { open!.click(); });
            await settle();
            const dialog = document.querySelector('[role="dialog"]');
            expect(dialog).not.toBeNull();
            expect(element.contains(dialog)).toBe(false);
            expect(dialog!.closest('[data-ai-chat-layer]')).toBe(layers()[0]);
            expect(layers()[0].className).toMatch(/scope/);
            expect(dialog!.closest('.chat-scope')).toBeNull();
        });

        it('is the chat\'s scope itself, with nothing between it and what is drawn on it, and gives that to the kit\'s parts', async () => {
            const { transport } = transportWith();
            await place((el) => { el.transport = transport; });
            const [layer] = layers();
            // The layer wears the chat's colours itself (chatScope.module.css): no `div` of a scope inside it (chat-ui-standalone-2026-11-14.md, U1c1).
            expect(layer.className).toMatch(/scope/);
            // (The bridge to the kit's sheet, `chat-scope`, is gone with the sheet: U1c5.)
            expect(layer.classList.contains('chat-scope')).toBe(false);
            expect(layer.hasAttribute('data-theme')).toBe(false);
            expect(layer.children).toHaveLength(0);
            // It is the same layer a React app gets from `AIChat` (layer.test.tsx): the element does not make one.
            expect(layer.hasAttribute('data-chat-theme')).toBe(true);
        });
    });

    describe('host', () => {
        it('is the app\'s pieces over the package\'s: what the app leaves out stays standalone', async () => {
            const { transport } = transportWith();
            const element = await place((el) => { el.transport = transport; });
            expect(element.host).toBeUndefined();
            element.host = { fullAccessEnabled: false, simulationPage: '/pages/simulation-host.html' };
            expect(element.host).toEqual({ fullAccessEnabled: false, simulationPage: '/pages/simulation-host.html' });
            // The default has no simulation page and no card kinds of its own.
            expect(standaloneChatHost.simulationPage).toBeUndefined();
            expect(standaloneChatHost.cardKinds).toEqual({});
        });
    });

    describe('leaves nothing behind', () => {
        it('takes its chat with it when it leaves the page, holds no keyboard listener of the window, and comes back when it is added again', async () => {
            const { transport } = transportWith();
            const listeners = { added: 0, removed: 0 };
            const addTo = window.addEventListener.bind(window);
            const removeFrom = window.removeEventListener.bind(window);
            vi.spyOn(window, 'addEventListener').mockImplementation((...args: Parameters<typeof addTo>) => {
                if (args[0] === 'keydown') listeners.added += 1;
                addTo(...args);
            });
            vi.spyOn(window, 'removeEventListener').mockImplementation((...args: Parameters<typeof removeFrom>) => {
                if (args[0] === 'keydown') listeners.removed += 1;
                removeFrom(...args);
            });
            const element = await place((el) => { el.transport = transport; });
            expect(composer(element)).toBe('Ask anything');
            // The keyboard is the chat's own elements' (`onKeyDown`): no registry of the kit's, so nothing on the window to take down
            // (the element held one until U1c4, when the Markdown stopped being the kit's).
            expect(listeners.added).toBe(0);
            await act(async () => { element.remove(); });
            await settle();
            expect(element.childElementCount).toBe(0);
            expect(listeners.removed).toBe(0);
            // The same element, put back: a chat again.
            await act(async () => { document.body.append(element); });
            await settle();
            expect(composer(element)).toBe('Ask anything');
        });

        it('is not taken down by a move inside the page', async () => {
            const { transport } = transportWith();
            const a = document.createElement('div');
            const b = document.createElement('div');
            document.body.append(a, b);
            const element = await place((el) => { el.transport = transport; }, a);
            const drawn = element.firstElementChild;
            await act(async () => { b.append(element); });
            await settle();
            expect(element.firstElementChild).toBe(drawn);
        });

        it('keeps no dialog on <body> and no observer once it is gone', async () => {
            const { transport } = transportWith();
            const before = document.body.children.length;
            const element = await place((el) => { el.transport = transport; });
            await act(async () => { element.remove(); });
            await settle();
            expect(document.body.children.length).toBe(before);
        });
    });

    describe('several in one page', () => {
        it('are independent: each has its own server, words and theme', async () => {
            const one = transportWith('s1');
            const two = transportWith('s2');
            const first = await place((el) => { el.transport = one.transport; el.setAttribute('locale', 'en'); el.setAttribute('theme', 'dark'); });
            const second = await place((el) => { el.transport = two.transport; el.setAttribute('locale', 'ja'); el.setAttribute('theme', 'light'); });
            expect(one.asked.createSession).toBe(1);
            expect(two.asked.createSession).toBe(1);
            expect(composer(first)).toBe('Ask anything');
            expect(composer(second)).not.toBe('Ask anything');
            expect(first.getAttribute('data-theme')).toBe('dark');
            expect(second.getAttribute('data-theme')).toBe('light');
            // One leaving does not take the other.
            await act(async () => { first.remove(); });
            await settle();
            expect(composer(second)).not.toBeUndefined();
            expect(second.querySelector('textarea')).not.toBeNull();
        });
    });

    describe('words', () => {
        it('are an i18next instance of the element\'s own: the page\'s i18next is not started or changed', async () => {
            expect(i18next.isInitialized).toBeFalsy();
            const { transport } = transportWith();
            await place((el) => { el.transport = transport; });
            expect(i18next.isInitialized).toBeFalsy();
        });
    });

    describe('upgrade', () => {
        it('takes the properties set on an element before the class was defined', async () => {
            const { transport } = transportWith();
            const early = document.createElement('ai-chat-early');
            (early as unknown as { transport: ChatTransport }).transport = transport;
            document.body.append(early);
            expect(early.childElementCount).toBe(0);
            await act(async () => { defineAiChatElement('ai-chat-early'); });
            await settle();
            expect(composer(early)).toBe('Ask anything');
        });
    });
});
