// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider, useShortcutScope, useShortcuts } from '@rag-system/ui-kit/shortcuts';
import { MEDIA_SHORTCUT_ROOT_PROPS, usePlayerShortcuts, type MediaShortcutCommands } from '../mediaShortcuts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The players' keys are the `player` scope of the registry, above the preview
// (architecture-review-shortcuts-2026-10-18.md).

const Preview = ({ onSwallow, onNext }: { onSwallow: () => void; onNext: () => void }) => {
    const scope = useShortcutScope('preview', { exclusive: true });
    useShortcuts(scope, {
        'preview.togglePlay': () => { onSwallow(); },
        'preview.next': () => { onNext(); },
    });
    return null;
};

const Player = ({ commands }: { commands: MediaShortcutCommands }) => {
    const root = useRef<HTMLDivElement | null>(null);
    usePlayerShortcuts(commands, { root });
    return (
        <div ref={root} data-testid="player" {...MEDIA_SHORTCUT_ROOT_PROPS}>
            <button type="button" data-testid="button">play</button>
            <input type="range" data-testid="slider" />
        </div>
    );
};

let host: HTMLElement;
let root: Root;
let outside: HTMLElement;

beforeEach(() => {
    document.body.innerHTML = '';
    outside = document.createElement('div');
    outside.tabIndex = -1;
    document.body.appendChild(outside);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

/** A keydown on the focused element, the way the browser sends it. */
const press = (init: KeyboardEventInit) => {
    const target = document.activeElement ?? document.body;
    act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    });
};

const render = (commands: MediaShortcutCommands) => {
    const preview = { onSwallow: vi.fn(), onNext: vi.fn() };
    act(() => root.render(
        <ShortcutProvider>
            <Preview {...preview} />
            <Player commands={commands} />
        </ShortcutProvider>,
    ));
    return preview;
};

describe('usePlayerShortcuts', () => {
    it('answers the keys while focus is in the player, ahead of the preview', () => {
        const commands = { togglePlay: vi.fn(), seekBy: vi.fn(), seekToFraction: vi.fn(), stepPlaybackRate: vi.fn(), onHandled: vi.fn() };
        const preview = render(commands);
        byTestId('player').focus();

        press({ key: ' ', code: 'Space' });
        press({ key: 'l', code: 'KeyL' });
        press({ key: '5', code: 'Digit5' });
        press({ key: '>', code: 'Period', shiftKey: true });
        expect(commands.togglePlay).toHaveBeenCalledTimes(1);
        expect(commands.seekBy).toHaveBeenCalledWith(10);
        expect(commands.seekToFraction).toHaveBeenCalledWith(0.5);
        expect(commands.stepPlaybackRate).toHaveBeenCalledWith(1);
        expect(commands.onHandled).toHaveBeenCalledTimes(4);
        expect(preview.onSwallow).not.toHaveBeenCalled();

        // The arrows step between files even from the player.
        press({ key: 'ArrowRight', code: 'ArrowRight' });
        expect(preview.onNext).toHaveBeenCalledTimes(1);
    });

    it('leaves the keys to the preview while focus is elsewhere', () => {
        const commands = { togglePlay: vi.fn() };
        const preview = render(commands);
        outside.focus();

        press({ key: ' ', code: 'Space' });
        expect(commands.togglePlay).not.toHaveBeenCalled();
        expect(preview.onSwallow).toHaveBeenCalledTimes(1);
    });

    it('leaves Space to a focused button of the player, and Home and the arrows to its slider', () => {
        const commands = { togglePlay: vi.fn(), adjustVolume: vi.fn(), seekToFraction: vi.fn() };
        render(commands);

        byTestId('button').focus();
        press({ key: ' ', code: 'Space' });
        press({ key: 'k', code: 'KeyK' });
        expect(commands.togglePlay).toHaveBeenCalledTimes(1);

        byTestId('slider').focus();
        press({ key: 'ArrowUp', code: 'ArrowUp' });
        press({ key: 'Home', code: 'Home' });
        expect(commands.adjustVolume).not.toHaveBeenCalled();
        expect(commands.seekToFraction).not.toHaveBeenCalled();
        press({ key: '0', code: 'Digit0' });
        expect(commands.seekToFraction).toHaveBeenCalledWith(0);
    });

    it('does not take a letter that a layout puts on the speed keys', () => {
        const commands = { stepPlaybackRate: vi.fn() };
        render(commands);
        byTestId('player').focus();

        press({ key: 'V', code: 'Period', shiftKey: true });
        expect(commands.stepPlaybackRate).not.toHaveBeenCalled();
        press({ key: '<', code: 'Comma', shiftKey: true });
        expect(commands.stepPlaybackRate).toHaveBeenCalledWith(-1);
    });
});
