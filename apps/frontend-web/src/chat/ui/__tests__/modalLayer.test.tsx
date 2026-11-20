// @vitest-environment jsdom
import { StrictMode, act, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openModalLayer, useChatModalLayer, type InitialFocus } from '../modalLayer';

// The dialog's keyboard, focus and `inert` (modalLayer.ts). What it does in a real browser (the
// keys that do not reach the page's handlers, focus after a click on a backdrop, a wheel over the
// page) is `examples/modal-layer/` run by `examples/check.mjs`: jsdom has no focus handling of
// its own, no layout, and `inert` is only an attribute here.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const make = (tag: string, parent: Element, attrs: Record<string, string> = {}) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    parent.append(node);
    return node;
};
const inert = (node: Element) => node.hasAttribute('inert');
const count = (node: Element) => node.getAttribute('data-chat-inert');

let page: HTMLElement;
let pageButton: HTMLButtonElement;

beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    page = make('div', document.body, { id: 'root' });
    pageButton = make('button', page) as HTMLButtonElement;
    pageButton.focus();
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    // A test that leaves a dialog open leaves what it put on `<html>`.
    for (const name of ['data-chat-scroll-lock', 'data-chat-scroll-was', 'style']) document.documentElement.removeAttribute(name);
});

describe('openModalLayer', () => {
    it('makes the page inert, counts it in the document, leaves what was inert before alone, and gives focus back', () => {
        const before = make('div', document.body, { inert: '' });
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer, { role: 'dialog' });
        const close = openModalLayer(dialog);
        expect(inert(page)).toBe(true);
        expect(count(page)).toBe('1');
        expect(inert(layer)).toBe(false);
        expect(inert(dialog)).toBe(false);
        expect(count(before)).toBeNull();
        expect(document.activeElement).toBe(dialog);
        expect(dialog.getAttribute('tabindex')).toBe('-1');
        expect(dialog.getAttribute('data-chat-modal')).toBe('1');
        // What the page's handlers that hear the keys first read to leave a key to the chat (README.md).
        expect(dialog.hasAttribute('data-chat-keys')).toBe(true);

        close();
        expect(inert(page)).toBe(false);
        expect(count(page)).toBeNull();
        expect(inert(before)).toBe(true);
        expect(dialog.hasAttribute('data-chat-modal')).toBe(false);
        expect(dialog.hasAttribute('data-chat-keys')).toBe(false);
        expect(document.activeElement).toBe(pageButton);
    });

    it('makes inert everything at <body> but what is not drawn: a host\'s own portal, what an extension added, the other chats\' layers that have a dialog open', () => {
        const portal = make('div', document.body);
        const extra = make('aside', document.body);
        const script = make('script', document.body);
        const style = make('style', document.body);
        const otherOpen = make('div', document.body, { 'data-ai-chat-layer': '' });
        const otherDialog = make('div', otherOpen);
        const closeOther = openModalLayer(otherDialog);
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const close = openModalLayer(dialog);
        expect([portal, extra, page, otherOpen].map(inert)).toEqual([true, true, true, true]);
        expect([script, style, layer].map(inert)).toEqual([false, false, false]);
        close();
        expect([portal, extra, page].map(inert)).toEqual([true, true, true]);
        expect(inert(otherOpen)).toBe(false);
        closeOther();
        expect([portal, extra, page].map(inert)).toEqual([false, false, false]);
    });

    it('leaves the layers that have nothing open live: where what this dialog opens next is drawn', () => {
        const drawerLayer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const drawer = make('aside', page);
        const closeDrawer = openModalLayer(drawer);
        expect(inert(drawerLayer)).toBe(false);
        const confirm = make('div', drawerLayer);
        const closeConfirm = openModalLayer(confirm);
        // The page holds the drawer, so it is out of reach for the confirm (the drawer only made what is beside it so).
        expect(inert(page)).toBe(true);
        expect(count(page)).toBe('1');
        expect(drawer.closest('[inert]')).not.toBeNull();
        expect(inert(drawerLayer)).toBe(false);
        closeConfirm();
        closeDrawer();
        expect(inert(page)).toBe(false);
        expect(count(page)).toBeNull();
    });

    it('leaves the backdrop beside the dialog live, and nothing else in its place', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const backdrop = make('div', layer, { 'data-chat-backdrop': '' });
        const other = make('button', layer);
        const dialog = make('div', layer);
        const close = openModalLayer(dialog);
        expect([inert(backdrop), inert(other)]).toEqual([false, true]);
        close();
    });

    it('takes a backdrop that is a dialog itself, or holds one, for a layer underneath', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const beneathBackdrop = make('div', layer, { 'data-chat-backdrop': '' });
        const first = make('div', beneathBackdrop, { 'aria-modal': 'true' });
        const closeFirst = openModalLayer(first);
        const second = make('div', layer);
        const closeSecond = openModalLayer(second);
        expect(inert(beneathBackdrop)).toBe(true);
        closeSecond();
        closeFirst();
        expect(inert(beneathBackdrop)).toBe(false);
    });

    it('puts what is behind a drawer drawn in the page out of reach, down to the page\'s root, and not the drawer', () => {
        const chat = make('div', page);
        const thread = make('div', chat);
        const scrim = make('div', chat, { 'data-chat-backdrop': '' });
        const drawer = make('aside', chat);
        const close = openModalLayer(drawer);
        expect([inert(thread), inert(scrim), inert(drawer), inert(chat)]).toEqual([true, false, false, false]);
        close();
        expect(inert(thread)).toBe(false);
    });

    it('counts, so layers close in any order and the page is free only after the last', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const first = make('div', layer);
        const closeFirst = openModalLayer(first);
        const second = make('div', layer);
        const closeSecond = openModalLayer(second);
        expect(count(page)).toBe('2');
        expect(inert(first)).toBe(true);
        expect(first.getAttribute('data-chat-modal')).toBe('1');
        expect(second.getAttribute('data-chat-modal')).toBe('2');
        closeFirst();
        expect(inert(page)).toBe(true);
        expect(count(page)).toBe('1');
        // The second is above the first still, and wants it out of reach until it closes too.
        expect(inert(first)).toBe(true);
        expect(count(first)).toBe('1');
        closeSecond();
        expect(inert(first)).toBe(false);
        expect(inert(page)).toBe(false);
    });

    it('holds the page\'s own scrolling, counted, and puts back what the page had', () => {
        document.documentElement.style.setProperty('overflow-y', 'scroll');
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const first = make('div', layer);
        const second = make('div', layer);
        const closeFirst = openModalLayer(first);
        expect(document.documentElement.style.overflowY).toBe('hidden');
        const closeSecond = openModalLayer(second);
        expect(document.documentElement.getAttribute('data-chat-scroll-lock')).toBe('2');
        closeFirst();
        expect(document.documentElement.style.overflowY).toBe('hidden');
        closeSecond();
        expect(document.documentElement.style.overflowY).toBe('scroll');
        expect(document.documentElement.hasAttribute('data-chat-scroll-lock')).toBe(false);
        expect(document.documentElement.hasAttribute('data-chat-scroll-was')).toBe(false);
        document.documentElement.style.removeProperty('overflow-y');
        const closeThird = openModalLayer(first);
        closeThird();
        // Nothing the dialog put on `<html>` is left, not even an empty `style`.
        expect(document.documentElement.hasAttribute('style')).toBe(false);
    });

    it('lets go of the page\'s scrolling when the note it wrote on <html> was spoiled, with nothing of the page\'s to put back', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const close = openModalLayer(dialog);
        document.documentElement.setAttribute('data-chat-scroll-was', 'not json');
        expect(() => close()).not.toThrow();
        expect(document.documentElement.style.overflowY).toBe('');
        expect(document.documentElement.hasAttribute('data-chat-scroll-lock')).toBe(false);
    });

    it('does not steal focus from a field of the dialog that took it, and does not give it back over where the user went', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const field = make('input', dialog) as HTMLInputElement;
        field.focus();
        const close = openModalLayer(dialog);
        expect(document.activeElement).toBe(field);
        // The user moved to a field on the page (it was made live by something else) while the dialog was open.
        const elsewhere = make('input', document.body) as HTMLInputElement;
        elsewhere.focus();
        close();
        expect(document.activeElement).toBe(elsewhere);
    });

    it('puts focus back on the dialog when the focused element goes with the content, while it is the top one', async () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const button = make('button', dialog) as HTMLButtonElement;
        const close = openModalLayer(dialog);
        button.focus();
        expect(document.activeElement).toBe(button);
        button.remove();
        await Promise.resolve();
        expect(document.activeElement).toBe(dialog);
        close();
    });

    it('does not put focus on a dialog that is not the top one', async () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const lower = make('div', layer);
        const upper = make('div', layer);
        const closeLower = openModalLayer(lower);
        const closeUpper = openModalLayer(upper);
        expect(document.activeElement).toBe(upper);
        // Focus goes nowhere, and something in the lower dialog changes: the lower one is not the one to take it.
        (document.activeElement as HTMLElement).blur();
        lower.append(document.createElement('span'));
        await Promise.resolve();
        expect(document.activeElement).toBe(document.body);
        // The top one is: a change in it puts focus on it.
        upper.append(document.createElement('span'));
        await Promise.resolve();
        expect(document.activeElement).toBe(upper);
        closeUpper();
        closeLower();
    });

    it('puts focus back on the dialog when it falls to <body> by a click on what is not a control, but not when the window was left', async () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const field = make('input', dialog) as HTMLInputElement;
        field.focus();
        const close = openModalLayer(dialog);
        const hasFocus = vi.spyOn(document, 'hasFocus');
        hasFocus.mockReturnValue(true);
        field.blur();
        await Promise.resolve();
        await Promise.resolve();
        expect(document.activeElement).toBe(dialog);
        // The window lost focus (another tab): `focusout` with nowhere to go, and the field keeps it.
        field.focus();
        hasFocus.mockReturnValue(false);
        field.blur();
        await Promise.resolve();
        await Promise.resolve();
        expect(document.activeElement).toBe(document.body);
        close();
    });
});

