// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../shortcuts';
import GrowiMarkdownPreview from '../../Markdown/GrowiMarkdownPreview';
import ConfirmDialog from '../ConfirmDialog';
import MediaLightbox from '../MediaLightbox';
import OverlayScrollbar from '../OverlayScrollbar';
import ZoomableImage from '../ZoomableImage';

/**
 * The three parts that lay themselves over the page -- ConfirmDialog,
 * MediaLightbox and OverlayScrollbar -- draw where `container` says, and
 * where they always did when it is not given (a design from the ui-kit
 * repository, which has been taken apart).
 * Each row below is one part; the same claims are made of every row.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no ResizeObserver; the scrollbar and the lightbox's stage read one.
class FakeResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe() { this.callback([], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;

const el = (tag: string, parent: Element, attrs: Record<string, string> = {}) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent.appendChild(node);
    return node;
};

let app: HTMLElement;
let opener: HTMLButtonElement;
/** A layer of the app's own on <body>, like the chat's `data-ai-chat-layer`. */
let layer: HTMLElement;
let host: HTMLElement;
let root: Root;
/** The element the scrollbar follows (inside the app). */
let scroller: HTMLElement;

beforeEach(() => {
    document.body.innerHTML = '';
    app = el('div', document.body, { id: 'root' });
    opener = el('button', app) as HTMLButtonElement;
    scroller = el('div', app, { class: 'ui-oscroll' });
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 100, configurable: true });
    scroller.getBoundingClientRect = () => ({ top: 0, left: 0, right: 300, bottom: 100, width: 300, height: 100, x: 0, y: 0, toJSON: () => ({}) });
    layer = el('div', document.body, { 'data-test-layer': '' });
    host = el('div', app);
    opener.focus();
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

const noop = () => undefined;

interface Part {
    name: string;
    /** What it draws, found by CSS selector. */
    selector: string;
    /** Where it draws with no `container`. */
    defaultHost: () => HTMLElement;
    /** Whether it is a modal layer (inert, focus, Escape). */
    modal: boolean;
    draw: (container: HTMLElement | null | undefined, extra?: { onClose?: () => void }) => ReactElement;
    gone: ReactElement;
}

const parts: Part[] = [
    {
        name: 'ConfirmDialog',
        selector: '[role="alertdialog"]',
        defaultHost: () => document.body,
        modal: true,
        draw: (container, extra) => (
            <ShortcutProvider>
                <ConfirmDialog isOpen onClose={extra?.onClose ?? noop} onConfirm={noop} icon={null} title="t" message="m" container={container} />
            </ShortcutProvider>
        ),
        gone: <ShortcutProvider><ConfirmDialog isOpen={false} onClose={noop} onConfirm={noop} icon={null} title="t" message="m" /></ShortcutProvider>,
    },
    {
        name: 'MediaLightbox',
        selector: '.media-lightbox',
        defaultHost: () => document.body,
        modal: true,
        draw: (container, extra) => (
            <ShortcutProvider>
                <MediaLightbox media={{ kind: 'svg', markup: '<svg viewBox="0 0 10 10"></svg>', label: 'chart' }} onClose={extra?.onClose ?? noop} container={container} />
            </ShortcutProvider>
        ),
        gone: <ShortcutProvider>{null}</ShortcutProvider>,
    },
    {
        name: 'OverlayScrollbar',
        selector: '.ui-oscroll-thumb',
        defaultHost: () => document.getElementById('root') as HTMLElement,
        modal: false,
        draw: (container) => <OverlayScrollbar targetRef={{ current: scroller }} container={container} />,
        gone: <></>,
    },
];

const render = (node: ReactElement) => act(() => root.render(node));
/** A mutation observer reports after the microtask; let it, inside act. */
const settle = () => act(async () => { await Promise.resolve(); });
const press = (init: KeyboardEventInit) => act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
});

