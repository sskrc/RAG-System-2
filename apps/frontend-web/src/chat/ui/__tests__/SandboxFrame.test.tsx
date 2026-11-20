// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SandboxFrame from '../SandboxFrame';
import { SANDBOX_ATTRIBUTE, documentKey, isReadyFrom } from '../sandboxMessage';

// The frame a model's page runs in (SandboxFrame.tsx): an opaque origin and nothing else, and one message taken, from
// that frame's own window, from an opaque origin, saying it is ready. That the page really reaches nothing of its parent
// (its DOM, its cookies, its storage, the top window's place) is `examples/modalLayerCheck.mjs`, in a real browser.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mount: HTMLElement;
let root: Root;

beforeEach(() => {
    document.body.replaceChildren();
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
});

afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

const frame = () => mount.querySelector<HTMLIFrameElement>('iframe')!;
const draw = (html = '<p>one</p>') => act(() => root.render(<SandboxFrame html={html} title="Pendulum" src="/simulation-host.html" className="mine" />));
/** A message from `source`, as a window hears it. */
const say = (source: MessageEventSource | null, data: unknown, origin = 'null') => act(() => {
    window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
});
const READY = { type: 'preview-frame:ready' };

describe('the frame', () => {
    it('is sandboxed to run scripts and nothing else: no same origin, no popups, no navigation of the top window, no forms', () => {
        draw();
        expect(frame().getAttribute('sandbox')).toBe('allow-scripts');
        expect(SANDBOX_ATTRIBUTE).toBe('allow-scripts');
        const tokens = (frame().getAttribute('sandbox') ?? '').split(/\s+/);
        expect(tokens).toEqual(['allow-scripts']);
        for (const forbidden of ['allow-same-origin', 'allow-popups', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-forms', 'allow-modals', 'allow-popups-to-escape-sandbox']) {
            expect(tokens, forbidden).not.toContain(forbidden);
        }
    });

    it('takes no `sandbox` of its own from a caller: the attribute is the one, whatever is passed', () => {
        const forged: { html: string; title: string; src: string; sandbox: string } = { html: 'x', title: 't', src: '/s.html', sandbox: 'allow-scripts allow-same-origin' };
        act(() => root.render(<SandboxFrame {...forged} />));
        expect(frame().getAttribute('sandbox')).toBe('allow-scripts');
    });

    it('loads the page the app serves, is titled, and carries the part\'s class', () => {
        draw();
        expect(frame().getAttribute('src')).toBe('/simulation-host.html');
        expect(frame().getAttribute('title')).toBe('Pendulum');
        expect(frame().classList.contains('mine')).toBe(true);
    });

    it('is a fresh frame for a different document, and the same frame for the same', () => {
        draw('<p>one</p>');
        const first = frame();
        draw('<p>one</p>');
        expect(frame()).toBe(first);
        draw('<p>two</p>');
        expect(frame()).not.toBe(first);
    });
});

describe('what it says to the frame, and when', () => {
    it('hands the document to the frame when that frame says it is ready, to that window and with `*` (the only target an opaque origin has)', () => {
        draw('<p>hello</p>');
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        say(frame().contentWindow, READY);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith({ type: 'preview-frame:load', html: '<p>hello</p>' }, '*');
    });

    it('answers the first "ready" and no other: a page that says it a thousand times is not sent its document a thousand times', () => {
        draw('<p>hello</p>');
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        for (let times = 0; times < 1000; times += 1) say(frame().contentWindow, READY);
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('answers again once the frame is a new one (a new document)', () => {
        draw('<p>one</p>');
        say(frame().contentWindow, READY);
        draw('<p>two</p>');
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        say(frame().contentWindow, READY);
        say(frame().contentWindow, READY);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith({ type: 'preview-frame:load', html: '<p>two</p>' }, '*');
    });

    it('hands the latest document: a frame that was drawn again for new html', () => {
        draw('<p>old</p>');
        draw('<p>new</p>');
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        say(frame().contentWindow, READY);
        expect(post).toHaveBeenCalledWith({ type: 'preview-frame:load', html: '<p>new</p>' }, '*');
    });

    it('does not answer a message from another window (the page itself, another frame, no source)', () => {
        draw();
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        const other = document.createElement('iframe');
        document.body.append(other);
        say(window, READY);
        say(other.contentWindow, READY);
        say(null, READY);
        expect(post).not.toHaveBeenCalled();
    });

    it('does not answer a message from an origin that is not opaque (a frame that has its page\'s own origin)', () => {
        draw();
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        say(frame().contentWindow, READY, 'http://127.0.0.1:5173');
        say(frame().contentWindow, READY, '');
        expect(post).not.toHaveBeenCalled();
    });

    it('does not answer a message that is not "ready" (anything else the frame might say)', () => {
        draw();
        const post = vi.spyOn(frame().contentWindow!, 'postMessage');
        for (const data of [{ type: 'preview-frame:load', html: 'x' }, { type: 'ready' }, {}, null, 'preview-frame:ready', 7, { type: ['preview-frame:ready'] }]) say(frame().contentWindow, data);
        expect(post).not.toHaveBeenCalled();
    });

    it('stops listening when it goes: no listener left on the window', () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        draw();
        const added = add.mock.calls.filter(([type]) => type === 'message').map(([, listener]) => listener);
        expect(added.length).toBe(1);
        act(() => root.unmount());
        expect(remove.mock.calls.filter(([type]) => type === 'message').map(([, listener]) => listener)).toContain(added[0]);
        root = createRoot(mount);
    });
});

describe('what counts as "ready"', () => {
    const self = {} as Window;
    it('wants this frame, the opaque origin, and the type, all three', () => {
        expect(isReadyFrom({ source: self, origin: 'null', data: READY }, self)).toBe(true);
        expect(isReadyFrom({ source: {} as Window, origin: 'null', data: READY }, self)).toBe(false);
        expect(isReadyFrom({ source: self, origin: 'https://a.example', data: READY }, self)).toBe(false);
        expect(isReadyFrom({ source: self, origin: 'null', data: { type: 'x' } }, self)).toBe(false);
        expect(isReadyFrom({ source: self, origin: 'null', data: READY }, null)).toBe(false);
        expect(isReadyFrom({ source: null, origin: 'null', data: READY }, undefined)).toBe(false);
    });

    it('tells one document from the next by length and a hash', () => {
        expect(documentKey('a')).not.toBe(documentKey('b'));
        expect(documentKey('abc')).toBe(documentKey('abc'));
        expect(documentKey('')).toBe('0:' + (0x811c9dc5).toString(36));
    });
});