describe('openModalLayer: what it was said to leave alone', () => {
    it('closes once: a second call takes no other dialog\'s count off the same elements', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const first = make('div', layer);
        const second = make('div', layer);
        const closeFirst = openModalLayer(first);
        const closeSecond = openModalLayer(second);
        expect(count(page)).toBe('2');
        closeFirst();
        closeFirst();
        closeFirst();
        expect(count(page)).toBe('1');
        expect(inert(page)).toBe(true);
        expect(document.documentElement.getAttribute('data-chat-scroll-lock')).toBe('1');
        closeSecond();
        expect(inert(page)).toBe(false);
        expect(document.documentElement.hasAttribute('data-chat-scroll-lock')).toBe(false);
    });

    it('starts where it is told, and gives focus back to what had it, not to the field it started in', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const field = make('input', dialog) as HTMLInputElement;
        make('button', dialog);
        const close = openModalLayer(dialog, () => field);
        expect(document.activeElement).toBe(field);
        close();
        expect(document.activeElement).toBe(pageButton);
    });

    it('has no one to give focus back to when a field took it by itself (`autoFocus` commits before the dialog opens)', () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const field = make('input', dialog) as HTMLInputElement;
        field.focus();
        const close = openModalLayer(dialog);
        field.blur();
        close();
        // Not the field that is in the dialog that closes, and not a guess: nothing is given.
        expect(document.activeElement).toBe(document.body);
    });

    it('does not take focus back from where the user went when that is another element of the page, and not from where the window\'s focus left to', async () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const field = make('input', dialog) as HTMLInputElement;
        const close = openModalLayer(dialog, () => field);
        const elsewhere = make('button', document.body) as HTMLButtonElement;
        vi.spyOn(document, 'hasFocus').mockReturnValue(true);
        elsewhere.focus();
        await Promise.resolve();
        await Promise.resolve();
        // `focusout` had somewhere to go: the dialog does not pull it back (nobody, the page's `inert` apart, keeps it from going).
        expect(document.activeElement).toBe(elsewhere);
        close();
    });

    it('does not take focus back while it is on its way to another element: the browser has `<body>` active for the `focusout` and the next element has not got it yet', async () => {
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const button = make('button', dialog) as HTMLButtonElement;
        const other = make('button', dialog);
        const close = openModalLayer(dialog, () => button);
        await Promise.resolve();
        vi.spyOn(document, 'hasFocus').mockReturnValue(true);
        const focus = vi.spyOn(dialog, 'focus');
        const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
        // A click on a control of the dialog itself: focus goes from the button to another button of it.
        button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: other }));
        await Promise.resolve();
        await Promise.resolve();
        expect(focus).not.toHaveBeenCalled();
        // And to nowhere (the pointer on a backdrop): the dialog takes it back.
        button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
        await Promise.resolve();
        await Promise.resolve();
        expect(focus).toHaveBeenCalledTimes(1);
        active.mockRestore();
        close();
    });

    it('does not give focus back to what was made inert by the page while the dialog was open', () => {
        const box = make('div', page, { id: 'box' });
        const opener = make('button', box) as HTMLButtonElement;
        opener.focus();
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const close = openModalLayer(dialog);
        box.setAttribute('inert', '');
        close();
        expect(document.activeElement).not.toBe(opener);
    });

    it('puts back what the page wrote on <html> one longhand at a time, with its priority, and leaves what the page changed while it was open', () => {
        const html = document.documentElement;
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        html.style.setProperty('overflow-y', 'scroll', 'important');
        const close = openModalLayer(dialog);
        expect(html.style.overflowX).toBe('hidden');
        expect(html.style.overflowY).toBe('hidden');
        close();
        expect(html.style.overflowX).toBe('');
        expect(html.style.overflowY).toBe('scroll');
        expect(html.style.getPropertyPriority('overflow-y')).toBe('important');
        expect(html.getAttribute('style')).toBe('overflow-y: scroll !important;');
        // The page changed it while the dialog was open: that is what it wants now.
        const again = openModalLayer(dialog);
        html.style.setProperty('overflow-y', 'auto');
        again();
        expect(html.style.overflowY).toBe('auto');
        expect(html.style.overflowX).toBe('');
    });

    it('keeps room for the page\'s scrollbar when it takes some, and gives none otherwise', () => {
        const html = document.documentElement;
        const layer = make('div', document.body, { 'data-ai-chat-layer': '' });
        const dialog = make('div', layer);
        const clientWidth = vi.spyOn(html, 'clientWidth', 'get');
        // jsdom has no layout: the window is 1024 wide.
        clientWidth.mockReturnValue(1009);
        const closeWith = openModalLayer(dialog);
        expect(html.style.getPropertyValue('scrollbar-gutter')).toBe('stable');
        closeWith();
        expect(html.style.getPropertyValue('scrollbar-gutter')).toBe('');
        clientWidth.mockReturnValue(window.innerWidth);
        const closeWithout = openModalLayer(dialog);
        expect(html.style.getPropertyValue('scrollbar-gutter')).toBe('');
        closeWithout();
    });
});

