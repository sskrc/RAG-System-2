import type React from 'react';
import { isTextEntryTarget } from '../../../../shortcuts/editableTarget';

// YouTube-compatible player shortcuts, modelled on
// https://support.google.com/youtube/answer/7631406.
//
// This is the `player` scope of the shortcut registry, implemented on the
// player root rather than through the dispatcher: the keys only make sense
// while focus is inside the player, and the handler needs the media element.
//
// One deliberate departure from YouTube: ArrowLeft / ArrowRight do NOT seek.
// A preview is a folder of files, not a playlist page, so the arrows are
// reserved for stepping to the previous / next file even while the player has
// focus. Seeking lives on `j` / `l` (10s), the digits, and Home / End.
//
// The dispatcher's own listener runs in the bubble phase, after this one, so
// calling `preventDefault` here is all it takes to keep a key to ourselves.
// Player roots also carry `.no-preview-key-nav`, which makes
// `isKeyboardEditableTarget` treat a focused player as an editing target --
// that is what stops app-level shortcuts from firing over a key this file
// chose not to consume.

/** j / l -- the only relative seek, now that the arrows step between files. */
export const JUMP_SEEK_SECONDS = 10;
/** ArrowUp / ArrowDown, as a fraction of full scale. */
export const VOLUME_STEP = 0.05;
// `,` / `.` step one frame on YouTube. We have no per-file frame rate here, so
// assume 30fps -- close enough to land on a neighbouring frame for any source.
export const FRAME_STEP_SECONDS = 1 / 30;

/** The rates the speed menus offer and `Shift+,` / `Shift+.` walk through. */
export const PLAYBACK_RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export const formatPlaybackRate = (rate: number) =>
    `${Number.isInteger(rate) ? rate.toFixed(0) : String(rate)}×`;

/** The neighbouring entry in `PLAYBACK_RATE_OPTIONS`, clamped at both ends. */
export const nextPlaybackRate = (rate: number, direction: -1 | 1) => {
    const currentIndex = PLAYBACK_RATE_OPTIONS.indexOf(rate);
    const baseIndex = currentIndex >= 0 ? currentIndex : PLAYBACK_RATE_OPTIONS.indexOf(1);
    const nextIndex = Math.min(PLAYBACK_RATE_OPTIONS.length - 1, Math.max(0, baseIndex + direction));
    return PLAYBACK_RATE_OPTIONS[nextIndex];
};

export interface MediaShortcutCommands {
    togglePlay?: () => void;
    /** Relative seek; the implementation clamps to the media duration. */
    seekBy?: (deltaSeconds: number) => void;
    /** Absolute seek given a 0..1 fraction of the duration (digits, Home/End). */
    seekToFraction?: (fraction: number) => void;
    /** Frame stepping via `,` / `.`; pauses first, the way YouTube does. */
    stepFrame?: (direction: -1 | 1) => void;
    /** Relative volume change; the implementation clamps to 0..1. */
    adjustVolume?: (delta: number) => void;
    toggleMute?: () => void;
    toggleFullscreen?: () => void;
    /** Caption overlay toggle (`c`). */
    toggleSubtitles?: () => void;
    /** Transcript panel toggle (`t`), the same action as the toolbar button. */
    toggleTranscript?: () => void;
    /** One step through the playback-rate list via `Shift+,` / `Shift+.`. */
    stepPlaybackRate?: (direction: -1 | 1) => void;
    /** Runs after any handled key, e.g. to reveal auto-hiding controls. */
    onHandled?: () => void;
}

const isRangeInput = (element: Element | null) =>
    element instanceof HTMLInputElement && element.type === 'range';

