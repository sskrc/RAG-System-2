// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ChatMessage from '../ChatMessage';
import ChatSessionList from '../ChatSessionList';
import MessageAttachments from '../MessageAttachments';
import { ChatLayerContext } from '../chatLayer';
import scope from '../chatScope.module.css';
import type { ChatSessionSummary } from '../chatSessionsApi';
import type { ChatAttachment, Message } from '../chatTypes';
import { WithChatHost } from '../testing/WithChatHost';

// What the chat draws over the page is drawn on the chat's layer, in the chat's colours
// (chat-ui-standalone-u1def-2026-11-15.md; chatLayerGuard.test.ts holds the sources to it). Every part
// of the chat's (the confirm, the lightbox of an attachment, the pictures and diagrams of an answer,
// enlarged) is drawn by `ChatPortal` and asks nobody where: on the chat's layer, and on a layer of its own
// while it draws when there is none. The scrollbar's thumb is not drawn over the page at all (ui/ScrollArea.tsx).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});

let page: HTMLDivElement; // `#root`, the page's own root
let layer: HTMLDivElement; // a layer as `AIChat` makes it: `data-ai-chat-layer`, which is itself the scope
let mount: HTMLDivElement;
let root: Root;

beforeEach(() => {
    page = document.createElement('div');
    page.id = 'root';
    mount = document.createElement('div');
    page.append(mount);
    layer = document.createElement('div');
    layer.setAttribute('data-ai-chat-layer', '');
    layer.className = scope.scope;
    document.body.append(page, layer);
    root = createRoot(mount);
});

afterEach(() => {
    act(() => root.unmount());
    page.remove();
    layer.remove();
});

const show = (ui: ReactElement, withLayer: boolean) => act(() => root.render(
    <WithChatHost>
        <ChatLayerContext.Provider value={withLayer ? layer : null}>{ui}</ChatLayerContext.Provider>
    </WithChatHost>,
));

/** Where a thing the chat drew is: in the chat's layer (and so in its scope), else on `<body>` outside any layer, else in `#root`. */
const where = (element: Element | null) => {
    expect(element).not.toBeNull();
    if (element!.closest('[data-ai-chat-layer]')) return element!.closest(`.${scope.scope}`) ? 'layer' : 'layer-bare';
    return element!.closest('#root') ? 'root' : 'body';
};

const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label')?.includes(label))!;

const image: ChatAttachment = { id: 'p-1', kind: 'image', name: 'plot.png', mime: 'image/png', size: 10, previewUrl: '/api/app/chat/attachments/p-1' };

describe.each([
    ['with a layer', true],
    ['without one', false],
] as const)('what the chat draws over the page, %s', (_name, withLayer) => {
    // The chat's own confirm (ui/ConfirmDialog.tsx) asks nobody where: it is drawn by `ChatPortal`, on the chat's layer, and
    // on a layer of its own while it draws when there is none. It is never on `<body>` outside a scope.
    it('puts the confirm of a deletion on the chat\'s layer, a layer of its own when there is none', () => {
        const session: ChatSessionSummary = { id: 's1', title: 'Old chat', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null, created_at: 1, updated_at: 2, message_count: 2, preview: null, unread: false, writable_places: [] };
        show(<ChatSessionList sessions={[session]} activeId={null} open={false} onClose={() => undefined} onSelect={() => undefined} onNew={() => undefined} onRename={() => undefined} onTogglePin={() => undefined} onDelete={() => undefined} />, withLayer);
        expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
        act(() => button('chat.sessions.delete').click());
        expect(where(document.querySelector('[role="dialog"], [role="alertdialog"]'))).toBe('layer');
    });

    // The chat's own lightbox (ui/MediaLightbox.tsx) asks nobody where: it is drawn by `ChatPortal`, on the chat's layer, and on a layer
    // of its own while it draws when there is none. It is never on `<body>` outside a scope.
    it('puts an enlarged attachment on the chat\'s layer, a layer of its own when there is none', () => {
        show(<MessageAttachments items={[image]} />, withLayer);
        act(() => button('chat.ui.media.enlarge').click());
        expect(where(document.querySelector('[role="dialog"]'))).toBe('layer');
    });

    // The answer's Markdown (ui/markdown) opens its pictures in the same lightbox: it asks nobody where either.
    it('puts a picture of an answer, enlarged, on the chat\'s layer, a layer of its own when there is none', () => {
        const answer = { role: 'assistant', content: '![a plot](/api/app/chat/attachments/p-2)' } as Message;
        const props = {
            message: answer, index: 0, isMobile: false, jobRows: { rowFor: () => ({}) as never },
            onExecuteOperation: async () => undefined, onRejectOperation: () => undefined, onAnswerQuestion: () => undefined, onAllowKindAlways: () => undefined,
            onOpenPreview: () => undefined, onOpenAttachment: () => undefined, onCopy: () => undefined, onEdit: () => undefined, onLoadDetails: async () => undefined,
        };
        show(<ChatMessage {...props} />, withLayer);
        act(() => button('chat.ui.media.enlarge').click());
        expect(where(document.querySelector('[role="dialog"]'))).toBe('layer');
    });
});