// --- the hook, in React ------------------------------------------------------

const Dialog = ({ id, layer, onClose, children, initialFocus }: { id: string; layer: HTMLElement; onClose: () => void; children?: ReactNode; initialFocus?: InitialFocus }) => {
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose, { initialFocus });
    return createPortal(
        <div ref={layerRef} onKeyDown={onKeyDown} role="dialog" aria-modal="true" id={id}>
            {children}
        </div>,
        layer,
    );
};

let host: HTMLDivElement;
let layer: HTMLDivElement;
let root: Root;

const mount = (ui: (layer: HTMLElement) => ReactNode, strict = false) => {
    host = make('div', page) as HTMLDivElement;
    layer = make('div', document.body, { 'data-ai-chat-layer': '' }) as HTMLDivElement;
    root = createRoot(host);
    act(() => root.render(strict ? <StrictMode>{ui(layer)}</StrictMode> : ui(layer)));
};

const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
};

describe('useChatModalLayer', () => {
    it('opens a dialog when its element is mounted and closes it when it goes, in StrictMode too', () => {
        for (const strict of [false, true]) {
            const Probe = () => {
                const [open, setOpen] = useState(true);
                return open ? <Dialog id="d" layer={layer} onClose={() => setOpen(false)} /> : null;
            };
            mount(() => <Probe />, strict);
            expect(inert(page)).toBe(true);
            expect(count(page)).toBe('1');
            expect(document.getElementById('d')?.getAttribute('data-chat-modal')).toBe('1');
            press(document.getElementById('d')!, 'Escape');
            expect(document.getElementById('d')).toBeNull();
            expect(inert(page)).toBe(false);
            expect(count(page)).toBeNull();
            act(() => root.unmount());
            host.remove();
            layer.remove();
        }
    });

    it('lets go of everything when the chat is unmounted with a dialog open', () => {
        mount((place) => <Dialog id="d" layer={place} onClose={() => undefined} />);
        expect(inert(host.parentElement!)).toBe(true);
        act(() => root.unmount());
        expect(inert(page)).toBe(false);
        expect(count(page)).toBeNull();
        expect(document.documentElement.hasAttribute('data-chat-scroll-lock')).toBe(false);
    });

    it('closes the dialog on Escape, with the latest onClose, and stops every key at the dialog', () => {
        const closed: string[] = [];
        const Probe = ({ tag }: { tag: string }) => <Dialog id="d" layer={layer} onClose={() => closed.push(tag)}><input id="field" /></Dialog>;
        mount(() => <Probe tag="one" />);
        const heard: string[] = [];
        const listen = (event: Event) => heard.push(`${event.type}:${(event as KeyboardEvent).key}`);
         
        window.addEventListener('keydown', listen);
         
        document.addEventListener('keydown', listen);
         
        document.body.addEventListener('keydown', listen);
        try {
            act(() => root.render(<Probe tag="two" />));
            const escape = press(document.getElementById('field')!, 'Escape');
            expect(closed).toEqual(['two']);
            expect(escape.defaultPrevented).toBe(true);
            press(document.getElementById('d')!, 'a');
            press(document.getElementById('field')!, 'Tab');
            // Not one of them reached the page's own listeners, from the field or from the dialog itself.
            expect(heard).toEqual([]);
        } finally {
            window.removeEventListener('keydown', listen);
            document.removeEventListener('keydown', listen);
            document.body.removeEventListener('keydown', listen);
        }
    });

    it('does not take Escape while an input method is composing, and lets that Escape cancel the composition', () => {
        const onClose = vi.fn();
        mount((place) => <Dialog id="d" layer={place} onClose={onClose}><input id="field" /></Dialog>);
        const composing = press(document.getElementById('field')!, 'Escape', { isComposing: true });
        expect(onClose).not.toHaveBeenCalled();
        expect(composing.defaultPrevented).toBe(false);
        const safari = press(document.getElementById('field')!, 'Escape', { keyCode: 229 });
        expect(onClose).not.toHaveBeenCalled();
        expect(safari.defaultPrevented).toBe(false);
        press(document.getElementById('field')!, 'Escape');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closes only the top dialog when one is opened from another, and gives focus back to the one underneath', () => {
        const Probe = () => {
            const [confirm, setConfirm] = useState(false);
            const [open, setOpen] = useState(true);
            return (
                <>
                    {open && (
                        <Dialog id="outer" layer={layer} onClose={() => setOpen(false)}>
                            <button id="ask" type="button" onClick={() => setConfirm(true)}>delete</button>
                        </Dialog>
                    )}
                    {confirm && <Dialog id="inner" layer={layer} onClose={() => setConfirm(false)} />}
                </>
            );
        };
        mount(() => <Probe />);
        const ask = document.getElementById('ask') as HTMLButtonElement;
        ask.focus();
        act(() => ask.click());
        expect(document.activeElement?.id).toBe('inner');
        expect(inert(document.getElementById('outer')!)).toBe(true);
        press(document.activeElement!, 'Escape');
        expect(document.getElementById('inner')).toBeNull();
        expect(document.getElementById('outer')).not.toBeNull();
        expect(inert(document.getElementById('outer')!)).toBe(false);
        expect(document.activeElement).toBe(ask);
        press(document.activeElement!, 'Escape');
        expect(document.getElementById('outer')).toBeNull();
        expect(inert(page)).toBe(false);
    });

    it('lets a menu inside the dialog take Escape for itself', () => {
        const Probe = () => {
            const [menu, setMenu] = useState(true);
            const [open, setOpen] = useState(true);
            return open ? (
                <Dialog id="d" layer={layer} onClose={() => setOpen(false)}>
                    {menu && (
                        <div
                            id="menu"
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === 'Escape') setMenu(false);
                            }}
                        >
                            <button type="button" id="item">item</button>
                        </div>
                    )}
                </Dialog>
            ) : null;
        };
        mount(() => <Probe />);
        press(document.getElementById('item')!, 'Escape');
        expect(document.getElementById('menu')).toBeNull();
        expect(document.getElementById('d')).not.toBeNull();
        press(document.getElementById('d')!, 'Escape');
        expect(document.getElementById('d')).toBeNull();
    });

    it('does not take the repeats of an Escape held down: one Escape closes one dialog', () => {
        const Probe = () => {
            const [confirm, setConfirm] = useState(true);
            const [open, setOpen] = useState(true);
            return (
                <>
                    {open && <Dialog id="outer" layer={layer} onClose={() => setOpen(false)} />}
                    {confirm && <Dialog id="inner" layer={layer} onClose={() => setConfirm(false)} />}
                </>
            );
        };
        mount(() => <Probe />);
        const heard: string[] = [];
        const listen = (event: Event) => heard.push((event as KeyboardEvent).key);
         
        document.addEventListener('keydown', listen);
        try {
            press(document.getElementById('inner')!, 'Escape');
            expect(document.getElementById('inner')).toBeNull();
            const repeated = press(document.getElementById('outer')!, 'Escape', { repeat: true });
            expect(document.getElementById('outer')).not.toBeNull();
            expect(repeated.defaultPrevented).toBe(true);
            expect(heard).toEqual([]);
            press(document.getElementById('outer')!, 'Escape');
            expect(document.getElementById('outer')).toBeNull();
        } finally {
            document.removeEventListener('keydown', listen);
        }
    });

    it('starts in the field it names and gives focus back to the button that opened it (in StrictMode too)', () => {
        for (const strict of [false, true]) {
            const Probe = () => {
                const [open, setOpen] = useState(false);
                return (
                    <>
                        <button id="opener" type="button" onClick={() => setOpen(true)}>open</button>
                        {open && (
                            <Dialog id="d" layer={layer} onClose={() => setOpen(false)} initialFocus={(dialog) => dialog.querySelector('input')}>
                                <input id="field" />
                            </Dialog>
                        )}
                    </>
                );
            };
            mount(() => <Probe />, strict);
            const opener = document.getElementById('opener') as HTMLButtonElement;
            opener.focus();
            act(() => opener.click());
            expect(document.activeElement?.id).toBe('field');
            press(document.activeElement!, 'Escape');
            expect(document.getElementById('d')).toBeNull();
            expect(document.activeElement).toBe(opener);
            act(() => root.unmount());
            host.remove();
            layer.remove();
        }
    });

    it('holds no listener on the window or the document, nor a key listener anywhere but the dialog\'s own', () => {
        const onWindow = vi.spyOn(window, 'addEventListener');
        const onDocument = vi.spyOn(document, 'addEventListener');
        const onBody = vi.spyOn(document.body, 'addEventListener');
        mount((place) => <Dialog id="d" layer={place} onClose={() => undefined} />);
        const types = [...onWindow.mock.calls, ...onDocument.mock.calls, ...onBody.mock.calls].map(([type]) => type);
        expect(types.filter((type) => /^key/.test(type))).toEqual([]);
        expect(types).not.toContain('focusout');
        act(() => root.unmount());
        onWindow.mockRestore();
        onDocument.mockRestore();
        onBody.mockRestore();
    });

    it('works with two copies of the chat on a page: the count is in the document, not in a module', async () => {
        // A second copy of this module (another bundle on the same page) shares nothing but the document.
        vi.resetModules();
        const second = await import('../modalLayer');
        const layerA = make('div', document.body, { 'data-ai-chat-layer': '' });
        const layerB = make('div', document.body, { 'data-ai-chat-layer': '' });
        const a = make('div', layerA);
        const b = make('div', layerB);
        const closeA = openModalLayer(a);
        const closeB = second.openModalLayer(b);
        expect(count(page)).toBe('2');
        expect(inert(layerA)).toBe(true);
        expect(inert(layerB)).toBe(false);
        closeA();
        expect(count(page)).toBe('1');
        closeB();
        expect(inert(page)).toBe(false);
        expect(count(page)).toBeNull();
    });
});
