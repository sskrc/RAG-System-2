// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatModelMenu from '../ChatModelMenu';
import type { ChatModelOption, ThinkingChoice } from '../chatTypes';

/** The chip that opens the menu: the one button with a menu to open and an `aria-expanded` (the card's own model button has no `aria-expanded`). */
const CHIP = 'button[aria-haspopup="menu"][aria-expanded]';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, reachable: boolean | null): ChatModelOption => ({
    id, label: id, provider: 'ollama', model: id, group: 'gpu1', kind: 'row', members: [], chat_default: false, reachable, thinking: null, thinking_levels: [], thinking_level: null, images: null, context_length: null,
});

const bundle = (id: string, label: string, members: string[], extra: Partial<ChatModelOption> = {}): ChatModelOption => ({
    ...row(id, true), label, provider: 'bundle', model: members[0], group: '', kind: 'bundle', members, ...extra,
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

// ai-feature-availability-2026-10-27.md: the server leaves out the rows whose
// server was found down; the menu lists the rows it is given, each to be
// picked, with no mark.
describe('ChatModelMenu', () => {
    it('lists the rows it is given, each to be picked', () => {
        const onSelect = vi.fn();
        const models = [row('up', true), row('unasked', null)];
        act(() => root.render(<ChatModelMenu models={models} active={models[1]} answering={false} onSelect={onSelect} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        expect(chip.title).toBe('unasked');

        act(() => chip.click());
        const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
        expect(options.map((option) => option.textContent)).toEqual(['up', 'unasked']);
        expect(options.every((option) => !option.disabled)).toBe(true);

        act(() => options[0].click());
        expect(onSelect).toHaveBeenCalledWith('up');
    });

    // chat-features-2026-10-22.md W3: the list shows the display name, not
    // the provider, model and group under it; the chip's title the
    // name, not the address.
    it('shows the display name only', () => {
        const models = [{ ...row('up', true), url: 'http://10.0.0.5:11434' }];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        expect(chip.title).toBe('up');
        act(() => chip.click());
        const option = host.querySelector('[role="menuitemradio"]')!;
        expect(option.textContent).toBe('up');
        expect(option.textContent).not.toContain('gpu1');
    });

    // performance-2026-12-26.md: with the focus a frame behind the card, an Escape right after the
    // click went to the page and left the card open.
    it('has the keyboard from the moment it is open', () => {
        const thinking: ThinkingChoice = { efforts: ['off', 'low', 'high'], effort: 'high', picked: true, select: () => undefined, reset: () => undefined };
        const models = [row('up', true), row('other', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[1]} answering={false} onSelect={() => undefined} thinking={thinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        act(() => chip.click());
        expect(document.activeElement).toBe(host.querySelector('input[type="range"]'));
        act(() => host.querySelector<HTMLButtonElement>('[role="group"] button[aria-haspopup="menu"]')!.click());
        expect(document.activeElement?.textContent).toBe('other');
        const escape = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        escape();
        expect(document.activeElement).toBe(host.querySelector('input[type="range"]'));
        escape();
        expect(chip.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(chip);
    });

    // thinking-levels-all-2026-10-24.md: with steps to choose, the chip opens on
    // them as a slider; the model's name leads to the list, and the reset
    // goes back to the row's own.
    it('opens on the thinking slider, with the list behind the model name', () => {
        const select = vi.fn();
        const reset = vi.fn();
        const thinking: ThinkingChoice = { efforts: ['off', 'low', 'medium', 'high'], effort: 'high', picked: true, select, reset };
        const models = [row('up', true), row('other', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={thinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        // Only the step in use is on the chip: no slot for the others' words
        // (chat-composer-narrow-bar-2026-10-29.md).
        expect(chip.querySelector('[class*=chipEffort]')!.textContent).toBe('chat.thinking.efforts.high');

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
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={thinking} />));
        act(() => host.querySelector<HTMLButtonElement>(CHIP)!.click());
        const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
        expect(slider.value).toBe('2');
        expect(slider.hasAttribute('aria-valuetext')).toBe(false);
        expect(host.textContent).toContain('chat.thinking.unset');
        expect(host.querySelector<HTMLButtonElement>('button[aria-label="chat.thinking.reset"]')!.disabled).toBe(true);
    });

    // chat-ui-feedback-2026-10-29.md U1: a turn answering does not lock the
    // menu; it says the pick goes with the next message.
    it('opens while a turn answers, and says the pick is for the next message', () => {
        const select = vi.fn();
        const thinking: ThinkingChoice = { efforts: ['low', 'high'], effort: 'low', picked: true, select, reset: () => undefined };
        const models = [row('up', true), row('other', true)];
        const onSelect = vi.fn();
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering onSelect={onSelect} thinking={thinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        expect(chip.disabled).toBe(false);
        act(() => chip.click());
        expect(host.textContent).toContain('chat.thinking.nextTurn');
        act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="chat.modelSwitcher:"]')!.click());
        expect(host.textContent).toContain('chat.thinking.nextTurn');
        act(() => host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[1].click());
        expect(onSelect).toHaveBeenCalledWith('other');
    });

    it('opens on the list where there is nothing to choose', () => {
        const models = [row('up', true)];
        act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
        const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
        expect(chip.querySelector('[class*=chipEffort]')).toBeNull();
        act(() => chip.click());
        expect(host.querySelector('input[type="range"]')).toBeNull();
        expect(host.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1);
    });

    // ai-router-2026-11-01.md F5: the bundles come after the rows, apart under
    // their own heading; a bundle says how many rows serve it and what it can
    // do, and picking it hands its id (the conversation's model) on.
    it('lists the bundles apart from the rows, each with its rows and its capabilities', () => {
        const onSelect = vi.fn();
        const models = [
            row('a', true),
            row('b', true),
            bundle('gemma', 'Gemma', ['a', 'b'], { images: true, thinking: 'toggle', context_length: 32768 }),
            bundle('plain', 'Plain', ['a'], { images: false, thinking: 'none', context_length: null }),
        ];
        act(() => root.render(<ChatModelMenu models={models} active={models[2]} answering={false} onSelect={onSelect} thinking={noThinking} />));
        act(() => host.querySelector<HTMLButtonElement>(CHIP)!.click());

        const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
        expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false']);
        const group = host.querySelector('[role="group"]')!;
        expect(group.getAttribute('aria-label')).toBe('chat.bundle.title');
        expect(Array.from(group.querySelectorAll('[role="menuitemradio"]')).map((option) => option.querySelector('span span')!.textContent)).toEqual(['Gemma', 'Plain']);
        // The rows have no second line; a bundle's is its rows and what the least of them can do.
        expect(options[0].textContent).toBe('a');
        expect(options[2].textContent).toBe('Gemmachat.bundle.rows · chat.bundle.images · chat.thinking.label · 32K');
        expect(options[3].textContent).toBe('Plainchat.bundle.rows');
        expect(host.querySelectorAll('[role="separator"]')).toHaveLength(1);

        act(() => options[3].click());
        expect(onSelect).toHaveBeenCalledWith('plain');
    });

    it('has no heading or divider when there are no bundles, and no divider with only bundles', () => {
        const rowsOnly = [row('a', true)];
        act(() => root.render(<ChatModelMenu models={rowsOnly} active={rowsOnly[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
        act(() => host.querySelector<HTMLButtonElement>(CHIP)!.click());
        expect(host.querySelector('[role="group"]')).toBeNull();
        expect(host.querySelector('[role="separator"]')).toBeNull();

        const bundlesOnly = [bundle('gemma', 'Gemma', ['a'])];
        act(() => root.render(<ChatModelMenu models={bundlesOnly} active={bundlesOnly[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
        expect(host.querySelector('[role="group"]')).not.toBeNull();
        expect(host.querySelector('[role="separator"]')).toBeNull();
    });
    // chat-ui-standalone-2026-11-14.md U1c1: the menu holds the keyboard itself (it was the app's
    // keyboard scope before): Escape is its own, and no key goes on to the page.
    describe('holds the keyboard while it is open', () => {
        const key = (target: Element, name: string) => {
            const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
            act(() => { target.dispatchEvent(event); });
            return event;
        };

        it('closes on Escape and gives focus back to the chip, and no key reaches the page', () => {
            const heard: string[] = [];
            const listen = (event: Event) => heard.push((event as KeyboardEvent).key);
             
            document.addEventListener('keydown', listen);
             
            window.addEventListener('keydown', listen);
            try {
                const models = [row('up', true), row('other', true)];
                act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
                const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
                // Closed, a key is the page's.
                key(chip, 'a');
                expect(heard).toEqual(['a', 'a']);
                heard.length = 0;
                act(() => chip.click());
                const panel = host.querySelector('[role="menu"]')!;
                expect(panel.hasAttribute('data-chat-keys')).toBe(true);
                const item = host.querySelector('[role="menuitemradio"]')!;
                key(item, 'ArrowDown');
                key(item, 'x');
                const escape = key(item, 'Escape');
                expect(heard).toEqual([]);
                expect(escape.defaultPrevented).toBe(true);
                expect(host.querySelector('[role="menu"]')).toBeNull();
                expect(document.activeElement).toBe(chip);
            } finally {
                document.removeEventListener('keydown', listen);
                window.removeEventListener('keydown', listen);
            }
        });

        it('steps back from the list to the steps on Escape, and closes on the next', () => {
            const thinking: ThinkingChoice = { efforts: ['low', 'high'], effort: 'low', picked: true, select: () => undefined, reset: () => undefined };
            const models = [row('up', true), row('other', true)];
            act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={thinking} />));
            act(() => host.querySelector<HTMLButtonElement>(CHIP)!.click());
            act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="chat.modelSwitcher:"]')!.click());
            expect(host.querySelector('[role="menu"]')).not.toBeNull();
            key(host.querySelector('[role="menuitemradio"]')!, 'Escape');
            expect(host.querySelector('input[type="range"]')).not.toBeNull();
            expect(host.querySelector('[role="menu"]')).toBeNull();
            key(host.querySelector('input[type="range"]')!, 'Escape');
            expect(host.querySelector('input[type="range"]')).toBeNull();
        });

        it('closes when focus goes to another element of the page (Tab out), and not when it only leaves the document or stays in the menu', () => {
            const outside = document.createElement('button');
            document.body.append(outside);
            try {
                const models = [row('up', true), row('other', true)];
                act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
                const chip = host.querySelector<HTMLButtonElement>(CHIP)!;
                act(() => chip.click());
                const items = host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
                // Within the menu: open still.
                act(() => items[0].focus());
                act(() => items[1].focus());
                expect(host.querySelector('[role="menu"]')).not.toBeNull();
                // Focus going nowhere (the window left, a click on what is no control): the menu is as it was.
                act(() => items[1].blur());
                expect(host.querySelector('[role="menu"]')).not.toBeNull();
                // To another element: the menu is closed, so a key typed there is the page's again.
                act(() => items[1].focus());
                act(() => outside.focus());
                expect(host.querySelector('[role="menu"]')).toBeNull();
                expect(document.querySelector('[data-chat-keys]')).toBeNull();
            } finally {
                outside.remove();
            }
        });

        it('does not take an Escape that cancels an input method\'s composition', () => {
            const models = [row('up', true)];
            act(() => root.render(<ChatModelMenu models={models} active={models[0]} answering={false} onSelect={() => undefined} thinking={noThinking} />));
            act(() => host.querySelector<HTMLButtonElement>(CHIP)!.click());
            const composing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
            act(() => { host.querySelector('[role="menuitemradio"]')!.dispatchEvent(composing); });
            expect(host.querySelector('[role="menu"]')).not.toBeNull();
            expect(composing.defaultPrevented).toBe(false);
        });
    });
});