describe.each(parts)('$name draws where container says', (part) => {
    it('draws inside the element it is given, and not at its usual place', () => {
        render(part.draw(layer));
        const drawn = document.querySelectorAll(part.selector);
        expect(drawn).toHaveLength(1);
        expect(layer.contains(drawn[0])).toBe(true);
        expect(Array.from(part.defaultHost().children).some((child) => child.matches(part.selector))).toBe(false);
    });

    it('draws at its usual place when no container is given', () => {
        render(part.draw(undefined));
        const drawn = document.querySelectorAll(part.selector);
        expect(drawn).toHaveLength(1);
        expect(drawn[0].parentElement).toBe(part.defaultHost());
        expect(layer.querySelector(part.selector)).toBeNull();
    });

    it('is unmounted with the part', () => {
        render(part.draw(layer));
        expect(layer.querySelector(part.selector)).not.toBeNull();
        render(part.gone);
        expect(document.querySelector(part.selector)).toBeNull();
        expect(layer.childElementCount).toBe(0);
    });

    it('draws nothing while the container is null, and draws when it comes', () => {
        render(part.draw(null));
        expect(document.querySelector(part.selector)).toBeNull();
        // Nothing drawn holds nothing: no layer opened, the app is not inert.
        expect(app.hasAttribute('inert')).toBe(false);
        render(part.draw(layer));
        expect(layer.querySelector(part.selector)).not.toBeNull();
    });

    it('does not fall over when the container leaves the document, and moves to its usual place', async () => {
        render(part.draw(layer));
        expect(layer.querySelector(part.selector)).not.toBeNull();
        layer.remove();
        await settle();
        const drawn = document.querySelectorAll(part.selector);
        expect(drawn).toHaveLength(1);
        expect(drawn[0].parentElement).toBe(part.defaultHost());
        // ...and nothing was left behind in the dead container.
        expect(layer.querySelector(part.selector)).toBeNull();
    });

    it('does not fall over when the container is gone before it is drawn', () => {
        layer.remove();
        expect(() => render(part.draw(layer))).not.toThrow();
        // A container that is not in the document is no place to draw.
        expect(layer.querySelector(part.selector)).toBeNull();
        expect(document.querySelectorAll(part.selector)).toHaveLength(1);
    });
});

describe.each(parts.filter((part) => part.modal))('$name as a modal layer in a container', (part) => {
    it('keeps the app out of reach, takes focus in, and gives it back', () => {
        render(part.draw(layer));
        const dialog = layer.querySelector(part.selector) as HTMLElement;
        expect(app.hasAttribute('inert')).toBe(true);
        expect(dialog.closest('[inert]')).toBeNull();
        expect(dialog.contains(document.activeElement)).toBe(true);

        render(part.gone);
        expect(app.hasAttribute('inert')).toBe(false);
        expect(document.activeElement).toBe(opener);
    });

    it('is the same as at its usual place', () => {
        render(part.draw(undefined));
        const inertAtDefault = app.hasAttribute('inert');
        const focusInside = (document.querySelector(part.selector) as HTMLElement).contains(document.activeElement);
        render(part.gone);
        render(part.draw(layer));
        expect(app.hasAttribute('inert')).toBe(inertAtDefault);
        expect((layer.querySelector(part.selector) as HTMLElement).contains(document.activeElement)).toBe(focusInside);
    });

    it('answers Escape', () => {
        const onClose = vi.fn();
        render(part.draw(layer, { onClose }));
        press({ key: 'Escape', code: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('lets go of the keyboard when the container leaves under it', async () => {
        const onClose = vi.fn();
        render(part.draw(layer, { onClose }));
        layer.remove();
        await settle();
        // Moved to <body>: still one layer, still answering, not two.
        press({ key: 'Escape', code: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(app.hasAttribute('inert')).toBe(true);
        render(part.gone);
        expect(app.hasAttribute('inert')).toBe(false);
    });
});

describe('the parts that open a lightbox pass the container on', () => {
    it('ZoomableImage opens its lightbox in lightboxContainer', () => {
        render(<ShortcutProvider><ZoomableImage src="/a.png" alt="a" lightboxContainer={layer} /></ShortcutProvider>);
        act(() => host.querySelector('button')!.click());
        expect(layer.querySelector('.media-lightbox')).not.toBeNull();
        expect(document.body.querySelectorAll('.media-lightbox')).toHaveLength(1);
    });

    it('ZoomableImage opens it on <body> without one', () => {
        render(<ShortcutProvider><ZoomableImage src="/a.png" alt="a" /></ShortcutProvider>);
        act(() => host.querySelector('button')!.click());
        expect(document.querySelector('.media-lightbox')?.parentElement).toBe(document.body);
    });

    it('GrowiMarkdownPreview opens a picture of the document in lightboxContainer', () => {
        render(<ShortcutProvider><GrowiMarkdownPreview content="![pic](/a.png)" zoomableMedia lightboxContainer={layer} /></ShortcutProvider>);
        act(() => host.querySelector('button')!.click());
        expect(layer.querySelector('.media-lightbox')).not.toBeNull();
    });
});
