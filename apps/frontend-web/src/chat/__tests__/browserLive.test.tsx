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
        await i18n.use(initReactI18next).init({ lng: 'ja', resources: { ja: { translation: resources.ja } }, interpolation: { escapeValue: false } });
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

    it('shows what an IME composes in the page, commits what it became, and sits the keys at the caret', async () => {
        const i18n = createInstance();
        await i18n.use(initReactI18next).init({ lng: 'ja', resources: { ja: { translation: resources.ja } }, interpolation: { escapeValue: false } });
        act(() => root.render(<I18nextProvider i18n={i18n}><BrowserLive socketUrl="ws://x/live" /></I18nextProvider>));
        const keys = host.querySelector('textarea')!;
        const socket = FakeSocket.last!;
        const sent = () => socket.sent.map((text) => JSON.parse(text));
        act(() => {
            keys.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
            keys.value = 'にほ';
            keys.setSelectionRange(2, 2);
            keys.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'にほ' }));
        });
        expect(sent()).toContainEqual({ t: 'compose', text: 'にほ', cursor: 2 });
        act(() => {
            keys.value = '日本';
            keys.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
        });
        expect(sent()).toContainEqual({ t: 'text', text: '日本' });
        expect(keys.value).toBe('');
        // Escape: nothing committed, and the page's composition taken back.
        act(() => {
            keys.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
            keys.value = '';
            keys.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
        });
        expect(sent().at(-1)).toEqual({ t: 'compose', text: '' });
        // The caret the server tells: the keys' field goes there (the frame fills the view at scale 1 here).
        const canvas = host.querySelector('canvas')!;
        Object.defineProperty(canvas, 'clientWidth', { value: 1280 });
        Object.defineProperty(canvas, 'clientHeight', { value: 800 });
        act(() => socket.onmessage!({ data: JSON.stringify({ t: 'caret', caret: { x: 100, y: 40, h: 20 } }) }));
        expect([keys.style.left, keys.style.top, keys.style.height]).toEqual(['100px', '40px', '20px']);
        act(() => socket.onmessage!({ data: JSON.stringify({ t: 'caret', caret: null }) }));
        expect(keys.style.left).toBe('');
    });

    it('opens the address it was opened for when the page is empty, once', async () => {
        const i18n = createInstance();
        await i18n.use(initReactI18next).init({ lng: 'ja', resources: { ja: { translation: resources.ja } }, interpolation: { escapeValue: false } });
        act(() => root.render(<I18nextProvider i18n={i18n}><BrowserLive socketUrl="ws://x/live" startUrl="https://example.com/" /></I18nextProvider>));
        const socket = FakeSocket.last!;
        const navs = () => socket.sent.map((text) => JSON.parse(text)).filter((message) => message.t === 'nav');
        act(() => socket.onmessage!({ data: JSON.stringify({ t: 'state', url: 'about:blank', title: '', loading: false }) }));
        expect(navs()).toEqual([{ t: 'nav', action: 'go', url: 'https://example.com/' }]);
        act(() => socket.onmessage!({ data: JSON.stringify({ t: 'state', url: 'about:blank', title: '', loading: false }) }));
        expect(navs()).toHaveLength(1);
        // A page that is open already is left as it is.
        act(() => root.render(<I18nextProvider i18n={i18n}><BrowserLive socketUrl="ws://y/live" startUrl="https://example.com/" /></I18nextProvider>));
        const other = FakeSocket.last!;
        act(() => other.onmessage!({ data: JSON.stringify({ t: 'state', url: 'https://news.example.org/', title: 'N', loading: false }) }));
        expect(other.sent.map((text) => JSON.parse(text)).filter((message) => message.t === 'nav')).toEqual([]);
    });

    it('draws a box instead of reaching the page while marking, and gives the frame with it', async () => {
        const i18n = createInstance();
        await i18n.use(initReactI18next).init({ lng: 'ja', resources: { ja: { translation: resources.ja } }, interpolation: { escapeValue: false } });
        const marked: Array<{ picture: File; url: string }> = [];
        act(() => root.render(<I18nextProvider i18n={i18n}><BrowserLive socketUrl="ws://x/live" onMark={(picture, url) => marked.push({ picture, url })} /></I18nextProvider>));
        const socket = FakeSocket.last!;
        act(() => socket.onmessage!({ data: JSON.stringify({ t: 'state', url: 'https://example.com/', title: 'E', loading: false }) }));
        const mark = host.querySelector<HTMLButtonElement>('button[aria-label="印を付ける"]')!;
        act(() => mark.click());
        expect(mark.getAttribute('aria-pressed')).toBe('true');
        const canvas = host.querySelector('canvas')!;
        canvas.setPointerCapture = () => {};
        Object.defineProperty(canvas, 'clientWidth', { value: 200 });
        Object.defineProperty(canvas, 'clientHeight', { value: 100 });
        canvas.width = 400;
        canvas.height = 200;
        // jsdom draws nothing: a 2D context that only takes the calls, and a blob for the picture.
        const strokes: number[][] = [];
        const context = { drawImage: () => {}, strokeRect: (...box: number[]) => strokes.push(box), strokeStyle: '', lineWidth: 0 };
        const create = document.createElement.bind(document);
        vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
            const made = create(name);
            if (name === 'canvas') {
                Object.assign(made, { getContext: () => context, toBlob: (done: (blob: Blob) => void) => done(new Blob(['png'], { type: 'image/png' })) });
            }
            return made;
        });
        const pointer = (type: string, x: number, y: number) => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
            Object.assign(event, { pointerId: 1, pointerType: 'mouse' });
            act(() => {
                canvas.dispatchEvent(event);
            });
        };
        const before = socket.sent.length;
        pointer('pointerdown', 20, 10);
        pointer('pointermove', 60, 40);
        expect(host.querySelector('[class*="markBox"]')?.hasAttribute('hidden')).toBe(false);
        pointer('pointerup', 60, 40);
        expect(socket.sent.slice(before).map((text) => JSON.parse(text)).filter((message) => message.t === 'mouse'), 'nothing reached the page').toEqual([]);
        expect(strokes).toEqual([[40, 20, 80, 60]]);
        expect(marked).toHaveLength(1);
        expect(marked[0].url).toBe('https://example.com/');
        expect(marked[0].picture.type).toBe('image/png');
        expect(mark.getAttribute('aria-pressed'), 'one mark, then the page again').toBe('false');
    });
});

