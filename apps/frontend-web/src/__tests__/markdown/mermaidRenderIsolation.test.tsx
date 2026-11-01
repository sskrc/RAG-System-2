// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chatPictures } from '../../components/AIChat/chatImagePolicy';
import { ragChatTransport } from '../../components/RagSystemChat/ragChatTransport';
import GrowiMarkdownPreview from '@rag-system/ui-kit/markdown/GrowiMarkdownPreview';
import { isLocalImageSrc } from '@rag-system/ui-kit/markdown/imagePolicy';
import { resetMermaidFrame } from '@rag-system/ui-kit/markdown/mermaidFrameClient';

// security-review-2026-10-12.md SE-3: mermaid fetches a node's `img` itself
// while it lays the chart out (`new Image().src = ...`, then an <image href>
// in a scratch SVG on <body>), before the policy on the finished SVG
// (withoutDisallowedSvgResources) runs. So the chart is not laid out in the
// app's own window at all, but in a sandboxed frame (mermaidFrameClient.ts).
// jsdom does not load a frame, so no mermaid runs in this test: it guards that
// the chart is handed to the frame and that the app's window is asked to load
// no image URL (the instruments below record where a browser would fetch; they
// are what caught mermaid running in the window before the frame existed). That
// the frame's own CSP keeps the network away from mermaid is checked as a string
// in mermaidFrame.test.ts, and by hand in a browser.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT_URL = 'https://dummy.invalid/p.png?q=marker-se3-chat';
const FILE_URL = 'https://dummy.invalid/f.png?q=marker-se3-file';

const requested: string[] = [];

beforeAll(() => {
    // jsdom loads nothing and has no layout; what matters is which URLs the
    // page is asked to load, so record them where the browser would fetch.
    const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() {
            return srcDescriptor.get!.call(this);
        },
        set(value: string) {
            requested.push(String(value));
            srcDescriptor.set!.call(this, value);
        },
    });
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, get: () => 10 });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', { configurable: true, get: () => 10 });
    const box = () => ({ x: 0, y: 0, width: 40, height: 16, top: 0, left: 0, right: 40, bottom: 16 });
    (SVGElement.prototype as unknown as { getBBox: () => unknown }).getBBox = box;
    (SVGElement.prototype as unknown as { getComputedTextLength: () => number }).getComputedTextLength = () => 40;

    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
        if (this.localName === 'image' && (name === 'href' || name === 'xlink:href')) requested.push(String(value));
        return setAttribute.call(this, name, value);
    };
    const setAttributeNS = Element.prototype.setAttributeNS;
    Element.prototype.setAttributeNS = function (ns: string | null, name: string, value: string) {
        if (this.localName === 'image' && /(^|:)href$/.test(name)) requested.push(String(value));
        return setAttributeNS.call(this, ns, name, value);
    };
});

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    requested.length = 0;
    resetMermaidFrame();
});

const settle = async (ms: number) => {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
};

describe('a Mermaid diagram that names an image', () => {
    it('in the AI chat asks the app window for nothing the chat policy refuses', async () => {
        expect(chatPictures(ragChatTransport.attachmentUrl).mayLoad(CHAT_URL)).toBe(false);
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const content = ['```mermaid', 'flowchart TD', `  A@{ img: "${CHAT_URL}", label: "x" }`, '```'].join('\n');
        await act(async () => {
            root.render(
                <GrowiMarkdownPreview content={content} normalizeMathDelimiters zoomableMedia allowImageSrc={chatPictures(ragChatTransport.attachmentUrl).mayLoad} />,
            );
        });
        // Long enough for the settle delay and for the chart to be handed over.
        await settle(2500);
        // The chart went to the sandboxed frame, so this is not a test of
        // nothing having been drawn.
        expect(document.querySelectorAll('iframe[sandbox="allow-scripts"][src="/mermaid-frame.html"]')).toHaveLength(1);
        expect(requested.filter((url) => url.includes('marker-se3-chat'))).toEqual([]);
        act(() => root.unmount());
    }, 30000);

    it('in a file preview asks the app window for nothing the file policy refuses', async () => {
        expect(isLocalImageSrc(FILE_URL)).toBe(false);
        host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const content = ['```mermaid', 'flowchart TD', `  B@{ img: "${FILE_URL}", label: "y" }`, '```'].join('\n');
        await act(async () => {
            root.render(<GrowiMarkdownPreview content={content} variant="light" />);
        });
        await settle(2500);
        expect(document.querySelectorAll('iframe[sandbox="allow-scripts"][src="/mermaid-frame.html"]')).toHaveLength(1);
        expect(requested.filter((url) => url.includes('marker-se3-file'))).toEqual([]);
        act(() => root.unmount());
    }, 30000);
});
