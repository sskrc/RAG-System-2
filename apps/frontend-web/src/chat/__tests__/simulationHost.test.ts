// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The page that holds a simulation's frame (assets/simulation-host.js), run as a page runs it: it relays the frame's
// "ready" up to the app, and hands the document the app sends down to the frame. A model's page, which runs in the frame
// and can post to its parent as often as it likes, must not be able to make this page post to the app as often.

const SCRIPT = readFileSync(resolve(import.meta.dirname, '../assets/simulation-host.js'), 'utf8');

let frame: HTMLIFrameElement;
let toApp: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    document.body.replaceChildren();
    // In a page that is its own top window `window.parent` is the window: what it posts up is posted to itself.
    toApp = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    new Function(SCRIPT)();
    document.dispatchEvent(new Event('DOMContentLoaded'));
    frame = document.querySelector('iframe')!;
});

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

const fromFrame = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data, origin: 'null' }));
const upward = (type: string) => toApp.mock.calls.filter((call: unknown[]) => (call[0] as { type?: string } | undefined)?.type === type).length;

describe('simulation-host.js', () => {
    it('frames the model\'s page in a sandbox of scripts and nothing else', () => {
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
        expect(frame.getAttribute('src')).toBe('simulation-frame.html');
    });

    it('tells the app once that it is ready, however many times the page in the frame says so', () => {
        for (let times = 0; times < 1000; times += 1) fromFrame({ type: 'preview-frame:ready' });
        expect(upward('preview-frame:ready')).toBe(1);
    });

    it('still passes on what the page says of itself under `simulation:`', () => {
        fromFrame({ type: 'simulation:state', n: 1 });
        expect(toApp).toHaveBeenCalledWith({ type: 'simulation:state', n: 1 }, '*');
    });

    it('hands the frame the document once, and only from the app', () => {
        const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
        fromFrame({ type: 'preview-frame:ready' });
        // A message from the app's own window (the parent, here this window) with the page's origin.
        window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'preview-frame:load', html: '<p>x</p>' }, origin: window.location.origin }));
        expect(toFrame).toHaveBeenCalledTimes(1);
        expect(toFrame).toHaveBeenCalledWith({ type: 'preview-frame:load', html: '<p>x</p>' }, '*');
        // Not one from another origin, nor from the frame itself.
        window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'preview-frame:load', html: '<p>y</p>' }, origin: 'https://other.example' }));
        fromFrame({ type: 'preview-frame:load', html: '<p>z</p>' });
        expect(toFrame).toHaveBeenCalledTimes(1);
    });
});
