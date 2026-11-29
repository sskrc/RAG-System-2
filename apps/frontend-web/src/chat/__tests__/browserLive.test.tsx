// @vitest-environment jsdom
import { createInstance } from 'i18next';
import { act } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrowserLive from '../BrowserLive';
import { resources } from '../locales/index';

/** A socket that only keeps what the view sends. */
class FakeSocket {
    static OPEN = 1;
    static last: FakeSocket | null = null;
    readyState = 1;
    binaryType = 'blob';
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor() {
        FakeSocket.last = this;
    }
    send(data: string) {
        this.sent.push(data);
    }
    close() {}
}

describe('the live view of the browser', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal('WebSocket', FakeSocket);
        vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    });

    it('keeps the keys after a click on the page, and sends what is typed to the browser', async () => {
        const i18n = createInstance();
        await i18n.use(initReactI18next).init({ lng: 'ja', resources, interpolation: { escapeValue: false } });
        act(() => root.render(<I18nextProvider i18n={i18n}><BrowserLive socketUrl="ws://x/live" /></I18nextProvider>));
        const canvas = host.querySelector('canvas')!;
        const keys = host.querySelector('textarea')!;
        // jsdom has no PointerEvent: a MouseEvent of its name carries what the view reads.
        const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
        Object.assign(down, { pointerId: 1, pointerType: 'mouse' });
        canvas.setPointerCapture = () => {};
        act(() => {
            canvas.dispatchEvent(down);
        });
        // The page's own mousedown would take the focus to the body: it is cancelled.
        expect(down.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(keys);
        act(() => {
            keys.value = 'あいう';
            keys.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'あいう' }));
        });
        const sent = FakeSocket.last!.sent.map((text) => JSON.parse(text));
        expect(sent).toContainEqual({ t: 'text', text: 'あいう' });
        expect(keys.value).toBe('');
        act(() => {
            keys.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13 }));
        });
        expect(FakeSocket.last!.sent.map((text) => JSON.parse(text))).toContainEqual(expect.objectContaining({ t: 'key', kind: 'down', key: 'Enter' }));
    });
});
