// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ScrollArea, { READER_SCROLL_EVENT } from '../ScrollArea';
import { INSET } from '../scrollThumb';

// The scrollbar the chat draws (ScrollArea.tsx): in the box of its scroller, placed from the scroller's own
// numbers, fading in and out, and dragged. jsdom has no layout, so the numbers are given to the scroller by hand;
// what the box and the thumb look like on a screen (the place, the layer, the flex fill) is `examples/check.mjs`.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The hand-given size of the scroller: what the browser would say of it. */
const size = { offsetHeight: 500, clientHeight: 500, scrollHeight: 2000, scrollTop: 0 };

let mount: HTMLElement;
let root: Root;
let observed: ResizeObserverCallback | null = null;
let watched: Element[] = [];

beforeEach(() => {
    vi.useFakeTimers();
    document.body.replaceChildren();
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
    observed = null;
    watched = [];
    class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) { observed = callback; }
        observe(target: Element) { watched.push(target); }
        unobserve() {}
        disconnect() {}
    }
    Object.assign(globalThis, { ResizeObserver: FakeResizeObserver });
    Object.assign(size, { offsetHeight: 500, clientHeight: 500, scrollHeight: 2000, scrollTop: 0 });
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    document.body.replaceChildren();
});

const Area = ({ onScroll }: { onScroll?: () => void }) => {
    const ref = useRef<HTMLDivElement>(null);
    return (
        <ScrollArea scrollerRef={ref} className="boxClass" scrollerClassName="scrollerClass" onScroll={onScroll} tabIndex={-1}>
            <p>content</p>
        </ScrollArea>
    );
};

const scroller = () => mount.querySelector<HTMLElement>('.scrollerClass')!;
const thumb = () => mount.querySelector<HTMLElement>('[data-chat-scroll-thumb]');
const give = (element: HTMLElement) => {
    for (const name of ['offsetHeight', 'clientHeight', 'scrollHeight'] as const) Object.defineProperty(element, name, { configurable: true, get: () => size[name] });
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => size.scrollTop, set: (value: number) => { size.scrollTop = value; } });
};
const draw = (onScroll?: () => void) => {
    act(() => root.render(<Area onScroll={onScroll} />));
    give(scroller());
};
/** The scroller was scrolled (or resized): the area measures. */
const scrolled = (to?: number) => act(() => {
    if (to !== undefined) size.scrollTop = to;
    scroller().dispatchEvent(new Event('scroll'));
});
const pointer = (target: Element, type: string, init: { clientY?: number; pointerId?: number } = {}) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: init.clientY ?? 0 });
    Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
    target.dispatchEvent(event);
});

describe('the box', () => {
    it('is the scroller\'s box, with the scroller and the thumb side by side in it, each carrying the part\'s own class', () => {
        draw();
        scrolled();
        const box = scroller().parentElement!;
        expect(box.classList.contains('boxClass')).toBe(true);
        expect(thumb()!.parentElement).toBe(box);
        // The box's and the scroller's classes are CSS Modules' (hashed) next to the part's own.
        expect([...box.classList].some((name) => /^_box_/.test(name))).toBe(true);
        expect([...scroller().classList].some((name) => /^_scroller_/.test(name))).toBe(true);
        expect(scroller().getAttribute('tabindex')).toBe('-1');
        expect(box.querySelector('p')!.textContent).toBe('content');
    });

    it('forwards the scroll of the scroller to the part', () => {
        const onScroll = vi.fn();
        draw(onScroll);
        scrolled();
        expect(onScroll).toHaveBeenCalledTimes(1);
    });

    it('draws no thumb while there is nothing to scroll, and takes it away when there is nothing left to', () => {
        draw();
        expect(thumb()).toBeNull();
        scrolled();
        expect(thumb()).not.toBeNull();
        size.scrollHeight = 500;
        scrolled();
        expect(thumb()).toBeNull();
    });

    it('measures again when the size changes without a scroll (a panel loaded, a row filtered)', () => {
        draw();
        size.scrollHeight = 900;
        act(() => observed?.([], {} as ResizeObserver));
        expect(thumb()).not.toBeNull();
    });
});

