// @vitest-environment jsdom
import { act, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import MediaLightbox, { type LightboxMedia } from '../MediaLightbox';
import ZoomableImage from '../ZoomableImage';
import { ChatLayerContext, ChatPortal, useChatLayer } from '../../chatLayer';
import { useChatModalLayer } from '../modalLayer';

// The enlarged picture or diagram (MediaLightbox.tsx) and the picture that opens it (ZoomableImage.tsx): drawn on the
// chat's layer, modal, closed by Escape and its button and by nothing else, zoomed and moved by its buttons, wheel and
// fingers. How it reads in a real browser (the stage's size, the touch, the page behind it) is `examples/check.mjs`.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
});

const heardAbove: string[] = [];
let page: HTMLElement;
let mount: HTMLElement;
let root: Root;

const Chat = ({ children }: { children: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return (
        <div ref={box} onKeyDown={(event) => { heardAbove.push(event.key); }}>
            <ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider>
        </div>
    );
};

beforeEach(() => {
    document.body.replaceChildren();
    page = document.createElement('div');
    page.id = 'root';
    mount = document.createElement('div');
    page.append(mount);
    document.body.append(page);
    heardAbove.length = 0;
    root = createRoot(mount);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    for (const name of ['data-chat-scroll-lock', 'data-chat-scroll-was', 'style']) document.documentElement.removeAttribute(name);
});

const svg: LightboxMedia = { kind: 'svg', markup: '<svg viewBox="0 0 400 300"><path d="M0 0h400v300z"/></svg>', label: 'a chart' };
const image: LightboxMedia = { kind: 'image', src: '/pictures/plot.png', label: 'plot.png' };

/** A lightbox the page opens with its own button, as a part of the chat does. */
const Opener = ({ media }: { media: LightboxMedia }) => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" data-testid="opener" onClick={() => setOpen(true)}>open it</button>
            {open && <MediaLightbox media={media} onClose={() => setOpen(false)} />}
        </>
    );
};

const show = async (media: LightboxMedia) => {
    await act(async () => root.render(<Chat><Opener media={media} /></Chat>));
    const opener = document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!;
    opener.focus();
    await act(async () => opener.click());
    return opener;
};

const layer = () => document.querySelector<HTMLElement>('[data-ai-chat-layer]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) => dialog()!.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const keydown = (target: Element, init: KeyboardEventInit) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
/** The stage is the dialog's first child (the bar of buttons is its second), and the element it moves is the stage's only child. */
const stage = () => dialog()!.firstElementChild as HTMLElement;
const moved = () => stage().firstElementChild as HTMLElement;
const scaleOf = () => Number(/scale\(([\d.]+)\)/.exec(moved().style.transform)?.[1]);
const translateOf = () => /translate\(-50%, -50%\) translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(moved().style.transform)!.slice(1).map(Number);
const pointer = (target: Element, type: string, init: { x: number; y: number; id?: number; pointerType?: string; button?: number }) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x, clientY: init.y, button: init.button ?? 0 });
    Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 });
    Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' });
    target.dispatchEvent(event);
});

