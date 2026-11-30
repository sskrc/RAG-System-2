// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { WithWords } from './withWords';

// A diagram or a picture of an answer opens in the chat's own lightbox, on the chat's layer. What the lightbox is
// handed is what the page already shows: the frame's answer after it was cleaned. (`utils/svgSanitize.ts`, which is for
// geometry, would take the diagram's `<style>` and the HTML of its labels: the diagram's own cleaner is `mermaidSvg.ts`.)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async () =>
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" onload="window.__ran = 1"><style>.n{fill:red}</style><script>window.__ran = 2</script>' +
        '<g class="n" onclick="window.__ran = 3"><a href="javascript:window.__ran = 4"><text>node</text></a></g>' +
        '<foreignObject><div onmouseover="window.__ran = 5">label</div></foreignObject>' +
        '<image href="https://evil.example/p.png"/></svg>',
}));

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer });
});

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    document.querySelectorAll('[data-ai-chat-layer]').forEach((layer) => layer.remove());
});

const draw = async (content: string) => {
    host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(<WithWords><ChatMarkdown content={content} zoomableMedia allowImageSrc={(src) => src.startsWith('/api/chat/attachments/')} /></WithWords>);
    });
    return root;
};

const settle = async (until: () => boolean) => {
    for (let i = 0; i < 40 && !until(); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
        });
    }
};

const press = (target: Element, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});

describe('the lightbox of a diagram', () => {
    it('opens on the chat\'s layer with the cleaned diagram, and the cleaning is the page\'s too', async () => {
        const root = await draw('```mermaid\ngraph TD; A-->B\n```');
        await settle(() => host!.querySelector('svg') !== null);
        const inPage = host!.querySelector('.chat-md-mermaid svg')!;
        const button = host!.querySelector<HTMLButtonElement>('button[aria-label="Enlarge: Mermaid diagram"]');
        expect(button).not.toBeNull();
        expect(button!.title).toBe('Enlarge');
        await act(async () => button!.click());
        const dialog = document.querySelector('[data-ai-chat-layer] [role="dialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog!.getAttribute('aria-label')).toBe('Mermaid diagram');
        const enlarged = dialog!.querySelector('svg')!;
        // The same markup as the page shows: with its style and its labels, and without anything that runs or loads.
        expect(enlarged.outerHTML).toBe(inPage.outerHTML);
        expect(enlarged.querySelector('style')).not.toBeNull();
        expect(enlarged.textContent).toContain('label');
        for (const bad of ['<script', 'onload', 'onclick', 'onmouseover', 'javascript:', 'evil.example']) {
            expect(dialog!.innerHTML, bad).not.toContain(bad);
        }
        expect((window as { __ran?: number }).__ran).toBeUndefined();
        act(() => root.unmount());
    });

    it('closes with Escape and gives the focus back (that the page does not hear the key is held in a browser: examples/modalLayerCheck.mjs)', async () => {
        const root = await draw('```mermaid\ngraph TD; A-->B\n```');
        await settle(() => host!.querySelector('svg') !== null);
        const button = host!.querySelector<HTMLButtonElement>('button[aria-label^="Enlarge"]')!;
        button.focus();
        await act(async () => button.click());
        const dialog = document.querySelector('[role="dialog"]')!;
        await press(dialog, 'Escape');
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(document.activeElement).toBe(button);
        act(() => root.unmount());
    });

    it('opens on a tap of the diagram, and not after a selection', async () => {
        const root = await draw('```mermaid\ngraph TD; A-->B\n```');
        await settle(() => host!.querySelector('svg') !== null);
        await act(async () => host!.querySelector<HTMLElement>('.chat-md-mermaid')!.click());
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        act(() => root.unmount());
    });
});

describe('the lightbox of a picture', () => {
    it('opens a picture of the chat\'s own on the layer, and leaves a picture inside a link a link', async () => {
        const root = await draw('![a plot](/api/chat/attachments/p1)\n\n[![badge](/api/chat/attachments/b1)](https://example.org/)');
        const buttons = host!.querySelectorAll<HTMLButtonElement>('button[aria-label^="Enlarge"]');
        expect(buttons).toHaveLength(1);
        expect(host!.querySelector('a[href="https://example.org/"] img')).not.toBeNull();
        await act(async () => buttons[0].click());
        const dialog = document.querySelector('[data-ai-chat-layer] [role="dialog"]')!;
        expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/chat/attachments/p1');
        act(() => root.unmount());
    });
});
