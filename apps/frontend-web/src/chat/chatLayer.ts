import { createContext, createElement, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CHAT_COLORS } from './chatColors';
import { DEFAULT_CHAT_THEME, isChatTheme, type ChatTheme } from './ui/chatTheme';
import scope from './chatScope.module.css';

/**
 * Where the chat draws what it lays over the page (its dialogs: the score,
 * the instructions, the camera, an enlarged simulation), and in whose colours.
 *
 * A dialog is drawn on `<body>`, out of any box of the page that would clip it
 * or stack it under something. There it is out of the chat too, and the
 * `--chat-*` the app set on the chat's own box do not reach it by inheritance.
 * So **`AIChat` keeps a layer of its own on `<body>`** (`data-ai-chat-layer`),
 * the same whether the chat is mounted as a React component or as the
 * `<ai-chat>` element: it is made once, put on `<body>` while the chat is on the
 * page and taken off with it, stamped with the chat's theme (`data-chat-theme`)
 * and given the `--chat-*` the chat's box has (copied: when the chat is drawn,
 * when its `theme` changes, when it is told its colours changed, and when
 * something is put on the layer). Two chats on one page each keep their own.
 *
 * The layer is itself the chat's scope (chatScope.module.css), so what is drawn
 * on it wears what the chat wears, and it takes no box of its own
 * (`display: contents`).
 *
 * Nothing draws over the page but through `ChatPortal`.
 */
export const ChatLayerContext = createContext<HTMLElement | null>(null);

/**
 * Whether an `AIChat` is above: its box is the scope. A part of the chat that is drawn with none around it (`CardBlocks`,
 * `ToolTraceView`: partScope.tsx) is in no scope, and puts one round itself.
 */
export const InsideChatContext = createContext(false);

/**
 * Whether what is drawn is inside a piece the app gave the chat (`HostPart`, partScope.tsx): the app's own markup, which the chat's
 * reset does not touch (chatScope.module.css), and in which a part of the chat's own puts the reset back round itself.
 */
export const InsideHostPartContext = createContext(false);

/** What the layer is told of the chat: the box whose colours it takes, and when they changed. */
interface LayerSource {
    theme: ChatTheme;
    /** The chat's own box: its computed `--chat-*` are the layer's. */
    box: RefObject<HTMLElement | null>;
    /** Anything else that means "read the colours again" (`<ai-chat>`'s `colors`, which it writes on the element). */
    repaintKey?: number;
}

const makeLayer = (): HTMLDivElement | null => {
    if (typeof document === 'undefined') return null;
    const layer = document.createElement('div');
    layer.setAttribute('data-ai-chat-layer', '');
    layer.className = `${scope.scope} ${scope.layer}`;
    return layer;
};

/** The chat's theme and colours, as the chat's box has them, onto the layer (through the CSSOM: `style-src` allows it). */
const carryOver = (layer: HTMLElement, box: HTMLElement | null, theme: ChatTheme) => {
    layer.setAttribute('data-chat-theme', theme);
    if (box === null || !box.isConnected) return;
    const style = getComputedStyle(box);
    for (const name of CHAT_COLORS) {
        const value = style.getPropertyValue(name).trim();
        if (value) layer.style.setProperty(name, value);
        else layer.style.removeProperty(name);
    }
};

/**
 * The chat's layer: made once (a `useState`, so a StrictMode's second effect finds the same one) and
 * put on `<body>` while the chat is mounted. `null` where there is no document (a server's render).
 */
export const useChatLayer = ({ theme, box, repaintKey }: LayerSource): HTMLDivElement | null => {
    const [layer] = useState(makeLayer);
    useLayoutEffect(() => {
        if (layer === null) return undefined;
        document.body.append(layer);
        return () => layer.remove();
    }, [layer]);
    useLayoutEffect(() => {
        if (layer === null) return undefined;
        const take = () => carryOver(layer, box.current, theme);
        take();
        // What is put on the layer takes what the app says of the chat at that moment.
        const watch = new MutationObserver(take);
        watch.observe(layer, { childList: true });
        return () => watch.disconnect();
    }, [layer, box, theme, repaintKey]);
    return layer;
};

/** Whether the layer is on `<body>` yet: it is put there by a layout effect, after what is drawn on it has been committed. */
const useAttached = (layer: HTMLElement | null): boolean => useSyncExternalStore(
    (notify) => {
        if (layer === null) return () => undefined;
        const watch = new MutationObserver(notify);
        watch.observe(layer.ownerDocument.body, { childList: true });
        return () => watch.disconnect();
    },
    () => layer !== null && layer.isConnected,
    () => false,
);

/** The theme of a part drawn outside an `AIChat`, which has none given: the page's own, else dark. */
const pageTheme = (): ChatTheme => {
    const own = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-theme');
    return isChatTheme(own) ? own : DEFAULT_CHAT_THEME;
};

const watchPageTheme = (notify: () => void) => {
    if (typeof document === 'undefined') return () => undefined;
    const watch = new MutationObserver(notify);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
};

/** The page's theme (`<html data-theme>`, else dark), followed as the page changes it. Dark where there is no document (a server's render). */
export const usePageTheme = (): ChatTheme => useSyncExternalStore(watchPageTheme, pageTheme, () => DEFAULT_CHAT_THEME);

/**
 * Outside an `AIChat` (`CardBlocks` and `ToolTraceView` are parts of their own): a layer for what it draws, while it
 * draws, in `theme`, else in the page's (`<html data-theme>`), else dark.
 */
const OwnLayerPortal = ({ children, theme }: { children?: ReactNode; theme?: ChatTheme }) => {
    const [box] = useState<RefObject<HTMLElement | null>>(() => ({ current: null }));
    const page = usePageTheme();
    const layer = useChatLayer({ theme: theme ?? page, box });
    const attached = useAttached(layer);
    return layer !== null && attached ? createPortal(children, layer) : null;
};

/**
 * Draw `children` over the page: on the chat's layer, in the chat's colours, once the layer is on `<body>` (what is
 * drawn on it opens a dialog that makes the page behind it inert, and takes focus, and both need the layer in the page).
 * Outside an `AIChat` it makes a layer of its own, in `theme`.
 */
export const ChatPortal = ({ children, theme }: { children: ReactNode; theme?: ChatTheme }) => {
    const layer = useContext(ChatLayerContext);
    if (layer === null) return createElement(OwnLayerPortal, { theme }, children);
    return createElement(InLayerPortal, { layer }, children);
};

const InLayerPortal = ({ layer, children }: { layer: HTMLElement; children?: ReactNode }) => {
    const attached = useAttached(layer);
    return attached ? createPortal(children, layer) : null;
};