describe('the lightbox, open', () => {
    it('is a modal dialog on the chat\'s layer, named for what it shows, and nothing is drawn on <body> outside the layer', async () => {
        await show(image);
        expect(dialog()!.getAttribute('aria-modal')).toBe('true');
        expect(dialog()!.getAttribute('aria-label')).toBe('plot.png');
        expect(layer().contains(dialog())).toBe(true);
        expect([...document.body.children].filter((child) => child !== page && child !== layer())).toEqual([]);
        expect(dialog()!.hasAttribute('data-chat-modal')).toBe(true);
        expect(dialog()!.hasAttribute('data-chat-keys')).toBe(true);
    });

    it('keeps the page out of reach while it is open and gives it back', async () => {
        await show(image);
        expect(page.hasAttribute('inert')).toBe(true);
        expect(layer().hasAttribute('inert')).toBe(false);
        await act(async () => button('chat.ui.common.close').click());
        expect(dialog()).toBeNull();
        expect(page.hasAttribute('inert')).toBe(false);
        expect(page.hasAttribute('data-chat-inert')).toBe(false);
    });

    it('puts focus on the close button, and gives it back to the button that opened it', async () => {
        const opener = await show(image);
        expect(document.activeElement).toBe(button('chat.ui.common.close'));
        await act(async () => button('chat.ui.common.close').click());
        expect(document.activeElement).toBe(opener);
    });

    it('closes on Escape, and the page above does not hear the key', async () => {
        const opener = await show(image);
        keydown(button('chat.ui.common.close'), { key: 'Escape' });
        expect(dialog()).toBeNull();
        expect(heardAbove).toEqual([]);
        expect(document.activeElement).toBe(opener);
    });

    it('is not closed by an Escape that is an input method\'s, nor by one held down', async () => {
        await show(image);
        keydown(dialog()!, { key: 'Escape', isComposing: true });
        keydown(dialog()!, { key: 'Escape', keyCode: 229 });
        keydown(dialog()!, { key: 'Escape', repeat: true });
        expect(dialog()).not.toBeNull();
        keydown(dialog()!, { key: 'Escape' });
        expect(dialog()).toBeNull();
    });

    it('lets no key typed in it go up to the page', async () => {
        await show(image);
        for (const name of ['a', 'ArrowLeft', 'ArrowRight', 'Enter', '+', '-', 'Tab']) keydown(dialog()!, { key: name });
        expect(heardAbove).toEqual([]);
        expect(dialog()).not.toBeNull();
    });

    it('is not closed by a click on the picture or the stage, only by its button and Escape', async () => {
        await show(image);
        await act(async () => stage().click());
        await act(async () => dialog()!.querySelector<HTMLElement>('img')!.click());
        expect(dialog()).not.toBeNull();
    });

    it('wears no name the host\'s own stylesheet could meet', async () => {
        await show(image);
        const classes = [dialog()!, ...dialog()!.querySelectorAll<HTMLElement>('*')].flatMap((element) => [...element.classList]);
        expect(classes.length).toBeGreaterThan(5);
        const MODULE_NAME = /^(?:_[A-Za-z0-9-]+_[A-Za-z0-9]{4,}|lucide(?:-[a-z0-9-]+)?|chat-(?:ctl|hv|lightbox)-[a-z0-9-]+)$/;
        expect(classes.filter((name) => !MODULE_NAME.test(name))).toEqual([]);
    });
});

describe('what it shows', () => {
    it('is the picture, with the label as its text and not draggable out', async () => {
        await show(image);
        const picture = dialog()!.querySelector('img')!;
        expect(picture.getAttribute('src')).toBe('/pictures/plot.png');
        expect(picture.getAttribute('alt')).toBe('plot.png');
        expect(picture.getAttribute('draggable')).toBe('false');
    });

    it('has a link to open the picture on its own for an image, and none for a diagram', async () => {
        await show(image);
        const link = button('chat.ui.media.openInNewTab') as HTMLAnchorElement;
        expect(link.getAttribute('href')).toBe('/pictures/plot.png');
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noreferrer');
    });

    it('draws a diagram\'s markup at the size its viewBox says, with no link to open', async () => {
        await show(svg);
        expect(dialog()!.querySelector('svg')).not.toBeNull();
        const wrapper = dialog()!.querySelector<HTMLElement>('svg')!.parentElement!;
        expect(wrapper.style.width).toBe('400px');
        expect(wrapper.style.height).toBe('300px');
        expect(dialog()!.querySelector('a')).toBeNull();
    });

    it('does not take a viewBox that is no size (zero, negative, not a number, past reason) for one: the next thing, else a default', async () => {
        for (const markup of ['<svg viewBox="0 0 0 300" width="120" height="60"></svg>', '<svg viewBox="0 0 -5 300" width="120" height="60"></svg>', '<svg viewBox="0 0 1e999 300" width="120" height="60"></svg>', '<svg viewBox="0 0 99999 300" width="120" height="60"></svg>', '<svg viewBox="a b c d" width="120" height="60"></svg>']) {
            await act(async () => root.render(<Chat><Opener key={markup} media={{ kind: 'svg', markup, label: 'd' }} /></Chat>));
            await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!.click());
            expect(dialog()!.querySelector<HTMLElement>('svg')!.parentElement!.style.width, markup).toBe('120px');
            await act(async () => button('chat.ui.common.close').click());
        }
        // And past reason in the attributes too: the default.
        await act(async () => root.render(<Chat><Opener key="huge" media={{ kind: 'svg', markup: '<svg width="999999" height="60"></svg>', label: 'd' }} /></Chat>));
        await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!.click());
        expect(dialog()!.querySelector<HTMLElement>('svg')!.parentElement!.style.width).toBe('800px');
    });

    it('takes the size of a diagram without a viewBox from its width and height, else a default', async () => {
        await show({ kind: 'svg', markup: '<svg width="120" height="60"></svg>', label: 'small' });
        expect(dialog()!.querySelector<HTMLElement>('svg')!.parentElement!.style.width).toBe('120px');
        await act(async () => button('chat.ui.common.close').click());
        await act(async () => root.render(<Chat><Opener media={{ kind: 'svg', markup: '<svg></svg>', label: 'none' }} /></Chat>));
        await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!.click());
        expect(dialog()!.querySelector<HTMLElement>('svg')!.parentElement!.style.width).toBe('800px');
    });

    it('names its buttons from the chat\'s own words, not the host\'s', async () => {
        await show(image);
        const labels = [...dialog()!.querySelectorAll('[aria-label]')].map((element) => element.getAttribute('aria-label')).filter((label) => label !== 'plot.png');
        expect(labels).toEqual(['chat.ui.media.zoomOut', 'chat.ui.media.zoomIn', 'chat.ui.media.fitToScreen', 'chat.ui.media.openInNewTab', 'chat.ui.common.close']);
    });
});

