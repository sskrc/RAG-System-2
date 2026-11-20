// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { MAX_HIGHLIGHT_CHARS, prefixHighlightClasses } from '../codeText';
import { MAX_MERMAID_CHARS } from '../diagrams';
import { WithWords } from './withWords';

// What a model may write at any size costs the page's own thread: code is coloured by regular expressions and a chart is laid out by a
// page the chat does not own. Past a size each is shown as the text it is.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asked: string[] = [];
vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async (chart: string) => {
        asked.push(chart);
        return '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>';
    },
}));

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    asked.length = 0;
    vi.useRealTimers();
});

const draw = async (content: string) => {
    host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(<WithWords><ChatMarkdown content={content} allowImageSrc={() => false} /></WithWords>);
    });
    return root;
};

const settle = async (until: () => boolean) => {
    for (let i = 0; i < 60 && !until(); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
        });
    }
};

describe('code in a fence', () => {
    it('is coloured, in the chat\'s own names (`chat-md-hljs-…`: a page\'s highlight.js theme does not reach it)', async () => {
        const root = await draw('```js\nconst a = "x";\nreturn a;\n```');
        await settle(() => host!.querySelector('[data-chat-md-hljs]') !== null);
        const spans = [...host!.querySelectorAll('[data-chat-md-hljs] span')];
        expect(spans.length).toBeGreaterThan(2);
        for (const span of spans) expect([...span.classList][0], span.outerHTML).toMatch(/^chat-md-hljs-/);
        expect(host!.innerHTML).not.toMatch(/class="hljs-|class="hljs"/);
        act(() => root.unmount());
    });

    it('is coloured at 15,000 characters and not at 17,000 (a limit of time: the worst language takes about a second at 16,000)', async () => {
        const lines = (n: number) => `const a = 1;\n${'// a line of a file\n'.repeat(Math.ceil(n / 19))}`;
        const rootA = await draw(`\`\`\`js\n${lines(15_000)}\`\`\``);
        await settle(() => host!.querySelector('[data-chat-md-hljs]') !== null);
        expect(host!.querySelector('[data-chat-md-hljs]') !== null).toBe(true);
        act(() => rootA.unmount());
        host!.remove();
        const rootB = await draw(`\`\`\`js\n${lines(17_000)}\`\`\``);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
        expect(host!.querySelector('[data-chat-md-hljs]') === null).toBe(true);
        act(() => rootB.unmount());
    });

    it('is not coloured past the limit: it is the text, in its box, and the highlighter is not asked', async () => {
        // A size of its own (not made from the limit: a limit raised past it must fail here, not make a text of its size).
        const long = `const a = 1;\n${'// a long line of a long file\n'.repeat(2500)}`;
        expect(long.length).toBeGreaterThan(MAX_HIGHLIGHT_CHARS);
        const root = await draw(`\`\`\`js\n${long}\`\`\``);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
        // (Booleans, not elements: a failed expectation prints what it was given, and a node of 60,000 characters takes minutes to print.)
        expect(host!.querySelector('[data-chat-md-hljs]') === null).toBe(true);
        expect(host!.querySelector('pre code')?.textContent?.includes('a long line of a long file')).toBe(true);
        act(() => root.unmount());
    });

    it('prefixes only the names highlight.js writes, and nothing a piece of code says (its text is escaped)', () => {
        expect(prefixHighlightClasses('<span class="hljs-keyword">const</span> <span class="hljs-title function_">f</span>'))
            .toBe('<span class="chat-md-hljs-keyword">const</span> <span class="chat-md-hljs-title function_">f</span>');
        expect(prefixHighlightClasses('a &quot;class=&quot;hljs-x&quot;')).toBe('a &quot;class=&quot;hljs-x&quot;');
    });
});

describe('a Mermaid chart', () => {
    it('is not sent to the frame past the limit: its text and the error, and the frame is not asked', async () => {
        vi.useFakeTimers();
        const root = await draw(`\`\`\`mermaid\n${'A-->B\n'.repeat(Math.ceil(MAX_MERMAID_CHARS / 6) + 1)}\`\`\``);
        await act(async () => { await vi.advanceTimersByTimeAsync(600); });
        expect(asked).toEqual([]);
        expect(host!.querySelector('.chat-md-mermaid-error-title')?.textContent).toBe('Mermaid render error');
        expect(host!.querySelector('.chat-md-mermaid-error code')?.textContent).toContain('A-->B');
        act(() => root.unmount());
    });
});
