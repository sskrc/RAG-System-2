// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';

// Whatever the Mermaid frame answers, the chat cleans the SVG before it goes into
// the page. The frame is stood in for by a mock that answers with markup that can run.

vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async () =>
        '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__ran = 1"><script>window.__ran = 2</script>' +
        '<g onclick="window.__ran = 3"><a href="javascript:window.__ran = 4"><text>node</text></a></g>' +
        '<foreignObject><div onmouseover="window.__ran = 5">label</div></foreignObject></svg>',
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom draws no canvas: the chart's colours are not resolved here (mermaidTheme.test.ts does that with one), and mermaid takes its own.
beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

const everything = () => true;

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
});

describe('a Mermaid diagram whose frame answered with markup that can run', () => {
    it('is drawn without the script, the handlers and the javascript: link', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(<ChatMarkdown content={'```mermaid\ngraph TD; A-->B\n```'} allowImageSrc={everything} />);
        });
        for (let i = 0; i < 40 && !host.querySelector('svg'); i++) {
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 50));
            });
        }
        const svg = host.querySelector('svg');
        expect(svg).not.toBeNull();
        const html = svg!.outerHTML;
        for (const bad of ['<script', 'onload', 'onclick', 'onmouseover', 'javascript:']) {
            expect(html, bad).not.toContain(bad);
        }
        expect(svg!.textContent).toContain('node');
        expect(svg!.textContent).toContain('label');
        act(() => root.unmount());
    });
});