const isActivatableControl = (element: Element | null) =>
    Boolean(element?.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemradio"]'));

/**
 * Applies the YouTube-style key map to `commands`. Attach as the player root's
 * `onKeyDown`: `event.currentTarget` is used to tell "focus is on the player
 * itself" from "focus is on one of the player's own controls", so a focused
 * button keeps Space/Enter and a focused slider keeps the arrow keys.
 *
 * Commands left undefined are not handled at all, so the key keeps bubbling.
 */
export const handleMediaShortcutKey = (
    event: React.KeyboardEvent<HTMLElement>,
    commands: MediaShortcutCommands,
) => {
    if (event.defaultPrevented) return;
    // Leave browser/app chords (Ctrl+S, Cmd+L, ...) alone.
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const target = event.target as Element | null;
    const onOwnControl = target !== event.currentTarget;
    if (onOwnControl && isTextEntryTarget(target)) return;

    // Holding a seek / volume / step key repeats; toggles fire once per press.
    const run = (
        command: ((...args: never[]) => void) | undefined,
        apply: () => void,
        repeatable = true,
    ) => {
        if (!command) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat && !repeatable) return;
        apply();
        commands.onHandled?.();
    };
    const runOnce = (command: ((...args: never[]) => void) | undefined, apply: () => void) =>
        run(command, apply, false);

    const key = event.key;
    const lower = key.length === 1 ? key.toLowerCase() : key;

    // `,` / `.` and their shifted forms (`<` / `>`) share these physical keys.
    // Layouts where Shift+comma yields something else (German `;`, for one) fall
    // back to the physical key, but never at the cost of hijacking a letter.
    const commaPeriodKey = key === ',' || key === '.' || key === '<' || key === '>';
    const commaPeriodCode = (event.code === 'Comma' || event.code === 'Period') && !/^[a-z0-9]$/i.test(key);
    if (commaPeriodKey || commaPeriodCode) {
        const forward = key === '.' || key === '>' || (!commaPeriodKey && event.code === 'Period');
        const direction = forward ? 1 : -1;
        if (event.shiftKey) {
            run(commands.stepPlaybackRate, () => commands.stepPlaybackRate?.(direction));
        } else {
            run(commands.stepFrame, () => commands.stepFrame?.(direction));
        }
        return;
    }

    // Everything below is an unmodified key.
    if (event.shiftKey) return;

    if (key === ' ' || event.code === 'Space') {
        // A focused button treats Space as "activate"; don't steal it.
        if (onOwnControl && isActivatableControl(target)) return;
        runOnce(commands.togglePlay, () => commands.togglePlay?.());
        return;
    }

    switch (lower) {
        case 'k':
            runOnce(commands.togglePlay, () => commands.togglePlay?.());
            return;
        case 'j':
            run(commands.seekBy, () => commands.seekBy?.(-JUMP_SEEK_SECONDS));
            return;
        case 'l':
            run(commands.seekBy, () => commands.seekBy?.(JUMP_SEEK_SECONDS));
            return;
        case 'm':
            runOnce(commands.toggleMute, () => commands.toggleMute?.());
            return;
        case 'f':
            runOnce(commands.toggleFullscreen, () => commands.toggleFullscreen?.());
            return;
        case 'c':
            runOnce(commands.toggleSubtitles, () => commands.toggleSubtitles?.());
            return;
        case 't':
            runOnce(commands.toggleTranscript, () => commands.toggleTranscript?.());
            return;
        default:
            break;
    }

    // A focused slider owns the arrow / Home / End keys. FullPreviewOverlay
    // makes the same exception for the left / right arrows it took over.
    if (onOwnControl && isRangeInput(target)) return;

    // ArrowLeft / ArrowRight are intentionally absent: they belong to the
    // preview's prev/next file navigation.
    switch (key) {
        case 'ArrowUp':
            run(commands.adjustVolume, () => commands.adjustVolume?.(VOLUME_STEP));
            return;
        case 'ArrowDown':
            run(commands.adjustVolume, () => commands.adjustVolume?.(-VOLUME_STEP));
            return;
        case 'Home':
            run(commands.seekToFraction, () => commands.seekToFraction?.(0));
            return;
        case 'End':
            run(commands.seekToFraction, () => commands.seekToFraction?.(1));
            return;
        default:
            break;
    }

    // 1..9 jump to 10%..90%, 0 jumps to the start.
    if (key.length === 1 && key >= '0' && key <= '9') {
        const fraction = Number(key) / 10;
        run(commands.seekToFraction, () => commands.seekToFraction?.(fraction));
    }
};

/** Marks a player root as the owner of the media shortcut keys. */
export const MEDIA_SHORTCUT_ROOT_PROPS = {
    tabIndex: 0,
    // `.no-preview-key-nav` makes `isKeyboardEditableTarget` treat a focused
    // player as an editing target, so the shortcut dispatcher leaves Space and
    // the volume keys to us. File navigation (`preview.prev` / `preview.next`,
    // `preview.nextFile`) opts back in with `allowInEditable`.
    className: 'no-preview-key-nav',
    'data-media-player': 'true',
} as const;

/**
 * Moves focus to the player root on a press, unless the press landed on one of
 * the player's own controls (which need the focus themselves).
 */
export const focusMediaPlayerRootOnPress = (root: HTMLElement | null, target: EventTarget | null) => {
    if (!root) return;
    if (target instanceof Element && isActivatableControl(target)) return;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]')) return;
    root.focus({ preventScroll: true });
};

/**
 * Focuses a player root unless the user is currently typing somewhere, so
 * opening a media preview arms the shortcuts without a click.
 */
export const focusMediaPlayerRoot = (root: HTMLElement | null) => {
    if (!root) return;
    if (isTextEntryTarget(document.activeElement)) return;
    if (root.contains(document.activeElement)) return;
    root.focus({ preventScroll: true });
};
