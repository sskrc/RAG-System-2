import { createInstance, type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import AIChat from './AIChatCore';
import { isChatColor } from './chatColors';
import { ChatHostContext, type ChatHost } from './chatHost';
import { DEFAULT_CHAT_THEME, isChatTheme, type ChatTheme } from './ui/chatTheme';
import { ChatTransportContext, type ChatTransport } from './chatTransport';
import { ELEMENT_LANGUAGES, elementResources, type ElementLanguage } from './elementLocales';
import { standaloneChatHost } from './standaloneChatHost';
export { noSpeech, unsupportedTransport } from './unsupportedTransport';
import './aiChatElement.css';

/**
 * The chat as a custom element, `<ai-chat>`, for a page that is not React
 * (ai-router-2026-11-01.md §7, F6d): one import registers it and one tag
 * places it. It is the same `AIChat` the apps hold as a component, in a React
 * root of its own that the element owns.
 *
 * **Light DOM**: the chat draws into the element itself, not into a shadow
 * root. The names of its CSS Modules are hashed, so they do not collide with
 * the page's, its dialogs are drawn on `<body>` where a shadow root would not
 * reach them, and the page paints it with CSS variables (`--chat-*`, set on
 * the element: docs/chat-ui-theming.md). The price is the one every light-DOM
 * piece has: the page's own rules reach in. (The chat resets `margin`,
 * `padding` and `box-sizing` for what is in it alone, with `:where()`, and sets
 * nothing for the page: chatScope.module.css.)
 *
 * The dialogs are drawn on a layer on `<body>` (`data-ai-chat-layer`), out of
 * the element, where what the page set on the element does not reach by
 * inheritance. **The layer is the chat's, not the element's** (`AIChat` keeps it,
 * chatLayer.ts: the same one a React app that mounts `AIChat` gets): it is told
 * the theme (`theme` below) and copies the `--chat-*` the chat's box has, which
 * is what the page's sheet says of the element. The element only tells the chat
 * when `colors` changed, which no render of the chat sees.
 *
 * What the page gives it:
 *
 *  - attributes (strings): `theme` (`dark` or `light`; without it the page's
 *    `data-theme`, else dark), `locale` (`ja` or `en`; without it the page's
 *    `lang`, else `en`), `embedded` (the narrow panel of an editor), `autofocus`,
 *    `selected-file-id` (the file the user has open, for an app that has one);
 *  - properties (objects): `transport` (a `ChatTransport`: how the chat
 *    reaches its server; nothing is drawn until it is set), `host` (what the
 *    app adds of a `ChatHost`; the rest is `standaloneChatHost`), `colors`
 *    (the `--chat-*` variables of `CHAT_COLORS`, as an alternative to a
 *    stylesheet).
 *
 * The element draws again when any of them changes, and takes everything it
 * made with it when it leaves the page: the React root, the chat's layer and
 * the dialogs on it, the observers. Moving it in the document
 * (an `appendChild` of an element already in the page) keeps it.
 *
 * The words are the element's own: an i18next instance of its own, started
 * with the chat's bundles (`elementLocales.ts`), so a page with
 * no i18next has them and a page with its own does not change; the page's
 * words are not in it (a card of the app's own kind that says something is
 * written with the app's words in the card).
 *
 * Nothing here adds an inline script or an inline style: the colours are set
 * through the CSSOM (`style.setProperty`), which a `style-src` without
 * `'unsafe-inline'` allows, and the stylesheet is a file (`dist/chat-ui.css`
 * for a page with no bundler; a bundler writes it for the page that has one).
 */

export const AI_CHAT_ELEMENT = 'ai-chat';

const languageOf = (value: string | null | undefined): ElementLanguage | null => {
    const primary = (value ?? '').trim().toLowerCase().split('-')[0];
    return (ELEMENT_LANGUAGES as readonly string[]).includes(primary) ? (primary as ElementLanguage) : null;
};

const themeOf = (value: string | null | undefined): ChatTheme | null => {
    const theme = (value ?? '').trim().toLowerCase();
    return isChatTheme(theme) ? theme : null;
};

/** Properties set on an element before its class was defined sit on the instance and hide the accessors; set them again through the class. */
const UPGRADED_PROPERTIES = ['host', 'transport', 'colors'] as const;

export class AiChatElement extends HTMLElement {
    static readonly observedAttributes = ['theme', 'locale', 'embedded', 'autofocus', 'selected-file-id'];

    #root: Root | null = null;
    #i18n: I18n | null = null;
    #transport: ChatTransport | undefined;
    #hostInit: Partial<ChatHost> | undefined;
    /** `standaloneChatHost` under what the app gave: one object until `host` is set again, so the chat's hooks see no change. */
    #host: ChatHost = standaloneChatHost;
    #colors: Record<string, string> = {};
    #colorNames = new Set<string>();
    #stampedTheme = false;
    #pageThemeWatch: MutationObserver | null = null;
    /** Told to the chat when `colors` changed: the layer reads the colours again (`AIChat`'s `repaintKey`). */
    #repaint = 0;
    #scheduled = false;

    /** How the chat reaches its server. Nothing is drawn until it is set. */
    get transport(): ChatTransport | undefined {
        return this.#transport;
    }
    set transport(transport: ChatTransport | undefined) {
        this.#transport = transport;
        this.#schedule();
    }

    /** What the app adds of a `ChatHost` (the pieces it has; the rest is `standaloneChatHost`). */
    get host(): Partial<ChatHost> | undefined {
        return this.#hostInit;
    }
    set host(host: Partial<ChatHost> | undefined) {
        this.#hostInit = host;
        const given = Object.fromEntries(Object.entries(host ?? {}).filter(([, value]) => value !== undefined));
        this.#host = { ...standaloneChatHost, ...given };
        this.#schedule();
    }

    /** The chat's colours (`CHAT_COLORS`), as an alternative to a stylesheet; a name that is not one of them is refused. */
    get colors(): Record<string, string> {
        return this.#colors;
    }
    set colors(colors: Record<string, string> | undefined) {
        const next: Record<string, string> = {};
        for (const [name, value] of Object.entries(colors ?? {})) {
            if (isChatColor(name) && typeof value === 'string') next[name] = value;
            else console.warn(`<${this.localName}>: "${name}" is not one of the chat's colours (--chat-*) and is not set`);
        }
        this.#colors = next;
        this.#applyColors();
    }

    connectedCallback() {
        for (const name of UPGRADED_PROPERTIES) {
            if (Object.prototype.hasOwnProperty.call(this, name)) {
                const value = (this as unknown as Record<string, unknown>)[name];
                delete (this as unknown as Record<string, unknown>)[name];
                (this as unknown as Record<string, unknown>)[name] = value;
            }
        }
        this.#applyTheme();
        this.#applyColors();
        // The page's own `data-theme` is what the chat follows when it has no `theme` of its own.
        this.#pageThemeWatch = new MutationObserver(() => this.#schedule());
        this.#pageThemeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        this.#schedule();
    }

    disconnectedCallback() {
        this.#pageThemeWatch?.disconnect();
        this.#pageThemeWatch = null;
        // A move (`appendChild` of an element already in the page) disconnects and connects in one task; only an element that stays out is taken down.
        queueMicrotask(() => {
            if (this.isConnected) return;
            this.#root?.unmount();
            this.#root = null;
        });
    }

    attributeChangedCallback(name: string) {
        if (name === 'theme') this.#applyTheme();
        if (name === 'locale') void this.#i18n?.changeLanguage(this.#language());
        this.#schedule();
    }

    #language(): ElementLanguage {
        return languageOf(this.getAttribute('locale')) ?? languageOf(document.documentElement.lang) ?? 'en';
    }

    /** `theme` is stamped as `data-theme` on the element, as a mark for the page's own rules (`ai-chat[data-theme='light'] { --chat-… }`); the chat reads its `theme`, not this; without it the element leaves `data-theme` as the page set it. */
    #applyTheme() {
        const own = themeOf(this.getAttribute('theme'));
        if (own !== null) {
            this.setAttribute('data-theme', own);
            this.#stampedTheme = true;
        } else if (this.#stampedTheme) {
            this.removeAttribute('data-theme');
            this.#stampedTheme = false;
        }
    }

    /** The theme the chat is told (`AIChat`'s `theme`): the attribute, else the nearest `data-theme`, else dark. */
    #theme(): ChatTheme {
        const near = this.closest('[data-theme]')?.getAttribute('data-theme');
        return themeOf(this.getAttribute('theme')) ?? themeOf(near) ?? DEFAULT_CHAT_THEME;
    }

    #applyColors() {
        for (const name of this.#colorNames) if (!(name in this.#colors)) this.style.removeProperty(name);
        for (const [name, value] of Object.entries(this.#colors)) this.style.setProperty(name, value);
        this.#colorNames = new Set(Object.keys(this.#colors));
        // Written on the element, which no render of the chat sees: say they changed.
        this.#repaint += 1;
        this.#schedule();
    }

    /** Draw once however many things were set in this task. */
    #schedule() {
        if (this.#scheduled) return;
        this.#scheduled = true;
        queueMicrotask(() => {
            this.#scheduled = false;
            this.#render();
        });
    }

    #render() {
        if (!this.isConnected) return;
        this.#root ??= createRoot(this);
        const transport = this.#transport;
        if (transport === undefined) {
            this.#root.render(null);
            return;
        }
        if (this.#i18n === null) {
            this.#i18n = createInstance();
            void this.#i18n.init({ resources: elementResources, lng: this.#language(), fallbackLng: 'en', interpolation: { escapeValue: false }, initAsync: false });
        }
        const theme = this.#theme();
        this.#root.render(
            <I18nextProvider i18n={this.#i18n}>
                <ChatHostContext.Provider value={this.#host}>
                    <ChatTransportContext.Provider value={transport}>
                        <AIChat
                            theme={theme}
                            repaintKey={this.#repaint}
                            embedded={this.hasAttribute('embedded')}
                            autoFocus={this.hasAttribute('autofocus')}
                            selectedFileId={this.getAttribute('selected-file-id') ?? undefined}
                        />
                    </ChatTransportContext.Provider>
                </ChatHostContext.Provider>
            </I18nextProvider>,
        );
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'ai-chat': AiChatElement;
    }
}

/**
 * Register the element, as `<ai-chat>` or under another `name`. Calling it
 * again with a name it already holds is fine (it gives the class back); a name
 * somebody else registered is an error, said by name. Each name gets a class
 * of its own, since a class can be registered once.
 */
export const defineAiChatElement = (name: string = AI_CHAT_ELEMENT): CustomElementConstructor => {
    const existing = customElements.get(name);
    if (existing !== undefined) {
        if (existing.prototype instanceof AiChatElement) return existing;
        throw new Error(`<${name}> is already defined by something else; give defineAiChatElement another name`);
    }
    const chatElement = class extends AiChatElement {};
    customElements.define(name, chatElement);
    return chatElement;
};
