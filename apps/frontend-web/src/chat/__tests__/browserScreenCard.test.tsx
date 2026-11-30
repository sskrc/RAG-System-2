// @vitest-environment jsdom
import { createInstance } from 'i18next';
import { act, type ReactNode } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrowserScreenCard from '../BrowserScreenCard';
import { OpenBrowserContext } from '../browserOpen';
import { ChatTransportContext, type ChatTransport } from '../chatTransport';
import { unsupportedTransport } from '../unsupportedTransport';
import { resources } from '../locales/index';

const screen = { url: 'https://example.com/', title: 'Example Domain', screenshot_id: 'shot-1' };

describe('the screen a browser call left, in the trace', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
    });

    const render = async (open: ((screen: unknown) => void) | null) => {
        const i18n = createInstance();
        await i18n.use(initReactI18next).init({ lng: 'ja', resources: { ja: { translation: resources.ja } }, interpolation: { escapeValue: false } });
        const transport: ChatTransport = unsupportedTransport({ attachmentUrl: (id: string) => `/a/${id}` });
        const tree = (children: ReactNode) => (
            <I18nextProvider i18n={i18n}>
                <ChatTransportContext.Provider value={transport}>
                    <OpenBrowserContext.Provider value={open}>{children}</OpenBrowserContext.Provider>
                </ChatTransportContext.Provider>
            </I18nextProvider>
        );
        act(() => root.render(tree(<BrowserScreenCard screen={screen} />)));
    };

    it('opens the browser panel from its line, with no picture in the thread', async () => {
        const open = vi.fn();
        await render(open);
        const button = host.querySelector(`button[aria-label="ブラウザ欄で開く"]`) as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('Example Domain');
        act(() => button.click());
        expect(open).toHaveBeenCalledWith(screen);
    });

    it('names the page only where there is no panel', async () => {
        await render(null);
        expect(host.querySelector('button[aria-label="ブラウザ欄で開く"]')).toBeNull();
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toContain('https://example.com/');
    });
});
