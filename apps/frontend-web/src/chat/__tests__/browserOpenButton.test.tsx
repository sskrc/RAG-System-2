// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserOpenButton } from '../BrowserOpenButton';
import { BrowserFrameContext } from '../browser/browserFrame';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
});

const secure = (value: boolean) => Object.defineProperty(window, 'isSecureContext', { value, configurable: true });
const draw = (sessionId: string | null, failure: string) => act(() => root.render(<BrowserOpenButton sessionId={sessionId} failure={failure} />));

describe('BrowserOpenButton', () => {
    it("opens the conversation's browser page on the user's own click, and not before", () => {
        secure(true);
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        draw('s 1', 'ブラウザが開いていません (not_open)。');
        expect(open).not.toHaveBeenCalled();
        const button = host.querySelector('button');
        expect(button?.textContent).toContain('chat.browser.open');
        act(() => button?.click());
        expect(open).toHaveBeenCalledWith('/browser.html?c=s%201', 'chat-browser-s 1');
    });

    it('says the browser is not usable, with no button, on a page that is not a secure context', () => {
        secure(false);
        draw('s1', 'この画面ではブラウザを使えません (unavailable): x');
        expect(host.querySelector('button')).toBeNull();
        expect(host.textContent).toContain('chat.browser.insecure');
    });

    it('draws nothing for a failure that is not about the browser being closed', () => {
        secure(true);
        draw('s1', 'element not found');
        expect(host.innerHTML).toBe('');
        draw(null, 'ブラウザが開いていません (not_open)。');
        expect(host.innerHTML).toBe('');
    });
    it("opens the page in the chat's frame when the chat has one, not a tab (browser-in-chat-2026-11-21.md)", () => {
        secure(true);
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        const frame = { sessionId: null, open: vi.fn(() => true), dropUnisolated: vi.fn(() => false), close: vi.fn(), openByUser: vi.fn(), tabsOnly: false };
        act(() => root.render(
            <BrowserFrameContext.Provider value={frame}>
                <BrowserOpenButton sessionId="s1" failure="ブラウザが開いていません (not_open)。" />
            </BrowserFrameContext.Provider>,
        ));
        act(() => host.querySelector('button')?.click());
        expect(frame.openByUser).toHaveBeenCalledWith('s1');
        expect(open).not.toHaveBeenCalled();
        expect(host.textContent).toContain('chat.browser.openHintFrame');
    });

    it('says the page opens in a tab once a frame was found not to run it (browser-mobile-ui-2026-11-21.md)', () => {
        secure(true);
        const frame = { sessionId: null, open: vi.fn(() => false), dropUnisolated: vi.fn(() => false), close: vi.fn(), openByUser: vi.fn(), tabsOnly: true };
        act(() => root.render(
            <BrowserFrameContext.Provider value={frame}>
                <BrowserOpenButton sessionId="s1" failure="ブラウザが開いていません (not_open)。" />
            </BrowserFrameContext.Provider>,
        ));
        expect(host.textContent).toContain('chat.browser.openHint');
        expect(host.textContent).not.toContain('chat.browser.openHintFrame');
    });
});
