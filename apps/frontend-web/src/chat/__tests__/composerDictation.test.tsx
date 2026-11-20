// @vitest-environment jsdom
import { act, useEffect } from 'react';
import type React from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useChatComposer, type ChatComposerState } from '../useChatComposer';
import { fakeChatHost } from '../testing/fakeChatHost';
import { WithChatHost } from '../testing/WithChatHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mount = () => {
    const seen: { composer: ChatComposerState | null } = { composer: null };
    const Probe = () => {
        const composer = useChatComposer();
        useEffect(() => {
            seen.composer = composer;
        });
        return null;
    };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<WithChatHost host={fakeChatHost()}><Probe /></WithChatHost>));
    const composer = () => seen.composer as ChatComposerState;
    const typed = (value: string) => act(() => composer().onChange({ target: { value } } as React.ChangeEvent<HTMLTextAreaElement>));
    return { composer, typed, unmount: () => act(() => root.unmount()) };
};

describe('the words the microphone has heard so far, in the box', () => {
    it('shows them after what is typed, and the whole replaces them', () => {
        const { composer, typed } = mount();
        typed('メモ:');
        act(() => composer().showDictation('こんにちは'));
        expect(composer().input).toBe('メモ: こんにちは');
        act(() => composer().showDictation('こんにちは世界'));
        expect(composer().input).toBe('メモ: こんにちは世界');
        // The whole is what is heard, not what was shown: it is added once.
        act(() => composer().insertDictation('こんにちは世界。'));
        expect(composer().input).toBe('メモ: こんにちは世界。');
    });

    it('takes them back when the recording fails, and leaves what was typed', () => {
        const { composer, typed } = mount();
        typed('keep');
        act(() => composer().showDictation('half'));
        expect(composer().input).toBe('keep half');
        act(() => composer().showDictation(''));
        expect(composer().input).toBe('keep');
    });

    it('is the typer\'s from the moment they type: what is shown is kept, and not added twice', () => {
        const { composer, typed } = mount();
        act(() => composer().showDictation('heard'));
        expect(composer().input).toBe('heard');
        typed('heard and typed');
        expect(composer().input).toBe('heard and typed');
        act(() => composer().showDictation(''));
        expect(composer().input).toBe('heard and typed');
    });

    it('is cleared with the box', () => {
        const { composer, typed } = mount();
        typed('a');
        act(() => composer().showDictation('b'));
        act(() => composer().clearText());
        expect(composer().input).toBe('');
        act(() => composer().showDictation(''));
        expect(composer().input).toBe('');
    });
});
