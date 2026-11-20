// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { isChatImageSrc } from '../../../chatImagePolicy';

// A Mermaid diagram goes into the page's own DOM, so it keeps no reference to another
// server: only what the chat's image policy lets a picture load from.

// The chart is drawn in the Mermaid frame; this test is about what the chat does with
// the SVG the frame sends back. The frame's own CSP (img-src data: blob:) refuses
// this origin's images too, so a same-origin <image> is not what a real frame returns
// now; the chat's policy is kept as the second layer, for an SVG that arrives some other way.
vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async () =>
        '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://t.example/x.png"/><image href="/api/chat/attachments/one"/><image href="/api/auth/logout"/><use href="#marker"/></svg>',
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom draws no canvas: the chart's colours are not resolved here (mermaidTheme.test.ts does that with one), and mermaid takes its own.
beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

const attachmentUrl = (id: string) => `/api/chat/attachments/${id}`;
const policy = (src: string) => isChatImageSrc(src, attachmentUrl, window.location.origin);

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
});

const draw = async (root: ReturnType<typeof createRoot>, allow: (src: string) => boolean) => {
    await act(async () => {
        root.render(<ChatMarkdown content={'```mermaid\ngraph TD; A-->B\n```'} allowImageSrc={allow} />);
    });
    for (let i = 0; i < 40 && !host!.querySelector('svg'); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
    }
};

describe('a Mermaid diagram in the chat', () => {
    it('loses references to another server and to this origin\'s other paths, and keeps an attachment and the document', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await draw(root, policy);
        const svg = host.querySelector('svg');
        expect(svg).not.toBeNull();
        const hrefs = Array.from(svg!.querySelectorAll('image, use')).map((el) => el.getAttribute('href'));
        expect(hrefs).not.toContain('https://t.example/x.png');
        // `/api/auth/logout` is this origin's: a GET of it carries the session (the picture of an answer is not let load by it either).
        expect(hrefs).not.toContain('/api/auth/logout');
        expect(hrefs).toContain('/api/chat/attachments/one');
        expect(hrefs).toContain('#marker');
        act(() => root.unmount());
    });

    it('keeps nothing outside the document when the policy lets nothing through', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await draw(root, () => false);
        const hrefs = Array.from(host.querySelector('svg')!.querySelectorAll('image, use')).map((el) => el.getAttribute('href'));
        // The `<image>`s stay as elements with no address: nothing is fetched.
        expect(hrefs.filter((href) => href !== null)).toEqual(['#marker']);
        act(() => root.unmount());
    });
});