describe('a picture that cannot be loaded', () => {
    it('says so where it would have been, and the screen is not left empty', async () => {
        await show(image);
        act(() => { dialog()!.querySelector('img')!.dispatchEvent(new Event('error')); });
        expect(dialog()!.querySelector('img')).toBeNull();
        expect(dialog()!.querySelector('[role="status"]')!.textContent).toBe('chat.ui.media.loadFailed');
        // It can still be closed, and the link to the picture is still there.
        expect(button('chat.ui.media.openInNewTab')).not.toBeNull();
        await act(async () => button('chat.ui.common.close').click());
        expect(dialog()).toBeNull();
    });
});

describe('zoom and move', () => {
    it('zooms in and out by its buttons, and fits again', async () => {
        await show(svg);
        const fitted = scaleOf();
        expect(Number.isFinite(fitted)).toBe(true);
        await act(async () => button('chat.ui.media.zoomIn').click());
        expect(scaleOf()).toBeCloseTo(fitted * 1.25, 2);
        await act(async () => button('chat.ui.media.zoomIn').click());
        expect(scaleOf()).toBeCloseTo(fitted * 1.25 * 1.25, 2);
        await act(async () => button('chat.ui.media.zoomOut').click());
        expect(scaleOf()).toBeCloseTo(fitted * 1.25, 2);
        await act(async () => button('chat.ui.media.fitToScreen').click());
        expect(scaleOf()).toBeCloseTo(fitted, 2);
    });

    it('zooms with the wheel, in on a turn toward the reader\'s eye and out on the other, and the page does not scroll', async () => {
        await show(svg);
        const fitted = scaleOf();
        const up = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 0, clientY: 0 });
        act(() => { stage().dispatchEvent(up); });
        expect(up.defaultPrevented).toBe(true);
        expect(scaleOf()).toBeGreaterThan(fitted);
        const zoomed = scaleOf();
        act(() => { stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 200, clientX: 0, clientY: 0 })); });
        expect(scaleOf()).toBeLessThan(zoomed);
    });

    it('moves with a drag of the pointer, and a press on a button of the lightbox does not start one', async () => {
        await show(svg);
        expect(translateOf()).toEqual([0, 0]);
        pointer(stage(), 'pointerdown', { x: 100, y: 100 });
        pointer(stage(), 'pointermove', { x: 160, y: 130 });
        expect(translateOf()).toEqual([60, 30]);
        pointer(stage(), 'pointerup', { x: 160, y: 130 });
        // A move after the pointer is up moves nothing.
        pointer(stage(), 'pointermove', { x: 300, y: 300 });
        expect(translateOf()).toEqual([60, 30]);
        await act(async () => button('chat.ui.media.fitToScreen').click());
        expect(translateOf()).toEqual([0, 0]);
    });

    it('pinches with two fingers: spreading them zooms in', async () => {
        await show(svg);
        const fitted = scaleOf();
        pointer(stage(), 'pointerdown', { x: -50, y: 0, id: 1, pointerType: 'touch' });
        pointer(stage(), 'pointerdown', { x: 50, y: 0, id: 2, pointerType: 'touch' });
        pointer(stage(), 'pointermove', { x: -100, y: 0, id: 1, pointerType: 'touch' });
        pointer(stage(), 'pointermove', { x: 100, y: 0, id: 2, pointerType: 'touch' });
        expect(scaleOf()).toBeCloseTo(fitted * 2, 2);
    });
});