describe('the thumb', () => {
    it('is hidden from assistive technology and placed from the scroller\'s numbers, in the box', () => {
        draw();
        scrolled(0);
        expect(thumb()!.getAttribute('aria-hidden')).toBe('true');
        expect(thumb()!.style.top).toBe(`${INSET}px`);
        const height = parseFloat(thumb()!.style.height);
        expect(height).toBeCloseTo((500 / 2000) * (500 - INSET * 2));
        scrolled(1500);
        expect(parseFloat(thumb()!.style.top) + parseFloat(thumb()!.style.height)).toBeCloseTo(500 - INSET);
    });

    it('is not drawn anywhere but in the box: nothing on <body> or over the page', () => {
        draw();
        scrolled();
        expect([...document.body.children]).toEqual([mount]);
        expect(thumb()!.closest('body > div')).toBe(mount);
    });

    it('comes up while the reader scrolls and goes away a moment after', () => {
        draw();
        scrolled();
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
        act(() => { vi.advanceTimersByTime(899); });
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
        act(() => { vi.advanceTimersByTime(2); });
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
    });

    it('stays while the pointer rests on the list, and goes a moment after it leaves', () => {
        draw();
        scrolled();
        act(() => { scroller().dispatchEvent(new Event('pointerenter')); });
        act(() => { vi.advanceTimersByTime(5000); });
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
        act(() => { scroller().dispatchEvent(new Event('pointerleave')); });
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
        act(() => { vi.advanceTimersByTime(1000); });
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
    });

    it('does not come up by itself under a resting pointer when the content alone has grown past the box', () => {
        size.scrollHeight = 500;
        draw();
        act(() => { scroller().dispatchEvent(new Event('pointerenter')); });
        expect(thumb()).toBeNull();
        size.scrollHeight = 900;
        act(() => observed?.([], {} as ResizeObserver));
        expect(thumb()).not.toBeNull();
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
        // The pointer moving is the reader's.
        act(() => { scroller().dispatchEvent(new Event('pointermove')); });
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
    });
});

describe('measuring again', () => {
    it('watches the scroller and what is in it, so a row that grows is seen without a scroll', () => {
        draw();
        const inside = scroller().firstElementChild!;
        expect(watched).toContain(scroller());
        expect(watched).toContain(inside);
    });

    it('measures again when something is put into the scroller (a message arrives) without the size being reported', async () => {
        size.scrollHeight = 500;
        draw();
        expect(thumb()).toBeNull();
        size.scrollHeight = 900;
        await act(async () => { scroller().append(document.createElement('p')); await Promise.resolve(); });
        expect(thumb()).not.toBeNull();
    });

    it('measures again when the window is resized', () => {
        size.scrollHeight = 500;
        draw();
        size.scrollHeight = 900;
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(thumb()).not.toBeNull();
    });

    it('lets go of everything when it goes: no listener on the window, no pending fade', () => {
        const remove = vi.spyOn(window, 'removeEventListener');
        draw();
        scrolled();
        act(() => root.unmount());
        expect(remove.mock.calls.some(([type]) => type === 'resize')).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        root = createRoot(mount);
    });
});

describe('the fade', () => {
    it('starts again with each scroll: a scroll in the last moment keeps it up for the whole time again, not for what was left of the first', () => {
        draw();
        scrolled();
        act(() => { vi.advanceTimersByTime(800); });
        scrolled(10);
        act(() => { vi.advanceTimersByTime(500); });
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
        act(() => { vi.advanceTimersByTime(500); });
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
    });
});

