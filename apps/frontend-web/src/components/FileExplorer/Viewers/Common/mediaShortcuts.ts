import type React from 'react';
import { useShortcutScope, useShortcuts, type ShortcutHandlerMap } from '../../../../shortcuts';
import { isTextEntryTarget } from '../../../../shortcuts/editableTarget';

// YouTube-compatible player shortcuts, modelled on
// https://support.google.com/youtube/answer/7631406.
//
// These are the `player` scope of the shortcut registry (`usePlayerShortcuts`
// below), dispatched like every other key (architecture-review-shortcuts-2026-10-18.md).
// They used to be matched by hand in the player root's `onKeyDown`, with the
// registry rows kept only for the help sheet.
//
// One deliberate departure from YouTube: ArrowLeft / ArrowRight do NOT seek.
// A preview is a folder of files, not a playlist page, so the arrows are
// reserved for stepping to the previous / next file even while the player has
// focus. Seeking lives on `j` / `l` (10s), the digits, and Home / End.
//
// Player roots also carry `.no-preview-key-nav`, which makes
// `isKeyboardEditableTarget` treat a focused player as an editing target, so
// app-level shortcuts that stand aside for focused widgets do so for it.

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

const isRangeTarget = (event: KeyboardEvent) => isRangeInput(event.target instanceof Element ? event.target : null);

/**
 * Registers the `player` scope with the YouTube-style key map applied to
 * `commands`. With `root`, the keys are the player's only while focus is
 * inside it (the video and audio players focus their root when they open);
 * without, while the player is shown (`enabled`). Commands left undefined are
 * not handled, so the key falls through to the preview.
 *
 * A focused button of the player keeps Space (it activates the button) and a
 * focused slider keeps the arrows and Home / End: the handlers decline.
 */
export const usePlayerShortcuts = (
    commands: MediaShortcutCommands,
    { root, enabled = true }: { root?: React.RefObject<HTMLElement | null>; enabled?: boolean } = {},
) => {
    const scope = useShortcutScope('player', { enabled });
    const owns = () => !root || Boolean(root.current?.contains(document.activeElement));
    // Runs `run` while focus is the player's; `false` from it declines the key.
    const owned = (run: (event: KeyboardEvent) => boolean | void) => ({ event }: { event: KeyboardEvent }) => {
        if (!owns() || run(event) === false) return false;
        commands.onHandled?.();
    };
    const {
        togglePlay, seekBy, seekToFraction, stepFrame, adjustVolume, toggleMute,
        toggleFullscreen, toggleSubtitles, toggleTranscript, stepPlaybackRate,
    } = commands;
    const handlers: ShortcutHandlerMap = {
        'player.togglePlay': togglePlay && owned((event) => {
            const target = event.target instanceof Element ? event.target : null;
            const onOwnControl = Boolean(target && target !== root?.current && isActivatableControl(target));
            if ((event.code === 'Space' || event.key === ' ') && onOwnControl) return false;
            togglePlay();
        }),
        'player.jump': seekBy && owned((event) => seekBy(event.key.toLowerCase() === 'l' ? JUMP_SEEK_SECONDS : -JUMP_SEEK_SECONDS)),
        'player.volume': adjustVolume && owned((event) => {
            if (isRangeTarget(event)) return false;
            adjustVolume(event.key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP);
        }),
        'player.mute': toggleMute && owned(() => toggleMute()),
        'player.fullscreen': toggleFullscreen && owned(() => toggleFullscreen()),
        'player.subtitles': toggleSubtitles && owned(() => toggleSubtitles()),
        'player.transcript': toggleTranscript && owned(() => toggleTranscript()),
        'player.frameStep': stepFrame && owned((event) => stepFrame(event.key === '.' ? 1 : -1)),
        // By the physical key; never at the cost of a letter some layout puts there.
        'player.playbackRate': stepPlaybackRate && owned((event) => {
            if (/^[a-z0-9]$/i.test(event.key)) return false;
            stepPlaybackRate(event.code === 'Period' ? 1 : -1);
        }),
        'player.seekFraction': seekToFraction && owned((event) => {
            const digit = /^Digit([0-9])$/.exec(event.code);
            if (!digit) return false;
            seekToFraction(Number(digit[1]) / 10);
        }),
        'player.edges': seekToFraction && owned((event) => {
            if (isRangeTarget(event)) return false;
            seekToFraction(event.key === 'Home' ? 0 : 1);
        }),
    };
    useShortcuts(scope, handlers);
};

/** Marks a player root as the owner of the media shortcut keys. */
export const MEDIA_SHORTCUT_ROOT_PROPS = {
    tabIndex: 0,
    // `.no-preview-key-nav` makes `isKeyboardEditableTarget` treat a focused
    // player as an editing target, so the bindings that stand aside for
    // focused widgets (`whenFocused: 'idle'`) leave it alone. File navigation
    // and the player's own keys tolerate it (`controls`).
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
