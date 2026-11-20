// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { WithWords } from './withWords';

// `components` of react-markdown are component TYPES. A new set on every render is a new type for every code block and every
// diagram, which unmounts and mounts them: mermaid asks the frame again, an open lightbox shuts, a copied button's tick goes.
// (`useMemo` keeps the set; it is read by the policy and the zoom through a context and a prop that change on their own terms.)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asked: string[] = [];
vi.mock('../mermaidFrameClient', () => ({
    holdMermaidFrame: () => () => undefined,
    renderMermaid: async (chart: string) => {
        asked.push(chart);
        return '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><text>ok</text></svg>';
    },
}));

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer });
});

/** One policy for as long as the chat is on (`pictures.mayLoad` is memoized on the transport): a diagram is drawn again when it changes. */
const refuse = () => false;
const allowAll = () => true;

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    asked.length = 0;
});

const mount = () => {
    host = document.createElement('div');
    document.body.append(host);
    return createRoot(host);
};

const draw = (root: ReturnType<typeof createRoot>, content: string, allow: (src: string) => boolean = refuse, zoomable = false) => act(async () => {
    root.render(<WithWords><ChatMarkdown content={content} allowImageSrc={allow} zoomableMedia={zoomable} /></WithWords>);
});

describe('what is above a document and changes does not rebuild what is below', () => {
    it('keeps the node of a code block when the text above it changes, and when the policy is a new function', async () => {
        const root = mount();
        const fence = '```js\nconst a = 1;\nconst b = 2;\n```';
        await draw(root, `one\n\n${fence}`);
        const block = host!.querySelector('.chat-md-code-block');
        expect(block).not.toBeNull();
        await draw(root, `one two\n\n${fence}`);
        expect(host!.querySelector('.chat-md-code-block')).toBe(block);
        await draw(root, `one two three\n\n${fence}`, () => false);
        expect(host!.querySelector('.chat-md-code-block')).toBe(block);
        await draw(root, `one two three four\n\n${fence}`, refuse);
        expect(host!.querySelector('.chat-md-code-block')).toBe(block);
        act(() => root.unmount());
    });

    it('does not draw a Mermaid chart again when the text around it changes', async () => {
        const root = mount();
        vi.useFakeTimers();
        try {
            const chart = '```mermaid\ngraph TD; A-->B\n```';
            await act(async () => root.render(<WithWords><ChatMarkdown content={`one\n\n${chart}`} allowImageSrc={refuse} /></WithWords>));
            await act(async () => { await vi.advanceTimersByTimeAsync(400); });
            expect(asked).toEqual(['graph TD; A-->B']);
            await act(async () => root.render(<WithWords><ChatMarkdown content={`one two\n\n${chart}`} allowImageSrc={refuse} /></WithWords>));
            await act(async () => { await vi.advanceTimersByTimeAsync(400); });
            expect(asked).toEqual(['graph TD; A-->B']);
        } finally {
            vi.useRealTimers();
        }
        act(() => root.unmount());
    });

    it('keeps an enlarged picture open while the text above it is streamed in', async () => {
        const root = mount();
        const picture = '![a plot](/api/chat/attachments/p1)';
        await draw(root, `one\n\n${picture}`, allowAll, true);
        const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label^="Enlarge"]');
        expect(trigger).not.toBeNull();
        await act(async () => trigger!.click());
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        await draw(root, `one two\n\n${picture}`, allowAll, true);
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        act(() => root.unmount());
    });
});
