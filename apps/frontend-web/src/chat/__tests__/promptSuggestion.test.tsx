// @vitest-environment jsdom
import { act, createRef, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatTransport } from '../chatTransport';
import type { ChatComposerState } from '../useChatComposer';
import type { AnsweredTurn } from '../useChatThread';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
// The bar's other pieces are not what is tried here.
vi.mock('../ChatModelMenu', () => ({ default: () => null }));
vi.mock('../ContextGauge', () => ({ default: () => null }));
vi.mock('../ComposerSendButton', () => ({ default: () => null }));
vi.mock('../ComposerAttachments', () => ({ default: () => null }));

const { default: ChatComposer } = await import('../ChatComposer');
const { usePromptSuggestion } = await import('../usePromptSuggestion');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

/** A transport whose suggestions the test answers by hand, in the order they were asked. */
const answering = () => {
    const asked: { sessionId: string; answer: (text: string | null) => void; signal?: AbortSignal }[] = [];
    const transport: ChatTransport = fakeChatTransport({
        suggestNext: (sessionId, signal) => new Promise((resolve) => asked.push({ sessionId, answer: resolve, signal })),
    });
    return { transport, asked };
};

const settle = () => act(async () => { await Promise.resolve(); });

describe('usePromptSuggestion', () => {
    const mount = (transport: ChatTransport) => {
        const seen: { now: ReturnType<typeof usePromptSuggestion> | null } = { now: null };
        const Probe = ({ sessionId, loading, answered }: { sessionId: string | null; loading: boolean; answered: AnsweredTurn | null }) => {
            const suggestion = usePromptSuggestion(sessionId, loading, answered);
            useEffect(() => {
                seen.now = suggestion;
            });
            return null;
        };
        let answered: AnsweredTurn | null = null;
        const draw = (sessionId: string | null, loading: boolean, ended?: string) => {
            if (ended) answered = { sessionId: ended, n: (answered?.n ?? 0) + 1 };
            act(() => root.render(
                <WithChatHost transport={transport}><Probe sessionId={sessionId} loading={loading} answered={answered} /></WithChatHost>,
            ));
        };
        return { draw, now: () => seen.now! };
    };

    it('asks once when a turn is read to its end, not when a conversation opens or a turn is stopped', async () => {
        const { transport, asked } = answering();
        const { draw, now } = mount(transport);
        draw('s1', false);
        expect(asked).toHaveLength(0);
        // Stopped (or edited away, or left): the thread says no turn ended.
        draw('s1', true);
        draw('s1', false);
        expect(asked).toHaveLength(0);
        draw('s1', true);
        draw('s1', false, 's1');
        draw('s1', false);
        expect(asked.map((ask) => ask.sessionId)).toEqual(['s1']);
        asked[0].answer('東京は?');
        await settle();
        expect(now().suggestion).toBe('東京は?');
        // The next turn takes it away.
        draw('s1', true);
        expect(now().suggestion).toBeNull();
    });

    it('drops one that comes for a conversation no longer shown', async () => {
        const { transport, asked } = answering();
        const { draw, now } = mount(transport);
        draw('s1', true);
        draw('s1', false, 's1');
        draw('s2', false);
        expect(asked[0].signal?.aborted).toBe(true);
        asked[0].answer('late');
        await settle();
        expect(now().suggestion).toBeNull();
        draw('s1', false);
        expect(now().suggestion).toBeNull();
    });

    it('is gone once taken', async () => {
        const { transport, asked } = answering();
        const { draw, now } = mount(transport);
        draw('s1', true);
        draw('s1', false, 's1');
        asked[0].answer('続けて');
        await settle();
        act(() => now().clear());
        expect(now().suggestion).toBeNull();
    });
});

describe('the suggestion in the box', () => {
    const draw = (props: { input?: string; suggestion?: string | null; loading?: boolean }) => {
        const onTake = vi.fn();
        const composer = {
            input: props.input ?? '',
            attachments: [],
            attachmentNotice: null,
            textareaRef: createRef<HTMLTextAreaElement>(),
            fileInputRef: createRef<HTMLInputElement>(),
            onChange: () => undefined,
            onPaste: () => undefined,
            onFileInput: () => undefined,
            focus: () => undefined,
        } as unknown as ChatComposerState;
        act(() => root.render(
            <WithChatHost>
                <ChatComposer
                    composer={composer}
                    loading={props.loading ?? false}
                    onSend={() => undefined}
                    onStop={() => undefined}
                    permissionMode="ask"
                    fullAccessAllowed
                    onTogglePermission={() => undefined}
                    thinking={{ level: null } as never}
                    contextUsage={null}
                    models={[]}
                    activeModel={undefined}
                    onSelectModel={() => undefined}
                    notice={null}
                    voiceInput={false}
                    speechOutput={false}
                    cameraOffered={false}
                    onNotice={() => undefined}
                    voiceConversation={{} as never}
                    suggestion={props.suggestion ?? null}
                    onTakeSuggestion={onTake}
                />
            </WithChatHost>,
        ));
        const textarea = host.querySelector('textarea')!;
        const press = (key: string, init: KeyboardEventInit = {}) => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
            act(() => { textarea.dispatchEvent(event); });
            return event;
        };
        const keyButton = () => host.querySelector('button[aria-label="chat.suggestion.take"]') as HTMLButtonElement | null;
        return { textarea, press, onTake, keyButton };
    };

    it('stands faintly in the empty box, and Tab or → takes it', () => {
        const { textarea, press, onTake, keyButton } = draw({ suggestion: '東京は?' });
        expect(textarea.placeholder).toBe('東京は?');
        expect(press('Tab').defaultPrevented).toBe(true);
        expect(press('ArrowRight').defaultPrevented).toBe(true);
        expect(onTake).toHaveBeenCalledTimes(2);
        act(() => keyButton()!.click());
        expect(onTake).toHaveBeenCalledTimes(3);
    });

    it('leaves Tab alone while converting, with Shift, or when something is typed', () => {
        const composing = draw({ suggestion: '東京は?' });
        expect(composing.press('Tab', { isComposing: true }).defaultPrevented).toBe(false);
        expect(composing.press('Tab', { shiftKey: true }).defaultPrevented).toBe(false);
        expect(composing.onTake).not.toHaveBeenCalled();

        const typed = draw({ input: 'a', suggestion: '東京は?' });
        expect(typed.textarea.placeholder).toBe('chat.placeholder');
        expect(typed.press('Tab').defaultPrevented).toBe(false);
        expect(typed.keyButton()).toBeNull();
        expect(typed.onTake).not.toHaveBeenCalled();
    });

    it('is not offered while an answer comes, nor without one', () => {
        expect(draw({ suggestion: '東京は?', loading: true }).textarea.placeholder).toBe('chat.placeholder');
        const none = draw({});
        expect(none.press('Tab').defaultPrevented).toBe(false);
        expect(none.keyButton()).toBeNull();
    });
});
