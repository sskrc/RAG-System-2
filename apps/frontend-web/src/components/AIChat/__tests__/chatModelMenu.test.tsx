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

const noThinking: ThinkingChoice = { efforts: ['default'], effort: 'default', defaultLevel: null, select: () => undefined };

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

    // chat-features-2026-10-22.md T 2: the thinking steps open from one row
    // under the models; the chip names the step in use, and a pick closes the menu.
    it('opens the thinking steps from the row under the models', () => {
        const select = vi.fn();
        const thinking: ThinkingChoice = { efforts: ['off', 'low', 'medium', 'high'], effort: 'high', defaultLevel: 'medium', select };
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={thinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-chip-effort')?.textContent).toBe('chat.thinking.efforts.high');

        act(() => chip.click());
        const effortRow = host.querySelector<HTMLButtonElement>('.chat-model-effort-row')!;
        expect(effortRow.getAttribute('aria-expanded')).toBe('false');
        act(() => effortRow.click());
        expect(effortRow.getAttribute('aria-expanded')).toBe('true');
        const steps = Array.from(host.querySelectorAll<HTMLButtonElement>('.chat-model-submenu [role="menuitemradio"]'));
        expect(steps.map((step) => step.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'true']);
        expect(steps[2].querySelector('.chat-model-badge')).not.toBeNull();
        expect(steps.filter((step) => step.querySelector('.chat-model-badge')).length).toBe(1);

        act(() => steps[0].click());
        expect(select).toHaveBeenCalledWith('off');
        expect(host.querySelector('.chat-model-menu')).toBeNull();
    });

    it('has no thinking row where there is nothing to choose', () => {
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} disabled={false} onSelect={() => undefined} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>('.chat-model-chip')!;
        expect(chip.querySelector('.chat-model-chip-effort')).toBeNull();
        act(() => chip.click());
        expect(host.querySelector('.chat-model-effort-row')).toBeNull();
    });
});