describe('the stage\'s fingers and wheel, in detail', () => {
    const wheelBy = (deltaY: number) => {
        // A wheel event cannot be built with a distance that is no number; one that reports it can (a driver, an extension).
        const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: Number.isFinite(deltaY) ? deltaY : 1 });
        if (!Number.isFinite(deltaY)) Object.defineProperty(event, 'deltaY', { value: deltaY });
        act(() => { stage().dispatchEvent(event); });
        return event;
    };

    it('holds the pointer while it drags, and lets it go with it', async () => {
        await show(svg);
        const capture = vi.fn();
        (stage() as HTMLElement & { setPointerCapture: (id: number) => void }).setPointerCapture = capture;
        pointer(stage(), 'pointerdown', { x: 10, y: 10, id: 7 });
        expect(capture).toHaveBeenCalledWith(7);
    });

    it('stops a drag when the browser cancels the pointer, and a move after it moves nothing', async () => {
        await show(svg);
        pointer(stage(), 'pointerdown', { x: 100, y: 100 });
        pointer(stage(), 'pointermove', { x: 140, y: 100 });
        expect(translateOf()).toEqual([40, 0]);
        pointer(stage(), 'pointercancel', { x: 140, y: 100 });
        pointer(stage(), 'pointermove', { x: 300, y: 100 });
        expect(translateOf()).toEqual([40, 0]);
    });

    it('does not start a drag from a button or a link (a press on the bar is a press on the bar), nor from the second or right mouse button', async () => {
        await show(image);
        pointer(button('chat.ui.media.zoomIn'), 'pointerdown', { x: 10, y: 10 });
        pointer(stage(), 'pointermove', { x: 90, y: 10 });
        pointer(stage(), 'pointerdown', { x: 100, y: 100, button: 2 });
        pointer(stage(), 'pointermove', { x: 190, y: 100 });
        expect(translateOf()).toEqual([0, 0]);
    });

    it('zooms in no further than 16 times and out no further than a twentieth, however hard the wheel turns', async () => {
        await show(svg);
        for (let turns = 0; turns < 40; turns += 1) wheelBy(-5000);
        expect(scaleOf()).toBe(16);
        for (let turns = 0; turns < 80; turns += 1) wheelBy(5000);
        expect(scaleOf()).toBeCloseTo(0.05, 5);
    });

    it('ignores a turn of the wheel that is no distance (zero, or not a number) and does not take the page\'s scroll for it', async () => {
        await show(svg);
        const before = scaleOf();
        const none = wheelBy(0);
        const endless = wheelBy(Infinity);
        expect(none.defaultPrevented).toBe(false);
        expect(endless.defaultPrevented).toBe(false);
        expect(scaleOf()).toBe(before);
    });

    it('goes from the whole picture to a closer look and back with a double tap of a finger, and not for two taps far apart', async () => {
        await show(svg);
        const tap = (x: number, y: number, at: number) => {
            for (const type of ['pointerdown', 'pointerup']) {
                const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
                Object.defineProperty(event, 'pointerId', { value: 1 });
                Object.defineProperty(event, 'pointerType', { value: 'touch' });
                Object.defineProperty(event, 'timeStamp', { value: at });
                act(() => { stage().dispatchEvent(event); });
            }
        };
        const fitted = scaleOf();
        tap(0, 0, 1000);
        tap(300, 300, 1100);
        expect(scaleOf()).toBe(fitted);
        tap(0, 0, 5000);
        tap(5, 5, 5100);
        expect(scaleOf()).toBeCloseTo(Math.max(fitted * 2, 1), 5);
        tap(0, 0, 9000);
        tap(5, 5, 9100);
        expect(scaleOf()).toBeCloseTo(fitted, 5);
        // Two taps too far apart in time are two taps.
        tap(0, 0, 20000);
        tap(0, 0, 20500);
        expect(scaleOf()).toBeCloseTo(fitted, 5);
    });

    it('goes from the whole picture to a closer look and back with a double click of the mouse, and a double click on a button does neither', async () => {
        await show(svg);
        const fitted = scaleOf();
        pointer(stage(), 'pointerdown', { x: 0, y: 0 });
        pointer(stage(), 'pointerup', { x: 0, y: 0 });
        act(() => { stage().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 0, clientY: 0 })); });
        expect(scaleOf()).toBeGreaterThan(fitted);
        act(() => { stage().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 0, clientY: 0 })); });
        expect(scaleOf()).toBeCloseTo(fitted, 5);
        act(() => { button('chat.ui.media.zoomIn').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
        expect(scaleOf()).toBeCloseTo(fitted * 1.0, 5);
    });
});

