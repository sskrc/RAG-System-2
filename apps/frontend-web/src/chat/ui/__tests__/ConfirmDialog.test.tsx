// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatLayerContext, useChatLayer } from '../../chatLayer';
import ConfirmDialog from '../ConfirmDialog';

// The chat's own confirm (ui/ConfirmDialog.tsx): drawn on the chat's layer, holding the keyboard and the page
// behind it while it is open, with nobody told where or how. Nothing reads it yet (U1c2 puts it where the kit's
// is); this holds what it will have to do there.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let page: HTMLElement;
let host: HTMLElement;
let root: Root;
let trigger: HTMLButtonElement;

const Chat = ({ open, onClose, onConfirm }: { open: boolean; onClose: () => void; onConfirm: () => void | Promise<unknown> }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return (
        <div ref={box}>
            <ChatLayerContext.Provider value={layer}>
                <ConfirmDialog isOpen={open} onClose={onClose} onConfirm={onConfirm} icon="!" title="Delete?" message="This cannot be undone." confirmLabel="Delete" cancelLabel="Cancel" />
            </ChatLayerContext.Provider>
        </div>
    );
};

beforeEach(() => {
    page = document.createElement('div');
    page.id = 'root';
    trigger = document.createElement('button');
    host = document.createElement('div');
    page.append(trigger, host);
    document.body.append(page);
    trigger.focus();
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    page.remove();
    document.body.replaceChildren();
    for (const name of ['data-chat-scroll-lock', 'data-chat-scroll-was', 'style']) document.documentElement.removeAttribute(name);
});

const layer = () => document.querySelector<HTMLElement>('[data-ai-chat-layer]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (name: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === name)!;

describe('ConfirmDialog', () => {
    it('draws nothing until it is open, then on the chat\'s layer, named by its title and message', () => {
        act(() => root.render(<Chat open={false} onClose={() => undefined} onConfirm={() => undefined} />));
        expect(dialog()).toBeNull();
        act(() => root.render(<Chat open onClose={() => undefined} onConfirm={() => undefined} />));
        expect(dialog()!.closest('[data-ai-chat-layer]')).toBe(layer());
        expect(dialog()!.getAttribute('aria-modal')).toBe('true');
        expect(document.getElementById(dialog()!.getAttribute('aria-labelledby')!)?.textContent).toBe('Delete?');
        expect(document.getElementById(dialog()!.getAttribute('aria-describedby')!)?.textContent).toBe('This cannot be undone.');
        // Its backdrop is the one beside it that stays live; the page is out of reach and counted.
        expect(layer().querySelector('[data-chat-backdrop]')).not.toBeNull();
        expect(page.hasAttribute('inert')).toBe(true);
        expect(page.getAttribute('data-chat-inert')).toBe('1');
        expect(document.activeElement).toBe(dialog());
        act(() => root.render(<Chat open={false} onClose={() => undefined} onConfirm={() => undefined} />));
        expect(page.hasAttribute('inert')).toBe(false);
        expect(document.activeElement).toBe(trigger);
    });

    it('closes on Escape and on the backdrop, and keeps every key from the page', () => {
        const onClose = vi.fn();
        act(() => root.render(<Chat open onClose={onClose} onConfirm={() => undefined} />));
        const heard: string[] = [];
        const listen = (event: Event) => heard.push((event as KeyboardEvent).key);
         
        document.addEventListener('keydown', listen);
        try {
            act(() => { button('Delete').dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })); });
            act(() => { dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
            expect(heard).toEqual([]);
        } finally {
            document.removeEventListener('keydown', listen);
        }
        expect(onClose).toHaveBeenCalledTimes(1);
        act(() => layer().querySelector<HTMLElement>('[data-chat-backdrop]')!.click());
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('is not closed by Escape or the backdrop while the confirm settles, and cannot confirm twice', async () => {
        const onClose = vi.fn();
        let settle: () => void = () => undefined;
        const onConfirm = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
        act(() => root.render(<Chat open onClose={onClose} onConfirm={onConfirm} />));
        act(() => button('Delete').click());
        expect(button('Delete').disabled).toBe(true);
        act(() => button('Delete').click());
        act(() => { dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        act(() => layer().querySelector<HTMLElement>('[data-chat-backdrop]')!.click());
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { settle(); });
        expect(button('Delete').disabled).toBe(false);
    });
});
