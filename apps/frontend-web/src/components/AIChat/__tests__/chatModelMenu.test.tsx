// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatModelMenu from '../ChatModelMenu';
import type { ChatModelOption, ThinkingChoice } from '../chatTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, reachable: boolean | null): ChatModelOption => ({
    id, label: id, provider: 'ollama', model: id, group: 'gpu1', caption: false, chat_default: false, reachable, thinking: null, thinking_levels: [], thinking_level: null, images: null,
});

const noThinking: ThinkingChoice = { efforts: ['on'], effort: 'on', picked: false, select: () => undefined, reset: () => undefined };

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
        act(() => root.render(<ChatModelMenu models={models} active={models[1]} disabled={false} onSelect={onSelect} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-unreachable-icon')).not.toBeNull();

        act(() => chip.click());
        const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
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
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.title).toBe('up');
        act(() => chip.click());
        const option = host.querySelector('[role="menuitemradio"]')!;
        expect(option.textContent).toBe('up');
        expect(option.textContent).not.toContain('gpu1');
    });

    it('puts no mark on the chip while its row answers', () => {
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={noThinking} />));
        expect(host.querySelector('.chat-model-unreachable-icon')).toBeNull();
    });

    // thinking-levels-all-2026-10-24.md: with steps to choose, the chip opens on
    // them as a slider; the model's name leads to the list, and the reset
    // goes back to the row's own.
    it('opens on the thinking slider, with the list behind the model name', () => {
        const select = vi.fn();
        const reset = vi.fn();
        const thinking: ThinkingChoice = { efforts: ['off', 'low', 'medium', 'high'], effort: 'high', picked: true, select, reset };
        const models = [row('up', true), row('other', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={thinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-chip-effort')?.textContent).toBe('chat.thinking.efforts.high');

        act(() => chip.click());
        const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
        expect([slider.min, slider.max, slider.value]).toEqual(['0', '3', '3']);
        expect(slider.getAttribute('aria-valuetext')).toBe('chat.thinking.efforts.high');
        expect(host.querySelector('[role="menuitemradio"]')).toBeNull();

        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        act(() => {
            setValue.call(slider, '0');
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(select).toHaveBeenCalledWith('off');

        act(() => host.querySelector<HTMLButtonElement>('button[aria-label="chat.thinking.reset"]')!.click());
        expect(reset).toHaveBeenCalled();

        act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="chat.modelSwitcher:"]')!.click());
        const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
        expect(options.map((option) => option.textContent)).toEqual(['up', 'other']);
        expect(host.querySelector('input[type="range"]')).toBeNull();
    });

    it('waits faded in the middle with no step in use, and cannot reset what was not picked', () => {
        const thinking: ThinkingChoice = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effort: null, picked: false, select: () => undefined, reset: () => undefined };
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={thinking} />));
        act(() => host.querySelector<HTMLButtonElement>('.chat-model-chip')!.click());
        const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
        expect(slider.value).toBe('2');
        expect(slider.hasAttribute('aria-valuetext')).toBe(false);
        expect(host.textContent).toContain('chat.thinking.unset');
        expect(host.querySelector<HTMLButtonElement>('button[aria-label="chat.thinking.reset"]')!.disabled).toBe(true);
    });

    it('opens on the list where there is nothing to choose', () => {
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-chip-effort')).toBeNull();
        act(() => chip.click());
        expect(host.querySelector('input[type="range"]')).toBeNull();
        expect(host.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1);
    });
});
