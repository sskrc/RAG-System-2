// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatModelMenu from '../ChatModelMenu';
import type { ChatModelOption } from '../chatTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, reachable: boolean | null): ChatModelOption => ({
    id, label: id, provider: 'ollama', model: id, group: 'gpu1', caption: false, chat_default: false, reachable, thinking: null, thinking_levels: [], images: null,
});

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

// ai-liveness-polling-2026-10-16.md: a row whose server did not answer the
// backend's last check is marked, and stays selectable.
describe('ChatModelMenu', () => {
    it('marks the rows whose server does not answer and still lets them be picked', () => {
        const onSelect = vi.fn();
        const models = [row('up', true), row('down', false), row('unasked', null)];
        act(() => root.render(<ChatModelMenu models={models} active={models[1]} disabled={false} onSelect={onSelect} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-unreachable-icon')).not.toBeNull();

        act(() => chip.click());
        const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        const marked = options.map((option) => option.querySelector('.chat-model-option-unreachable') !== null);
        expect(marked).toEqual([false, true, false]);
        expect(options.every((option) => !option.disabled)).toBe(true);

        act(() => options[1].click());
        expect(onSelect).toHaveBeenCalledWith('down');
    });

    // chat-features-2026-10-22.md W3: the list shows the display name and the
    // mark, not the provider, model and group under it; the chip's title the
    // name, not the address.
    it('shows the display name only', () => {
        const models = [{ ...row('up', true), url: 'http://10.0.0.5:11434' }];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.title).toBe('up');
        act(() => chip.click());
        const option = host.querySelector('[role="option"]')!;
        expect(option.textContent).toBe('up');
        expect(option.textContent).not.toContain('gpu1');
    });

    it('puts no mark on the chip while its row answers', () => {
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} />));
        expect(host.querySelector('.chat-model-unreachable-icon')).toBeNull();
    });
});
