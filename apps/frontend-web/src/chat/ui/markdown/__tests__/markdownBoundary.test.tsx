// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { WithWords } from './withWords';

// A reply nested past what the stack holds throws while it is drawn. The reader gets its words, and the chat
// around it stays (the server's renderer has no boundaries, so this is drawn in the client's).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

let host: HTMLDivElement | null = null;
afterEach(() => {
    host?.remove();
    host = null;
    vi.restoreAllMocks();
});

const draw = (root: ReturnType<typeof createRoot>, content: string) => act(async () => {
    root.render(<WithWords><ChatMarkdown content={content} allowImageSrc={() => false} /></WithWords>);
});

describe('a document that cannot be drawn', () => {
    it('is drawn as its text, and drawn as a document again when the text changes', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        const deep = `${'<div>'.repeat(8000)}the words`;
        await draw(root, deep);
        const plain = host.querySelector('.chat-md-plain');
        expect(plain).not.toBeNull();
        expect(plain!.textContent).toBe(deep);
        expect(host.querySelector('.chat-md-plain-note')?.getAttribute('role')).toBe('note');
        await draw(root, '# back\n\nto a document');
        expect(host.querySelector('.chat-md-plain')).toBeNull();
        expect(host.querySelector('h1')?.textContent).toBe('back');
        act(() => root.unmount());
    }, 120_000);

    it('is the text with a line that says so when KaTeX cannot finish (a formula nested 300 deep runs it out of stack)', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        const nested = '\\sqrt{'.repeat(300) + 'x' + '}'.repeat(300);
        const deep = `before $${nested}$ after`;
        await draw(root, deep);
        expect(host.querySelector('.chat-md-plain')?.textContent).toBe(deep);
        expect(host.querySelector('.chat-md-plain-note')?.textContent).toContain('too large or too deeply nested');
        act(() => root.unmount());
    }, 120_000);

    it('is not what a document that can be drawn is: a deep list and a long quote are documents', async () => {
        host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        await draw(root, `${'> '.repeat(20)}quote\n\n${Array.from({ length: 60 }, (_, depth) => `${'  '.repeat(depth)}- item ${depth}`).join('\n')}`);
        expect(host.querySelector('.chat-md-plain')).toBeNull();
        expect(host.querySelectorAll('blockquote').length).toBeGreaterThan(15);
        act(() => root.unmount());
    });
});
