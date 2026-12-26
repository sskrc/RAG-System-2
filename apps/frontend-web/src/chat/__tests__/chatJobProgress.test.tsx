// @vitest-environment jsdom
import { act, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';
import type { ChatJob } from '../types/chatJobs.generated';
import type { Message } from '../chatTypes';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';
import { JobRowContext, useJobRows } from '../useJobRows';

// A job that goes on is drawn where it is shown, and the rest of the conversation stays as it is
// (project-review-fixes-2026-12-26.md): with the jobs in the host, each step of one parsed every answer again.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const parsed = vi.fn();
vi.mock('react-markdown', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-markdown')>();
    return { ...actual, default: (props: Parameters<typeof actual.default>[0]) => { parsed(props.children); return actual.default(props); } };
});
const drawn = vi.fn();
vi.mock('../MessageAttachments', () => ({ default: () => { drawn(); return null; } }));

const { default: ChatMessage } = await import('../ChatMessage');

beforeAll(() => {
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
});

const job = (progress: number): ChatJob => ({
    id: 'j1', kind: 'conversion', state: 'running', error: null, progress, stage: null, created_at: 0,
    source_name: 'a.mov', outputs: [{ name: 'a.mp4', id: null, ready: false }], save_to_app: true, warnings: [],
});
const MESSAGES: Message[] = [
    // The attachment is a mark: its (mocked) card is drawn once for each drawing of the row.
    { role: 'user', content: 'convert it', attachments: [{ id: 'a', kind: 'document', name: 'a.mov', mime: 'video/quicktime', size: 1 }] },
    { role: 'assistant', content: 'It is **being** made.', toolTrace: [{ type: 'tool_result', tool: 'ffmpeg_convert', call_id: 'c', step: 1, jobs: [{ job_id: 'j1' }] }] },
];
const nothing = () => undefined;
const nothingAsync = async () => undefined;
const HOST = fakeChatHost({ jobs: { track: nothing, look: () => new Promise(() => {}) } });
const TRANSPORT = fakeChatTransport();

/** The rows under the jobs, as `AIChatCore` has them. */
const Thread = () => {
    const { rowFor } = useJobRows();
    const rows = useMemo(() => MESSAGES, []);
    return (
        <JobRowContext.Provider value={rowFor}>
            {rows.map((message, index) => (
                <ChatMessage key={index} message={message} index={index} isMobile={false} onExecuteOperation={nothingAsync} onRejectOperation={nothing}
                    onAnswerQuestion={nothing} onAllowKindAlways={nothing} onOpenPreview={nothing} onOpenAttachment={nothing} onCopy={nothing} onEdit={nothing} onLoadDetails={nothingAsync} />
            ))}
        </JobRowContext.Provider>
    );
};

it('a step of a job is shown in its row, and no message is drawn or parsed again', () => {
    const mount = document.createElement('div');
    const root = createRoot(mount);
    const show = (progress: number) => act(() => root.render(<WithChatHost host={HOST} transport={TRANSPORT} jobs={[job(progress)]}><Thread /></WithChatHost>));
    show(10);
    expect(mount.textContent).toContain('10%');
    expect(parsed).toHaveBeenCalledTimes(2);
    expect(drawn).toHaveBeenCalledTimes(1);
    show(50);
    expect(mount.textContent).toContain('50%');
    expect(parsed).toHaveBeenCalledTimes(2);
    expect(drawn).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
});
