// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MermaidDiagram } from '../diagrams';
import { PlainMarkdownImage } from '../markdownImage';
import { WithWords } from './withWords';

// The parts of the Markdown are drawn below `ChatMarkdown`, which gives them the policy. Drawn on their own (a part moved, a test), with
// none given, they refuse: there is no "everything" a missing policy means.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async () => '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/p.png"/><use href="#marker"/></svg>',
}));

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
});

describe('a part of the Markdown with no policy given', () => {
    it('draws a picture as a link to it, not an <img>', async () => {
        host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(<WithWords><PlainMarkdownImage src="https://evil.example/p.png?x=1" alt="a picture" /></WithWords>);
        });
        expect(host.querySelector('img')).toBeNull();
        expect(host.querySelector('a')?.getAttribute('href')).toBe('https://evil.example/p.png?x=1');
        act(() => root.unmount());
    });

    it('draws a chart with no reference outside the document', async () => {
        vi.useFakeTimers();
        host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(<WithWords><MermaidDiagram chart="graph TD; A-->B" zoomable={false} /></WithWords>);
        });
        await act(async () => { await vi.advanceTimersByTimeAsync(600); });
        vi.useRealTimers();
        const hrefs = [...host.querySelectorAll('svg image, svg use')].map((el) => el.getAttribute('href')).filter((href) => href !== null);
        expect(hrefs).toEqual(['#marker']);
        act(() => root.unmount());
    });
});
