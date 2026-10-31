// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RagBackLayer from '../RagBackLayer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The preview laid over the chat takes a history entry: Back closes it
// rather than leaving the chat (ChatHost.BackLayer).

/** Back, as the browser does it: the entry moves, then popstate fires. */
const back = () => act(() => new Promise<void>((resolve) => {
    const done = () => {
        window.removeEventListener('popstate', done);
        resolve();
    };
    window.addEventListener('popstate', done);
    window.history.back();
}));

let host: HTMLElement;
let root: Root;
let close: () => void;

const mount = (onBack: () => void) => act(() => root.render(
    <RagBackLayer onBack={onBack}>{(closeLayer) => { close = closeLayer; return <p>overlay</p>; }}</RagBackLayer>,
));

beforeEach(() => {
    window.history.replaceState(null, '', '/chat');
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

describe('RagBackLayer', () => {
    it('draws what it is given and pushes an entry', () => {
        const before = window.history.length;
        mount(() => {});
        expect(host.textContent).toBe('overlay');
        expect(window.history.length).toBe(before + 1);
    });

    it('tells the chat when Back is pressed', async () => {
        const onBack = vi.fn();
        mount(onBack);
        await back();
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('takes its entry away with Back when it is closed by hand, and the chat is told once', async () => {
        const onBack = vi.fn();
        mount(onBack);
        await act(async () => close());
        await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    });

    it('takes its entry away when it is unmounted while still on top', async () => {
        mount(() => {});
        const popped = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));
        act(() => root.render(null));
        await popped;
        expect(window.location.pathname).toBe('/chat');
    });
});
