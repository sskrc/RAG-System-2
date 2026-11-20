// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SelectMenu from '../SelectMenu';

// The chat's dropdown (SelectMenu.tsx): the trigger and the plate of rows, what a keyboard does to it, the clicks
// outside, the keys it keeps from the page. Where the plate opens (up or down) and how it looks is a real browser's
// (`examples/modalLayerCheck.mjs`).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const options = [
    { value: 'a', label: 'Alice' },
    { value: 'b', label: 'Bruno' },
    { value: 'c', label: 'Chika' },
];

/** What a key that goes up past the menu is heard as (a dialog or a page above it). */
const heardAbove: string[] = [];
const changes: string[] = [];
const frames: FrameRequestCallback[] = [];

let mount: HTMLElement;
let root: Root;

const Menu = ({ initial = 'a', compact }: { initial?: string; compact?: boolean }) => {
    const [value, setValue] = useState(initial);
    return (
        <div onKeyDown={(event) => { heardAbove.push(event.key); }}>
            <button type="button" data-testid="before">before</button>
            <SelectMenu value={value} options={options} ariaLabel="Voice" compact={compact} onChange={(next) => { changes.push(next); setValue(next); }} />
            <button type="button" data-testid="after">after</button>
        </div>
    );
};

beforeEach(() => {
    document.body.replaceChildren();
    mount = document.createElement('div');
    document.body.append(mount);
    root = createRoot(mount);
    heardAbove.length = 0;
    changes.length = 0;
    // Focus goes to the current row a frame after the plate opens: the frames are run by the test, after the plate is drawn.
    frames.length = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

const draw = (props: Parameters<typeof Menu>[0] = {}) => act(() => root.render(<Menu {...props} />));
const trigger = () => mount.querySelector<HTMLButtonElement>('[role="combobox"]')!;
const list = () => mount.querySelector<HTMLElement>('[role="listbox"]');
const rows = () => [...mount.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const keydown = (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
};
const runFrames = () => act(() => { for (const callback of frames.splice(0)) callback(0); });
const open = () => { act(() => trigger().click()); runFrames(); };

describe('the closed menu', () => {
    it('is a combobox that names itself, says what is chosen, and has no plate', () => {
        draw();
        expect(trigger().getAttribute('aria-label')).toBe('Voice');
        expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
        expect(trigger().getAttribute('aria-expanded')).toBe('false');
        expect(trigger().textContent).toBe('Alice');
        expect(list()).toBeNull();
        expect(mount.querySelector('[data-chat-keys]')).toBeNull();
    });

    it('shows the value itself when no option has it', () => {
        draw({ initial: 'zz' });
        expect(trigger().textContent).toBe('zz');
    });

    it('wears only names a CSS Module made, and the dense variant a name of its own', () => {
        draw({ compact: true });
        open();
        const classes = [...mount.querySelectorAll<HTMLElement>('*')].flatMap((element) => [...element.classList]);
        expect(classes.filter((name) => !/^(?:_[A-Za-z0-9-]+_[A-Za-z0-9]{4,}|lucide(?:-[a-z0-9-]+)?|chat-(?:ctl|hv|lightbox)-[a-z0-9-]+)$/.test(name))).toEqual([]);
        expect([...trigger().classList].some((name) => /triggerCompact/.test(name))).toBe(true);
    });
});

describe('opening and picking', () => {
    it('opens on a click, with a row for each choice, the chosen one selected and focused', () => {
        draw();
        open();
        expect(trigger().getAttribute('aria-expanded')).toBe('true');
        expect(trigger().getAttribute('aria-controls')).toBe(list()!.id);
        // The list is named by the field that opened it.
        expect(trigger().id).not.toBe('');
        expect(list()!.getAttribute('aria-labelledby')).toBe(trigger().id);
        expect(rows().map((row) => row.textContent)).toEqual(['Alice', 'Bruno', 'Chika']);
        expect(rows().map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
        expect(document.activeElement).toBe(rows()[0]);
    });

    it('opens on the arrow keys, from the trigger, and the page above does not hear them', () => {
        draw();
        trigger().focus();
        const event = keydown(trigger(), { key: 'ArrowDown' });
        runFrames();
        expect(list()).not.toBeNull();
        expect(event.defaultPrevented).toBe(true);
        expect(heardAbove).toEqual([]);
        act(() => trigger().click());
        expect(list()).toBeNull();
        keydown(trigger(), { key: 'ArrowUp' });
        runFrames();
        expect(list()).not.toBeNull();
    });

    it('closes on a second click of the trigger', () => {
        draw();
        open();
        open();
        expect(list()).toBeNull();
    });

    it('picks a row: says it, closes, and puts focus back on the trigger', () => {
        draw();
        open();
        act(() => rows()[2].click());
        expect(changes).toEqual(['c']);
        expect(list()).toBeNull();
        expect(trigger().textContent).toBe('Chika');
        expect(document.activeElement).toBe(trigger());
    });

    it('opens on the chosen row when it is not the first', () => {
        draw({ initial: 'c' });
        open();
        expect(document.activeElement).toBe(rows()[2]);
    });
});

describe('the keys of the open plate', () => {
    it('moves with the arrows, round the ends, and with Home and End; none of them is the page\'s', () => {
        draw();
        open();
        keydown(rows()[0], { key: 'ArrowDown' });
        expect(document.activeElement).toBe(rows()[1]);
        keydown(rows()[1], { key: 'ArrowDown' });
        keydown(rows()[2], { key: 'ArrowDown' });
        expect(document.activeElement).toBe(rows()[0]);
        keydown(rows()[0], { key: 'ArrowUp' });
        expect(document.activeElement).toBe(rows()[2]);
        keydown(rows()[2], { key: 'Home' });
        expect(document.activeElement).toBe(rows()[0]);
        keydown(rows()[0], { key: 'End' });
        expect(document.activeElement).toBe(rows()[2]);
        expect(heardAbove).toEqual([]);
    });

    it('lets a key it has no use for go on up', () => {
        draw();
        open();
        keydown(rows()[0], { key: 'x' });
        expect(heardAbove).toEqual(['x']);
    });

    it('closes on Escape, and goes no further than the list: a dialog above would stay', () => {
        draw();
        open();
        const event = keydown(rows()[0], { key: 'Escape' });
        expect(list()).toBeNull();
        expect(event.defaultPrevented).toBe(true);
        expect(heardAbove).toEqual([]);
        expect(document.activeElement).toBe(trigger());
    });

    it('lets an Escape go on up when the plate is closed, so the dialog above closes', () => {
        draw();
        trigger().focus();
        keydown(trigger(), { key: 'Escape' });
        expect(heardAbove).toEqual(['Escape']);
    });

    it('does not close for an input method\'s Escape, nor for the repeat of one held down (the first press did), and swallows the repeat', () => {
        draw();
        open();
        keydown(rows()[0], { key: 'Escape', isComposing: true });
        keydown(rows()[0], { key: 'Escape', keyCode: 229 });
        expect(list()).not.toBeNull();
        const held = keydown(rows()[0], { key: 'Escape', repeat: true });
        expect(list()).not.toBeNull();
        expect(held.defaultPrevented).toBe(true);
        keydown(rows()[0], { key: 'Escape' });
        expect(list()).toBeNull();
        expect(heardAbove).toEqual([]);
    });

    it('closes on Tab and leaves the key (focus is going on to the next control)', () => {
        draw();
        open();
        const event = keydown(rows()[0], { key: 'Tab' });
        expect(list()).toBeNull();
        expect(event.defaultPrevented).toBe(false);
    });

    it('holds the keyboard while it is open (`data-chat-keys`), for the page that hears keys before the chat', () => {
        draw();
        expect(mount.querySelector('[data-chat-keys]')).toBeNull();
        open();
        expect(mount.querySelector('[data-chat-keys]')).not.toBeNull();
        expect(mount.querySelector('[data-chat-keys]')!.contains(rows()[0])).toBe(true);
        keydown(rows()[0], { key: 'Escape' });
        expect(mount.querySelector('[data-chat-keys]')).toBeNull();
    });
});

describe('a click outside', () => {
    it('closes the plate, by a press of the mouse or a touch, and not by one inside it', () => {
        draw();
        open();
        act(() => { rows()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
        act(() => { trigger().dispatchEvent(new Event('touchstart', { bubbles: true })); });
        expect(list()).not.toBeNull();
        act(() => { mount.querySelector('[data-testid="after"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
        expect(list()).toBeNull();
        open();
        act(() => { document.body.dispatchEvent(new Event('touchstart', { bubbles: true })); });
        expect(list()).toBeNull();
    });

    it('holds no listener on the document while it is closed', () => {
        const add = vi.spyOn(document, 'addEventListener');
        const remove = vi.spyOn(document, 'removeEventListener');
        draw();
        expect(add).not.toHaveBeenCalledWith('mousedown', expect.anything());
        open();
        expect(add).toHaveBeenCalledWith('mousedown', expect.anything());
        keydown(rows()[0], { key: 'Escape' });
        expect(remove).toHaveBeenCalledWith('mousedown', expect.anything());
        expect(remove).toHaveBeenCalledWith('touchstart', expect.anything());
    });
});
