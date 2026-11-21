// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBrowserFrame, type BrowserFrame } from '../browserFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let frame: BrowserFrame;

const Probe = ({ out }: { out: (value: BrowserFrame) => void }) => {
    out(useBrowserFrame());
    return null;
};

beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
    act(() => root.render(<Probe out={(value) => { frame = value; }} />));
});

afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
});

describe('useBrowserFrame (browser-in-chat-2026-11-21.md)', () => {
    it('opens the page in the chat, and closes it', () => {
        let opened = false;
        act(() => { opened = frame.open('s1'); });
        expect(opened).toBe(true);
        expect(frame.sessionId).toBe('s1');
        expect(frame.tabsOnly).toBe(false);
        act(() => frame.close());
        expect(frame.sessionId).toBeNull();
    });

    it('after a frame that was not isolated, never opens a frame again: the button opens a tab', () => {
        const tab = vi.spyOn(window, 'open').mockReturnValue(null);
        act(() => { frame.open('s1'); });
        let dropped = false;
        act(() => { dropped = frame.dropUnisolated('s1'); });
        expect(dropped).toBe(true);
        expect(frame.sessionId).toBeNull();
        expect(frame.tabsOnly).toBe(true);
        let opened = true;
        act(() => { opened = frame.open('s1'); });
        expect(opened).toBe(false);
        act(() => frame.openByUser('s1'));
        expect(frame.sessionId).toBeNull();
        expect(tab).toHaveBeenCalledWith('/browser.html?c=s1', 'chat-browser-s1');
    });

    it('does not take away a frame it did not open (a tab that is not isolated is not its own)', () => {
        let dropped = true;
        act(() => { dropped = frame.dropUnisolated('s1'); });
        expect(dropped).toBe(false);
        let opened = false;
        act(() => { opened = frame.open('s1'); });
        expect(opened).toBe(true);
    });
});