describe('dragging the thumb', () => {
    const dragBy = (distance: number) => {
        pointer(thumb()!, 'pointerdown', { clientY: 100 });
        pointer(thumb()!, 'pointermove', { clientY: 100 + distance });
    };
    const setup = () => {
        draw();
        scrolled(0);
        // jsdom has no pointer capture.
        const element = thumb()!;
        element.setPointerCapture = vi.fn();
        element.releasePointerCapture = vi.fn();
        element.hasPointerCapture = vi.fn(() => true);
    };

    it('scrolls the scroller by the share of the track the pointer has gone, and says it is the reader\'s hand', () => {
        setup();
        const said = vi.fn();
        scroller().addEventListener(READER_SCROLL_EVENT, said);
        const travel = (500 - INSET * 2) - parseFloat(thumb()!.style.height);
        dragBy(travel / 2);
        // Half of the track is half of what can be scrolled.
        expect(size.scrollTop).toBeCloseTo((2000 - 500) / 2);
        expect(said).toHaveBeenCalledTimes(1);
        expect(thumb()!.getAttribute('data-dragging')).toBe('true');
        expect(thumb()!.getAttribute('data-visible')).toBe('true');
    });

    it('holds the pointer while it drags, lets it go at the end, and fades after', () => {
        setup();
        pointer(thumb()!, 'pointerdown', { clientY: 100 });
        expect(thumb()!.setPointerCapture).toHaveBeenCalledWith(1);
        pointer(thumb()!, 'pointerup', { clientY: 100 });
        expect(thumb()!.releasePointerCapture).toHaveBeenCalledWith(1);
        expect(thumb()!.getAttribute('data-dragging')).toBe('false');
        act(() => { vi.advanceTimersByTime(1000); });
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
    });

    it('does nothing for a move without a press (the pointer passing over the thumb)', () => {
        setup();
        pointer(thumb()!, 'pointermove', { clientY: 400 });
        expect(size.scrollTop).toBe(0);
    });

    it('ends when the browser cancels the pointer (a finger the page took for a scroll): let go, faded, and a move after it moves nothing', () => {
        setup();
        const said = vi.fn();
        scroller().addEventListener(READER_SCROLL_EVENT, said);
        pointer(thumb()!, 'pointerdown', { clientY: 100 });
        pointer(thumb()!, 'pointermove', { clientY: 150 });
        const moved = size.scrollTop;
        expect(moved).toBeGreaterThan(0);
        pointer(thumb()!, 'pointercancel', { clientY: 150 });
        expect(thumb()!.releasePointerCapture).toHaveBeenCalledWith(1);
        expect(thumb()!.getAttribute('data-dragging')).toBe('false');
        pointer(thumb()!, 'pointermove', { clientY: 400 });
        expect(size.scrollTop).toBe(moved);
        expect(said).toHaveBeenCalledTimes(1);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(thumb()!.getAttribute('data-visible')).toBe('false');
    });

    it('does not drag a thumb that has no room to move in (the least thumb fills a short track): nothing moves and nothing is said', () => {
        Object.assign(size, { offsetHeight: 24, clientHeight: 20, scrollHeight: 400 });
        draw();
        scrolled(0);
        const element = thumb()!;
        element.setPointerCapture = vi.fn();
        element.hasPointerCapture = vi.fn(() => true);
        element.releasePointerCapture = vi.fn();
        const said = vi.fn();
        scroller().addEventListener(READER_SCROLL_EVENT, said);
        pointer(element, 'pointerdown', { clientY: 100 });
        pointer(element, 'pointermove', { clientY: 200 });
        expect(size.scrollTop).toBe(0);
        expect(said).not.toHaveBeenCalled();
    });

    it('does not scroll past the ends of the content', () => {
        setup();
        dragBy(100_000);
        // The scroller clamps `scrollTop` itself; the ratio asked for is far past the end, and is the number written.
        expect(size.scrollTop).toBeGreaterThanOrEqual(1500);
    });
});
