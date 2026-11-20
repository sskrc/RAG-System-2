// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { resetMermaidFrame } from '../mermaidFrameClient';

// The Mermaid frame is the page's, and so is the listener for its answers. A chat that draws a chart
// and is then taken off the page (an `<ai-chat>` removed, a React root unmounted) leaves neither behind.
// (chat-ui-standalone-u1def-2026-11-15.md.) The real client here: jsdom makes the frame, and nothing answers it.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

afterEach(() => {
    resetMermaidFrame();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

const frames = () => document.querySelectorAll('iframe[title="Mermaid"]');
const chart = '```mermaid\ngraph TD; A-->B\n```';

const mount = async (content: string) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<ChatMarkdown content={content} allowImageSrc={() => false} />));
    return root;
};

const until = async (done: () => boolean) => {
    for (let i = 0; i < 60 && !done(); i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
};

describe('a chart on the page', () => {
    it('keeps the frame and the listener while it is there, and takes both away when the last one is gone', async () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const messages = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === 'message').length;
        const first = await mount(chart);
        const second = await mount(chart);
        await until(() => frames().length > 0);
        expect(frames()).toHaveLength(1);
        expect(messages(add)).toBe(1);

        await act(async () => first.unmount());
        expect(frames()).toHaveLength(1);
        expect(messages(remove)).toBe(0);

        await act(async () => second.unmount());
        expect(frames()).toHaveLength(0);
        expect(messages(remove)).toBe(1);
    });

    it('is no holder when it is no chart: an answer with no diagram makes no frame', async () => {
        const root = await mount('just words');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
        expect(frames()).toHaveLength(0);
        await act(async () => root.unmount());
    });
});
