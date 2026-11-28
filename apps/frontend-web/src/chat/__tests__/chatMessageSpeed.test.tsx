// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ChatMessage from '../ChatMessage';
import type { Message } from '../chatTypes';
import { WithChatHost } from '../testing/WithChatHost';

// How fast an answer was written goes under it, once it is written
// (chat-generation-speed-2026-11-26.md): with the row that answered when there
// is one, alone when there is not, and not while the answer streams.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});

let mount: HTMLDivElement;
let root: Root;

beforeEach(() => {
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
});

afterEach(() => {
    act(() => root.unmount());
    mount.remove();
});

const show = (message: Message, answeredBy?: string) => act(() => root.render(
    <WithChatHost>
        <ChatMessage
            message={message}
            index={0}
            isMobile={false}
            answeredBy={answeredBy}
            jobRows={{ rowFor: () => ({}) as never } as never}
            onExecuteOperation={async () => undefined}
            onRejectOperation={() => undefined}
            onAnswerQuestion={() => undefined}
            onAllowKindAlways={() => undefined}
            onOpenPreview={() => undefined}
            onOpenAttachment={() => undefined}
            onCopy={() => undefined}
            onEdit={() => undefined}
            onLoadDetails={async () => undefined}
        />
    </WithChatHost>,
));

const speedLine = () => Array.from(mount.querySelectorAll('span')).find((span) => span.title.startsWith('chat.generationSpeedDetail'));

describe('the speed under an answer', () => {
    const answer: Message = { role: 'assistant', content: 'はい', generation: { tokens: 80, ms: 1400 } };

    it('says how fast the answer was written, without a row that answered', () => {
        show(answer);
        expect(speedLine()).toBeDefined();
        expect(mount.textContent).toContain('chat.generationSpeed');
        expect(mount.textContent).not.toContain('chat.answeredBy');
    });

    it('goes beside the row that answered', () => {
        show(answer, 'gemma');
        expect(speedLine()).toBeDefined();
        expect(mount.textContent).toContain('chat.answeredBy');
    });

    it('is not said while the answer streams, nor for an answer that was not timed', () => {
        show({ ...answer, isStreaming: true });
        expect(speedLine()).toBeUndefined();
        show({ role: 'assistant', content: 'はい' });
        expect(speedLine()).toBeUndefined();
    });
});

// What an answer that has drawn nothing yet shows is "Generating", not the
// thinking panel's "Thinking"; a wait of AI-Router says its own words.
describe('the line of an answer that has drawn nothing yet', () => {
    const status = () => mount.textContent ?? '';
    it('says it is generating', () => {
        show({ role: 'assistant', content: '', isStreaming: true });
        expect(status()).toContain('chat.generating');
        expect(status()).not.toContain('chat.thinking.label');
    });
    it('says what it waits on while it waits', () => {
        show({ role: 'assistant', content: '', isStreaming: true, statusStage: 'model_loading' });
        expect(status()).toContain('chat.stageModelLoading');
        expect(status()).not.toContain('chat.generating');
    });
});