describe('ZoomableImage', () => {
    const draw = async (props: { href?: string } = {}) => {
        await act(async () => root.render(<Chat><ZoomableImage src="/p.png" alt="the plot" {...props}>{props.href ? <span>caption</span> : null}</ZoomableImage></Chat>));
    };
    const trigger = () => mount.querySelector<HTMLElement>('button, a')!;

    it('is a button that says what it enlarges, and opens the lightbox on a click', async () => {
        await draw();
        expect(trigger().localName).toBe('button');
        expect(trigger().getAttribute('aria-label')).toBe('chat.ui.media.enlarge: the plot');
        expect(trigger().getAttribute('title')).toBe('chat.ui.media.enlarge');
        expect(dialog()).toBeNull();
        await act(async () => trigger().click());
        expect(dialog()!.getAttribute('aria-label')).toBe('the plot');
        expect(layer().contains(dialog())).toBe(true);
    });

    it('is a link that a plain click turns into the lightbox, and a modified click or the middle button leaves to the browser', async () => {
        await draw({ href: '/p.png' });
        const link = trigger() as HTMLAnchorElement;
        expect(link.localName).toBe('a');
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noreferrer');
        expect(link.textContent).toBe('caption');
        for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
            await act(async () => { link.dispatchEvent(event); });
            expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
            expect(dialog()).toBeNull();
        }
        const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
        await act(async () => { link.dispatchEvent(plain); });
        expect(plain.defaultPrevented).toBe(true);
        expect(dialog()).not.toBeNull();
    });

    it('names the picture by its alt, or by the word for enlarging when it has none', async () => {
        await act(async () => root.render(<Chat><ZoomableImage src="/p.png" alt="" /></Chat>));
        await act(async () => trigger().click());
        expect(dialog()!.getAttribute('aria-label')).toBe('chat.ui.media.enlarge');
    });

    it('closes again, and the page is as it was', async () => {
        await draw();
        trigger().focus();
        await act(async () => trigger().click());
        keydown(dialog()!, { key: 'Escape' });
        expect(dialog()).toBeNull();
        expect(page.hasAttribute('inert')).toBe(false);
        expect(document.activeElement).toBe(trigger());
    });
});

describe('over another dialog', () => {
    // A dialog of the chat with a picture in it: the lightbox opens over it, and each Escape closes only the one on top.
    const PictureDialog = ({ onClose }: { onClose: () => void }) => {
        const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
        return (
            <ChatPortal>
                <div ref={layerRef} onKeyDown={onKeyDown} role="dialog" aria-modal="true" aria-label="the card" data-testid="card">
                    <ZoomableImage src="/p.png" alt="the plot" />
                </div>
            </ChatPortal>
        );
    };
    const Opener2 = () => {
        const [open, setOpen] = useState(false);
        return (<><button type="button" data-testid="opener" onClick={() => setOpen(true)}>open</button>{open && <PictureDialog onClose={() => setOpen(false)} />}</>);
    };
    const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];

    it('is live on top of the dialog, which is out of reach under it; Escape closes the lightbox alone, then the dialog', async () => {
        await act(async () => root.render(<Chat><Opener2 /></Chat>));
        const opener = document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!;
        opener.focus();
        await act(async () => opener.click());
        const card = document.querySelector<HTMLElement>('[data-testid="card"]')!;
        expect(card.hasAttribute('inert')).toBe(false);
        const trigger = card.querySelector<HTMLButtonElement>('button')!;
        trigger.focus();
        await act(async () => trigger.click());
        expect(dialogs().length).toBe(2);
        const lightbox = dialogs().find((one) => one !== card)!;
        expect(lightbox.getAttribute('aria-label')).toBe('the plot');
        expect(lightbox.closest('[inert]')).toBeNull();
        expect(card.hasAttribute('inert')).toBe(true);
        expect(page.hasAttribute('inert')).toBe(true);
        expect(Number(lightbox.getAttribute('data-chat-modal'))).toBeGreaterThan(Number(card.getAttribute('data-chat-modal')));
        keydown(lightbox, { key: 'Escape' });
        expect(dialogs()).toEqual([card]);
        expect(card.hasAttribute('inert')).toBe(false);
        expect(page.hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(trigger);
        keydown(card, { key: 'Escape' });
        expect(dialogs()).toEqual([]);
        expect(page.hasAttribute('inert')).toBe(false);
        expect(document.activeElement).toBe(opener);
        expect(heardAbove).toEqual([]);
    });
});
