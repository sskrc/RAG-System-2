// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BrowserPanel from '../BrowserPanel';
import BrowserScreenCard from '../BrowserScreenCard';
import { browserScreenOf, browserScreenOfTrace, collectBrowserScreens } from '../browserScreens';
import { traceItemFromResult } from '../chatStreamEvents';
import type { Message } from '../chatTypes';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

const transport = fakeChatTransport();
const draw = (element: React.ReactNode) =>
    root.render(<WithChatHost host={fakeChatHost()} transport={transport}>{element}</WithChatHost>);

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
});

describe('browserScreens', () => {
    it('extracts browser_screen from tool results and operation results', () => {
        const direct = traceItemFromResult({
            type: 'tool_result',
            tool: 'browser_navigate',
            call_id: 'c1',
            step: 1,
            content: 'ok',
            browser_screen: { url: 'https://example.com', title: 'Example', screenshot_id: 'f1' },
        });
        expect(browserScreenOfTrace(direct)).toEqual({
            url: 'https://example.com',
            title: 'Example',
            screenshot_id: 'f1',
        });

        const approved = traceItemFromResult({
            type: 'tool_result',
            tool: 'browser_click',
            call_id: 'c2',
            step: 2,
            content: 'ok',
            operation_result: {
                ok: true,
                browser_screen: { url: 'https://example.com/next', title: 'Next', screenshot_id: 'f2' },
            },
        });
        expect(browserScreenOfTrace(approved)).toEqual({
            url: 'https://example.com/next',
            title: 'Next',
            screenshot_id: 'f2',
        });

        expect(browserScreenOf({})).toBeUndefined();
    });

    it('collects browser screenshots across messages and nested subagents in order', () => {
        const messages: Message[] = [
            {
                role: 'assistant',
                content: '',
                toolTrace: [
                    {
                        type: 'tool_result',
                        tool: 'browser_navigate',
                        call_id: 'c1',
                        browser_screen: { url: 'https://a.test', title: 'A', screenshot_id: 'f1' },
                    },
                    {
                        type: 'subagent',
                        tool: 'task',
                        agent_id: 'sub1',
                        children: [
                            {
                                type: 'tool_result',
                                tool: 'browser_scroll',
                                call_id: 'c2',
                                browser_screen: { url: 'https://a.test', title: 'A', screenshot_id: 'f2' },
                            },
                        ],
                    },
                ],
            },
        ];
        const screens = collectBrowserScreens(messages);
        expect(screens.map((s) => s.screenshot_id)).toEqual(['f1', 'f2']);
    });
});

describe('BrowserScreenCard & BrowserPanel', () => {
    it('renders inline browser screen card with URL, title, and screenshot', async () => {
        await act(async () => draw(
            <BrowserScreenCard screen={{ url: 'https://example.com', title: 'Example Page', screenshot_id: 'file_1' }} />,
        ));
        expect(host.textContent).toContain('Example Page');
        expect(host.textContent).toContain('https://example.com');
        const img = host.querySelector('img');
        expect(img?.getAttribute('src')).toBe('/api/app/chat/attachments/file_1');
    });

    it('renders BrowserPanel and lets the user step through screens and close', async () => {
        const onSelectIndex = vi.fn();
        const onClose = vi.fn();
        const screens = [
            { key: '0:0:c1', tool: 'browser_navigate', url: 'https://a.example', title: 'Page A', screenshot_id: 'f1' },
            { key: '0:1:c2', tool: 'browser_click', url: 'https://b.example', title: 'Page B', screenshot_id: 'f2' },
        ];
        await act(async () => draw(
            <BrowserPanel
                screens={screens}
                selectedIndex={null}
                onSelectIndex={onSelectIndex}
                onClose={onClose}
                loading
            />,
        ));
        expect(host.textContent).toContain('Page B');
        expect(host.textContent).toContain('2 / 2');
        expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/app/chat/attachments/f2');

        const prevBtn = host.querySelector<HTMLButtonElement>('button[aria-label="chat.browserPanel.prevStep"]');
        expect(prevBtn).not.toBeNull();
        await act(async () => {
            prevBtn?.click();
        });
        expect(onSelectIndex).toHaveBeenCalledWith(0);

        const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="chat.browserPanel.close"]');
        expect(closeBtn).not.toBeNull();
        await act(async () => {
            closeBtn?.click();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('lists every browser step in the record, and a step chosen shows its screen', async () => {
        const onShowStep = vi.fn();
        const screens = [
            { key: '0:0:c1', tool: 'browser_navigate', url: 'https://a.example', title: 'Page A', screenshot_id: 'f1', detail: 'https://a.example' },
            { key: '0:1:c2', tool: 'browser_click', url: 'https://a.example', title: 'Page A', screenshot_id: 'f2', detail: 'e3' },
            { key: '0:2:c3', tool: 'browser_type', url: 'https://b.example', title: 'Page B', screenshot_id: 'f3' },
        ];
        await act(async () => draw(
            <BrowserPanel screens={screens} selectedIndex={null} onSelectIndex={() => {}} onClose={() => {}} loading={false} onShowStep={onShowStep} liveSocketUrl={null} />,
        ));
        const record = host.querySelector<HTMLButtonElement>('button[aria-label="chat.browserPanel.record"]')!;
        await act(async () => {
            record.click();
        });
        expect(record.getAttribute('aria-pressed')).toBe('true');
        const steps = Array.from(host.querySelectorAll<HTMLButtonElement>('ol li button'));
        expect(steps).toHaveLength(3);
        expect(steps[1].textContent).toContain('browser_click');
        expect(steps[1].textContent).toContain('e3');
        expect(steps[2].getAttribute('aria-current'), 'the screen shown now').toBe('step');
        expect(steps[0].querySelector('img')?.getAttribute('src')).toBe('/api/app/chat/attachments/f1');
        await act(async () => {
            steps[1].click();
        });
        expect(onShowStep).toHaveBeenCalledWith(1);
        expect(host.querySelector('ol'), 'back to the screen').toBeNull();
    });

    it('carries what a step was asked into the record, from its result or its start', () => {
        const messages: Message[] = [
            { role: 'assistant', content: '', toolTrace: [{ type: 'tool_result', tool: 'browser_click', call_id: 'c1', detail: 'e5', browser_screen: { url: 'https://a.test', screenshot_id: 'f1' } }] },
            {
                role: 'assistant',
                content: '',
                toolTrace: [
                    { type: 'tool_start', tool: 'browser_navigate', call_id: 'c2', detail: 'https://b.test' },
                    { type: 'tool_result', tool: 'browser_navigate', call_id: 'c2', browser_screen: { url: 'https://b.test', screenshot_id: 'f2' } },
                ],
            },
        ];
        expect(collectBrowserScreens(messages).map((screen) => screen.detail)).toEqual(['e5', 'https://b.test']);
    });
});

